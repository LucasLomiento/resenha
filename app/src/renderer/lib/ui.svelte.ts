// Estado só da interface: o que está aberto por cima da tela.

/** Páginas das configurações do app (tela cheia). */
export type SettingsPage = 'profile' | 'devices' | 'password' | 'privacy' | 'voice' | 'notifications' | 'shortcuts' | 'app' | 'platform'

/** Páginas das configurações de um servidor (tela cheia). */
export type GuildSettingsPage = 'overview' | 'roles' | 'members' | 'invites' | 'bans' | 'audit'

export interface ConfirmRequest {
  title: string
  description?: string
  /** Texto do botão de confirmar (o verbo: "Apagar", "Sair"). */
  confirm: string
  onconfirm: () => void
}

/** Onde o cartão de perfil encosta (elemento clicado ou ponto do clique). */
export type Anchor = HTMLElement | { x: number; y: number }

/** Tela de celular: abaixo disso, a lista e o conteúdo aparecem um de cada vez. */
const COMPACT = '(max-width: 720px)'

/** Nada aberto por cima da tela. */
const CLOSED = {
  settings: null,
  settingsTarget: null,
  guildSettings: null,
  channelSettings: null,
  createChannel: null,
  discordImport: null,
  invite: null,
  addServer: null,
  profile: null,
  switcher: false,
  shortcutsHelp: false,
  share: false,
  camera: false,
  sharePanel: false,
  music: null,
  recordingShortcut: false,
  lightbox: null,
  confirm: null,
}

export const activity = $state({ focused: document.hasFocus(), visible: true })
window.resenha.onWindowVisible?.((visible) => {
  activity.visible = visible
})

export const ui = $state<{
  /** Celular (tela estreita): a lista de canais e o conteúdo ocupam a tela um de cada vez. */
  compact: boolean
  /** No celular, qual das duas telas aparece: a lista (trilho, canais, conversas) ou o conteúdo. */
  pane: 'nav' | 'main'
  /** Página das configurações abertas (tela cheia), ou null. */
  settings: SettingsPage | null
  /** Configuração achada pela busca: a página abre nela e ela pisca (id do índice de settings-search). */
  settingsTarget: string | null
  /** Configurações de um servidor (tela cheia). */
  guildSettings: { guildId: string; page: GuildSettingsPage } | null
  /** Editar um canal ou categoria. */
  channelSettings: { guildId: string; channelId: string } | null
  /** Criar canal (ou categoria) num servidor. */
  createChannel: { guildId: string; kind: 'text' | 'voice' | 'category'; parentId: string | null } | null
  /** Importar canais de um print do Discord: num servidor que existe, ou criando um novo. */
  discordImport: { guildId: string } | { newServer: true } | null
  /** Convidar pessoas pra um servidor. */
  invite: { guildId: string } | null
  /** Criar ou entrar num servidor. `join` já pode vir com o código (link de convite). */
  addServer: { step: 'choose' | 'create' | 'join'; code?: string } | null
  /** Cartão de perfil aberto. */
  profile: { userId: string; guildId: string | null; anchor: Anchor } | null
  /** Ctrl+K: pular pra canal, conversa ou servidor ('@': já aberto nas pessoas). */
  switcher: boolean | '@'
  /** Ctrl+/: lista de atalhos. */
  shortcutsHelp: boolean
  /** Lista de membros à direita (nos servidores). */
  members: boolean
  share: boolean
  /** Escolher a câmera (só abre com mais de uma). */
  camera: boolean
  /** Painel rápido da transmissão em andamento (qualidade, parar). */
  sharePanel: boolean
  /** Painel do bot do Spotify (`connId` de quem pôs o bot que está aberto; null: o primeiro, ou ligar o meu). */
  music: { connId: string | null } | null
  /** Gravando um atalho: os atalhos do app ficam pausados. */
  recordingShortcut: boolean
  lightbox: { url: string; name: string } | null
  /** Confirmação de algo que não dá pra desfazer. */
  confirm: ConfirmRequest | null
}>({
  compact: matchMedia(COMPACT).matches,
  pane: 'nav',
  members: loadMembersPref(),
  ...CLOSED,
})

matchMedia(COMPACT).addEventListener('change', (event) => (ui.compact = event.matches))

function loadMembersPref(): boolean {
  try {
    return localStorage.getItem('resenha.members') !== '0'
  } catch {
    return true
  }
}

export function toggleMembers() {
  ui.members = !ui.members
  try {
    localStorage.setItem('resenha.members', ui.members ? '1' : '0')
  } catch {
    // sem armazenamento
  }
}

export function confirmAction(request: ConfirmRequest) {
  ui.confirm = request
}

export function openProfile(userId: string, guildId: string | null, anchor: Anchor) {
  ui.profile = { userId, guildId, anchor }
}

/** As telas cheias, que cobrem o app inteiro. */
const SCREENS = ['settings', 'guildSettings', 'channelSettings'] as const
type Screen = (typeof SCREENS)[number]

/** Telas cheias abertas que podem ter algo por salvar: `blocked` avisa a pessoa e devolve true. */
const guards = new Map<Screen, () => boolean>()

/** Uma tela cheia diz aqui se dá pra sair dela (no onMount: devolve o que desfaz). */
export function guardScreen(screen: Screen, blocked: () => boolean): () => void {
  guards.set(screen, blocked)
  return () => {
    if (guards.get(screen) === blocked) guards.delete(screen)
  }
}

/**
 * Indo pra uma conversa: o que cobre a tela sai da frente (senão a conversa abria atrás das
 * configurações e parecia que nada tinha acontecido). Devolve false, sem fechar, se tem algo
 * por salvar: a barra de salvar chacoalha.
 */
export function closeScreens(): boolean {
  for (const screen of SCREENS) {
    if (!ui[screen]) continue
    if (guards.get(screen)?.()) return false
    ui[screen] = null
  }
  ui.profile = null
  ui.lightbox = null
  ui.shortcutsHelp = false
  return true
}

/** Saiu da conta: nada do que estava aberto sobra pra quem entrar depois. */
export function closeEverything() {
  Object.assign(ui, CLOSED)
}

/** Abre as configurações direto numa opção (busca nas configurações e Ctrl+K). */
export function openSetting(entry: { id: string; page: SettingsPage }) {
  // Vindo de outra página com algo por salvar: fica nela (trocar descartava a alteração calado).
  if (ui.settings && ui.settings !== entry.page && guards.get('settings')?.()) return
  ui.settingsTarget = entry.id
  ui.settings = entry.page
}
