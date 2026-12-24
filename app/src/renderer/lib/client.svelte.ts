import type {
  GuildInfo,
  Me,
  Message,
  PlatformAlert,
  Presence,
  ProfileStyle,
  PushTestResult,
  SignalData,
  Status,
  User,
  VisibleStatus,
  VoiceMember,
} from '../../../../shared/protocol'
import { P } from '../../../../shared/protocol'
import type { DesktopPrefs, PlatformInfo, SavedSession, ShortcutAction, ShortcutId, UpdateState } from '../../preload/api'
import { untrack } from 'svelte'
import { Api, HttpError } from './api'
import { Call, type CallTransport } from './call.svelte'
import { listDevices, namedDevices } from './devices'
import { GuildState, type GuildHost } from './guild.svelte'
import { HomeState, type HomeHost } from './home.svelte'
import { ASK_EVERY, IDLE_AFTER, isIdle } from './idle'
import { inviteCode } from './invite'
import { fmt, i18n, m } from './i18n.svelte'
import { plainText } from './markdown'
import { dismissNotice, notify } from './notify'
import { badgeOf } from './profile'
import { attachmentLabel } from './voice-note'
import { moveId, orderBy } from './guild-order'
import { settings } from './settings.svelte'
import { playSound } from './sounds'
import { closeEverything, closeScreens, openSetting, ui } from './ui.svelte'
import { setAppInfo } from './app-info'
import type { CloseReason, ConnectionStatus } from './ws'

/** O servidor da plataforma; definido no build (VITE_DEFAULT_SERVER) pra testes locais. */
export const DEFAULT_SERVER = import.meta.env.VITE_DEFAULT_SERVER || 'https://resenha.lucaslomiento.workers.dev'

export interface Toast {
  id: number
  text: string
  kind: 'error' | 'info'
  /** Avisos do mesmo assunto (o mesmo `key`): o novo toma o lugar do velho, em vez de empilhar. */
  key?: string
}

/** Onde a pessoa está no app. */
export type Route =
  | { kind: 'home' }
  | { kind: 'dm'; channelId: string }
  | { kind: 'guild'; guildId: string; channelId: string | null }

/** Computador: "olhando o app" é janela em foco e mexida há menos que isso (segura o push do celular). */
const LOOKING_FOR = 2 * 60_000
/** Quanto o "Sair da conta" espera o servidor antes de sair assim mesmo. */
const LOGOUT_WAIT = 5000
/** Conexão fora por menos que isso não vira aviso: a queda rápida volta sozinha, sem ninguém notar. */
const NOTICE_AFTER = 4000
const LAST_CHANNEL_KEY = 'resenha.lastChannel'
/** Depois disso a volta não vale mais (a atualização pelo terminal, com senha, pode demorar uns minutos). */
const REJOIN_TTL = 10 * 60 * 1000

interface Rejoin {
  kind: 'guild' | 'dm'
  /** Servidor (só na call de servidor). */
  guildId?: string
  /** Canal de voz, ou a conversa da ligação privada. */
  channelId: string
  muted: boolean
  deafened: boolean
  at: number
}

/**
 * A call pra voltar depois de atualizar. Fica num arquivo do processo principal
 * (gravado na hora, antes de o app fechar pra instalar); lê uma vez só.
 */
async function takeRejoin(): Promise<Rejoin | null> {
  try {
    let saved = (await window.resenha.update.takeRejoin()) as Rejoin | null
    // A 1.5.1 gravava no armazenamento da página: vale pra quem atualiza a partir dela.
    try {
      const legacy = localStorage.getItem('resenha.rejoin')
      localStorage.removeItem('resenha.rejoin')
      if (!saved && legacy) saved = JSON.parse(legacy) as Rejoin
    } catch {
      // sem armazenamento
    }
    const fresh = saved && typeof saved.channelId === 'string' && (saved.kind === 'guild' || saved.kind === 'dm') && Date.now() - saved.at < REJOIN_TTL
    return fresh ? saved : null
  } catch {
    return null
  }
}

let toastId = 0

function loadLastChannels(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LAST_CHANNEL_KEY) ?? '{}')
  } catch {
    return {}
  }
}

/**
 * O app inteiro: a sessão, a conexão pessoal, uma conexão por servidor, a
 * navegação, a call e os avisos. A interface só lê daqui e chama as ações.
 */
class Client implements GuildHost, HomeHost {
  phase = $state<'boot' | 'login' | 'app'>('boot')
  platform = $state<PlatformInfo | null>(null)
  desktop = $state<DesktopPrefs | null>(null)
  /** Atalhos globais que o sistema recusou (a página de Atalhos mostra; muda sozinho se o sistema registrar de novo). */
  shortcutFailures = $state<ShortcutId[]>([])
  update = $state<UpdateState>({ status: 'idle' })

  home = $state<HomeState | null>(null)
  guilds = $state<Record<string, GuildState>>({})
  route = $state<Route>({ kind: 'home' })
  #view = $state<'chat' | 'stream' | 'call' | 'map'>('chat')
  /** Status escolhido (vale pra todos os aparelhos). */
  status = $state<Status>('online')
  statusText = $state<string | null>(null)
  /** Ausente automático (sem mexer no PC). */
  idle = $state(false)
  toasts = $state<Toast[]>([])
  now = $state(Date.now())
  /** Desde quando a conexão com o servidor está fora (0: aberta). */
  private downSince = $state(0)
  /** Chamada privada tocando pra mim. */
  incomingCall = $state<{ channelId: string; from: string; video: boolean } | null>(null)
  /** Convite aberto por link (resenha://invite/...) esperando a pessoa confirmar. */
  pendingInvite = $state<string | null>(null)

  api: Api | null = null
  private session: SavedSession | null = null
  private lastChannels = loadLastChannels()
  private lastInput = Date.now()
  /** A última vez que mexeu no app ou falou na call (pro ausente automático). */
  private lastActive = Date.now()
  /** Quando perguntou pro sistema se o computador está parado. */
  private askedIdle = 0
  private ringTimer: ReturnType<typeof setInterval> | null = null
  private ringbackTimer: ReturnType<typeof setInterval> | null = null
  /** De qual ligação é o "chamando…" que está tocando (o fim de outra não para ele). */
  private ringbackFor: string | null = null
  /** Status escolhido com a conexão fora: vai quando ela voltar (senão o `ready` desfazia a escolha). */
  private pendingStatus: { status: Status; text: string | null } | null = null
  /** Até onde a pessoa tinha lido quando abriu cada conversa: a linha "Novas" fica ali, mesmo depois de marcar como lido. */
  private readMarks = new Map<string, string | null>()
  /** Servidor que acabei de criar/entrar: abre quando a conexão pessoal confirmar. */
  private openWhenJoined: string | null = null
  /** Call pra voltar assim que o servidor (ou a conexão pessoal) abrir: o app reiniciou pra atualizar no meio dela. */
  private rejoin: Rejoin | null = null
  /** Depois de atualizar: a call em que a pessoa estava. Nome e lugar nulos: ligação privada (o texto sai no idioma da hora). */
  private rejoinSaved = $state<(Rejoin & { label: string | null; place: string | null }) | null>(null)
  private lastAction: Partial<Record<ShortcutAction, number>> = {}

  readonly call: Call = new Call({
    api: () => this.api,
    platform: () => this.platform,
    toast: (text, kind) => this.toast(text, kind),
    name: (userId): string => this.user(userId, this.call.guildId)?.name ?? m.lib.someone,
    badge: (userId) => badgeOf(userId ? this.user(userId, this.call.guildId) : this.me),
    relayWanted: (transport) => transport.kind === 'guild' && !!this.guilds[transport.scopeId]?.channel(transport.channelId)?.relay,
    musicStopped: (error) => this.toast(error ? m.music.errors[error] : m.music.stopped, error ? 'error' : 'info'),
  })

  constructor() {
    $effect.root(() => {
      // Marca quando a conexão caiu, pro aviso esperar uns segundos antes de aparecer.
      $effect(() => {
        const open = this.connection === 'open'
        untrack(() => {
          if (open) this.downSince = 0
          else if (!this.downSince) this.downSince = Date.now()
        })
      })
      // O dono marcou (ou desmarcou) a sala da call: as conexões trocam de caminho na hora.
      $effect(() => {
        const { guildId, channelId } = this.call
        void (guildId && channelId && this.guilds[guildId]?.channel(channelId)?.relay)
        untrack(() => this.call.updateRelay())
      })
      // Perdeu a permissão de vídeo da sala no meio da call: câmera e tela desligam (o servidor
      // já não mostra pra ninguém; sem isso a luz da câmera ficava acesa e a captura rodando à toa).
      $effect(() => {
        const allowed = this.canVideo
        untrack(() => {
          if (allowed || (!this.call.camera && !this.call.sharing)) return
          if (this.call.camera) void this.call.toggleCamera()
          if (this.call.sharing) this.call.stopShare()
          this.toast(m.app.dock.videoLost, 'info')
        })
      })
      // Saiu da ligação privada (por qualquer caminho): o "chamando…" para junto.
      $effect(() => {
        const dm = this.call.dmId
        untrack(() => {
          if (!dm) this.stopRingback()
        })
      })
    })
    setInterval(() => {
      this.now = Date.now()
      this.checkIdle()
      this.checkAttention()
    }, 1000)
    for (const event of ['pointermove', 'keydown', 'wheel', 'pointerdown']) {
      window.addEventListener(event, () => this.activity(), { passive: true, capture: true })
    }
    window.addEventListener('focus', () => this.activity())
    // Saiu da frente do app: o "lido" que estava esperando pra ir junto com o próximo vai agora.
    window.addEventListener('blur', () => this.flushAcks())
    window.addEventListener('pagehide', () => this.flushAcks())
    window.addEventListener('online', () => this.nudge())
    // Voltou pra frente (celular) ou o PC acordou: confere já se as conexões estão vivas (uma conexão
    // morta que parece aberta só seria percebida no próximo ping, uns 30 s depois).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.probe()
    })
    window.resenha.onResume?.(() => this.probe())
    // Fechando (ou recarregando) o app: fecha as conexões de propósito, pro servidor tirar da
    // call na hora em vez de esperar o app voltar (como faria numa queda de rede).
    window.addEventListener('pagehide', () => {
      this.home?.close()
      for (const guild of Object.values(this.guilds)) guild.close()
    })
  }

  // ---------- Sessão ----------

  async boot() {
    this.platform = await window.resenha.platform()
    setAppInfo(this.platform)
    const os = { win32: 'Windows', darwin: 'macOS', android: 'Android' }[this.platform.platform] ?? 'Linux'
    Api.device = `App no ${os}`
    this.desktop = await window.resenha.desktop.get()
    this.syncTalk()
    window.resenha.onPushToTalk?.((down) => this.call.pressTalk(down))
    // Os atalhos que o sistema recusou ao abrir (o registro termina um pouco depois da janela).
    if (this.desktop) void window.resenha.desktop.failed().then((failed) => this.syncTalk(failed))
    window.resenha.desktop.onFailed?.((failed) => this.syncTalk(failed))
    this.rejoin = await takeRejoin()
    this.update = await window.resenha.update.state()
    window.resenha.update.onState((state) => (this.update = state))
    window.resenha.onAction((action) => this.runAction(action))
    window.resenha.onInvite((code) => (this.pendingInvite = code))
    window.resenha.push?.onOpen((data) => this.openFromPush(data))
    // O Firebase trocou o token do aparelho: o servidor fica sabendo na hora.
    window.resenha.push?.onToken?.(() => void this.syncPush(true))
    // Windows: o Electron recusou o áudio da tela; a opção some (o que não funciona não aparece).
    window.resenha.screenAudio.onUnavailable?.(() => {
      if (this.platform) this.platform = { ...this.platform, screenAudio: 'none' }
    })
    this.pendingInvite = await window.resenha.pendingInvite()
    const saved = await window.resenha.session.get()
    if (saved) await this.start(saved)
    else this.phase = 'login'
  }

  /** Entrou (ou tinha sessão salva): abre a conexão pessoal e, por ela, os servidores. */
  async start(session: SavedSession) {
    this.api = new Api(session.server, session.token)
    if (!session.userId) {
      // Sessão salva pela 0.5: descobre quem é.
      try {
        session = { ...session, userId: (await this.api.me()).id }
      } catch (err) {
        if (err instanceof HttpError && err.status === 401) return this.reset(m.lib.client.sessionExpired)
        this.toast(m.lib.client.retrying)
        setTimeout(() => this.start(session), 5000)
        return
      }
    }
    this.session = session
    await window.resenha.session.set(session)
    const home = new HomeState(this)
    this.home = home
    home.connect()
    this.phase = 'app'
  }

  get me(): Me | null {
    return this.home?.me ?? null
  }

  get server(): string {
    return this.api?.server ?? ''
  }

  // ---------- Leitura pra interface ----------

  /** Servidor aberto agora (null na tela inicial ou numa conversa privada). */
  get guild(): GuildState | null {
    return this.route.kind === 'guild' ? (this.guilds[this.route.guildId] ?? null) : null
  }

  /** Servidores na ordem do trilho: a que a pessoa arrastou, senão a da conexão pessoal. */
  get guildList(): GuildState[] {
    const list = (this.home?.guilds ?? []).map((g) => this.guilds[g.id]).filter((g): g is GuildState => !!g)
    return orderBy(list, settings.guildOrder)
  }

  /** Arrastou um servidor no trilho pra antes ou depois de outro: a ordem fica guardada neste aparelho. */
  moveGuild(movingId: string, targetId: string, place: 'before' | 'after') {
    settings.guildOrder = moveId(
      this.guildList.map((g) => g.id),
      movingId,
      targetId,
      place,
    )
  }

  /** Servidor da call (null fora de call ou numa chamada privada). */
  get callGuild(): GuildState | null {
    return this.call.guildId ? (this.guilds[this.call.guildId] ?? null) : null
  }

  /** Minha conexão na call (pra saber qual bloco sou eu). */
  get callConnId(): string | null {
    return this.call.current?.connId() ?? null
  }

  /** Quem está na minha call. */
  get callMembers(): VoiceMember[] {
    return this.call.current?.members() ?? []
  }

  /** Nome e lugar da call, pro dock: "Geral" em "Turma", ou a pessoa da chamada privada. */
  get callPlace(): { name: string; where: string } | null {
    if (!this.call.channelId) return null
    const guild = this.callGuild
    if (guild) return { name: guild.channel(this.call.channelId)?.name ?? m.lib.client.call, where: guild.info.name }
    const dm = this.call.dmId ? this.home?.dm(this.call.dmId) : undefined
    return { name: dm?.user.name ?? m.lib.client.dmCall, where: m.lib.client.dmPlace }
  }

  /** Perfil de alguém, de onde a gente tiver (servidor, amigos, conversas). Conta excluída vem com o nome no idioma do app. */
  user(userId: string, guildId?: string | null): User | undefined {
    if (userId === this.me?.id) return this.me ?? undefined
    const found = this.findUser(userId, guildId)
    return found?.deleted ? { ...found, name: m.lib.deletedUser } : found
  }

  private findUser(userId: string, guildId?: string | null): User | undefined {
    const found = guildId ? this.guilds[guildId]?.users[userId] : undefined
    if (found) return found
    for (const g of Object.values(this.guilds)) if (g.users[userId]) return g.users[userId]
    return this.home?.friends.find((f) => f.user.id === userId)?.user ?? this.home?.dms.find((d) => d.user.id === userId)?.user
  }

  /** Nome pra mostrar: apelido no servidor, senão o nome de exibição. */
  displayName(userId: string, guildId?: string | null): string {
    const nick = guildId ? this.guilds[guildId]?.members[userId]?.nick : null
    return nick || this.user(userId, guildId)?.name || m.lib.someone
  }

  /** Foto de alguém (URL completa), ou null pro degradê com iniciais. Foto animada vem parada (o primeiro quadro). */
  avatarOf(userId: string, guildId?: string | null): string | null {
    const user = this.user(userId, guildId)
    return this.api?.media(user?.style?.avatarStill ?? user?.avatar ?? null) ?? null
  }

  /** A foto animada de alguém (só se for animada), pro cartão de perfil e o hover. */
  animatedAvatarOf(userId: string, guildId?: string | null): string | null {
    const user = this.user(userId, guildId)
    return user?.style?.avatarStill ? (this.api?.media(user.avatar) ?? null) : null
  }

  /** Personalização do perfil de alguém (moldura, nome…). */
  styleOf(userId: string, guildId?: string | null): ProfileStyle | undefined {
    const user = this.user(userId, guildId)
    return user?.deleted ? undefined : user?.style
  }

  /** Status visível de alguém (de algum servidor em comum, ou dos amigos). Eu: o meu de agora. */
  presenceOf(userId: string): Presence {
    if (userId === this.me?.id) {
      const status = this.effectiveStatus
      return { status: (status === 'invisible' ? 'offline' : status) as VisibleStatus, text: this.statusText }
    }
    for (const g of Object.values(this.guilds)) {
      const p = g.presences[userId]
      if (p) return p
    }
    return this.home?.presences[userId] ?? { status: 'offline', text: null }
  }

  /** Conexão com o servidor: a pior entre a pessoal e a do servidor aberto. */
  get connection(): ConnectionStatus {
    const states = [this.home?.status ?? 'connecting', this.guild?.status]
    if (states.includes('offline')) return 'offline'
    if (states.includes('connecting')) return 'connecting'
    return 'open'
  }

  /** O aviso de conexão na tela: só quando ela está fora há uns segundos (null: nada a avisar). */
  get connectionNotice(): ConnectionStatus | null {
    const status = this.connection
    if (status === 'open' || !this.downSince || this.now - this.downSince < NOTICE_AFTER) return null
    return status
  }

  async logout() {
    // O servidor fecha as conexões desta sessão (4001) antes de responder: não é "sessão expirou".
    this.leaving = true
    try {
      // Rede travada (nem responde, nem falha): não prende a pessoa na conta.
      await Promise.race([this.api?.logout(), new Promise((done) => setTimeout(done, LOGOUT_WAIT))])
    } catch {
      // sai mesmo sem falar com o servidor
    }
    this.reset()
    this.leaving = false
  }

  /** Saindo de propósito (excluindo a conta): a conexão fechada não vira aviso de "sessão expirou". */
  private leaving = false

  async deleteAccount(password: string) {
    if (!this.api) return
    this.leaving = true
    try {
      await this.api.deleteAccount(password)
    } catch (err) {
      this.leaving = false
      throw err
    }
    this.reset(m.lib.client.accountDeleted, 'info')
    this.leaving = false
  }

  private reset(message?: string, kind: Toast['kind'] = 'error') {
    if (message) this.toast(message, kind)
    this.call.leave()
    this.home?.close()
    for (const g of Object.values(this.guilds)) g.close()
    this.home = null
    this.guilds = {}
    this.session = null
    this.api = null
    this.route = { kind: 'home' }
    this.view = 'chat'
    this.incomingCall = null
    this.stopRinging()
    this.stopRingback()
    this.pendingStatus = null
    this.readMarks.clear()
    closeEverything()
    window.resenha.session.set(null)
    this.phase = 'login'
  }

  /** A rede voltou: reconecta tudo já. */
  private nudge() {
    this.home?.nudge()
    for (const g of Object.values(this.guilds)) g.nudge()
  }

  /** O app voltou pra frente ou o PC acordou: confere cada conexão (ping com resposta curta). */
  private probe() {
    this.home?.probe()
    for (const g of Object.values(this.guilds)) g.probe()
  }

  // ---------- Avisos ----------

  /**
   * `key`: aviso do mesmo assunto (liberar e tirar a mesma pessoa, por exemplo) toma o lugar do
   * anterior, em vez de aparecerem os dois, um dizendo o contrário do outro.
   */
  toast(text: string, kind: Toast['kind'] = 'error', key?: string) {
    // O mesmo aviso já está na tela: não repete. E no máximo três de uma vez (sai o mais velho).
    if (this.toasts.some((t) => t.text === text)) return
    const id = ++toastId
    const others = key ? this.toasts.filter((t) => t.key !== key) : this.toasts
    this.toasts = [...others.slice(-2), { id, text, kind, ...(key ? { key } : {}) }]
    setTimeout(() => (this.toasts = this.toasts.filter((t) => t.id !== id)), kind === 'error' ? 6000 : 4500)
  }

  // ---------- Status (online, ausente, não perturbe, invisível) ----------

  /** O que os outros veem agora (o ausente automático só troca "online"). */
  get effectiveStatus(): Status {
    return this.idle && this.status === 'online' ? 'idle' : this.status
  }

  presence(): { status: Status; text: string | null } {
    return { status: this.effectiveStatus, text: this.statusText }
  }

  setStatus(status: Status, text: string | null = this.statusText) {
    this.status = status
    this.statusText = text
    // Sem conexão agora: vai quando ela voltar (e o status que o `ready` trouxer não desfaz a escolha).
    this.pendingStatus = this.home?.setPresence(status, text) ? null : { status, text }
    this.pushPresence()
  }

  private pushPresence() {
    const { status, text } = this.presence()
    for (const g of Object.values(this.guilds)) g.setPresence(status, text)
  }

  private activity() {
    this.lastInput = this.lastActive = Date.now()
    this.checkAttention()
    this.setIdle(false)
  }

  private setIdle(idle: boolean) {
    if (idle === this.idle) return
    this.idle = idle
    if (this.status === 'online') this.pushAuto()
  }

  /**
   * Ausente depois de 10 min sem mexer no computador (onde o sistema diz) ou no app. Antes valia só
   * o app: jogando ou transmitindo por 10 min, a pessoa aparecia ausente no meio da call.
   */
  private async checkIdle() {
    const now = Date.now()
    if (this.call.selfSpeaking) {
      this.lastActive = now
      return this.setIdle(false)
    }
    if (document.hasFocus() || (!this.idle && now - this.lastActive < IDLE_AFTER) || now - this.askedIdle < ASK_EVERY) return
    this.askedIdle = now
    const seconds = (await window.resenha.systemIdle?.().catch(() => null)) ?? null
    // Voltou pro app enquanto o sistema respondia: já não está ausente.
    if (document.hasFocus()) return
    this.setIdle(isIdle(Date.now(), this.lastActive, seconds === null ? null : seconds * 1000))
  }

  /** Computador: a pessoa está olhando o app agora (janela em foco e mexida há pouco)? */
  private looking = false

  attention(): boolean {
    return this.looking
  }

  /** Avisa o servidor quando a pessoa começa ou para de olhar o app: enquanto olha, o celular dela não recebe push. */
  private checkAttention() {
    if (this.platform?.mobile !== false) return
    const looking = document.hasFocus() && Date.now() - this.lastInput < LOOKING_FOR
    if (looking === this.looking) return
    this.looking = looking
    // Só interessa pra segurar o push do celular: conta sem celular nem manda (eram duas
    // mensagens a cada ida e volta de janela, pra todo mundo). Se um celular entrar, o servidor
    // avisa (`push.devices`) e o estado de agora vai na hora.
    if (this.home?.hasPush === false) return
    // Sem aviso se a conexão estiver fora: o `auth` da volta já leva isso.
    this.home?.sendQuiet({ t: 'attention', on: looking })
  }

  private pushAuto() {
    const { status, text } = this.presence()
    this.home?.setPresence(status, text, true)
    this.pushPresence()
  }

  // ---------- Conexões (chamadas pelo HomeState e pelos GuildStates) ----------

  http(): Api {
    return this.api!
  }

  token(): string {
    return this.session?.token ?? ''
  }

  userId(): string {
    return this.session?.userId ?? ''
  }

  meId(): string {
    return this.session?.userId ?? ''
  }

  presenceSelf(status: Status, text: string | null) {
    // Escolheu um status com a conexão fora: vale o escolhido, que vai agora pro servidor.
    const pending = this.pendingStatus
    if (pending && this.home?.setPresence(pending.status, pending.text)) {
      this.pendingStatus = null
      status = pending.status
      text = pending.text
    }
    // Só quando muda: isto roda em todo `ready` da conexão pessoal, e cada servidor já recebeu o
    // status no `auth` dele (era um `presence` por servidor a cada queda, sem nada novo).
    const changed = status !== this.status || text !== this.statusText
    this.status = status
    this.statusText = text
    if (changed) this.pushPresence()
  }

  /** Reinicia pra instalar a versão nova; estando numa call, o app volta pra ela quando abrir. */
  installUpdate() {
    const { guildId, dmId, channelId, muted, deafened } = this.call
    const target = guildId && channelId ? { kind: 'guild', guildId, channelId } : dmId ? { kind: 'dm', channelId: dmId } : null
    void window.resenha.update.install(target ? { ...target, muted, deafened, at: Date.now() } : null)
  }

  /** Voltando de uma atualização: oferece (numa pílula em cima) voltar pra call em que estava. */
  private resumeAfterUpdate(target: HomeState | GuildState) {
    const saved = this.rejoin
    if (!saved || this.call.channelId) return
    if (saved.kind === 'guild') {
      if (!(target instanceof GuildState) || target.id !== saved.guildId) return
      this.rejoin = null
      const channel = target.channel(saved.channelId)
      if (channel?.kind !== 'voice') return
      this.rejoinSaved = { ...saved, label: channel.name, place: target.info.name }
      return
    }
    if (!(target instanceof HomeState)) return
    this.rejoin = null
    // Ligação privada: só se a outra pessoa continua nela (nunca liga de novo sozinho).
    const other = target.calls[saved.channelId]?.members.find((m) => m.userId !== this.meId())
    if (!other) return
    this.rejoinSaved = { ...saved, label: this.user(other.userId)?.name ?? null, place: null }
  }

  /** A call oferecida numa pílula em cima ("Reconectar?"). */
  get rejoinOffer(): (Rejoin & { label: string; place: string }) | null {
    const saved = this.rejoinSaved
    return saved && { ...saved, label: saved.label ?? m.lib.client.rejoinCall, place: saved.place ?? m.lib.client.rejoinPlace }
  }

  /** "Reconectar": volta pra call, com o mudo/ensurdecido de antes. */
  acceptRejoin() {
    const offer = this.rejoinOffer
    this.rejoinSaved = null
    if (!offer || this.call.channelId) return
    this.call.muted = offer.muted || offer.deafened
    this.call.deafened = offer.deafened
    if (offer.kind === 'guild' && offer.guildId) this.joinVoice(offer.guildId, offer.channelId)
    else if (offer.kind === 'dm' && this.home?.calls[offer.channelId]?.members.length) void this.startDmCall(offer.channelId)
  }

  dismissRejoin() {
    this.rejoinSaved = null
  }

  ready(target: HomeState | GuildState, reconnected: boolean, resumed: boolean) {
    if (!reconnected) this.resumeAfterUpdate(target)
    if (target instanceof HomeState) return this.homeReady(reconnected, resumed)
    const guild = target
    if (this.call.guildId === guild.id) {
      if (reconnected) this.call.reconnected(resumed)
      else this.call.sync()
    } else if (guild.connId && guild.voice.some((v) => v.connId === guild.connId)) {
      // Saí da call com a conexão caída (o "sair" não chegou) e o servidor me pôs de volta nela
      // ao reconectar: sem isso eu ficava na lista da sala pra todo mundo, sem estar.
      guild.send({ t: 'voice.leave' })
    }
    if (this.route.kind === 'guild' && this.route.guildId === guild.id) this.ensureChannel(guild)
  }

  dmCallId(): string | null {
    return this.call.dmId
  }

  /** A conexão pessoal (re)abriu: abre uma conexão pra cada servidor da lista. */
  private homeReady(reconnected: boolean, resumed: boolean) {
    const home = this.home!
    void this.syncPush(true)
    const wanted = new Set(home.guilds.map((g) => g.id))
    for (const id of Object.keys(this.guilds)) {
      if (!wanted.has(id)) this.dropGuild(id)
    }
    for (const info of home.guilds) this.addGuild(info)
    if (this.route.kind === 'guild' && !wanted.has(this.route.guildId)) this.route = { kind: 'home' }
    if (this.route.kind === 'dm') this.openDmChannel(this.route.channelId)
    this.reconcileRinging(home)
    const dm = this.call.dmId
    if (!dm || !reconnected) return
    // A chamada acabou (ou a outra pessoa saiu) enquanto a conexão estava caída: sai sem ligar de novo.
    if (!resumed && !home.calls[dm]?.members.some((m) => m.userId !== this.meId())) {
      this.call.leave(false)
      this.toast(m.lib.client.callDropped, 'info')
      return
    }
    this.call.reconnected(resumed)
  }

  /**
   * Depois do `ready`: a ligação que está tocando pra mim aparece (o celular depois do push, uma
   * queda no meio do toque), e o cartão de uma que acabou nesse meio-tempo some.
   */
  private reconcileRinging(home: HomeState) {
    const me = this.meId()
    const incoming = this.incomingCall
    if (incoming && !home.calls[incoming.channelId]?.ringing.includes(me)) this.stopRinging()
    if (this.incomingCall || this.call.dmId) return
    const [channelId, call] = Object.entries(home.calls).find(([, c]) => c.ringing.includes(me) && !c.members.some((x) => x.userId === me)) ?? []
    const from = call?.members.find((x) => x.userId !== me)?.userId
    if (channelId && from) this.ringing(channelId, from, false)
  }

  private addGuild(info: GuildInfo) {
    const existing = this.guilds[info.id]
    if (existing) {
      existing.info = info
      return existing
    }
    const guild = new GuildState(this, info)
    this.guilds[info.id] = guild
    guild.connect()
    return guild
  }

  /** Nome dos servidores que saíram da lista (pro aviso que chega depois dizer qual foi). */
  private droppedNames: Record<string, string> = {}

  private dropGuild(id: string) {
    const guild = this.guilds[id]
    if (!guild) return
    this.droppedNames[id] = guild.info.name
    guild.close()
    delete this.guilds[id]
    if (this.call.guildId === id) this.call.leave(false)
    if (this.route.kind === 'guild' && this.route.guildId === id) {
      this.route = { kind: 'home' }
      if (this.view === 'map') this.view = 'chat'
    }
  }

  guildJoined(info: GuildInfo) {
    this.addGuild(info)
    if (this.openWhenJoined === info.id) {
      this.openWhenJoined = null
      this.openGuild(info.id)
    }
  }

  guildUpdated(info: GuildInfo) {
    const guild = this.guilds[info.id]
    if (guild) guild.info = info
  }

  guildLeft(guildId: string, reason: 'left' | 'kicked' | 'banned' | 'deleted') {
    const name = this.guilds[guildId]?.info.name ?? this.droppedNames[guildId]
    this.dropGuild(guildId)
    const t = m.lib.client
    if (reason === 'kicked') this.toast(name ? t.kickedFrom(name) : t.kicked)
    if (reason === 'banned') this.toast(name ? t.bannedFrom(name) : t.banned)
    if (reason === 'deleted') this.toast(name ? t.serverDeleted(name) : t.someServerDeleted, 'info')
  }

  closed(target: GuildState | CloseReason, reason?: CloseReason) {
    const guild = target instanceof GuildState ? target : null
    if ((guild ? reason : target) === 'unauthorized') return void this.sessionClosed(guild)
    // Saiu do servidor (ou ele foi excluído): a conexão pessoal confirma e tira da lista.
    if (guild) this.dropGuild(guild.id)
  }

  /**
   * Uma conexão fechou dizendo "sessão inválida". Antes de apagar a sessão, confere com o
   * servidor: um erro passageiro lá não pode deslogar ninguém (a conexão tenta de novo).
   */
  private async sessionClosed(guild: GuildState | null) {
    if (this.phase !== 'app' || this.leaving) return
    try {
      await this.api?.me()
    } catch (err) {
      if (err instanceof HttpError && err.status === 401) return this.reset(m.lib.client.sessionExpired)
    }
    if (this.phase !== 'app') return
    setTimeout(() => (guild ? this.guilds[guild.id] === guild && guild.connect() : this.home?.connect()), 2000)
  }

  incoming(target: GuildState | string, message: Message) {
    if (target instanceof GuildState) return this.guildMessage(target, message)
    return this.dmMessage(target, message)
  }

  /** A sala de voz desse servidor em que estou (vai no `auth`: o servidor só me retoma na call em que eu digo estar). */
  voiceChannel(guildId: string): string | null {
    return this.call.guildId === guildId ? this.call.channelId : null
  }

  /**
   * A conversa da rota está mesmo na tela: janela em foco, no chat (não na grade da call, no mapa
   * nem na transmissão) e, no celular, com o conteúdo aberto (não a lista). Só aí ela conta como
   * lida. Antes cada lugar conferia um pedaço: tocar num servidor no trilho do celular marcava o
   * último canal como lido sem mostrar, e reconectar com a call na tela marcava o canal de trás.
   */
  private get onScreen(): boolean {
    return document.hasFocus() && this.view === 'chat' && (!ui.compact || ui.pane === 'main')
  }

  viewing(a: string, b?: string): boolean {
    if (!this.onScreen) return false
    if (b === undefined) return this.route.kind === 'dm' && this.route.channelId === a
    return this.route.kind === 'guild' && this.route.guildId === a && this.route.channelId === b
  }

  voice(guild: GuildState) {
    if (this.call.guildId === guild.id) this.call.sync()
  }

  /**
   * Movido de sala por um moderador: o servidor já me lista na sala nova, e quem está lá manda a
   * oferta na hora, enquanto o meu microfone ainda reabre. A sinalização que chega nesse meio
   * fica guardada e é tratada quando a call existir de novo (até a 1.18.0 caía no vazio, e o som
   * com metade da sala só vinha no reenvio, segundos depois).
   */
  private moving: { guildId: string; signals: [string, SignalData][] } | null = null

  voiceForced(guild: GuildState, channelId: string | null) {
    // Também no meio de uma mudança de sala: movido de novo (ou desconectado) antes de a call voltar.
    const midMove = this.moving?.guildId === guild.id
    if (this.call.guildId !== guild.id && !midMove) return
    // O servidor ainda não tinha me posto na call (a entrada foi recusada, com o erro já na tela).
    const confirmed = midMove || (!!this.call.channelId && guild.voiceIn(this.call.channelId).some((v) => v.connId === guild.connId))
    this.call.leave(false)
    if (channelId) {
      const name = guild.channel(channelId)?.name
      this.toast(name ? m.lib.client.movedTo(name) : m.lib.client.movedElsewhere, 'info')
      const pending = (this.moving = { guildId: guild.id, signals: [] as [string, SignalData][] })
      void this.call.join(this.guildTransport(guild, channelId)).finally(() => {
        if (this.moving !== pending) return // outra mudança tomou o lugar desta
        this.moving = null
        if (this.call.guildId !== guild.id) return
        for (const [from, data] of pending.signals) this.call.signal(from, data)
      })
    } else {
      this.moving = null
      if (confirmed) this.toast(m.lib.client.disconnected, 'info')
    }
  }

  signal(guild: GuildState, from: string, data: SignalData) {
    if (this.call.guildId === guild.id) this.call.signal(from, data)
    else if (this.moving?.guildId === guild.id && this.moving.signals.length < 300) this.moving.signals.push([from, data])
  }

  /** Fechou a conversa que estava aberta: volta pros amigos (antes ficava um painel vazio falando de canal). */
  dmClosed(channelId: string) {
    if (this.route.kind === 'dm' && this.route.channelId === channelId) this.route = { kind: 'home' }
  }

  callState(channelId: string) {
    if (this.call.dmId === channelId) this.call.sync()
    const state = this.home?.calls[channelId]
    const me = this.meId()
    // Parou de tocar pra mim (atendi em outro aparelho, ou desistiram).
    if (this.incomingCall?.channelId === channelId && !state?.ringing.includes(me)) this.stopRinging()
    // Do meu lado, o "chamando…" acaba quando alguém entra ou ninguém atende.
    if (this.call.dmId === channelId && (!state?.ringing.length || (state?.members.length ?? 0) > 1)) this.stopRingback()
  }

  callEnded(channelId: string) {
    if (this.call.dmId === channelId) this.call.leave(false)
    if (this.incomingCall?.channelId === channelId) this.stopRinging()
    this.stopRingback(channelId)
  }

  ringing(channelId: string, from: string, video: boolean) {
    // Uma ligação de cada vez na tela: a nova toma o lugar (e o toque da anterior para).
    this.stopRinging()
    this.incomingCall = { channelId, from, video }
    // Não perturbe: a ligação aparece, mas sem tocar nem notificar.
    if (this.status === 'dnd' || this.pushCovers()) return
    playSound('ring')
    this.ringTimer = setInterval(() => playSound('ring'), 2600)
    if (!document.hasFocus()) {
      const name = this.home?.dm(channelId)?.user.name ?? m.lib.someone
      notify(m.lib.notify.calling(name), {
        body: m.lib.notify.callingBody,
        tag: `call:${channelId}`,
        onclick: () => {
          window.resenha.showWindow()
          this.navigate({ kind: 'dm', channelId })
        },
      })
      window.resenha.attention()
    }
  }

  callSignal(channelId: string, from: string, data: SignalData) {
    if (this.call.dmId === channelId) this.call.signal(from, data)
  }

  private stopRinging() {
    // Atendeu, recusou, atenderam em outro aparelho ou desistiram: o "está ligando" sai da tela.
    if (this.incomingCall) dismissNotice(`call:${this.incomingCall.channelId}`)
    this.incomingCall = null
    if (this.ringTimer) clearInterval(this.ringTimer)
    this.ringTimer = null
  }

  /** `channelId`: só se o "chamando…" for dessa ligação. */
  private stopRingback(channelId?: string) {
    if (channelId && this.ringbackFor !== channelId) return
    if (this.ringbackTimer) clearInterval(this.ringbackTimer)
    this.ringbackTimer = null
    this.ringbackFor = null
  }

  // ---------- Notificações ----------

  /** Celular com push: com o app no fundo, quem avisa é o push (o aviso do app sairia dobrado). */
  private pushToken: string | null = null

  /**
   * Manda pro servidor o token do push deste aparelho, com o idioma e o "esconder o texto"
   * (a cada conexão, e quando um dos dois muda). `ask`: pega o token (na primeira vez pede a permissão).
   */
  async syncPush(ask = false) {
    const push = window.resenha.push
    if (!push || !this.home) return
    if (ask) this.pushToken = await push.token()
    if (!this.pushToken) return
    // Sem aviso se a conexão estiver fora: a próxima conexão manda de novo.
    this.home.sendQuiet({ t: 'push.token', token: this.pushToken, locale: i18n.locale, preview: settings.notifyContent })
  }

  /** Celular: o que aconteceu com o último aviso de teste (Configurações → Notificações). */
  pushTest = $state<PushTestResult | 'waiting' | null>(null)

  /** Celular: pede um aviso de teste pra este aparelho (chega em 5 s, o tempo de sair do app). */
  async testPush() {
    if (!this.pushToken) await this.syncPush(true)
    this.pushTest = 'waiting'
    if (!this.home?.send({ t: 'push.test' })) this.pushTest = null
  }

  pushTested(result: PushTestResult) {
    this.pushTest = result
  }

  /** Só pro dono: o uso do Cloudflare está alto hoje. Aviso na tela e do sistema; o clique abre a Plataforma. */
  platformAlert(alert: PlatformAlert) {
    const t = m.lib.platform
    const percent = Math.round((alert.requests / alert.limit) * 100)
    const title = alert.kind === 'economy' ? t.economy(percent) : t.high(percent)
    const pace = alert.limitAt ? t.pace(fmt.date(alert.limitAt, { hour: '2-digit', minute: '2-digit' })) : ''
    const top = alert.top.length ? t.top(fmt.list(alert.top)) : ''
    this.toast(title, 'error', 'platform:usage')
    notify(title, {
      body: [pace, top].filter(Boolean).join(' ') || t.open,
      tag: 'platform:usage',
      onclick: () => {
        window.resenha.showWindow()
        openSetting({ id: 'platform.usage', page: 'platform' })
      },
    })
  }

  /** Tocou num aviso do push: abre a conversa (a ligação toca de novo quando a conexão volta). */
  private openFromPush(data: Record<string, string>) {
    if (!data.channelId) return
    if (data.kind === 'channel' && data.guildId) this.navigate({ kind: 'guild', guildId: data.guildId, channelId: data.channelId })
    else if (data.kind === 'dm' || data.kind === 'call') this.navigate({ kind: 'dm', channelId: data.channelId })
  }

  /** O app está no fundo e o push cuida do aviso (som incluído). */
  private pushCovers(): boolean {
    return !!this.pushToken && !document.hasFocus()
  }

  private guildMessage(guild: GuildState, message: Message) {
    if (this.status === 'dnd') return
    const level = guild.levelFor(message.channelId)
    if (level === 'none' || (level === 'mentions' && !guild.mentionsMe(message))) return
    const focused = document.hasFocus()
    if ((focused && this.viewing(guild.id, message.channelId)) || this.pushCovers()) return
    playSound(guild.mentionsMe(message) ? 'mention' : 'message')
    if (focused) return
    const channel = guild.channel(message.channelId)?.name ?? ''
    const names = {
      user: (id: string) => guild.displayName(id),
      role: (id: string) => guild.roles.find((r) => r.id === id)?.name ?? '…',
      channel: (id: string) => guild.channel(id)?.name ?? '…',
    }
    this.notify(
      m.lib.notify.channelMessage(guild.displayName(message.authorId), channel, guild.info.name),
      message,
      names,
      `channel:${message.channelId}`,
      () => this.openChannel(guild.id, message.channelId),
    )
  }

  private dmMessage(channelId: string, message: Message) {
    if (this.status === 'dnd') return
    const focused = document.hasFocus()
    if ((focused && this.viewing(channelId)) || this.pushCovers()) return
    playSound('message')
    if (focused) return
    const name = this.home?.dm(channelId)?.user.name ?? m.lib.someone
    const names = { user: (id: string) => this.displayName(id), role: () => '…', channel: () => '…' }
    this.notify(name, message, names, `dm:${channelId}`, () => this.navigate({ kind: 'dm', channelId }))
  }

  /**
   * Aviso do sistema. O texto vai sem a marcação: menções viram nomes e spoiler fica escondido
   * (antes saía `<@id>` e o spoiler aberto). `tag`: um aviso por conversa (o novo troca o velho).
   */
  private notify(title: string, message: Message, names: Parameters<typeof plainText>[1], tag: string, open: () => void) {
    const body = message.content ? plainText(message.content, names) : message.attachments.length ? attachmentLabel(message.attachments[0]) : ''
    // Com "esconder o texto", a notificação só diz que chegou mensagem (bom com a tela compartilhada).
    notify(title, {
      body: settings.notifyContent ? body.slice(0, 200) : m.lib.notify.hiddenMessage,
      tag,
      onclick: () => {
        this.notices.delete(tag)
        window.resenha.showWindow()
        open()
      },
    })
    this.notices.set(tag, message.id)
    window.resenha.attention()
  }

  /** Avisos na tela, pela etiqueta: a mensagem de cada um (o aviso sai quando ela é lida). */
  private notices = new Map<string, string>()

  /**
   * Leu até `lastReadId` (aqui ou em outro aparelho, como no celular): o aviso dessa conversa sai
   * da tela. O de uma mensagem mais nova que isso fica.
   */
  seen(tag: string, lastReadId: string | null) {
    const id = this.notices.get(tag)
    if (!id || !lastReadId || lastReadId < id) return
    this.notices.delete(tag)
    dismissNotice(tag)
  }

  /** Total pro ícone da bandeja/barra: menções e conversas privadas não lidas. */
  get badge(): number {
    const dms = this.home?.dms.reduce((sum, d) => sum + d.unread, 0) ?? 0
    const mentions = Object.values(this.guilds).reduce((sum, g) => sum + (g.muted ? 0 : g.mentionTotal), 0)
    return dms + mentions + (this.home?.pendingRequests ?? 0)
  }

  // ---------- Navegação ----------

  /** Área principal: conversa, transmissão em tela cheia, a grade da call ou o mapa do servidor. */
  get view() {
    return this.#view
  }

  set view(view: 'chat' | 'stream' | 'call' | 'map') {
    const back = this.#view !== 'chat' && view === 'chat'
    this.#view = view
    // No celular, abrir a call, a transmissão ou o mapa mostra o conteúdo.
    if (view !== 'chat') ui.pane = 'main'
    // Voltou da call, do mapa ou da transmissão pro chat: o que está na tela agora conta como lido.
    else if (back) this.focused()
  }

  /** O "lido" que estava esperando (agrupado) vai agora: saiu da conversa ou da frente do app. */
  private flushAcks() {
    for (const guild of Object.values(this.guilds)) guild.flushAcks()
    this.home?.flushAcks()
  }

  /**
   * Abre uma conversa (canal, mensagem privada ou amigos), por cima do que cobrir a tela; no celular, mostra o conteúdo.
   * `show: false`: só troca a rota e fica na lista (tocar num servidor no trilho do celular).
   */
  navigate(route: Route, show = true) {
    closeScreens()
    this.flushAcks()
    this.markRead(route)
    // A conversa de antes solta as mensagens antigas da memória (ver `trim`).
    const left = this.route
    if (left.kind === 'guild' && left.channelId && !(route.kind === 'guild' && route.channelId === left.channelId)) {
      this.guilds[left.guildId]?.trim(left.channelId)
    } else if (left.kind === 'dm' && !(route.kind === 'dm' && route.channelId === left.channelId)) {
      this.home?.trim(left.channelId)
    }
    this.route = route
    this.view = 'chat'
    if (show) ui.pane = 'main'
    if (route.kind === 'guild') {
      const guild = this.guilds[route.guildId]
      if (guild) this.ensureChannel(guild)
    } else if (route.kind === 'dm') {
      this.openDmChannel(route.channelId)
    }
  }

  /**
   * Abrindo outra conversa: guarda até onde ela tinha sido lida, antes de marcar como lido (a
   * linha "Novas" e o pulo até a primeira não lida ficam ali; antes sumiam na hora).
   */
  private markRead(route: Route) {
    const current = this.route
    const same =
      route.kind === current.kind &&
      (route.kind === 'dm' ? current.kind === 'dm' && current.channelId === route.channelId : route.kind === 'guild' && current.kind === 'guild' && current.channelId === route.channelId)
    if (same) return
    if (route.kind === 'guild' && route.channelId) {
      this.readMarks.set(route.channelId, this.guilds[route.guildId]?.readStates[route.channelId]?.lastReadId ?? null)
    } else if (route.kind === 'dm') {
      this.readMarks.set(route.channelId, this.home?.dm(route.channelId)?.lastReadId ?? null)
    }
  }

  /** Até onde a conversa tinha sido lida quando foi aberta (undefined: não sei, vale o de agora). */
  readMark(channelId: string): string | null | undefined {
    return this.readMarks.get(channelId)
  }

  openHome() {
    this.navigate({ kind: 'home' })
  }

  /** `show: false`: no celular, fica na lista de canais (o canal só conta como lido quando abrir). */
  openGuild(guildId: string, show = true) {
    const guild = this.guilds[guildId]
    if (!guild) return
    const last = this.lastChannels[guildId]
    const channel = guild.channel(last)?.kind === 'text' && guild.can(last, 1) ? last : guild.firstTextChannel?.id ?? null
    this.navigate({ kind: 'guild', guildId, channelId: channel }, show)
  }

  /** Abre o mapa compartilhado do servidor (o aberto agora, se não disser qual) no painel principal. */
  openMap(guildId = this.guild?.id) {
    const guild = guildId ? this.guilds[guildId] : null
    if (!guild) return
    const here = this.route.kind === 'guild' && this.route.guildId === guild.id
    if (!here) this.openGuild(guild.id)
    this.view = 'map'
  }

  /** Mapa aberto agora (de qual servidor), ou null. */
  get mapGuild(): GuildState | null {
    return this.view === 'map' ? this.guild : null
  }

  /** Canal de texto abre a conversa; de voz entra na call (ou mostra a call, se já estiver nela). */
  openChannel(guildId: string, channelId: string) {
    const guild = this.guilds[guildId]
    const channel = guild?.channel(channelId)
    if (!guild || !channel) return
    if (channel.kind === 'voice') {
      if (this.call.guildId === guildId && this.call.channelId === channelId) {
        this.route = { kind: 'guild', guildId, channelId: this.route.kind === 'guild' && this.route.guildId === guildId ? this.route.channelId : guild.firstTextChannel?.id ?? null }
        this.view = 'call'
      } else {
        this.joinVoice(guildId, channelId)
      }
      return
    }
    if (channel.kind !== 'text') return
    this.lastChannels[guildId] = channelId
    try {
      localStorage.setItem(LAST_CHANNEL_KEY, JSON.stringify(this.lastChannels))
    } catch {
      // sem armazenamento
    }
    this.navigate({ kind: 'guild', guildId, channelId })
  }

  /** Abre o canal atual de um servidor (ou o primeiro de texto) e busca o histórico. */
  private ensureChannel(guild: GuildState) {
    if (this.route.kind !== 'guild' || this.route.guildId !== guild.id || !guild.loaded) return
    let channelId = this.route.channelId
    const channel = guild.channel(channelId)
    if (!channel || channel.kind !== 'text' || guild.permissions[channel.id] === undefined) {
      channelId = guild.firstTextChannel?.id ?? null
      this.route = { kind: 'guild', guildId: guild.id, channelId }
    }
    if (!channelId) return
    if (!guild.messages[channelId]) guild.loadHistory(channelId)
    else guild.refresh(channelId)
    if (this.onScreen) guild.ack(channelId)
  }

  private openDmChannel(channelId: string) {
    const home = this.home
    if (!home?.loaded) return
    if (!home.messages[channelId]) home.loadHistory(channelId)
    else home.refresh(channelId)
    if (this.onScreen) home.ack(channelId)
  }

  /** Abre (ou cria) a conversa privada com alguém. Devolve o id dela, ou null se não deu (o motivo já foi avisado). */
  async openDm(userId: string): Promise<string | null> {
    if (!this.home) return null
    try {
      const channelId = await this.home.openDm(userId)
      this.navigate({ kind: 'dm', channelId })
      return channelId
    } catch (err) {
      this.toast((err as Error).message)
      return null
    }
  }

  /** Volta o foco pra janela: marca como lido o que está aberto. */
  focused() {
    const route = this.route
    if (!this.onScreen) return
    if (route.kind === 'guild' && route.channelId) this.guilds[route.guildId]?.ack(route.channelId)
    if (route.kind === 'dm') this.home?.ack(route.channelId)
  }

  // ---------- Call ----------

  guildTransport(guild: GuildState, channelId: string): CallTransport {
    return {
      kind: 'guild',
      scopeId: guild.id,
      channelId,
      connId: () => guild.connId,
      members: () => guild.voiceIn(channelId),
      join: (muted, deafened, back) => guild.send({ t: 'voice.join', channelId, muted, deafened, ...back }),
      leave: () => void guild.send({ t: 'voice.leave' }),
      update: (state) => void guild.send({ t: 'voice.update', ...state }),
      signal: (to, data) => guild.send({ t: 'rtc.signal', to, data }),
    }
  }

  /** `answering`: atendendo uma ligação (se ela acabou enquanto o microfone abria, não liga de volta). */
  private dmTransport(home: HomeState, channelId: string, video: boolean, answering = false): CallTransport {
    return {
      kind: 'dm',
      scopeId: channelId,
      channelId,
      connId: () => home.connId,
      members: () => home.calls[channelId]?.members ?? [],
      join: (muted, deafened, back) => {
        // Voltando (a conexão caiu e a chamada continuou): entra como estava, nunca liga de novo.
        if (back) return home.send({ t: 'call.answer', channelId, accept: true, state: { muted, deafened, ...back } })
        const live = home.calls[channelId]?.members.length
        if (live) return home.send({ t: 'call.answer', channelId, accept: true, state: { muted, deafened, sharing: false, camera: false } })
        // Atendi, mas quem ligou desistiu enquanto o microfone abria: avisa, em vez de ligar pra ele.
        if (answering) {
          this.toast(m.lib.client.callOver, 'info')
          return false
        }
        // Já entra mutado, se for o caso (antes ia num `call.update` que às vezes chegava antes da ligação).
        const ok = home.send({ t: 'call.ring', channelId, video, state: { muted, deafened } })
        // Servidor antigo (sem o `state` do call.ring): manda o mudo logo depois, como antes.
        if (ok && (muted || deafened)) home.send({ t: 'call.update', channelId, muted, deafened, sharing: false, camera: false })
        return ok
      },
      leave: () => void home.send({ t: 'call.hangup', channelId }),
      update: (state) => void home.send({ t: 'call.update', channelId, ...state }),
      signal: (to, data) => home.send({ t: 'call.signal', channelId, to, data }),
    }
  }

  joinVoice(guildId: string, channelId: string) {
    const guild = this.guilds[guildId]
    if (!guild) return
    this.rejoinSaved = null
    this.stopRinging()
    this.call.join(this.guildTransport(guild, channelId))
  }

  /** Liga pra alguém (ou entra na chamada que já está rolando na conversa). */
  async startDmCall(channelId: string, video = false) {
    const home = this.home
    if (!home) return
    this.rejoinSaved = null
    const ringing = !home.calls[channelId]?.members.length
    await this.call.join(this.dmTransport(home, channelId, video))
    if (ringing && this.call.dmId === channelId) {
      // Um "chamando…" só (ligar pra outra pessoa no meio troca, em vez de somar).
      this.stopRingback()
      playSound('ringback')
      this.ringbackTimer = setInterval(() => playSound('ringback'), 3000)
      this.ringbackFor = channelId
    }
    if (video && this.call.dmId === channelId && !this.call.camera) await this.call.toggleCamera()
  }

  async acceptCall() {
    const incoming = this.incomingCall
    if (!incoming || !this.home) return
    this.stopRinging()
    this.navigate({ kind: 'dm', channelId: incoming.channelId })
    await this.call.join(this.dmTransport(this.home, incoming.channelId, incoming.video, true))
  }

  declineCall() {
    const incoming = this.incomingCall
    if (!incoming) return
    this.stopRinging()
    this.home?.send({ t: 'call.answer', channelId: incoming.channelId, accept: false })
  }

  /**
   * Dá pra ligar câmera e tela nesta call? Na sala de um servidor depende da permissão "Vídeo"
   * do canal: sem ela o servidor não mostra a faixa pra ninguém, e até a 1.17 a câmera ligava do
   * mesmo jeito (luz acesa, vídeo saindo, ninguém vendo).
   */
  get canVideo(): boolean {
    const { guildId, channelId } = this.call
    if (!guildId || !channelId) return true
    return this.guilds[guildId]?.can(channelId, P.VIDEO) ?? true
  }

  /** Liga ou desliga a câmera. No computador, com mais de uma, pergunta qual antes. */
  async toggleCamera() {
    const call = this.call
    if (call.camera) return call.toggleCamera()
    if (!this.canVideo) return void this.toast(m.app.dock.noVideo, 'info')
    if (!this.platform?.mobile && namedDevices((await listDevices()).cameras).length > 1) return void (ui.camera = true)
    await call.toggleCamera()
    if (call.camera) this.view = 'call'
  }

  leaveCall() {
    this.stopRingback()
    this.call.leave()
    if (this.view !== 'chat') this.view = 'chat'
  }

  // ---------- Servidores ----------

  /** Cria um servidor e abre ele assim que a conexão pessoal confirmar. */
  async createGuild(name: string): Promise<GuildInfo | null> {
    if (!this.api) return null
    const info = await this.api.createGuild(name)
    this.openWhenJoined = info.id
    if (this.guilds[info.id]) this.guildJoined(info)
    return info
  }

  async joinInvite(code: string) {
    if (!this.api) return
    const info = await this.api.joinInvite(inviteCode(code))
    this.pendingInvite = null
    if (this.guilds[info.id]) this.openGuild(info.id)
    else this.openWhenJoined = info.id
  }

  async leaveGuild(guildId: string) {
    await this.api?.leaveGuild(guildId)
    this.dropGuild(guildId)
  }

  // ---------- Atalhos e app ----------

  /** Atalho (global ou da janela), item da bandeja ou `resenha --action=...`. */
  runAction(action: ShortcutAction) {
    // Atalho global e o da janela podem disparar juntos: ignora a repetição imediata.
    if (Date.now() - (this.lastAction[action] ?? 0) < 250) return
    this.lastAction[action] = Date.now()
    switch (action) {
      case 'toggle-mute':
        return this.call.toggleMute()
      case 'toggle-deafen':
        return this.call.toggleDeafen()
      case 'leave-call':
        return this.leaveCall()
      case 'toggle-share':
        if (this.call.sharing) return this.call.stopShare()
        if (this.call.channelId && !this.canVideo) return this.toast(m.app.dock.noVideo, 'info')
        if (!this.call.channelId) return
        // O atalho vale com o app na bandeja: sem mostrar a janela, a escolha da tela abria escondida.
        if (!document.hasFocus()) window.resenha.showWindow()
        ui.share = true
        return
    }
  }

  async setDesktop(patch: Partial<DesktopPrefs>) {
    const { prefs, failed } = await window.resenha.desktop.set($state.snapshot(patch) as Partial<DesktopPrefs>)
    this.desktop = prefs
    this.syncTalk(failed)
    return failed
  }

  /**
   * Apertar pra falar vale quando tem tecla escolhida num sistema que avisa a tecla subindo.
   * Tecla recusada pelo sistema não abre o microfone (ele fica fechado, e a call avisa): cair
   * pro microfone sempre aberto pegaria de surpresa quem conta com a tecla.
   */
  private syncTalk(failed?: ShortcutId[]) {
    if (failed) {
      this.shortcutFailures = failed
      this.call.talkBroken = failed.includes('push-to-talk')
    }
    this.call.setPushToTalk(!!this.platform?.pushToTalk && !!this.desktop?.shortcuts['push-to-talk'])
  }
}

export const client = new Client()

// Só no build do e2e: o teste lê o som que chega do bot do Spotify (as conexões não aparecem na tela).
if (import.meta.env.VITE_E2E === '1') (window as unknown as { __call: Call }).__call = client.call
