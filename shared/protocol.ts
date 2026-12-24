// Tipos trocados entre o app e o servidor (HTTP e WebSocket).
// Importado pelos dois lados por caminho relativo, então só pode ter tipos e
// constantes puras, sem dependência de Node, DOM ou Workers.
//
// Compatibilidade: o app 0.5 ainda fala com o servidor do grupo ("main") por
// /ws. Tudo que existia na 0.5 continua com o mesmo nome e formato; o que é
// novo é campo ou mensagem a mais, que a 0.5 simplesmente ignora.

export const MAX_MESSAGE_LENGTH = 4000
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
/** Anexos numa mensagem só (o que passar disso o servidor ignora). */
export const MAX_ATTACHMENTS = 10
export const HISTORY_PAGE = 50
export const MAX_REACTIONS_PER_MESSAGE = 20
export const MAX_PINS_PER_CHANNEL = 50
export const MAX_GUILDS_PER_USER = 100
export const MAX_MAP_PINS = 200
export const MAX_MAP_PIN_LABEL = 60
/** Enquete: de 2 a 10 opções; a pergunta é o texto da mensagem (até 300 caracteres). */
export const MIN_POLL_OPTIONS = 2
export const MAX_POLL_OPTIONS = 10
export const MAX_POLL_OPTION_LENGTH = 80
export const MAX_POLL_QUESTION_LENGTH = 300
/** Prazos que o app oferece, em horas (0 = fica aberta até alguém encerrar). */
export const POLL_HOURS = [0, 1, 4, 8, 24, 72, 168] as const
/** O que o app pode registrar como incidente (`t: 'incident'`); vai pro registro como `app:<tipo>`. */
export const APP_INCIDENTS = ['signal-loop', 'send-limit', 'reconnect-loop'] as const
export type AppIncident = (typeof APP_INCIDENTS)[number]

// ---------- Permissões (bits) ----------

export const P = {
  VIEW_CHANNEL: 1 << 0,
  SEND_MESSAGES: 1 << 1,
  ATTACH_FILES: 1 << 2,
  ADD_REACTIONS: 1 << 3,
  MENTION_EVERYONE: 1 << 4,
  /** Apagar e fixar mensagens dos outros. */
  MANAGE_MESSAGES: 1 << 5,
  READ_HISTORY: 1 << 6,
  CONNECT: 1 << 7,
  SPEAK: 1 << 8,
  /** Câmera e compartilhar tela. */
  VIDEO: 1 << 9,
  MUTE_MEMBERS: 1 << 10,
  DEAFEN_MEMBERS: 1 << 11,
  MOVE_MEMBERS: 1 << 12,
  CREATE_INVITE: 1 << 13,
  CHANGE_NICKNAME: 1 << 14,
  MANAGE_NICKNAMES: 1 << 15,
  KICK_MEMBERS: 1 << 16,
  BAN_MEMBERS: 1 << 17,
  MANAGE_CHANNELS: 1 << 18,
  MANAGE_ROLES: 1 << 19,
  MANAGE_GUILD: 1 << 20,
  VIEW_AUDIT_LOG: 1 << 21,
  ADMINISTRATOR: 1 << 22,
  /** Castigo: tirar alguém de falar/escrever por um tempo. */
  MODERATE_MEMBERS: 1 << 23,
} as const

export type PermissionName = keyof typeof P
export const ALL_PERMISSIONS = Object.values(P).reduce((a, b) => a | b, 0)

/** O que todo mundo pode por padrão num servidor novo (cargo @everyone). */
export const DEFAULT_PERMISSIONS =
  P.VIEW_CHANNEL |
  P.SEND_MESSAGES |
  P.ATTACH_FILES |
  P.ADD_REACTIONS |
  P.READ_HISTORY |
  P.CONNECT |
  P.SPEAK |
  P.VIDEO |
  P.CREATE_INVITE |
  P.CHANGE_NICKNAME

export function has(permissions: number, bit: number): boolean {
  return (permissions & P.ADMINISTRATOR) !== 0 || (permissions & bit) === bit
}

// ---------- Identidade ----------

/** Perfil público de uma pessoa. */
export interface User {
  id: string
  /** Nome de usuário, único (letras minúsculas, números, _ e .). */
  username: string
  /** Nome de exibição. */
  name: string
  /** Id da imagem (servida em /media/<id>), ou null. */
  avatar: string | null
  bio: string
  /** Cor do perfil, 0xRRGGBB. */
  accent: number | null
  /** No contexto de um servidor: pode administrar (compat 0.5 e atalho pro app). */
  admin: boolean
  /** Conta excluída: aparece como "Usuário excluído". */
  deleted?: boolean
  /** Personalização do perfil (só vem quando tem alguma coisa). */
  style?: ProfileStyle
}

/**
 * Personalização do perfil. Campo ausente = padrão. As molduras, efeitos e
 * fontes são embutidos no app: aqui vai só o id de cada um.
 */
export interface ProfileStyle {
  /** Imagem do topo do cartão (id em /media). Muda só por /api/me/banner. */
  banner?: string
  /** Quadro parado da foto animada (id em /media), pras listas. Muda junto com a foto. */
  avatarStill?: string
  /** Tema do cartão: [principal, destaque], 0xRRGGBB (sempre duas). */
  theme?: number[]
  pronouns?: string
  decoration?: Decoration
  effect?: ProfileEffect
  nameFont?: NameFont
  nameEffect?: NameEffect
  /**
   * Posto pelo servidor, nunca pelo app (selo, som de entrada, exclusivos):
   * 'founder' é o dono do Resenha, 'pioneer' a primeira pessoa que chegou depois dele.
   */
  badge?: Badge
}

export const BADGES = ['founder', 'pioneer'] as const
export type Badge = (typeof BADGES)[number]

export const DECORATIONS = ['neon', 'aurora', 'headset', 'stars', 'flames', 'flowers', 'crown', 'cat', 'founder', 'pioneer'] as const
export type Decoration = (typeof DECORATIONS)[number]
export const PROFILE_EFFECTS = ['confetti', 'snow', 'sparkles', 'hearts', 'bubbles', 'fireflies'] as const
export type ProfileEffect = (typeof PROFILE_EFFECTS)[number]
export const NAME_FONTS = ['serif', 'rounded', 'script', 'pixel'] as const
export type NameFont = (typeof NAME_FONTS)[number]
export const NAME_EFFECTS = ['gradient', 'neon', 'holo', 'horizon'] as const
export type NameEffect = (typeof NAME_EFFECTS)[number]

/** Moldura e efeito de nome exclusivos: de quem é cada um (o servidor recusa pros outros). */
export const EXCLUSIVE_DECORATIONS: Partial<Record<Decoration, Badge>> = { founder: 'founder', pioneer: 'pioneer' }
export const EXCLUSIVE_NAME_EFFECTS: Partial<Record<NameEffect, Badge>> = { holo: 'founder', horizon: 'pioneer' }

/** O que o app manda no PATCH /api/me: null (ou texto vazio) volta pro padrão. */
export type ProfileStylePatch = {
  [K in 'theme' | 'pronouns' | 'decoration' | 'effect' | 'nameFont' | 'nameEffect']?: ProfileStyle[K] | null
}

export const MAX_PRONOUNS = 40
/** Foto parada (WebP 256 px que o app gera). */
export const MAX_AVATAR_BYTES = 512 * 1024
/** Foto animada (GIF/WebP) e banner: uma linha do SQLite do DO aguenta até 2 MB. */
export const MAX_ANIMATED_BYTES = 1536 * 1024
export const MAX_BANNER_BYTES = 1536 * 1024

/** O dono da conta vê mais coisas sobre si. */
export interface Me extends User {
  /** Dono da plataforma (painel de administração). */
  staff: boolean
  /** Pode passar uma sala de voz pelo Cloudflare (o dono, ou quem ele liberou na Plataforma). */
  relay?: boolean
  dmPolicy: DmPolicy
  createdAt: number
}

/** Quem pode me mandar mensagem privada. */
export type DmPolicy = 'everyone' | 'servers' | 'friends'

export type Status = 'online' | 'idle' | 'dnd' | 'invisible'
/** O que os outros veem (invisível aparece como offline). */
export type VisibleStatus = 'online' | 'idle' | 'dnd' | 'offline'

export interface Presence {
  status: VisibleStatus
  /** Status personalizado ("jogando…", "estudando"). */
  text: string | null
}

// ---------- Servidores ----------

export interface GuildInfo {
  id: string
  name: string
  icon: string | null
  ownerId: string
}

export interface Role {
  id: string
  name: string
  color: number | null
  /** Maior = mais alto. @everyone é sempre 0 e tem o id do servidor. */
  position: number
  permissions: number
  /** Aparece separado na lista de membros. */
  hoist: boolean
  mentionable: boolean
}

export interface Member {
  userId: string
  nick: string | null
  roles: string[]
  joinedAt: number
  /** Castigo até (ms) — não fala nem escreve até lá. */
  timeoutUntil: number | null
  /** Mutado/ensurdecido por moderador (vale em todos os canais de voz do servidor). */
  serverMuted: boolean
  serverDeafened: boolean
}

export type ChannelKind = 'text' | 'voice' | 'category'

/** Canal lido de um print do Discord (importar a estrutura). */
export interface ImportedChannel {
  name: string
  kind: 'text' | 'voice'
}

/** Estrutura lida de um print do Discord: canais sem categoria e as categorias, na ordem. */
export interface ImportedStructure {
  /** Nome do servidor no print (pra sugerir o nome de um servidor novo). */
  server: string | null
  channels: ImportedChannel[]
  categories: { name: string; channels: ImportedChannel[] }[]
}

export interface Overwrite {
  /** Id do cargo ou da pessoa. */
  id: string
  type: 'role' | 'member'
  allow: number
  deny: number
}

export interface Channel {
  id: string
  name: string
  kind: ChannelKind
  position: number
  /** Categoria em que está (null = solto no topo). */
  parentId: string | null
  topic: string
  /** Vazio = herda da categoria. */
  overwrites: Overwrite[]
  /** Voz: máximo de pessoas (0 = sem limite). */
  userLimit: number
  /** Texto: segundos entre mensagens da mesma pessoa (0 = livre). */
  slowmode: number
  /**
   * Voz: a mídia da sala passa pelo Cloudflare (voz e câmera pelo TURN, tela pelo SFU)
   * em vez de ir direto entre os PCs. Só o dono do Resenha liga (gasta a cota do mês).
   */
  relay?: boolean
}

export interface Invite {
  code: string
  guildId: string
  inviterId: string
  createdAt: number
  expiresAt: number | null
  maxUses: number | null
  uses: number
}

export interface InvitePreview {
  code: string
  guild: GuildInfo
  memberCount: number
  inviter: User | null
}

export interface Ban {
  userId: string
  reason: string
  actorId: string
  createdAt: number
  user: User | null
}

export type AuditAction =
  | 'guild.update'
  | 'channel.create'
  | 'channel.update'
  | 'channel.delete'
  | 'role.create'
  | 'role.update'
  | 'role.delete'
  | 'member.roles'
  | 'member.nick'
  | 'member.kick'
  | 'member.ban'
  | 'member.unban'
  | 'member.timeout'
  | 'member.voice'
  | 'message.delete'
  | 'message.pin'
  | 'invite.create'
  | 'invite.delete'

export interface AuditEntry {
  id: string
  actorId: string
  action: AuditAction
  targetId: string | null
  /** Detalhes legíveis (nome antigo/novo, motivo…). */
  detail: string
  createdAt: number
}

// ---------- Mensagens ----------

export interface Attachment {
  id: string
  name: string
  size: number
  type: string
  /** Caminho assinado relativo ao servidor. */
  url: string
  /** Imagem/vídeo: tamanho em pixels (o app reserva o espaço e a rolagem não pula). */
  width?: number | null
  height?: number | null
}

/** Prévia de link, montada pelo servidor (o app nunca acessa o site). */
export interface Embed {
  url: string
  title: string
  description: string
  siteName: string
  /** Imagem já passando pelo servidor (proxy assinado), ou null. */
  image: string | null
}

export interface Reaction {
  emoji: string
  userIds: string[]
}

/**
 * Enquete numa mensagem de servidor. A pergunta é o `content` da mensagem (app antigo mostra
 * só ela); os votos são abertos, como as reações.
 */
export interface Poll {
  options: PollOption[]
  /** Dá pra marcar mais de uma opção. */
  multiple: boolean
  /** Fecha sozinha nessa hora (ms); null = só quando alguém encerrar. */
  closesAt: number | null
  /** Encerrada antes da hora por quem criou (ou por quem modera as mensagens). */
  closed: boolean
}

export interface PollOption {
  text: string
  /** Quem votou nela, na ordem. */
  userIds: string[]
}

/** O que o app manda pra criar uma enquete (junto do `chat.send`, com a pergunta no `content`). */
export interface NewPoll {
  options: string[]
  multiple: boolean
  /** Um dos `POLL_HOURS`. */
  hours: number
}

export interface MessageRef {
  id: string
  authorId: string
  /** Começo do texto, pra mostrar na resposta. */
  content: string
}

export interface Message {
  id: string
  channelId: string
  authorId: string
  content: string
  createdAt: number
  editedAt: number | null
  attachments: Attachment[]
  replyTo: MessageRef | null
  reactions: Reaction[]
  /** Ids de pessoas mencionadas (o servidor extrai de <@id>). */
  mentions: string[]
  mentionRoles: string[]
  mentionEveryone: boolean
  pinned: boolean
  embeds: Embed[]
  /** Só vem quando a mensagem é uma enquete. */
  poll?: Poll
}

/** Até onde cada pessoa leu em cada canal, e quantas menções ainda não viu. */
export interface ReadState {
  channelId: string
  lastReadId: string | null
  mentions: number
}

export type NotifyLevel = 'all' | 'mentions' | 'none'

export interface NotifySettings {
  /** Do servidor inteiro. */
  level: NotifyLevel
  /** Silenciado até (ms), ou null. */
  mutedUntil: number | null
  /** Por canal: sobrescreve o do servidor. */
  channels: Record<string, { level: NotifyLevel | null; mutedUntil: number | null }>
}

// ---------- Voz ----------

/** Uma conexão (aba/instância do app) dentro de um canal de voz. */
export interface VoiceMember {
  connId: string
  userId: string
  channelId: string
  muted: boolean
  deafened: boolean
  sharing: boolean
  camera: boolean
  /** Mutado/ensurdecido por moderador: quem recebe não toca o áudio. */
  serverMuted?: boolean
  serverDeafened?: boolean
  /** Essa conexão pôs o Spotify na call (o bot aparece logo abaixo dela), e o que está tocando. */
  music?: MusicStatus | null
}

/**
 * O bot do Spotify de alguém da call: o que aparece pra todo mundo do servidor
 * na lista do canal de voz. O resto (capa, fila, controles) vai direto entre
 * os apps de quem está na call, pelo canal de dados `music`.
 */
export interface MusicStatus {
  /** Música tocando (vazio: nada carregado ainda). */
  title: string
  artist: string
  playing: boolean
}

// ---------- Mapa compartilhado (um por servidor) ----------

/** O lugar que todo mundo vê: centro em graus, zoom, rotação e inclinação (graus). */
export interface MapView {
  lng: number
  lat: number
  zoom: number
  bearing: number
  pitch: number
}

/** Onde alguém está olhando no Street View (pros outros verem e irem junto). */
export interface StreetSpot {
  lng: number
  lat: number
  /** Pra onde está virado, em graus (0 = norte). */
  heading: number
}

/** Uma conexão (instância do app) com o mapa aberto. */
export interface MapViewer {
  connId: string
  userId: string
  /** Está no Street View, nesse lugar. */
  street?: StreetSpot | null
}

/** Marcador que fica no mapa até alguém apagar. */
export interface MapPin {
  id: string
  authorId: string
  lng: number
  lat: number
  label: string
  /** 0xRRGGBB */
  color: number
  createdAt: number
}

// ---------- Sinalização WebRTC (repassada pelo servidor sem olhar) ----------

// Cópias mínimas dos tipos do DOM, porque o servidor não tem os tipos de WebRTC.
export interface SessionDescription {
  type: 'offer' | 'answer' | 'pranswer' | 'rollback'
  sdp?: string
}

export interface IceCandidate {
  candidate?: string
  sdpMid?: string | null
  sdpMLineIndex?: number | null
  usernameFragment?: string | null
}

/** O que cada faixa é: voz, tela (vídeo e som), câmera ou o som do Spotify de quem pôs o bot. */
export type StreamKind = 'mic' | 'screen' | 'camera' | 'music'

export type SignalData = (
  | {
      kind: 'description'
      description: SessionDescription
      /** streamId -> o que é, pra quem recebe saber qual faixa é mic, tela, câmera ou o Spotify. */
      streams: Record<string, StreamKind>
    }
  | { kind: 'candidate'; candidate: IceCandidate | null }
  /** `again` (1.19): larga e pede de novo em seguida, pra zerar o atraso. Quem compartilha não conta como saída. */
  | { kind: 'watch'; again?: boolean }
  | { kind: 'unwatch'; again?: boolean }
  /**
   * Quem compartilha passou a tela pelo SFU do Cloudflare (2 ou mais assistindo):
   * de onde puxar. `session: null` = voltou pra conexão direta.
   */
  | { kind: 'screen-sfu'; session: string | null; video?: string; audio?: string | null }
  /** Quem assiste conseguiu (ou não) puxar a tela do SFU: se sim, a cópia direta pode parar. */
  | { kind: 'screen-sfu-reply'; ok: boolean }
) & {
  /**
   * Id da RTCPeerConnection de quem manda e o da de quem recebe, até onde quem
   * manda sabe (null = ainda não conhece). Se um dos lados recriou a conexão
   * (reconectou sem conseguir retomar), o outro percebe e recria a dele também.
   */
  pc?: string
  ack?: string | null
}

// ---------- HTTP ----------

export interface AuthResponse {
  token: string
  user: Me
}

export interface StatusResponse {
  /** Compat 0.5: true = cadastro só com convite. */
  needsInvite: boolean
  signup: 'invite' | 'open'
  /** Chave pública do Turnstile, quando o cadastro aberto usa anti-robô. */
  turnstileSiteKey: string | null
}

export interface SessionInfo {
  id: string
  device: string
  country: string | null
  createdAt: number
  lastSeenAt: number
  current: boolean
}

export interface ApiError {
  error: string
}

// ---------- WebSocket do servidor (Guild): app -> servidor ----------

export type ClientMessage =
  /**
   * Primeira mensagem da conexão: o token vai aqui, nunca na URL (URL vai parar em log).
   * O status já vai junto, pra quem está invisível não aparecer online nem por um instante.
   */
  | {
      t: 'auth'
      token: string
      status?: Status
      text?: string | null
      /** Chave desta instância do app, a mesma em toda reconexão: o connId sai dela e a call continua. */
      key?: string
      /** Versão do app (1.17+; quem manda também entende o fechamento 4008, ver `CLOSE_PAUSE`). */
      version?: string
      platform?: string
      /**
       * A sala de voz deste servidor em que o app está (null: nenhuma), desde a 1.18. Se o app saiu
       * da call com a conexão caída (o `voice.leave` não chegou), a conexão que volta não é posta
       * de novo nela. Sem o campo (app antigo), a call é retomada como antes.
       */
      voice?: string | null
    }
  /** `auto`: ausente automático (sem mexer no PC) — não muda o status escolhido. */
  | { t: 'presence'; status: Status; text: string | null; auto?: boolean }
  | {
      t: 'chat.send'
      channelId: string
      content: string
      attachmentIds: string[]
      nonce: string
      replyTo?: string | null
      /** Enquete: o `content` é a pergunta (obrigatório) e não vai anexo. */
      poll?: NewPoll
    }
  /** Meu voto numa enquete: as opções marcadas (índices); vazio tira o voto. */
  | { t: 'chat.vote'; id: string; options: number[] }
  /** Encerra uma enquete antes da hora (quem criou, ou quem pode apagar mensagens dos outros). */
  | { t: 'chat.poll.close'; id: string }
  | { t: 'chat.edit'; id: string; content: string }
  | { t: 'chat.delete'; id: string }
  | { t: 'chat.history'; reqId: string; channelId: string; before?: string; around?: string }
  | { t: 'chat.react'; id: string; emoji: string; on: boolean }
  | { t: 'chat.pin'; id: string; on: boolean }
  | { t: 'chat.pins'; reqId: string; channelId: string }
  | { t: 'chat.search'; reqId: string; query: string; channelId?: string; authorId?: string; before?: string }
  | { t: 'chat.ack'; channelId: string; messageId: string }
  | { t: 'typing'; channelId: string }
  | {
      t: 'channel.create'
      name: string
      kind: ChannelKind
      parentId?: string | null
      overwrites?: Overwrite[]
    }
  | { t: 'channel.rename'; id: string; name: string }
  | {
      t: 'channel.update'
      id: string
      name?: string
      topic?: string
      parentId?: string | null
      overwrites?: Overwrite[]
      /** Copia as permissões da categoria (volta a ficar "sincronizado"). */
      syncWithCategory?: boolean
      userLimit?: number
      slowmode?: number
      /** Só o dono do Resenha: a sala de voz passa (ou deixa de passar) pelo Cloudflare. */
      relay?: boolean
    }
  /** Nova ordem: lista completa de [id, posição, categoria]. */
  | { t: 'channel.reorder'; order: { id: string; position: number; parentId: string | null }[] }
  /** Cria de uma vez a estrutura lida de um print do Discord (depois de a pessoa conferir). */
  | { t: 'channel.import'; structure: ImportedStructure }
  | { t: 'channel.delete'; id: string }
  | { t: 'guild.update'; name?: string; icon?: string | null }
  /** Só o dono: passa o servidor pra outra pessoa. */
  | { t: 'guild.transfer'; userId: string }
  | { t: 'role.create'; name: string }
  | {
      t: 'role.update'
      id: string
      name?: string
      color?: number | null
      permissions?: number
      hoist?: boolean
      mentionable?: boolean
    }
  | { t: 'role.reorder'; order: string[] }
  | { t: 'role.delete'; id: string }
  | { t: 'member.roles'; userId: string; roles: string[] }
  | { t: 'member.nick'; userId: string; nick: string | null }
  | { t: 'member.kick'; userId: string; reason: string }
  | { t: 'member.ban'; userId: string; reason: string; deleteMessages: boolean }
  | { t: 'member.unban'; userId: string }
  | { t: 'member.timeout'; userId: string; minutes: number; reason: string }
  | {
      t: 'member.voice'
      userId: string
      serverMuted?: boolean
      serverDeafened?: boolean
      disconnect?: boolean
      moveTo?: string
    }
  | { t: 'bans.list'; reqId: string }
  | { t: 'audit.list'; reqId: string; before?: string }
  /** `nonce`: volta no `invite.created` (ou no `error`) pra saber de qual pedido é. */
  | { t: 'invite.create'; maxAge?: number | null; maxUses?: number | null; nonce?: string }
  | { t: 'invites.list'; reqId: string }
  | { t: 'invite.delete'; code: string }
  | { t: 'notify.update'; settings: NotifySettings }
  /** `sharing`/`camera`: voltando depois de o servidor perder a call (tudo numa mensagem só, sem piscar). */
  | {
      t: 'voice.join'
      channelId: string
      muted: boolean
      deafened: boolean
      sharing?: boolean
      camera?: boolean
      music?: MusicStatus | null
    }
  | { t: 'voice.leave' }
  | { t: 'voice.update'; muted: boolean; deafened: boolean; sharing: boolean; camera?: boolean; music?: MusicStatus | null }
  | { t: 'rtc.signal'; to: string; data: SignalData }
  /** Abriu o mapa: passa a receber a vista, os cursores e os marcadores (responde com `map.state`). */
  | { t: 'map.join' }
  | { t: 'map.leave' }
  /** Mexeu no mapa: todo mundo que está nele vai junto. */
  | { t: 'map.view'; view: MapView }
  /** Onde está o mouse no mapa (null: saiu de cima dele). */
  | { t: 'map.cursor'; lng: number | null; lat: number | null }
  | { t: 'map.pin.add'; lng: number; lat: number; label: string; color: number }
  /** Abriu (ou fechou, com null) o Street View: os outros veem onde e podem ir junto. */
  | { t: 'map.street'; at: StreetSpot | null }
  | { t: 'map.pin.remove'; id: string }

// ---------- WebSocket do servidor (Guild): servidor -> app ----------

export type ServerMessage =
  | {
      t: 'ready'
      /** Compat 0.5: `me.admin` = pode administrar este servidor. */
      me: User
      connId: string
      /** Perfis de todos os membros (compat 0.5: `users`). */
      users: User[]
      channels: Channel[]
      voice: VoiceMember[]
      /** Ids de quem está online (compat 0.5). */
      online: string[]
      guild?: GuildInfo
      roles?: Role[]
      members?: Member[]
      presences?: Record<string, Presence>
      /** Minhas permissões efetivas por canal (o app só mostra o que pode fazer). */
      permissions?: Record<string, number>
      readStates?: ReadState[]
      /** Último id de mensagem de cada canal de texto (pra saber o que tem de novo). */
      lastMessageIds?: Record<string, string>
      notify?: NotifySettings
      /** A conexão anterior (mesma chave) ainda estava na call: voltou nela sem ninguém perceber. */
      resumed?: boolean
      /** Quem está com o mapa do servidor aberto agora. */
      mapViewers?: MapViewer[]
    }
  | { t: 'chat.message'; message: Message; nonce?: string }
  | { t: 'chat.edited'; message: Message }
  /** `last`: a mensagem mais nova que sobrou no canal (null: nenhuma). */
  | { t: 'chat.deleted'; id: string; channelId: string; last?: string | null }
  | {
      t: 'chat.history'
      reqId: string
      channelId: string
      messages: Message[]
      hasMore: boolean
      hasNewer?: boolean
    }
  | { t: 'chat.reactions'; id: string; channelId: string; reactions: Reaction[] }
  /** Alguém votou, ou a enquete foi encerrada. */
  | { t: 'chat.poll'; id: string; channelId: string; poll: Poll }
  | { t: 'chat.pins'; reqId: string; channelId: string; messages: Message[] }
  | { t: 'chat.search'; reqId: string; messages: Message[]; total: number }
  | { t: 'read.state'; state: ReadState }
  | { t: 'typing'; channelId: string; userId: string }
  | { t: 'channel.upsert'; channel: Channel }
  | { t: 'channel.removed'; id: string }
  | { t: 'channels.reordered'; channels: Channel[] }
  | { t: 'guild.updated'; guild: GuildInfo }
  | { t: 'roles'; roles: Role[] }
  | { t: 'member.upsert'; member: Member; user: User }
  | { t: 'member.removed'; userId: string }
  | { t: 'permissions'; permissions: Record<string, number> }
  | { t: 'user.upsert'; user: User }
  | { t: 'presence'; userId: string; online: boolean; presence?: Presence }
  | { t: 'voice.state'; members: VoiceMember[] }
  /** Um moderador me tirou da call ou me moveu de canal. */
  | { t: 'voice.forced'; channelId: string | null }
  | { t: 'rtc.signal'; from: string; data: SignalData }
  | { t: 'invite.created'; code: string; invite?: Invite; nonce?: string }
  | { t: 'invites.list'; reqId: string; invites: Invite[] }
  | { t: 'bans.list'; reqId: string; bans: Ban[] }
  | { t: 'audit.list'; reqId: string; entries: AuditEntry[]; hasMore: boolean }
  | { t: 'notify.settings'; settings: NotifySettings }
  /** Resposta ao `map.join`: a última vista do servidor (null: ninguém mexeu ainda), os marcadores e quem está lá. */
  | { t: 'map.state'; view: MapView | null; pins: MapPin[]; viewers: MapViewer[] }
  /** Pra todo mundo do servidor (a lista de canais mostra quem está no mapa). */
  | { t: 'map.viewers'; viewers: MapViewer[] }
  /** Só pra quem está no mapa, daqui pra baixo. */
  | { t: 'map.view'; view: MapView; connId: string; userId: string }
  | { t: 'map.cursor'; connId: string; userId: string; lng: number | null; lat: number | null }
  | { t: 'map.pin'; pin: MapPin }
  | { t: 'map.pin.removed'; id: string }
  /**
   * `nonce`: o erro é de uma mensagem enviada (o app devolve o texto pro campo). `reqId`: de um
   * pedido que espera resposta (o app desiste na hora, sem esperar o tempo-limite).
   */
  | { t: 'error'; message: string; nonce?: string; reqId?: string }

// ---------- WebSocket pessoal (Home): DMs, amigos, status ----------

export interface Friend {
  user: User
  /** friends = amigos; incoming/outgoing = pedido recebido/enviado. */
  state: 'friends' | 'incoming' | 'outgoing'
  since: number
}

export interface DmChannel {
  id: string
  /** A outra pessoa. */
  user: User
  lastMessageId: string | null
  lastMessageAt: number | null
  unread: number
  lastReadId: string | null
}

export type HomeClientMessage =
  | {
      t: 'auth'
      token: string
      status?: Status
      text?: string | null
      /** Chave desta instância do app (igual à do servidor): o connId sai dela. */
      key?: string
      /** Conversa da chamada privada em que o app estava: o `ready` traz como ela está agora. */
      call?: string
      /** App do celular: não segura o push (só o computador com a pessoa olhando segura). */
      mobile?: boolean
      /** Computador: a pessoa está olhando o app agora (ver `attention`). */
      attention?: boolean
      /** Versão do app e o sistema ('linux', 'windows', 'android'…): o dono vê em Plataforma → Contas. */
      version?: string
      platform?: string
    }
  | { t: 'presence'; status: Status; text: string | null; auto?: boolean }
  /**
   * Celular: o token do push (Firebase) deste aparelho, o idioma dos avisos e se eles mostram o
   * texto da mensagem; `token: null` desliga. Vale até a sessão acabar (sair, ou encerrada).
   */
  | { t: 'push.token'; token: string | null; locale?: 'pt' | 'en' | 'es'; preview?: boolean }
  /**
   * Computador: a pessoa está (ou deixou de estar) olhando o app: janela em foco e mexida nos
   * últimos 2 minutos. Enquanto alguma conexão do computador está assim, o celular não recebe push.
   */
  | { t: 'attention'; on: boolean }
  /** Celular: manda um aviso de teste pra este aparelho daqui a 5 s (o tempo de sair do app). */
  | { t: 'push.test' }
  /**
   * Um freio do próprio app disparou (ex.: sinalização da call em laço): vai pro registro de
   * incidentes do dono (Plataforma). Só contagens e ids opacos no `detail` (até 1000 caracteres),
   * nada de SDP, candidato ou IP; no máximo um a cada 10 min por conexão.
   */
  | { t: 'incident'; kind: AppIncident; detail: string }
  | { t: 'dm.open'; userId: string; reqId: string }
  | {
      t: 'dm.send'
      channelId: string
      content: string
      attachmentIds: string[]
      nonce: string
      replyTo?: string | null
    }
  | { t: 'dm.edit'; channelId: string; id: string; content: string }
  | { t: 'dm.delete'; channelId: string; id: string }
  /** `around`: pular pra uma mensagem antiga (resposta citada, fixada), como no servidor. */
  | { t: 'dm.history'; reqId: string; channelId: string; before?: string; around?: string }
  | { t: 'dm.react'; channelId: string; id: string; emoji: string; on: boolean }
  | { t: 'dm.ack'; channelId: string; messageId: string }
  | { t: 'dm.typing'; channelId: string }
  | { t: 'dm.close'; channelId: string }
  /** `state`: como entra (mutado, com câmera), pra quem atende já ver certo. */
  | { t: 'call.ring'; channelId: string; video: boolean; state?: { muted: boolean; deafened: boolean; camera?: boolean } }
  /** `state`: voltando depois de a conexão cair (mutado, tela e câmera como estavam). */
  | {
      t: 'call.answer'
      channelId: string
      accept: boolean
      state?: { muted: boolean; deafened: boolean; sharing: boolean; camera: boolean; music?: MusicStatus | null }
    }
  | { t: 'call.hangup'; channelId: string }
  | {
      t: 'call.update'
      channelId: string
      muted: boolean
      deafened: boolean
      sharing: boolean
      camera: boolean
      music?: MusicStatus | null
    }
  | { t: 'call.signal'; channelId: string; to: string; data: SignalData }

export type PushTestResult = 'sent' | 'off' | 'no-device' | 'dead' | 'failed'

/**
 * Aviso pro dono da plataforma: o servidor está gastando a cota diária de pedidos do Cloudflare
 * rápido demais. `high`: passou de 60% (ou o ritmo estoura antes da meia-noite UTC); `economy`:
 * passou de 80% e o cadastro fechou até a cota zerar.
 */
export interface PlatformAlert {
  kind: 'high' | 'economy'
  requests: number
  limit: number
  /** Quando estoura, no ritmo de agora (null: não estoura hoje). */
  limitAt: number | null
  /** Quando a cota zera (meia-noite UTC). */
  resetAt: number
  /** Quem mais gastou (nomes de conta, servidor ou "A + B" pra conversa privada). */
  top: string[]
}

export type HomeServerMessage =
  | {
      t: 'ready'
      me: Me
      connId: string
      guilds: GuildInfo[]
      friends: Friend[]
      blocked: User[]
      dms: DmChannel[]
      presence: { status: Status; text: string | null }
      /** Presença dos amigos. */
      presences: Record<string, Presence>
      /**
       * A conta tem celular com push (1.18.1). Sem, o app do computador nem manda o `attention`
       * (só servia pra segurar o push); sem o campo (servidor antigo), manda como antes.
       */
      push?: boolean
      /** Voltou na chamada privada em que estava (a conexão anterior ainda estava nela). */
      resumed?: boolean
      /** Como está a chamada do `auth.call` (null: acabou). */
      call?: { channelId: string; members: VoiceMember[]; ringing: string[] } | null
      /**
       * As chamadas privadas em andamento nas conversas da pessoa, como estão agora (1.15): quem
       * volta depois de uma queda (ou do push do celular) vê a ligação tocando, ou que ela acabou.
       */
      calls?: { channelId: string; members: VoiceMember[]; ringing: string[] }[]
    }
  | { t: 'me.updated'; me: Me }
  | { t: 'user.updated'; user: User }
  | { t: 'guild.joined'; guild: GuildInfo }
  | { t: 'guild.updated'; guild: GuildInfo }
  | { t: 'guild.left'; guildId: string; reason: 'left' | 'kicked' | 'banned' | 'deleted' }
  | { t: 'friends'; friends: Friend[] }
  | { t: 'blocked'; blocked: User[] }
  | { t: 'presence'; userId: string; presence: Presence }
  | { t: 'presence.self'; status: Status; text: string | null }
  | { t: 'dm.channel'; channel: DmChannel; reqId?: string }
  /** Conversa escondida da lista (em outro aparelho). */
  | { t: 'dm.closed'; channelId: string }
  | { t: 'dm.message'; channelId: string; message: Message; nonce?: string }
  | { t: 'dm.edited'; channelId: string; message: Message }
  /** `last`: a mensagem mais nova que sobrou na conversa. */
  | { t: 'dm.deleted'; channelId: string; id: string; last?: { id: string | null; at: number | null } }
  | { t: 'dm.reactions'; channelId: string; id: string; reactions: Reaction[] }
  | { t: 'dm.history'; reqId: string; channelId: string; messages: Message[]; hasMore: boolean; hasNewer?: boolean }
  | { t: 'dm.typing'; channelId: string; userId: string }
  | { t: 'dm.read'; channelId: string; lastReadId: string | null; unread: number }
  | { t: 'call.ringing'; channelId: string; from: string; video: boolean }
  | { t: 'call.state'; channelId: string; members: VoiceMember[]; ringing: string[] }
  | { t: 'call.ended'; channelId: string }
  | { t: 'call.signal'; channelId: string; from: string; data: SignalData }
  /**
   * Resultado do aviso de teste: `sent` (o Firebase aceitou), `off` (servidor sem a chave),
   * `no-device` (este aparelho não mandou o token), `dead` (o Firebase não conhece mais o token),
   * `failed` (o Firebase recusou por outro motivo).
   */
  | { t: 'push.test'; result: PushTestResult }
  /** A conta passou a ter (ou deixou de ter) celular com push: o computador passa a dizer se está olhando. */
  | { t: 'push.devices'; has: boolean }
  /** Só pro dono: o uso do Cloudflare está alto hoje (ver PlatformAlert). */
  | { t: 'platform.alert'; alert: PlatformAlert }
  | { t: 'session.revoked' }
  /** `reqId`: o erro é de um pedido que espera resposta (o app desiste na hora). */
  | { t: 'error'; message: string; nonce?: string; reqId?: string }

// ---------- Ids de conversa privada ----------

/** Conversa privada entre duas pessoas: id fixo com os dois ids em ordem. */
export function dmChannelId(a: string, b: string): string {
  return a < b ? `dm:${a}:${b}` : `dm:${b}:${a}`
}

export function dmMembers(channelId: string): [string, string] | null {
  const match = /^dm:([^:]+):([^:]+)$/.exec(channelId)
  return match && match[1] < match[2] ? [match[1], match[2]] : null
}
