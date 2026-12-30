import type { Badge, MusicStatus, SignalData, VoiceMember } from '../../../../shared/protocol'
import type { PlatformInfo } from '../../preload/api'
import type { Api } from './api'
import { userColor } from './format'
import { m } from './i18n.svelte'
import { InkShare, cleanInk, type InkMessage, type InkPolicy, type ViewerInk } from './ink.svelte'
import { micReturned } from './devices'
import { captureScreen, getCameraStream, getMicTrack, stopCapture } from './media'
import { MicPipeline } from './mic'
import { MusicBot, cleanMusicMessage, type MusicError, type MusicOp, type MusicReply, type MusicShare } from './music.svelte'
import { Peer, type LinkStats, type SfuScreen, type VideoStats, type VideoSendOptions } from './peer'
import { RoutePicker, stunOnly } from './route'
import type { IpFamily } from './sdp'
import { PRESETS, settings } from './settings.svelte'
import { SfuPublisher, SfuViewer } from './sfu'
import { videoRate, type EncoderKind } from './encoder'
import { nativeCapture } from './nvenc'
import { DirectScreen } from './shared-video'
import { signalRoute } from './signal-ids'
import { playSound, type SoundName } from './sounds'

/** App do celular (build próprio): câmera pela frente/trás em vez do aparelho escolhido. */
const MOBILE = import.meta.env.VITE_MOBILE === '1'

/** Ping recente da família que não está em uso (pra dica do ping), arredondado. */
export function otherRtt(link: LinkStats | undefined, now = Date.now()): number | null {
  if (!link?.family) return null
  const other = link.paths?.[link.family === 'ipv4' ? 'ipv6' : 'ipv4']
  return other && now - other.at < 90_000 ? Math.round(other.rtt) : null
}

/** Quem tem selo entra na call com som próprio (o Fundador ganha do Pioneiro se os dois chegarem juntos). */
function joinSound(badge: Badge | null): SoundName | null {
  return badge === 'founder' ? 'founder-join' : badge === 'pioneer' ? 'pioneer-join' : null
}

interface CallDeps {
  api(): Api | null
  platform(): PlatformInfo | null
  toast(text: string, kind?: 'error' | 'info'): void
  /** Nome de exibição de alguém (pros rabiscos na minha tela). */
  name(userId: string): string
  /** Selo de alguém (Fundador, Pioneiro: entram com som próprio). Sem `userId`, o meu. */
  badge(userId?: string): Badge | null
  /** A sala dessa call passa pelo Cloudflare (o dono do Resenha marcou)? */
  relayWanted(transport: CallTransport): boolean
  /** O meu bot do Spotify parou sozinho (o librespot caiu, a conta saiu...). */
  musicStopped(error: MusicError | null): void
}

/**
 * Por onde a call conversa com o servidor: o canal de voz de um servidor
 * (WebSocket do Guild) ou uma chamada privada (WebSocket pessoal).
 */
export interface CallTransport {
  kind: 'guild' | 'dm'
  /** Servidor ou conversa privada. */
  scopeId: string
  /** Canal de voz (ou a própria conversa, numa chamada privada). */
  channelId: string
  connId(): string | null
  /** Quem está nesta call (todas as conexões, inclusive a minha). */
  members(): VoiceMember[]
  /** `back`: voltando depois de o servidor perder a call (tela, câmera e o Spotify como estavam). */
  join(muted: boolean, deafened: boolean, back?: { sharing: boolean; camera: boolean; music: MusicStatus | null }): boolean
  leave(): void
  update(state: { muted: boolean; deafened: boolean; sharing: boolean; camera: boolean; music: MusicStatus | null }): void
  signal(to: string, data: SignalData): boolean
}

const SPEAKING_REMOTE = 0.03
const ICE_TTL = 6 * 60 * 60 * 1000
/** STUN aberto do Cloudflare: o que vale se o servidor não responder (a call entra mesmo assim). */
const STUN_FALLBACK: RTCIceServer[] = [{ urls: ['stun:stun.cloudflare.com:3478'] }]
/** Entrei e o servidor não me pôs na call nesse tempo (recusou sem avisar): sai em vez de falar sozinho. */
const JOIN_CONFIRM_WAIT = 10_000
/** De quanto em quanto tempo pergunta de novo se o SFU está disponível (a cota pode acabar). */
const MEDIA_TTL = 5 * 60 * 1000
/** Quem assiste não respondeu ao "a tela está no SFU" (app antigo?): manda a cópia direta. */
const SFU_REPLY_WAIT = 6000
/** De quanto em quanto tempo o app conta pro servidor o que passou pelo Cloudflare. */
const USAGE_EVERY = 60_000
/**
 * Quem some da call ainda tem um tempo pra voltar antes de a conexão P2P com
 * ele fechar (o servidor reiniciando derruba todo mundo por um instante).
 */
const PEER_GRACE = 15_000
/** Sinalização guardada enquanto o WebSocket está caído (vai quando voltar). */
const OUTBOX_MAX = 500
/**
 * Freio da sinalização pra cada pessoa: rajada máxima e quanto tempo pra ganhar mais uma.
 * Entrar, refazer a conexão ou assistir uma tela gasta umas 2 a 15; um laço (as duas pontas
 * reagindo uma à outra sem parar) passava de 3 por segundo e gastava a cota do servidor.
 */
const SIGNAL_BURST = 60
const SIGNAL_REFILL = 3000
/** Pedido pro bot do Spotify de outra pessoa sem resposta: desiste. */
const MUSIC_REPLY_WAIT = 15_000
/** Pedidos que cada pessoa pode fazer pro meu bot (por 10 s): busca digitando não derruba a cota do Spotify. */
const MUSIC_RATE = 20
/** Apertar pra falar: soltou a tecla, o microfone fica aberto mais esse tempo (o fim da palavra). */
const TALK_RELEASE = 200
const SPEAKING_MUSIC = 0.01

/** O que vai pros outros da call: o nome do outro aparelho de quem pôs o bot fica só com ele. */
function forPeers(share: MusicShare): MusicShare {
  return share.player?.elsewhere ? { ...share, player: { ...share.player, elsewhere: '' } } : share
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop()
}

/** Pra qual sala os servidores ICE vêm: o TURN só pra sala pelo Cloudflare. */
type IceScope = Parameters<Api['iceServers']>[0]

/** A call em que esta instância está: microfone, conexões P2P e telas. */
export class Call {
  channelId = $state<string | null>(null)
  /** Servidor da call (null numa chamada privada). */
  guildId = $state<string | null>(null)
  /** Conversa privada da call (null num canal de voz). */
  dmId = $state<string | null>(null)
  /** Um moderador me mutou ou ensurdeceu: vale por cima dos meus botões. */
  serverMuted = $state(false)
  serverDeafened = $state(false)
  private transport: CallTransport | null = null
  /** Conexões mutadas por moderador: o áudio delas não toca aqui. */
  private silenced = new Set<string>()
  muted = $state(false)
  deafened = $state(false)
  sharing = $state(false)
  /** connId de quem estou assistindo (pode ser eu mesmo = prévia local). */
  watching = $state<string | null>(null)
  /** connId -> falando agora */
  speaking = $state<Record<string, boolean>>({})
  links = $state<Record<string, LinkStats>>({})
  screens = $state.raw<Record<string, MediaStream>>({})
  localScreen = $state.raw<MediaStream | null>(null)
  /** Minha câmera (null = desligada) e as câmeras que chegam (connId -> stream). */
  camera = $state.raw<MediaStream | null>(null)
  cameras = $state.raw<Record<string, MediaStream>>({})
  /** Celular: a câmera da frente (espelhada na prévia) ou a de trás. */
  cameraFacing = $state<'user' | 'environment'>('user')
  joining = $state(false)
  /** A câmera está abrindo (o botão não abre outra por cima). */
  cameraOpening = $state(false)
  /** Estou falando (com uma folga pra não piscar), pro ícone da bandeja. */
  selfSpeaking = $state(false)
  /** Apertar pra falar ligado (tem tecla valendo): o microfone só abre com ela apertada. */
  pushToTalk = $state(false)
  /** A tecla do apertar pra falar está apertada agora (ou acabou de soltar). */
  talking = $state(false)
  /** O sistema recusou a tecla (já tem uso): o microfone fica fechado, e entrar na call avisa. */
  talkBroken = false
  private talkRelease: ReturnType<typeof setTimeout> | undefined
  private lastSpoke = 0
  /** Muda a cada entrar e sair: o que termina de abrir (tela, câmera, microfone) depois disso não fica ligado. */
  private session = 0
  /** O "entrar" pedido enquanto outro ainda abria: roda quando o de antes terminar. */
  private queued: { transport: CallTransport; done: () => void } | null = null
  private shareStarting = false
  /** Já apareci na lista desta call (o servidor confirmou a entrada) e com que conta. */
  private seenSelf = false
  private selfUserId: string | null = null
  private joinTimer: ReturnType<typeof setTimeout> | null = null

  private peers = new Map<string, Peer>()
  /** connId -> sumiu da call: a conexão P2P fecha se não voltar a tempo. */
  private leaving = new Map<string, ReturnType<typeof setTimeout>>()
  /** Sinalização que não saiu (WebSocket caído), na ordem. */
  private outbox: { to: string; data: SignalData }[] = []
  /** connId -> conexões do outro lado que ele já trocou por outra (as mais novas primeiro). */
  private replaced = new Map<string, string[]>()
  /** connId -> quanto ainda dá pra mandar de sinalização pra essa pessoa (vale entre conexões refeitas). */
  private signalBudget = new Map<string, { tokens: number; at: number; held: boolean }>()
  /** Container estável do microfone: o id dele é o que os outros usam pra reconhecer a faixa. */
  private micStream = new MediaStream()
  private micTrack: MediaStreamTrack | null = null
  /** Microfone já processado (RNNoise + limiar); `micTrack` é a saída dele. */
  mic: MicPipeline | null = null
  /** Servidores ICE de agora e de qual sala vieram (`direct`, ou o canal da sala pelo Cloudflare). */
  private ice: { servers: RTCIceServer[]; at: number; scope: string } | null = null
  /** A mídia desta call vai só pelo TURN do Cloudflare (sala marcada pelo dono, com o TURN disponível). */
  relay = $state(false)
  /** Se a sala estava marcada da última vez que olhou (o aviso só sai quando isso muda). */
  private relayAsked = false
  private ticker: ReturnType<typeof setInterval> | null = null
  private statsTicker: ReturnType<typeof setInterval> | null = null
  private mutedBeforeDeafen = false
  /** Quem estava na call no último voice.state (connId -> transmitindo), pros sons. */
  private known: Map<string, boolean> | null = null
  // ---------- Tela pelo SFU do Cloudflare (lib/sfu.ts) ----------
  // Com 2 ou mais pessoas assistindo, a minha tela vai uma vez pro SFU e ele
  // distribui (uma codificação e um upload só). Com uma pessoa, continua direta.

  /** O servidor oferece o SFU agora (tem a chave e a cota do mês não acabou). */
  private media: { sfu: boolean; at: number } | null = null
  /** Minha tela publicada no SFU. */
  private sfuShare: SfuPublisher | null = null
  private sfuStarting = false
  /** O SFU falhou nesta transmissão: não tenta de novo até a próxima. */
  private sfuGaveUp = false
  /** connId -> quem assiste puxa do SFU (a cópia direta pra essa pessoa parou). */
  private sfuViewers: Record<string, boolean> = {}
  /** connId -> esperando quem assiste responder se conseguiu puxar do SFU. */
  private sfuWaiting = new Map<string, ReturnType<typeof setTimeout>>()
  /** A tela que eu assisto pelo SFU. */
  private sfuWatch: { connId: string; viewer: SfuViewer; info: SfuScreen } | null = null
  /** Bytes que passaram pelo Cloudflare (TURN e SFU) e ainda não foram contados no servidor. */
  private mediaBytes = 0
  private mediaReportAt = 0
  /** connId -> escolha de rota (IPv4 ou IPv6) da conexão direta com essa pessoa (só do lado que escolhe). */
  private routes = new Map<string, RoutePicker>()
  /** connId -> família de IP presa (vale também pra conexão refeita depois de uma queda). */
  private pins = new Map<string, IpFamily>()
  /** Já avisei que não deu pra conectar direto com essa pessoa (uma vez por call). */
  private directFailed = new Set<string>()

  /** Rabiscos de quem assiste na minha tela (só compartilhando o monitor inteiro). */
  readonly ink = new InkShare((msg) => this.broadcastInk(msg))
  /** connId de quem compartilha -> se deixa rabiscar na tela dele agora (e o tamanho do monitor). */
  inkPolicy = $state<Record<string, InkPolicy>>({})
  /** connId de quem compartilha -> quantas vezes os rabiscos de lá foram apagados (quem desenha apaga o eco junto). */
  inkCleared = $state<Record<string, number>>({})

  // ---------- Bot do Spotify (lib/music.svelte.ts) ----------
  // Quem põe o bot manda o som dele como uma faixa à parte pra cada pessoa e
  // conta o que toca pelo canal `music`; os outros pedem (tocar, pular, buscar)
  // por esse canal e o dono do bot executa na conta dele.

  /** O meu bot (som e comandos), quando eu pus o Spotify na call. */
  readonly bot: MusicBot
  /** connId de quem pôs o bot -> o que toca lá (os bots dos outros). */
  remoteMusic = $state<Record<string, MusicShare>>({})
  /** connId de quem pôs o bot -> está saindo som agora (o bloco do bot acende). */
  musicPlaying = $state<Record<string, boolean>>({})
  private musicPending = new Map<string, { connId: string; resolve(reply: MusicReply): void; timer: ReturnType<typeof setTimeout> }>()
  private musicRate = new Map<string, number[]>()
  /** O que já foi contado: a faixa indo pras conexões e o que o servidor sabe. */
  private musicLive = false
  private musicSent = 'null'

  constructor(private deps: CallDeps) {
    this.bot = new MusicBot({
      changed: () => this.musicChanged(),
      stopped: (error) => {
        this.musicChanged()
        this.deps.musicStopped(error)
      },
    })
    void this.watchMics()
  }

  get peerList(): Peer[] {
    return [...this.peers.values()]
  }

  private connId(): string | null {
    return this.transport?.connId() ?? null
  }

  private members(): VoiceMember[] {
    return this.transport?.members() ?? []
  }

  /** Está nessa call (servidor + canal, ou conversa)? */
  isIn(transport: Pick<CallTransport, 'scopeId' | 'channelId'>): boolean {
    return !!this.transport && this.transport.scopeId === transport.scopeId && this.transport.channelId === transport.channelId
  }

  /** O transporte de agora (pra quem precisa mandar algo da call). */
  get current(): CallTransport | null {
    return this.transport
  }

  // ---------- Entrar e sair ----------

  async join(transport: CallTransport): Promise<void> {
    if (this.isIn(transport)) return
    // Outro pedido com um ainda abrindo o microfone (clicou em outra sala, atendeu uma ligação):
    // fica o mais novo, e o que estava em andamento é largado. Até a 1.17 o segundo era engolido:
    // atender logo depois de clicar numa sala fechava o cartão da ligação sem atender.
    if (this.joining) {
      this.queued?.done()
      this.session++
      return new Promise<void>((resolve) => {
        this.queued = { transport, done: resolve }
      })
    }
    if (this.transport) this.leave()
    const session = ++this.session
    this.joining = true
    try {
      const api = this.deps.api()
      if (!api) return
      await this.loadIce(transport)
      if (session !== this.session) return
      if (!this.micTrack) await this.openMic(session, false)
      // Saiu (ou foi pra outra call) enquanto o microfone abria.
      if (session !== this.session) return
      // Sem microfone (ou sem permissão): entra só pra ouvir, mutado.
      if (this.mic?.silent && !this.muted) {
        this.muted = true
        this.deps.toast(m.lib.call.listenOnly, 'info')
      }
      this.relayAsked = this.deps.relayWanted(transport)
      this.relay = this.relayFor(transport, true)
      this.transport = transport
      this.channelId = transport.channelId
      this.guildId = transport.kind === 'guild' ? transport.scopeId : null
      this.dmId = transport.kind === 'dm' ? transport.scopeId : null
      this.seenSelf = false
      this.selfUserId = null
      if (!transport.join(this.muted, this.deafened)) {
        this.leave(false)
        return
      }
      if (this.joinTimer) clearTimeout(this.joinTimer)
      this.joinTimer = setTimeout(() => this.confirmJoin(transport), JOIN_CONFIRM_WAIT)
      this.startTickers()
      playSound(joinSound(this.deps.badge()) ?? 'self-join')
      if (this.pushToTalk && !this.muted) this.deps.toast(this.talkBroken ? m.lib.call.talkBroken : m.lib.call.talkOn, 'info')
    } catch (err) {
      console.error(err)
      this.deps.toast(m.lib.call.joinFailed((err as Error).message))
    } finally {
      this.joining = false
      const next = this.queued
      this.queued = null
      if (next) void this.join(next.transport).finally(next.done)
    }
  }

  /**
   * Servidores ICE da sala: a sala pelo Cloudflare pede o TURN dela (o servidor só dá pra quem
   * pode entrar e com a cota do mês sobrando); a direta e a chamada privada só usam o STUN.
   * Sem resposta, fica no STUN (e pede de novo na próxima vez).
   */
  private async loadIce(transport: CallTransport) {
    const scope: IceScope =
      transport.kind === 'guild' && this.deps.relayWanted(transport) ? { guildId: transport.scopeId, channelId: transport.channelId } : 'direct'
    const key = scope === 'direct' ? scope : `${scope.guildId}:${scope.channelId}`
    if (this.ice?.scope === key && Date.now() - this.ice.at < ICE_TTL) return
    try {
      const servers = await this.deps.api()!.iceServers(scope)
      this.ice = { servers, at: Date.now(), scope: key }
    } catch (err) {
      console.warn('[ice] o servidor não respondeu; segue só com o STUN', err)
      this.ice = { servers: STUN_FALLBACK, at: 0, scope: key }
    }
  }

  /** O servidor não pôs a conexão na call (recusou e o aviso se perdeu): sai em vez de falar sozinho. */
  private confirmJoin(transport: CallTransport) {
    this.joinTimer = null
    if (this.transport !== transport || this.seenSelf) return
    console.warn('[call] o servidor não confirmou a entrada', transport.channelId)
    // Avisando o servidor: se o `voice.join` chegou e só a resposta demorou, ele tira a pessoa da
    // sala (sem avisar, ela ficava na lista pra todo mundo sem estar na call).
    this.leave()
    this.deps.toast(m.lib.call.notJoined)
  }

  /**
   * O WebSocket voltou, com o mesmo connId. `resumed`: o servidor manteve a
   * conexão na call (inclusive depois de reiniciar, pelo banco) e pros outros
   * nada mudou. Senão (demorou demais), entra de novo. Em nenhum caso as
   * conexões P2P são desfeitas: voz e tela não passam pelo servidor. Se o outro
   * lado tiver recomeçado a dele, os ids na sinalização avisam e a gente
   * recomeça junto.
   */
  reconnected(resumed: boolean) {
    if (!this.transport) return
    if (resumed) this.sendState()
    else this.transport.join(this.muted, this.deafened, { sharing: this.sharing, camera: !!this.camera, music: this.bot.serverStatus })
    this.flushOutbox()
    for (const peer of this.peers.values()) peer.resendOffer(true)
    // Quem compartilha pode ter parado de mandar pra mim enquanto eu estava fora.
    if (!resumed && this.watching && this.watching !== this.connId()) this.peers.get(this.watching)?.requestScreen(true)
    this.sync()
  }

  private sendSignal(to: string, data: SignalData) {
    if (!this.spendSignal(to)) return
    if (this.outbox.length === 0 && this.transport?.signal(to, data)) return
    // Descrição nova pra essa pessoa: a anterior do mesmo tipo e os candidatos de antes não servem
    // mais (a descrição atual já leva os candidatos que o ICE achou até aqui). A fila não cresce
    // com a oferta reenviada a cada poucos segundos enquanto o WebSocket está caído.
    if (data.kind === 'description') {
      const type = data.description.type
      this.outbox = this.outbox.filter(
        (s) => s.to !== to || (s.data.kind !== 'candidate' && !(s.data.kind === 'description' && s.data.description.type === type)),
      )
    }
    this.outbox.push({ to, data })
    if (this.outbox.length > OUTBOX_MAX) this.outbox.shift()
  }

  /**
   * Passou da rajada: o que sobra é descartado até o saldo voltar. Num laço, quem para de
   * responder para o outro lado junto; numa negociação de verdade, a oferta é reenviada sozinha.
   */
  private spendSignal(to: string): boolean {
    const now = Date.now()
    const budget = this.signalBudget.get(to) ?? { tokens: SIGNAL_BURST, at: now, held: false }
    budget.tokens = Math.min(SIGNAL_BURST, budget.tokens + (now - budget.at) / SIGNAL_REFILL)
    budget.at = now
    this.signalBudget.set(to, budget)
    if (budget.tokens < 1) {
      if (!budget.held) console.warn('[rtc] sinalização demais pra essa conexão; segurando', to)
      budget.held = true
      return false
    }
    budget.tokens -= 1
    budget.held = false
    return true
  }

  private flushOutbox() {
    while (this.outbox.length > 0 && this.transport) {
      const next = this.outbox[0]
      if (this.peers.has(next.to) && !this.transport.signal(next.to, next.data)) return
      this.outbox.shift()
    }
  }

  /** Sai da call. `notify = false`: o servidor já tirou (moderador, canal apagado). */
  leave(notify = true) {
    this.session++
    // Saiu de propósito com um "entrar" na fila: ele não acontece mais. (O sair interno de um
    // entrar que foi largado não mexe na fila: é pra ela que ele abre caminho.)
    if (!this.joining && this.queued) {
      this.queued.done()
      this.queued = null
    }
    this.relay = false
    this.relayAsked = false
    if (this.joinTimer) clearTimeout(this.joinTimer)
    this.joinTimer = null
    this.seenSelf = false
    this.selfUserId = null
    if (!this.transport) {
      // Fora de call nada fica ligado (uma captura que acabou de abrir, por exemplo).
      this.stopShare(false)
      this.stopCamera(false)
      return
    }
    playSound('self-leave')
    if (notify) this.transport.leave()
    this.transport = null
    void this.reportMedia(true)
    for (const connId of [...this.peers.keys()]) this.removePeer(connId)
    this.outbox = []
    this.signalBudget.clear()
    this.replaced.clear()
    this.stopShare(false)
    this.stopSfuWatch()
    this.bot.stop()
    this.remoteMusic = {}
    this.musicPlaying = {}
    for (const pending of this.musicPending.values()) clearTimeout(pending.timer)
    this.musicPending.clear()
    this.musicRate.clear()
    this.routes.clear()
    this.pins.clear()
    this.directFailed.clear()
    this.stopCamera(false)
    this.cameras = {}
    this.watching = null
    this.channelId = null
    this.guildId = null
    this.dmId = null
    this.serverMuted = false
    this.serverDeafened = false
    this.silenced.clear()
    this.selfSpeaking = false
    clearTimeout(this.talkRelease)
    this.talking = false
    if (this.micTrack) this.micStream.removeTrack(this.micTrack)
    this.mic?.close()
    this.mic = null
    this.micTrack = null
    this.speaking = {}
    this.links = {}
    this.known = null
    if (this.ticker) clearInterval(this.ticker)
    if (this.statsTicker) clearInterval(this.statsTicker)
    this.ticker = this.statsTicker = null
  }

  /**
   * Abre (ou reabre) o microfone. `strict = false`: sem microfone ou sem permissão, fica uma faixa
   * muda no lugar (dá pra entrar na call só pra ouvir) em vez do erro. Se a call mudou enquanto
   * abria (`session`), solta o que abriu.
   */
  private async openMic(session = this.session, strict = true) {
    let mic: MicPipeline
    try {
      mic = await MicPipeline.create(await getMicTrack())
    } catch (err) {
      const name = (err as Error).name
      if (strict || (name !== 'NotAllowedError' && name !== 'NotFoundError')) throw err
      mic = await MicPipeline.silent()
    }
    if (session !== this.session) return mic.close()
    const track = mic.track
    track.enabled = this.micOpen
    if (this.micTrack) this.micStream.removeTrack(this.micTrack)
    const previous = this.mic
    this.micStream.addTrack(track)
    this.micTrack = track
    this.mic = mic
    // Microfone desconectado no meio da call (fone sem bateria, USB): avisa e volta pro padrão.
    if (!mic.silent) mic.raw.addEventListener('ended', () => void this.micEnded(mic))
    await Promise.all(this.peerList.map((p) => p.replaceMic(track)))
    previous?.close()
  }

  private async micEnded(mic: MicPipeline) {
    if (this.mic !== mic || !this.channelId) return
    this.deps.toast(m.lib.call.micLost, 'info')
    const session = this.session
    try {
      await this.openMic(session, false)
    } catch (err) {
      return this.deps.toast(m.lib.call.micFailed((err as Error).message))
    }
    // Não sobrou microfone nenhum: fica só ouvindo (mutado).
    if (session === this.session && this.mic?.silent && !this.muted) {
      this.muted = true
      this.applyMuteState()
    }
  }

  /** Microfone religado no meio da call: volta pra ele (antes ficava no padrão até sair e entrar). */
  private async watchMics() {
    const devices = navigator.mediaDevices
    if (!devices?.addEventListener) return
    const list = () => devices.enumerateDevices().catch((): MediaDeviceInfo[] => [])
    let known = await list()
    let timer: ReturnType<typeof setTimeout> | undefined
    // Um fone Bluetooth aparece e some algumas vezes até assentar: olha a lista quando ela para.
    devices.addEventListener('devicechange', () => {
      clearTimeout(timer)
      timer = setTimeout(async () => {
        const before = known
        known = await list()
        if (!this.channelId || !micReturned(before, known, settings.inputDevice)) return
        // Ainda não deu pra abrir: segue com o de agora, sem incomodar.
        await this.openMic(this.session).catch((err) => console.warn('[call] o microfone voltou, mas não abriu', err))
      }, 1000)
    })
  }

  /** Redução de ruído ou limiar mudou: aplica na hora, sem reabrir o microfone. */
  updateMicProcessing() {
    this.mic?.update()
  }

  /** Reabre o microfone com o dispositivo/processamento atual das configurações. */
  async reloadMic() {
    if (!this.channelId) return
    try {
      await this.openMic(this.session)
    } catch (err) {
      this.deps.toast(m.lib.call.micFailed((err as Error).message))
    }
  }

  /** Entrou só pra ouvir: desmutar tenta abrir o microfone de verdade antes. */
  private async unmuteListenOnly() {
    const session = this.session
    try {
      await this.openMic(session)
    } catch {
      // Continua sem microfone; o ensurdecer (que esse botão também tira) sai mesmo assim.
      if (session === this.session && this.deafened) {
        this.deafened = false
        playSound('undeafen')
        this.applyMuteState()
      }
      return this.deps.toast(m.lib.call.noMic)
    }
    if (session === this.session && !this.mic?.silent) this.toggleMute()
  }

  applyOutput() {
    for (const peer of this.peers.values()) peer.setOutput(settings.outputDevice)
    this.applyMusicOutput()
  }

  applyVolumes() {
    for (const peer of this.peers.values()) peer.setVolume(this.volumeOf(peer.connId, peer.userId))
    this.applyMusicOutput()
  }

  private volumeOf(connId: string, userId: string): number {
    return this.silenced.has(connId) ? 0 : (settings.userVolumes[userId] ?? 1)
  }

  // ---------- Mutar / ensurdecer ----------

  toggleMute() {
    if (this.mic?.silent && this.muted) return void this.unmuteListenOnly()
    if (this.deafened) {
      // Igual no Discord: desmutar também tira o ensurdecer.
      this.deafened = false
      this.muted = false
      playSound('undeafen')
    } else {
      this.muted = !this.muted
      playSound(this.muted ? 'mute' : 'unmute')
    }
    this.applyMuteState()
  }

  toggleDeafen() {
    if (this.deafened) {
      this.deafened = false
      this.muted = this.mutedBeforeDeafen
      playSound('undeafen')
    } else {
      this.mutedBeforeDeafen = this.muted
      this.deafened = true
      this.muted = true
      playSound('deafen')
    }
    this.applyMuteState()
  }

  /** O microfone manda som agora: desmutado e, no apertar pra falar, com a tecla apertada. */
  private get micOpen(): boolean {
    return !this.muted && !this.serverMuted && (!this.pushToTalk || this.talking)
  }

  /** Liga ou desliga o apertar pra falar (a tecla foi escolhida, tirada, ou o sistema recusou). */
  setPushToTalk(on: boolean) {
    if (on === this.pushToTalk) return
    this.pushToTalk = on
    clearTimeout(this.talkRelease)
    this.talking = false
    if (this.micTrack) this.micTrack.enabled = this.micOpen
  }

  /**
   * A tecla do apertar pra falar desceu ou subiu. Nada vai pro servidor (os outros só deixam de
   * ouvir): avisar a cada apertada gastaria uma mensagem por palavra.
   */
  pressTalk(down: boolean) {
    if (!this.pushToTalk) return
    clearTimeout(this.talkRelease)
    if (down) {
      if (this.talking) return
      this.talking = true
      if (this.micTrack) this.micTrack.enabled = this.micOpen
      return
    }
    if (!this.talking) return
    this.talkRelease = setTimeout(() => {
      this.talking = false
      if (this.micTrack) this.micTrack.enabled = this.micOpen
    }, TALK_RELEASE)
  }

  private applyMuteState(notify = true) {
    if (this.micTrack) this.micTrack.enabled = this.micOpen
    for (const peer of this.peers.values()) peer.setDeafened(this.deafened || this.serverDeafened)
    this.applyMusicOutput()
    if (notify) this.sendState()
  }

  private sendState() {
    this.transport?.update({
      muted: this.muted,
      deafened: this.deafened,
      sharing: this.sharing,
      camera: !!this.camera,
      music: this.bot.serverStatus,
    })
  }

  // ---------- Membros e sinalização ----------

  /** Chamado a cada voice.state: abre conexão com quem entrou, fecha com quem saiu. */
  sync(members: VoiceMember[] = this.members()) {
    const me = this.connId()
    if (!this.channelId || !me) return
    const mine = members.find((m) => m.connId === me && m.channelId === this.channelId)
    if (mine) {
      this.seenSelf = true
      this.selfUserId = mine.userId
    } else if (this.dmId && this.seenSelf && members.some((m) => m.userId === this.selfUserId && m.channelId === this.channelId)) {
      // Chamada privada fica com uma conexão por pessoa: entrei pelo outro aparelho e esta saiu.
      this.leave(false)
      this.deps.toast(m.lib.call.otherDevice, 'info')
      return
    }
    if (mine && (!!mine.serverMuted !== this.serverMuted || !!mine.serverDeafened !== this.serverDeafened)) {
      this.serverMuted = !!mine.serverMuted
      this.serverDeafened = !!mine.serverDeafened
      playSound(this.serverMuted || this.serverDeafened ? 'mute' : 'unmute')
      this.applyMuteState(false)
      // Mutado pela moderação: o Spotify que eu pus sai junto (pros outros ele já fica mudo).
      if (this.serverMuted && this.bot.status !== 'off') {
        this.bot.stop()
        this.deps.musicStopped('muted')
      }
    }
    const others = members.filter((m) => m.channelId === this.channelId && m.connId !== me)
    // Mutado por moderador: quem recebe não toca o áudio dele.
    const silenced = new Set(others.filter((m) => m.serverMuted).map((m) => m.connId))
    const changed = silenced.size !== this.silenced.size || [...silenced].some((id) => !this.silenced.has(id))
    this.silenced = silenced
    // Sons: alguém entrou, saiu ou começou a transmitir (o primeiro estado só registra).
    if (this.known) {
      const before = this.known
      const arrived = others.filter((m) => !before.has(m.connId))
      if (arrived.length) playSound(arrived.map((m) => joinSound(this.deps.badge(m.userId))).find(Boolean) ?? 'join')
      else if ([...before.keys()].some((id) => !others.some((m) => m.connId === id))) playSound('leave')
      if (others.some((m) => m.sharing && before.get(m.connId) === false)) playSound('live')
    }
    this.known = new Map(others.map((m) => [m.connId, m.sharing]))

    for (const member of others) {
      if (!this.peers.has(member.connId)) this.createPeer(member)
      else if (this.leaving.has(member.connId)) this.returned(member.connId)
    }
    for (const connId of [...this.peers.keys()]) {
      if (!others.some((m) => m.connId === connId)) this.goneFromCall(connId)
    }
    if (changed) this.applyVolumes()
    // Câmera desligada do outro lado: o bloco volta pro avatar.
    for (const member of others) if (!member.camera) this.dropCamera(member.connId)

    // Quem eu assistia parou de compartilhar (ele mesmo já parou de mandar). Se só sumiu, espera ele voltar.
    const watched = this.watching
    if (watched && watched !== me && others.some((m) => m.connId === watched && !m.sharing)) {
      this.watching = null
      this.peers.get(watched)?.forgetScreen()
      // A cópia que vinha do SFU acabou junto: sem fechar, a próxima transmissão da mesma pessoa
      // era ignorada (ficava em "Conectando…") e a conexão com o Cloudflare seguia aberta.
      if (this.sfuWatch?.connId === watched) this.stopSfuWatch()
      this.dropScreen(watched)
      playSound('stream-end')
    }
  }

  /**
   * Sumiu da call: espera um pouco antes de fechar a conexão P2P (o servidor
   * reiniciando derruba todo mundo por um instante, e voz e tela seguem direto).
   */
  private goneFromCall(connId: string) {
    if (this.leaving.has(connId)) return
    this.away[connId] = true
    this.leaving.set(
      connId,
      setTimeout(() => {
        this.leaving.delete(connId)
        this.removePeer(connId)
        if (this.watching === connId) this.watching = null
      }, PEER_GRACE),
    )
  }

  /** Voltou a tempo: a conexão P2P continua; se eu assistia a tela dele, peço de novo (por garantia). */
  private returned(connId: string) {
    clearTimeout(this.leaving.get(connId))
    this.leaving.delete(connId)
    delete this.away[connId]
    if (this.watching === connId) this.peers.get(connId)?.requestScreen(true)
  }

  signal(from: string, data: SignalData) {
    let peer = this.peers.get(from)
    const route = signalRoute(peer, data, this.replaced.get(from))
    if (route === 'drop') return
    // O outro lado trocou de conexão: a que ele deixou não vale mais (mensagem atrasada dela é descartada).
    if (peer?.remoteId && (route === 'follow' || route === 'recreate')) {
      this.replaced.set(from, [peer.remoteId, ...(this.replaced.get(from) ?? [])].slice(0, 8))
    }
    if (route === 'follow') peer!.follow(data.pc!)
    if (route === 'recreate') {
      this.removePeer(from)
      peer = undefined
    }
    if (!peer) {
      const member = this.members().find((m) => m.connId === from && m.channelId === this.channelId)
      if (!member) return
      peer = this.createPeer(member)
    }
    peer?.handle(data)
  }

  private createPeer(member: VoiceMember): Peer | undefined {
    const me = this.connId()
    if (!me || !this.ice || !this.micTrack) return
    const ice = { servers: this.peerServers(), relay: this.relay, family: this.pins.get(member.connId) ?? null }
    let peer: Peer
    try {
      peer = this.newPeer(member, me, ice)
    } catch (err) {
      console.error('[rtc] não deu pra criar a conexão', member.connId, err)
      return
    }
    // Registra antes de configurar: um erro daqui pra baixo não pode virar uma conexão nova a cada
    // mensagem de sinalização (foi o caso do som que não saía no celular, na 1.14.0).
    this.peers.set(member.connId, peer)
    try {
      peer.setVolume(this.volumeOf(member.connId, member.userId))
      peer.setMusicVolume(settings.musicVolume)
      peer.setDeafened(this.deafened || this.serverDeafened)
      peer.setOutput(settings.outputDevice)
      if (this.camera) void peer.sendCamera(this.camera)
      // Eu assistia a tela dele (a conexão foi refeita): pede de novo, sem precisar clicar.
      if (this.watching === member.connId) peer.requestScreen(true)
    } catch (err) {
      console.error('[rtc] configurar a conexão falhou', member.connId, err)
    }
    return peer
  }

  private newPeer(member: VoiceMember, me: string, ice: ConstructorParameters<typeof Peer>[3]): Peer {
    const peer: Peer = new Peer(member.connId, member.userId, me > member.connId, ice, this.micStream, settings.codec === 'auto' ? 'VP9' : settings.codec, {
      signal: (data) => this.sendSignal(member.connId, data),
      screen: (stream) => {
        // Puxando a tela dele pelo SFU: a cópia direta (que para logo) não substitui.
        if (this.sfuWatch?.connId === member.connId) return
        this.screens = { ...this.screens, [member.connId]: stream! }
      },
      camera: (stream) => {
        this.cameras = { ...this.cameras, [member.connId]: stream }
      },
      ink: (data) => this.onInk(member.connId, member.userId, data),
      inkOpen: () => {
        if (this.localScreen) peer.sendInk(this.ink.policy())
      },
      screenChanged: () => this.syncDirect(),
      watchRequest: (watching, again) => {
        if (peer.closed) return
        // Larga e pede de novo só pra zerar o atraso (`Peer.checkScreen`): segue assistindo, sem som de saída nem de chegada.
        if (again && this.localScreen && this.watchers[member.connId]) {
          if (this.direct.has(peer)) return
          if (!watching) return void peer.sendScreen(null, null)
          if (!this.sfuShare) return void peer.sendScreen(this.localScreen, this.videoOptions())
        }
        if (watching && this.localScreen) peer.sendInk(this.ink.policy())
        const before = !!this.watchers[member.connId]
        this.watchers[member.connId] = watching
        // Alguém começou ou parou de assistir a minha tela (pedido repetido depois de reconectar não toca).
        if (this.localScreen && watching !== before) playSound(watching ? 'viewer-join' : 'viewer-leave')
        if (!watching || !this.localScreen) {
          this.forgetSfuViewer(member.connId)
          this.sfuIdle()
          this.syncDirect()
          peer.screenChannel.reset()
          void peer.sendScreen(null, null)
          return
        }
        // Já no SFU: quem chega puxa de lá (sem a cópia direta, que pesaria na CPU).
        if (this.relayAsked) this.syncDirect()
        if (this.sfuShare) return this.offerSfu(peer)
        if (!this.relayAsked) return this.syncDirect(peer)
        void peer.sendScreen(this.localScreen, this.videoOptions())
        void this.maybeSfu()
      },
      screenSfu: (info) => void this.onScreenSfu(member.connId, peer, info),
      screenSfuReply: (ok) => this.onSfuReply(member.connId, peer, ok),
      music: (data) => void this.onMusic(member.connId, peer, data),
      failed: () => {
        // Sala direta não tem o TURN de reserva: sem caminho direto, ninguém se ouve. Avisa uma vez.
        if (this.relay || this.directFailed.has(member.connId)) return
        this.directFailed.add(member.connId)
        this.deps.toast(m.lib.call.directFailed(this.deps.name(member.userId)), 'info')
      },
      musicReady: () => {
        if (peer.closed || !this.bot.on) return
        void peer.sendMusic(this.bot.stream)
        peer.sendMusicData({ t: 'state', share: forPeers(this.bot.share) })
      },
    })
    return peer
  }

  private removePeer(connId: string) {
    delete this.inkPolicy[connId]
    delete this.inkCleared[connId]
    clearTimeout(this.leaving.get(connId))
    this.leaving.delete(connId)
    delete this.away[connId]
    this.peers.get(connId)?.close()
    this.peers.delete(connId)
    delete this.watchers[connId]
    this.syncDirect()
    this.forgetSfuViewer(connId)
    this.sfuIdle()
    if (this.sfuWatch?.connId === connId) this.stopSfuWatch()
    this.dropScreen(connId)
    this.dropCamera(connId)
    this.dropMusic(connId)
    if (connId in this.links) delete this.links[connId]
    if (connId in this.speaking) delete this.speaking[connId]
  }

  // ---------- Compartilhar a tela ----------

  /** connId -> está assistindo a minha tela */
  watchers = $state<Record<string, boolean>>({})
  /** Quem sumiu da call e ainda pode voltar (não conta como assistindo). */
  private away = $state<Record<string, true>>({})

  get viewerCount(): number {
    return this.viewerIds.length
  }

  /** Quem está assistindo a minha tela agora (ids das pessoas, sem repetir). */
  get viewerIds(): string[] {
    const ids = Object.entries(this.watchers)
      .filter(([connId, on]) => on && !this.away[connId])
      .map(([connId]) => this.peers.get(connId)?.userId)
      .filter((id): id is string => !!id)
    return [...new Set(ids)]
  }

  encoders = $state.raw<{ kind: EncoderKind; codec: string }[]>([])
  private warned = new Set<string>()

  private async checkEncoders() {
    const stream = this.localScreen
    if (!stream) return
    const sfu = this.sfuShare
    const published = await sfu?.screenEncoder().catch(() => null)
    if (stream !== this.localScreen || sfu !== this.sfuShare) return
    const found = new Map<string, { kind: EncoderKind; codec: string }>()
    if (published) found.set(published.kind + published.codec, published)
    for (const peer of this.peers.values()) {
      if (!this.watchers[peer.connId] || this.sfuViewers[peer.connId]) continue
      const encoder = peer.screenChannel.encoder ?? peer.screenEncoder
      if (encoder) found.set(encoder.kind + encoder.codec, encoder)
    }
    const next = [...found.values()]
    if (JSON.stringify(next) !== JSON.stringify(this.encoders)) this.encoders = next
    for (const { kind, codec } of next) {
      if (kind !== 'cpu' || this.warned.has(codec)) continue
      this.warned.add(codec)
      this.deps.toast(codec === 'AV1' ? m.app.sharePanel.cpuAv1 : m.app.sharePanel.cpu(codec), 'info')
    }
  }

  private direct = new DirectScreen(() => this.syncDirect())

  private syncDirect(arriving?: Peer) {
    if (!this.localScreen || !this.transport) return
    if (this.relayAsked || this.sfuShare) {
      nativeCapture(this.localScreen.getVideoTracks()[0])?.set([], this.videoOptions(), this.anyWatcher())
      return
    }
    const viewers = this.peerList.filter(p => this.watchers[p.connId] && !p.closed)
    this.direct.sync(this.localScreen, this.videoOptions(), viewers, arriving)
  }

  private videoOptions(): VideoSendOptions {
    const preset = PRESETS[settings.screenPreset]
    const codec = settings.codec === 'auto' ? 'VP9' : settings.codec
    return {
      fps: Number(settings.screenFps),
      ...preset,
      bitrate: videoRate(codec, preset.height, preset.bitrate),
      codec,
      automatic: settings.codec === 'auto',
      mode: settings.screenMode,
    }
  }

  async startShare(sourceId: string | null) {
    const platform = this.deps.platform()
    // Um seletor por vez (clique duplo abriria dois).
    if (!this.channelId || !platform || this.shareStarting) return
    if (this.sharing) this.stopShare(false)
    this.sfuGaveUp = false
    const session = this.session
    this.shareStarting = true
    let capture
    try {
      capture = await captureScreen({
        platform,
        sourceId,
        native: this.relayAsked ? undefined : this.videoOptions(),
        preset: settings.screenPreset,
        fps: Number(settings.screenFps),
        mode: settings.screenMode,
        audio: settings.screenAudio,
      })
    } catch (err) {
      if ((err as Error).name !== 'NotAllowedError') this.deps.toast(m.lib.call.shareFailed((err as Error).message))
      return
    } finally {
      this.shareStarting = false
    }
    // A call acabou com o seletor aberto (o outro desligou, por exemplo): a captura não fica ligada.
    if (session !== this.session || !this.channelId || capture.stream.getVideoTracks()[0]?.readyState !== 'live') return void stopCapture(capture.stream)
    if (capture.warning) this.deps.toast(capture.warning, 'info')

    const { stream } = capture
    // Parar pelo portal/sistema ou fechar a janela compartilhada encerra aqui também.
    stream.getVideoTracks()[0].addEventListener('ended', () => {
      if (this.localScreen === stream) this.stopShare()
    })
    this.localScreen = stream
    this.sharing = true
    this.sendState()
    void this.ink.begin(stream.getVideoTracks()[0], settings.inkViewersOnly ?? platform.portalPicker)
    this.syncDirect()
    const options = this.videoOptions()
    await Promise.all(
      this.peerList.filter((p) => this.watchers[p.connId] && !this.direct.has(p)).map((p) => p.sendScreen(stream, options)),
    )
  }

  /** Qualidade, prioridade ou codec mudaram no meio da transmissão: aplica sem reiniciar. */
  async updateShare() {
    const stream = this.localScreen
    if (!stream) return
    const [video] = stream.getVideoTracks()
    const { width, height } = PRESETS[settings.screenPreset]
    video.contentHint = settings.screenMode === 'motion' ? 'motion' : 'detail'
    try {
      if (!nativeCapture(video)) await video.applyConstraints({ width: { max: width }, height: { max: height }, frameRate: { ideal: Number(settings.screenFps), max: Number(settings.screenFps) } })
    } catch {
      // a fonte não aceita: fica no tamanho atual
    }
    if (this.localScreen !== stream) return
    this.syncDirect()
    const options = this.videoOptions()
    await Promise.all(this.peerList.filter((p) => this.watchers[p.connId] && !this.direct.has(p)).map((p) => p.updateVideo(options)))
    // No SFU vale a qualidade e a prioridade; o codec fica o do começo da transmissão.
    await this.sfuShare?.updateVideo(options)
  }

  stopShare(notify = true) {
    if (!this.localScreen) return
    const stream = this.localScreen
    this.localScreen = null
    this.sharing = false
    this.encoders = []
    this.warned.clear()
    this.ink.end()
    this.direct.close()
    for (const peer of this.peers.values()) peer.screenChannel.reset()
    stopCapture(stream)
    this.stopSfuShare()
    // Quem assistia precisa clicar de novo numa próxima transmissão.
    this.watchers = {}
    for (const peer of this.peers.values()) peer.sendScreen(null, null)
    if (this.watching === this.connId()) this.watching = null
    if (notify) this.sendState()
  }

  // ---------- Rabiscos na tela ----------

  /** Avisa quem assiste (se dá pra rabiscar na minha tela agora, que apaguei tudo). */
  private broadcastInk(msg: InkMessage) {
    for (const peer of this.peers.values()) peer.sendInk(msg)
  }

  private playerInk = new Set<(source: string, event: ViewerInk) => void>()

  onPlayerInk(source: string, show: (event: ViewerInk) => void) {
    const receive = (from: string, event: ViewerInk) => { if (from === source) show(event) }
    this.playerInk.add(receive)
    return () => { this.playerInk.delete(receive) }
  }

  private onInk(connId: string, userId: string, raw: unknown) {
    // Um eco só pode vir de quem estou assistindo. Nunca volta para o canal como novo desenho.
    const echo = raw as { t?: string; author?: unknown; draw?: unknown } | null
    if (echo?.t === 'ink.echo') {
      if (this.watching !== connId || !this.inkPolicy[connId]?.allowed || !this.inkPolicy[connId]?.viewersOnly) return
      const author = echo.author
      const draw = cleanInk(echo.draw)
      if (typeof author !== 'string' || !author.length || author.length > 64 || !draw || (draw.t !== 'ink.stroke' && draw.t !== 'ink.ping')) return
      const event = { author, name: this.deps.name(author), color: userColor(author), draw }
      for (const receive of this.playerInk) receive(connId, event)
      return
    }
    const msg = cleanInk(raw)
    if (!msg) return
    if (msg.t === 'ink.policy') {
      const { t: _, ...policy } = msg
      this.inkPolicy[connId] = policy
      // Desligou ou parou: a camada de lá fechou, então o meu eco some também.
      if (!msg.allowed) this.inkCleared[connId] = (this.inkCleared[connId] ?? 0) + 1
      return
    }
    if (msg.t === 'ink.clear') {
      this.inkCleared[connId] = (this.inkCleared[connId] ?? 0) + 1
      return
    }
    if (!this.watchers[connId] || !this.localScreen) return
    if (this.ink.receive(connId, this.deps.name(userId), userColor(userId), msg) === 'relay') {
      for (const peer of this.peers.values()) {
        // O autor já vê o traço localmente. O resto da sala não recebe os rabiscos.
        if (peer.connId !== connId && this.watchers[peer.connId]) peer.sendInk({ t: 'ink.echo', author: userId, draw: msg })
      }
    }
  }

  /** Rabisco meu na tela de quem eu assisto. */
  sendInk(target: string, msg: InkMessage) {
    this.peers.get(target)?.sendInk(msg)
  }

  // ---------- Câmera ----------

  /** Câmera desconectada (USB) no meio da call: desliga sozinho. */
  private watchCameraEnd(stream: MediaStream) {
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (this.camera === stream) this.stopCamera()
    })
  }

  async toggleCamera() {
    if (this.camera) return this.stopCamera()
    // A câmera leva ~1 s pra abrir: o segundo clique não abre outra (que ficaria acesa sem dono).
    if (!this.channelId || this.cameraOpening) return
    const session = this.session
    this.cameraOpening = true
    let stream: MediaStream
    try {
      stream = await getCameraStream(MOBILE ? this.cameraFacing : undefined)
    } catch (err) {
      const name = (err as Error).name
      const t = m.lib.call
      return this.deps.toast(name === 'NotFoundError' ? t.noCamera : name === 'NotAllowedError' ? t.cameraDenied : t.cameraFailed((err as Error).message))
    } finally {
      this.cameraOpening = false
    }
    // Saiu da call enquanto a câmera abria: ela não fica acesa.
    if (session !== this.session || !this.channelId || this.camera) return stopTracks(stream)
    this.watchCameraEnd(stream)
    this.camera = stream
    this.sendState()
    playSound('unmute')
    await Promise.all(this.peerList.map((p) => p.sendCamera(stream)))
  }

  stopCamera(notify = true) {
    const stream = this.camera
    if (!stream) return
    this.camera = null
    for (const track of stream.getTracks()) track.stop()
    for (const peer of this.peers.values()) peer.sendCamera(null)
    if (notify) {
      this.sendState()
      playSound('mute')
    }
  }

  /** Trocou a câmera nas configurações: troca a imagem sem desligar. */
  async reloadCamera() {
    if (!this.camera || this.cameraOpening) return
    const session = this.session
    this.cameraOpening = true
    let stream: MediaStream
    try {
      stream = await getCameraStream(MOBILE ? this.cameraFacing : undefined)
    } catch (err) {
      return this.deps.toast(m.lib.call.cameraSwitchFailed((err as Error).message))
    } finally {
      this.cameraOpening = false
    }
    const old = this.camera
    // Desligou a câmera (ou saiu da call) enquanto a outra abria.
    if (session !== this.session || !old) return stopTracks(stream)
    this.watchCameraEnd(stream)
    this.camera = stream
    await Promise.all(this.peerList.map((p) => p.sendCamera(stream)))
    stopTracks(old)
  }

  /** Celular: troca entre a câmera da frente e a de trás. */
  async flipCamera() {
    const old = this.camera
    if (!old || this.cameraOpening) return
    const session = this.session
    this.cameraOpening = true
    this.cameraFacing = this.cameraFacing === 'user' ? 'environment' : 'user'
    // Muito celular não abre as duas câmeras juntas: solta a atual antes de abrir a outra.
    stopTracks(old)
    try {
      const stream = await getCameraStream(this.cameraFacing)
      if (session !== this.session || this.camera !== old) return stopTracks(stream)
      this.watchCameraEnd(stream)
      this.camera = stream
      await Promise.all(this.peerList.map((p) => p.sendCamera(stream)))
    } catch (err) {
      this.deps.toast(m.lib.call.cameraSwitchFailed((err as Error).message))
      this.stopCamera()
    } finally {
      this.cameraOpening = false
    }
  }

  private dropCamera(connId: string) {
    if (!(connId in this.cameras)) return
    const { [connId]: _, ...rest } = this.cameras
    this.cameras = rest
  }

  // ---------- Assistir ----------

  watch(connId: string) {
    if (this.watching === connId) return
    this.unwatch()
    this.watching = connId
    if (connId !== this.connId()) this.peers.get(connId)?.requestScreen(true)
  }

  unwatch() {
    const current = this.watching
    if (!current) return
    this.watching = null
    if (current !== this.connId()) {
      if (this.sfuWatch?.connId === current) this.stopSfuWatch()
      this.peers.get(current)?.requestScreen(false)
      this.dropScreen(current)
    }
  }

  private dropScreen(connId: string) {
    if (!(connId in this.screens)) return
    const { [connId]: _, ...rest } = this.screens
    this.screens = rest
  }

  /** Stream que está sendo assistido agora (remoto ou a prévia da minha tela). */
  get watchedStream(): MediaStream | null {
    if (!this.watching) return null
    if (this.watching === this.connId()) return this.localScreen
    return this.screens[this.watching] ?? null
  }

  /** Estatísticas do vídeo assistido (recepção) ou de quem assiste a minha tela (envio). */
  async videoStats(): Promise<{ inbound: VideoStats | null; outbound: { userId: string; stats: VideoStats }[] }> {
    const me = this.connId()
    let inbound: VideoStats | null = null
    if (this.watching && this.watching !== me) {
      inbound = this.viaSfu
        ? ((await this.sfuWatch?.viewer.videoStats()) ?? null)
        : ((await this.peers.get(this.watching)?.videoStats('inbound')) ?? null)
    }
    const outbound: { userId: string; label?: string; stats: VideoStats }[] = []
    if (this.sharing) {
      const sfu = await this.sfuShare?.videoStats()
      const onSfu = Object.keys(this.sfuViewers).length
      if (sfu) outbound.push({ userId: '', label: m.lib.call.sfuViewers(onSfu), stats: sfu })
      for (const peer of this.peers.values()) {
        if (!this.watchers[peer.connId] || this.sfuViewers[peer.connId]) continue
        const stats = await peer.videoStats('outbound')
        if (stats) outbound.push({ userId: peer.userId, stats })
      }
    }
    return { inbound, outbound }
  }

  /** A tela que eu assisto chega pelo SFU do Cloudflare (não direto). */
  get viaSfu(): boolean {
    return !!this.sfuWatch && this.sfuWatch.connId === this.watching
  }

  // ---------- Sala pelo Cloudflare ----------

  /** Tem TURN do Cloudflare nas credenciais (sem chave, ou com a cota do mês no fim, não tem). */
  private hasTurn(): boolean {
    return !!this.ice?.servers.some((s) => [s.urls].flat().some((url) => String(url).startsWith('turn')))
  }

  /** Essa sala vai pelo Cloudflare? Marcada mas sem TURN agora: vai direto, avisando. */
  private relayFor(transport: CallTransport, warn: boolean): boolean {
    if (!this.deps.relayWanted(transport)) return false
    if (this.hasTurn()) return true
    if (warn) this.deps.toast(m.lib.call.relayUnavailable, 'info')
    return false
  }

  /**
   * Servidores ICE das conexões com as pessoas. Sala pelo Cloudflare: com o TURN (e só ele vale).
   * Sala direta e chamada privada: só o STUN, sem o TURN de reserva (tudo P2P, a pedido do usuário).
   */
  private peerServers(): RTCIceServer[] {
    const servers = this.ice?.servers ?? []
    return this.relay ? servers : stunOnly(servers)
  }

  /**
   * O dono mudou a sala no meio da call. A tela com 2+ assistindo entra (ou sai) do SFU, e as
   * conexões passam (ou deixam de passar) pelo TURN.
   */
  updateRelay() {
    const transport = this.transport
    if (!transport || !this.ice) return
    const wanted = this.deps.relayWanted(transport)
    if (wanted === this.relayAsked) return
    this.relayAsked = wanted
    if (wanted) {
      for (const peer of this.peers.values()) {
        if (this.localScreen && this.direct.has(peer)) void peer.sendScreen(this.localScreen, this.videoOptions())
      }
      this.direct.close()
      this.syncDirect()
      void this.maybeSfu()
    } else {
      this.leaveSfu('a sala voltou a ser direta', false)
      this.syncDirect()
      if (this.sfuWatch) {
        const { connId } = this.sfuWatch
        this.stopSfuWatch()
        this.peers.get(connId)?.replySfu(false)
      }
    }
    void this.switchRelay(transport)
  }

  /** Virou sala pelo Cloudflare: pede o TURN dela antes (a sala direta só tinha o STUN). */
  private async switchRelay(transport: CallTransport) {
    if (this.relayAsked && !this.hasTurn()) await this.loadIce(transport)
    if (this.transport === transport) this.applyRelay(transport, true)
  }

  /** Passa as conexões pelo TURN (ou tira delas), conforme a sala e o TURN de agora. */
  private applyRelay(transport: CallTransport, announce: boolean) {
    const relay = this.relayFor(transport, true)
    if (relay === this.relay) return
    this.relay = relay
    this.routes.clear()
    this.pins.clear()
    for (const peer of [...this.peers.values()]) {
      // O ICE não larga um caminho que ainda funciona (nem refazendo o ICE com outra política),
      // então quem conduz a negociação refaz a conexão do zero, e o outro lado vê o id novo e
      // refaz junto. O outro só troca a configuração (vale se a conexão dele for a que fica).
      if (!peer.polite) this.rebuildPeer(peer.connId)
      else peer.setRelay(relay, this.peerServers())
    }
    if (announce) this.deps.toast(relay ? m.lib.call.relayOn : m.lib.call.relayOff, 'info')
  }

  /**
   * A cota de mídia do mês acabou: larga o TURN (o servidor para de dar, e o que sobrou aqui não
   * pode seguir gastando) e a sala pelo Cloudflare vai direta, com o aviso de sempre.
   */
  private dropTurn() {
    if (!this.hasTurn() || !this.ice) return
    this.ice = { servers: stunOnly(this.ice.servers), at: 0, scope: this.ice.scope }
    if (this.transport) this.applyRelay(this.transport, false)
  }

  /**
   * Refaz a conexão com essa pessoa do zero, com a política e a rota de agora. O outro lado
   * vê o id novo na sinalização e refaz a dele (como depois de uma queda); quem assistia uma
   * tela pede de novo sozinho. O som some por ~1 s.
   */
  private rebuildPeer(connId: string) {
    const member = this.members().find((m) => m.connId === connId && m.channelId === this.channelId)
    if (!member || !this.peers.has(connId)) return
    this.removePeer(connId)
    this.createPeer(member)
  }

  // ---------- Rota da conexão direta ----------

  /**
   * Quando os dois PCs têm IPv4 e IPv6 e um deles dá um ping bem menor, prende a conexão nele
   * (lib/route.ts). Só um lado escolhe (o que não cede na negociação), pros dois não refazerem
   * a conexão ao mesmo tempo. Sala pelo Cloudflare fica de fora: lá tudo passa pelo TURN.
   */
  private pickRoute(peer: Peer, stats: LinkStats) {
    if (peer.polite || peer.closed || this.relay) return
    if (!settings.smartRoute) {
      this.routes.delete(peer.connId)
      // Desligou com a rota presa: solta.
      if (this.pins.has(peer.connId)) this.pinRoute(peer.connId, null)
      return
    }
    let picker = this.routes.get(peer.connId)
    if (!picker) this.routes.set(peer.connId, (picker = new RoutePicker()))
    const pick = picker.update({ now: Date.now(), family: stats.family ?? null, paths: stats.paths ?? {} })
    if (pick === undefined) return
    console.info('[rota]', peer.connId, pick ? `presa no ${pick}` : 'as duas famílias valem de novo', stats.paths)
    this.pinRoute(peer.connId, pick)
  }

  /** Prende (ou solta, com null) a conexão com essa pessoa numa família de IP: refaz a conexão. */
  pinRoute(connId: string, family: IpFamily | null) {
    if (this.relay || (this.pins.get(connId) ?? null) === family) return
    if (family) this.pins.set(connId, family)
    else this.pins.delete(connId)
    this.rebuildPeer(connId)
  }

  // ---------- Tela pelo SFU ----------

  private sfuMinViewers(): number {
    return Math.max(1, settings.sfuMinViewers ?? 2)
  }

  /** Conexões assistindo a minha tela agora. */
  private watcherIds(): string[] {
    return Object.entries(this.watchers)
      .filter(([connId, on]) => on && !this.away[connId])
      .map(([connId]) => connId)
  }

  /** O servidor oferece o SFU? (pergunta de novo de tempos em tempos: a cota pode acabar) */
  private async sfuAvailable(api: Api): Promise<boolean> {
    if (!this.media || Date.now() - this.media.at > MEDIA_TTL) {
      const status = await api.mediaStatus().catch(() => null)
      this.media = { sfu: !!status?.sfu, at: Date.now() }
      // A cota acabou (o TURN sumiu do servidor): o que estava guardado aqui também sai.
      if (status && !status.turn) this.dropTurn()
    }
    return this.media.sfu
  }

  /**
   * Sala pelo Cloudflare com 2 ou mais assistindo: publica a tela no SFU e avisa quem assiste.
   * Sala direta (e chamada privada) nunca usa o SFU: a tela vai direto pra cada um.
   */
  private async maybeSfu() {
    const stream = this.localScreen
    const api = this.deps.api()
    if (!this.relayAsked || !stream || !api || !this.ice || this.sfuShare || this.sfuStarting || this.sfuGaveUp) return
    if (this.watcherIds().length < this.sfuMinViewers()) return
    this.sfuStarting = true
    try {
      if (!(await this.sfuAvailable(api)) || this.localScreen !== stream) return
      const room = this.sfuRoom()
      if (!room) return
      const publisher = await SfuPublisher.start(api, room, stream, this.videoOptions(), this.ice.servers)
      if (this.localScreen !== stream || !this.anyWatcher() || !this.relayAsked) return publisher.close()
      this.sfuShare = publisher
      // Quem já assiste continua com a cópia direta até confirmar que puxou do SFU.
      for (const connId of this.watcherIds()) this.peers.get(connId)?.sendSfuScreen(publisher.info)
    } catch (err) {
      console.warn('[sfu] não deu pra publicar a tela; segue direta', err)
      this.sfuGaveUp = true
    } finally {
      this.sfuStarting = false
    }
  }

  /** Quem chegou depois puxa do SFU; sem resposta (app antigo), vai a cópia direta. */
  private offerSfu(peer: Peer) {
    if (!this.sfuShare) return
    peer.sendSfuScreen(this.sfuShare.info)
    clearTimeout(this.sfuWaiting.get(peer.connId))
    this.sfuWaiting.set(
      peer.connId,
      setTimeout(() => {
        this.sfuWaiting.delete(peer.connId)
        if (this.watchers[peer.connId] && !this.sfuViewers[peer.connId] && this.localScreen) void peer.sendScreen(this.localScreen, this.videoOptions())
      }, SFU_REPLY_WAIT),
    )
  }

  private onSfuReply(connId: string, peer: Peer, ok: boolean) {
    clearTimeout(this.sfuWaiting.get(connId))
    this.sfuWaiting.delete(connId)
    if (!this.localScreen || !this.watchers[connId]) return
    if (ok && this.sfuShare) {
      this.sfuViewers[connId] = true
      void peer.sendScreen(null, null)
    } else {
      delete this.sfuViewers[connId]
      void peer.sendScreen(this.localScreen, this.videoOptions())
    }
  }

  /** Alguém assiste a minha tela (quem caiu por um instante conta: a tela segue pelo SFU). */
  private anyWatcher(): boolean {
    return Object.values(this.watchers).some(Boolean)
  }

  /** Ninguém mais assiste: fecha a publicação no SFU, que codificaria a tela pra ninguém. Com 2 de novo, abre outra. */
  private sfuIdle() {
    if (this.sfuShare && !this.anyWatcher()) this.stopSfuShare()
  }

  private forgetSfuViewer(connId: string) {
    clearTimeout(this.sfuWaiting.get(connId))
    this.sfuWaiting.delete(connId)
    delete this.sfuViewers[connId]
  }

  /**
   * O SFU caiu, a cota acabou ou a sala voltou a ser direta: todo mundo volta pra cópia direta.
   * `giveUp`: não tenta o SFU de novo nesta transmissão.
   */
  private leaveSfu(reason: string, giveUp = true) {
    if (!this.sfuShare) return
    console.warn('[sfu] voltando pra conexão direta:', reason)
    const stream = this.localScreen
    for (const connId of this.watcherIds()) {
      const peer = this.peers.get(connId)
      peer?.sendSfuScreen(null)
      if (stream && this.sfuViewers[connId]) void peer?.sendScreen(stream, this.videoOptions())
    }
    if (giveUp) this.sfuGaveUp = true
    this.stopSfuShare()
  }

  private stopSfuShare() {
    for (const timer of this.sfuWaiting.values()) clearTimeout(timer)
    this.sfuWaiting.clear()
    this.sfuViewers = {}
    this.sfuShare?.close()
    this.sfuShare = null
  }

  /** Quem eu assisto passou a tela pro SFU (ou voltou pra direta, com null). */
  private async onScreenSfu(connId: string, peer: Peer, info: SfuScreen | null) {
    if (!info) {
      if (this.sfuWatch?.connId === connId) this.stopSfuWatch()
      return
    }
    const api = this.deps.api()
    // Sala direta: a tela vem direto (quem compartilha com app antigo ainda oferece o SFU).
    if (!this.relayAsked || this.watching !== connId || !api || !this.ice) return peer.replySfu(false)
    // Já estou puxando essa mesma publicação. Outra sessão (ele parou e voltou a transmitir) puxa de novo.
    if (this.sfuWatch?.connId === connId && this.sfuWatch.info.session === info.session) return peer.replySfu(true)
    const room = this.sfuRoom()
    if (!room) return peer.replySfu(false)
    try {
      const viewer = await SfuViewer.start(api, room, info, this.ice.servers)
      if (this.watching !== connId) return viewer.close()
      this.stopSfuWatch()
      this.sfuWatch = { connId, viewer, info }
      this.screens = { ...this.screens, [connId]: viewer.stream }
      peer.replySfu(true)
    } catch (err) {
      console.warn('[sfu] não deu pra puxar a tela; segue direta', err)
      peer.replySfu(false)
    }
  }

  /** A tela pelo SFU ficou presa no atraso: puxa de novo, e só troca quando a nova já está chegando. */
  private async refreshSfuWatch() {
    const current = this.sfuWatch
    const api = this.deps.api()
    const room = this.sfuRoom()
    if (!current || !api || !this.ice || !room) return
    try {
      const viewer = await SfuViewer.start(api, room, current.info, this.ice.servers)
      if (this.sfuWatch !== current) return viewer.close()
      viewer.monitor = current.viewer.monitor
      this.sfuWatch = { ...current, viewer }
      this.screens = { ...this.screens, [current.connId]: viewer.stream }
      this.mediaBytes += await current.viewer.newBytes()
      current.viewer.close()
    } catch (err) {
      console.warn('[sfu] não deu pra puxar a tela de novo; segue a que estava', err)
    }
  }

  /** A sala desta call, pro servidor conferir que ela passa pelo Cloudflare (chamada privada não tem). */
  private sfuRoom(): { guild: string; channel: string } | null {
    return this.guildId && this.channelId ? { guild: this.guildId, channel: this.channelId } : null
  }

  private stopSfuWatch() {
    const current = this.sfuWatch
    if (!current) return
    this.sfuWatch = null
    current.viewer.close()
    if (this.screens[current.connId] === current.viewer.stream) this.dropScreen(current.connId)
  }

  /** Conta pro servidor o que passou pelo Cloudflare (a cada minuto, e ao sair). */
  private async reportMedia(now = false) {
    const api = this.deps.api()
    if (!api || this.mediaBytes <= 0 || (!now && Date.now() - this.mediaReportAt < USAGE_EVERY)) return
    const bytes = this.mediaBytes
    this.mediaBytes = 0
    this.mediaReportAt = Date.now()
    try {
      const { allowed } = await api.mediaUsage(bytes)
      if (!allowed) {
        this.media = { sfu: false, at: Date.now() }
        this.leaveSfu('a cota de mídia do mês acabou')
        this.dropTurn()
      }
    } catch {
      this.mediaBytes += bytes
    }
  }

  // ---------- Bot do Spotify ----------

  /** Ponho o meu Spotify na call. Devolve o erro (pra tela explicar) ou null. */
  async startMusic(): Promise<MusicError | null> {
    if (!this.channelId) return 'off'
    if (this.serverMuted) return 'muted'
    const error = await this.bot.start()
    if (error) return error
    // Saí da call enquanto ligava.
    if (!this.channelId) {
      this.bot.stop()
      return 'off'
    }
    this.applyMusicOutput()
    return null
  }

  stopMusic() {
    this.bot.stop()
  }

  /** O meu bot mudou (ligou, desligou, trocou a música): conta pra call e pro servidor. */
  private musicChanged() {
    const on = this.bot.on
    const share = on ? forPeers(this.bot.share) : null
    const toggled = on !== this.musicLive
    this.musicLive = on
    for (const peer of this.peers.values()) {
      if (!peer.musicCapable) continue
      if (toggled) void peer.sendMusic(on ? this.bot.stream : null)
      peer.sendMusicData({ t: 'state', share })
    }
    // Pro servidor só o nome da música e se está tocando (a lista do canal de voz).
    const status = JSON.stringify(this.bot.serverStatus)
    if (status !== this.musicSent) {
      this.musicSent = status
      this.sendState()
    }
  }

  /** Os bots desta call: connId de quem pôs -> o que toca (o meu também, pelo meu connId). */
  get musicBots(): Record<string, MusicShare> {
    const me = this.connId()
    return this.bot.on && me ? { ...this.remoteMusic, [me]: this.bot.share } : this.remoteMusic
  }

  /** Pede algo pro bot de alguém (ou pro meu). */
  musicRun(connId: string, op: MusicOp): Promise<MusicReply> {
    if (connId === this.connId()) return this.bot.run(op)
    const peer = this.peers.get(connId)
    if (!peer || !this.remoteMusic[connId]) return Promise.resolve({ ok: false, error: 'off' })
    const id = crypto.randomUUID().slice(0, 18)
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.musicPending.delete(id)
        resolve({ ok: false, error: 'timeout' })
      }, MUSIC_REPLY_WAIT)
      this.musicPending.set(id, { connId, resolve, timer })
      if (!peer.sendMusicData({ t: 'cmd', id, op })) {
        clearTimeout(timer)
        this.musicPending.delete(id)
        resolve({ ok: false, error: 'network' })
      }
    })
  }

  private async onMusic(connId: string, peer: Peer, raw: unknown) {
    const msg = cleanMusicMessage(raw)
    if (!msg) return
    switch (msg.t) {
      case 'state':
        if (msg.share) this.remoteMusic[connId] = msg.share
        else this.dropMusic(connId)
        return
      case 'reply': {
        const pending = this.musicPending.get(msg.id)
        if (!pending || pending.connId !== connId) return
        clearTimeout(pending.timer)
        this.musicPending.delete(msg.id)
        return pending.resolve(msg.reply)
      }
      case 'cmd': {
        // Só quem está na call com o meu bot ligado pede, e sem exagero.
        const now = Date.now()
        const recent = (this.musicRate.get(connId) ?? []).filter((at) => now - at < 10_000)
        // Recusado não entra na conta: uma enxurrada de pedidos não faz a lista crescer sem fim.
        const limited = recent.length >= MUSIC_RATE
        if (!limited) recent.push(now)
        this.musicRate.set(connId, recent)
        // Tirar a música do celular de quem pôs o bot é só com ele.
        const reply: MusicReply = !this.bot.on
          ? { ok: false, error: 'off' }
          : limited
            ? { ok: false, error: 'rate' }
            : msg.op.op === 'transfer'
              ? { ok: false, error: 'failed' }
              : await this.bot.run(msg.op)
        peer.sendMusicData({ t: 'reply', id: msg.id, reply })
        return
      }
    }
  }

  private dropMusic(connId: string) {
    if (connId in this.remoteMusic) delete this.remoteMusic[connId]
    if (connId in this.musicPlaying) delete this.musicPlaying[connId]
    for (const [id, pending] of this.musicPending) {
      if (pending.connId !== connId) continue
      clearTimeout(pending.timer)
      this.musicPending.delete(id)
      pending.resolve({ ok: false, error: 'off' })
    }
  }

  /** Volume do bot (cada um escolhe o seu) e surdo/saída: vale pro meu e pros dos outros. */
  applyMusicOutput() {
    const deafened = this.deafened || this.serverDeafened
    this.bot.setOutput(settings.musicVolume, deafened, settings.outputDevice)
    // O Spotify de quem foi mutado pela moderação fica mudo, como a voz dele.
    for (const peer of this.peers.values()) peer.setMusicVolume(this.silenced.has(peer.connId) ? 0 : settings.musicVolume)
  }

  // ---------- Indicadores ----------

  private startTickers() {
    if (this.ticker) return
    this.ticker = setInterval(() => {
      const me = this.connId()
      const next: Record<string, boolean> = {}
      const talking = this.micOpen && !!this.mic?.speaking
      if (me) next[me] = talking
      if (talking) this.lastSpoke = Date.now()
      const selfSpeaking = talking || Date.now() - this.lastSpoke < 400
      if (selfSpeaking !== this.selfSpeaking) this.selfSpeaking = selfSpeaking
      for (const peer of this.peers.values()) next[peer.connId] = !this.deafened && peer.audioLevel() > SPEAKING_REMOTE
      for (const [key, value] of Object.entries(next)) {
        if (this.speaking[key] !== value) this.speaking[key] = value
      }
      // O bloco do bot acende enquanto sai som dele.
      for (const peer of this.peers.values()) {
        const playing = !!this.remoteMusic[peer.connId] && peer.musicLevel() > SPEAKING_MUSIC
        if (!!this.musicPlaying[peer.connId] !== playing) this.musicPlaying[peer.connId] = playing
      }
      if (me) {
        const mine = this.bot.on && !!this.bot.share.player?.playing
        if (!!this.musicPlaying[me] !== mine) this.musicPlaying[me] = mine
      }
    }, 100)
    this.statsTicker = setInterval(async () => {
      // Cópia da lista: escolher a rota pode refazer a conexão (sai uma, entra outra).
      for (const peer of [...this.peers.values()]) {
        if (peer.closed) continue
        // Oferta que ficou sem resposta (sinalização perdida no caminho): manda de novo.
        peer.resendOffer()
        const stats = await peer.linkStats(this.direct.copies || 1)
        if (peer.closed) continue
        const prev = this.links[peer.connId]
        if (!prev || prev.rtt !== stats.rtt || prev.route !== stats.route || prev.family !== stats.family || otherRtt(prev) !== otherRtt(stats)) {
          this.links[peer.connId] = stats
        }
        this.mediaBytes += stats.relayNew ?? 0
        // Por último: pode refazer a conexão.
        this.pickRoute(peer, stats)
      }
      if (this.sharing) void this.checkEncoders()
      if (this.watching && !this.viaSfu) await this.peers.get(this.watching)?.checkScreen()
      if (this.sfuWatch) {
        this.mediaBytes += await this.sfuWatch.viewer.newBytes()
        // O SFU caiu: volta pra cópia direta.
        if (this.sfuWatch?.viewer.failed) {
          const { connId } = this.sfuWatch
          this.stopSfuWatch()
          this.peers.get(connId)?.replySfu(false)
        } else if (await this.sfuWatch?.viewer.stuck()) await this.refreshSfuWatch()
      }
      if (this.sfuShare?.failed) this.leaveSfu('a conexão com o SFU caiu')
      void this.reportMedia()
    }, 2000)
  }
}
