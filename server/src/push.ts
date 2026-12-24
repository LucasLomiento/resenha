// Notificação push no celular, pelo Firebase Cloud Messaging (API HTTP v1). A chave é a conta
// de serviço do projeto no Firebase (o JSON inteiro no secret FCM_SERVICE_ACCOUNT): com ela o
// Worker assina um JWT, troca por um token de acesso do Google (vale 1 h) e manda. Sem a chave,
// nada sai e o app do celular avisa só com ele aberto (como antes).

import { looksLikeSite } from '../../shared/links'

const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'

/** Idiomas dos textos do push (o app manda o dele junto com o token do aparelho). */
export type PushLocale = 'pt' | 'en' | 'es'

export const PUSH_TEXT: Record<
  PushLocale,
  {
    voiceNote: string
    hidden: string
    testTitle: string
    testBody: string
    calling: (name: string) => string
    videoCalling: (name: string) => string
    tapToAnswer: string
    inChannel: (name: string, channel: string, server: string) => string
    /** Avisos pro dono: a cota diária do Cloudflare (ver usage.ts). */
    usageHigh: string
    usageEconomy: string
    usageBody: (percent: number, top: string[], economy: boolean) => string
  }
> = {
  pt: {
    voiceNote: 'Mandou uma mensagem de voz',
    hidden: 'Mensagem nova',
    testTitle: 'Aviso de teste',
    testBody: 'Se você está vendo isso, os avisos do Resenha chegam neste celular.',
    calling: (name) => `${name} está ligando`,
    videoCalling: (name) => `${name} está fazendo uma chamada de vídeo`,
    tapToAnswer: 'Toque pra atender',
    inChannel: (name, channel, server) => `${name} em #${channel} · ${server}`,
    usageHigh: 'Uso alto no Cloudflare hoje',
    usageEconomy: 'Resenha em modo econômico',
    usageBody: (percent, top, economy) =>
      `${percent}% da cota do dia.${economy ? ' O cadastro fechou até a cota zerar.' : ''}${top.length ? ` Quem mais gastou: ${top.join(', ')}.` : ''}`,
  },
  en: {
    voiceNote: 'Sent a voice message',
    hidden: 'New message',
    testTitle: 'Test notification',
    testBody: 'If you can see this, Resenha notifications reach this phone.',
    calling: (name) => `${name} is calling`,
    videoCalling: (name) => `${name} is video calling`,
    tapToAnswer: 'Tap to answer',
    inChannel: (name, channel, server) => `${name} in #${channel} · ${server}`,
    usageHigh: 'High Cloudflare usage today',
    usageEconomy: 'Resenha is in saving mode',
    usageBody: (percent, top, economy) =>
      `${percent}% of today's quota.${economy ? ' Sign-ups are closed until the quota resets.' : ''}${top.length ? ` Top usage: ${top.join(', ')}.` : ''}`,
  },
  es: {
    voiceNote: 'Envió un mensaje de voz',
    hidden: 'Mensaje nuevo',
    testTitle: 'Aviso de prueba',
    testBody: 'Si ves esto, los avisos de Resenha llegan a este celular.',
    calling: (name) => `${name} te está llamando`,
    videoCalling: (name) => `${name} te está haciendo una videollamada`,
    tapToAnswer: 'Toca para contestar',
    inChannel: (name, channel, server) => `${name} en #${channel} · ${server}`,
    usageHigh: 'Uso alto en Cloudflare hoy',
    usageEconomy: 'Resenha en modo ahorro',
    usageBody: (percent, top, economy) =>
      `${percent}% de la cuota del día.${economy ? ' El registro se cerró hasta que la cuota se reinicie.' : ''}${top.length ? ` Quien más gastó: ${top.join(', ')}.` : ''}`,
  },
}

export interface PushMessage {
  title: string
  body: string
  /** Pra onde o toque leva (o app recebe como `data`). Só texto. */
  data: Record<string, string>
  /** A notificação nova com a mesma etiqueta substitui a anterior (uma por conversa). */
  tag: string
  /** Ligação vai pelo canal das ligações (toca e aparece por cima). */
  kind: 'message' | 'call'
}

interface ServiceAccount {
  project_id: string
  client_email: string
  private_key: string
}

/**
 * O `fetch` do runtime só funciona chamado solto: guardado num objeto e chamado como
 * método dá "Illegal invocation". Por isso o padrão é uma função que chama o global.
 */
const globalFetch: typeof fetch = (input, init) => fetch(input, init)

/** Token de acesso do Google por conta de serviço (vale pra todos os Durable Objects do isolate). */
const accessTokens = new Map<string, { value: string; until: number }>()

export function parseServiceAccount(secret: string | undefined): ServiceAccount | null {
  if (!secret) return null
  try {
    const json = JSON.parse(secret) as Partial<ServiceAccount>
    if (typeof json.project_id !== 'string' || typeof json.client_email !== 'string' || typeof json.private_key !== 'string') return null
    return { project_id: json.project_id, client_email: json.client_email, private_key: json.private_key }
  } catch {
    return null
  }
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const utf8 = (text: string) => new TextEncoder().encode(text)

function pemBody(pem: string): Uint8Array {
  const b64 = pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
}

/** JWT assinado com a chave da conta de serviço (RS256), pra trocar por um token de acesso. */
export async function signedAssertion(account: ServiceAccount, now = Date.now()): Promise<string> {
  const iat = Math.floor(now / 1000)
  const header = base64url(utf8(JSON.stringify({ alg: 'RS256', typ: 'JWT' })))
  const claims = base64url(utf8(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 })))
  const key = await crypto.subtle.importKey('pkcs8', pemBody(account.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign'])
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, utf8(`${header}.${claims}`)))
  return `${header}.${claims}.${base64url(signature)}`
}

export class Pusher {
  private account: ServiceAccount | null

  constructor(
    secret: string | undefined,
    /** Troca nos testes (o Firebase de mentira). */
    public fetchImpl: typeof fetch = globalFetch,
  ) {
    this.account = parseServiceAccount(secret)
  }

  get enabled(): boolean {
    return this.account !== null
  }

  private async accessToken(): Promise<string> {
    const account = this.account!
    const cached = accessTokens.get(account.client_email)
    if (cached && cached.until > Date.now()) return cached.value
    const res = await this.fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: await signedAssertion(account) }),
    })
    const json = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number }
    if (!res.ok || !json.access_token) throw new Error(`Google recusou a chave do Firebase (${res.status})`)
    // Renova um minuto antes de vencer.
    accessTokens.set(account.client_email, { value: json.access_token, until: Date.now() + ((json.expires_in ?? 3600) - 60) * 1000 })
    return json.access_token
  }

  /**
   * Manda pra cada aparelho. Devolve os tokens que não valem mais (`dead`: app desinstalado,
   * token trocado) e os que o Firebase recusou por outro motivo (`failed`).
   */
  async send(tokens: string[], message: PushMessage): Promise<{ dead: string[]; failed: string[] }> {
    return this.deliver(tokens, (token) => ({
      token,
      notification: { title: message.title, body: message.body },
      data: message.data,
      android: {
        priority: 'high',
        // Ligação que ninguém atendeu em 30 s já acabou: não adianta entregar depois.
        ttl: message.kind === 'call' ? '30s' : '86400s',
        notification: {
          tag: message.tag,
          channel_id: message.kind === 'call' ? 'calls' : 'messages',
          icon: 'ic_stat_resenha',
          color: '#2b6cf5',
          sound: 'default',
        },
      },
    }))
  }

  /**
   * Tira dos aparelhos o aviso com essa etiqueta (a pessoa leu em outro lugar): um push só de
   * dados, que o app do Android recebe mesmo fechado (PushService.java). Prioridade normal,
   * porque não mostra nada: o Firebase rebaixa o app que manda muito push "alto" sem aviso na
   * tela. Com o celular parado e a tela apagada, chega quando a tela acende.
   */
  async dismiss(tokens: string[], tag: string): Promise<{ dead: string[]; failed: string[] }> {
    return this.deliver(tokens, (token) => ({ token, data: { kind: 'dismiss', tag }, android: { priority: 'normal', ttl: '86400s' } }))
  }

  private async deliver(tokens: string[], build: (token: string) => object): Promise<{ dead: string[]; failed: string[] }> {
    if (!this.account || tokens.length === 0) return { dead: [], failed: [] }
    const access = await this.accessToken()
    const url = `https://fcm.googleapis.com/v1/projects/${this.account.project_id}/messages:send`
    const dead: string[] = []
    const failed: string[] = []
    // Um aparelho que falhou (rede) não derruba os outros: os tokens mortos já vistos continuam valendo.
    const results = await Promise.allSettled(
      tokens.map(async (token) => {
        const res = await this.fetchImpl(url, {
          method: 'POST',
          headers: { Authorization: `Bearer ${access}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ message: build(token) }),
        })
        if (res.ok) return
        const error = (await res.json().catch(() => ({}))) as { error?: { status?: string; details?: { errorCode?: string }[] } }
        const code = error.error?.details?.find((d) => d.errorCode)?.errorCode ?? error.error?.status
        // Token de outro projeto do Firebase também não vai valer nunca.
        if (res.status === 404 || code === 'UNREGISTERED' || code === 'SENDER_ID_MISMATCH') return void dead.push(token)
        // O token de acesso guardado não vale mais (chave trocada, revogada): pega outro na próxima.
        if (res.status === 401 || res.status === 403) accessTokens.delete(this.account!.client_email)
        failed.push(token)
        console.error('push recusado pelo Firebase', res.status, code)
      }),
    )
    results.forEach((r, i) => {
      if (r.status === 'rejected') {
        failed.push(tokens[i])
        console.error('push não saiu', (r.reason as Error)?.message)
      }
    })
    return { dead, failed }
  }
}

/**
 * Texto da mensagem pro push: menções viram @nome, #canal e @cargo (quem não conhece, "…"),
 * spoiler fica escondido (aparece na tela de bloqueio), `[nome](link)` fica só o nome e o anexo vira
 * o nome dele (como no app).
 */
export function pushBody(
  content: string,
  attachments: { name: string }[],
  names: { user: (id: string) => string | null; role?: (id: string) => string | null; channel?: (id: string) => string | null },
  text: (typeof PUSH_TEXT)[PushLocale],
): string {
  const clean = content
    .replace(/<@!?([\w-]{1,64})>/g, (_, id: string) => `@${names.user(id) ?? '…'}`)
    .replace(/<@&([\w-]{1,64})>/g, (_, id: string) => `@${names.role?.(id) ?? '…'}`)
    .replace(/<#([\w-]{1,64})>/g, (_, id: string) => `#${names.channel?.(id) ?? '…'}`)
    .replace(/\|\|([\s\S]+?)\|\|/g, '▒▒▒')
    // Nome que parece outro site fica como foi escrito, com o endereço à mostra.
    .replace(/\[([^[\]\n]{1,300})\]\(<?https?:\/\/[^\s<>()]+>?\)/gi, (whole, name: string) => (looksLikeSite(name) ? whole : name))
    .trim()
  if (clean) return clean.length > 300 ? `${clean.slice(0, 299)}…` : clean
  const first = attachments[0]
  if (!first) return ''
  // Mensagem de voz: o app grava com esse nome (lib/voice-note.ts).
  return first.name.startsWith('mensagem-de-voz') ? text.voiceNote : `📎 ${first.name}`
}
