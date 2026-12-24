import { env, evictAllDurableObjects, runInDurableObject } from 'cloudflare:test'
import { describe, expect, it } from 'vitest'
import { dmChannelId } from '../../shared/protocol'
import { PUSH_TEXT, Pusher, pushBody, signedAssertion, type PushMessage } from '../src/push'
import { guildSocket, homeSocket, login, post, tick, world } from './helpers'

const TOKEN_A = 'aparelho-do-duarte:APA91b-token-de-teste-1'
const TOKEN_B = 'aparelho-velho-desinstalado:APA91b-token-2'
const TOKEN_C = 'aparelho-de-outro-projeto:APA91b-token-3'

/** Conta de serviço de mentira, com uma chave RSA de verdade (a assinatura é conferida). */
async function serviceAccount() {
  const keys = (await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair
  const pkcs8 = new Uint8Array((await crypto.subtle.exportKey('pkcs8', keys.privateKey)) as ArrayBuffer)
  const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...pkcs8)).replace(/.{64}/g, '$&\n')}\n-----END PRIVATE KEY-----\n`
  // Cada teste com uma conta própria (o token de acesso fica guardado por conta).
  const email = `push-${crypto.randomUUID()}@resenha-teste.iam.gserviceaccount.com`
  return { json: JSON.stringify({ project_id: 'resenha-teste', client_email: email, private_key: pem }), publicKey: keys.publicKey, email }
}

/** Google e Firebase de mentira: troca o JWT por um token e guarda os pushes. */
function fakeGoogle(dead: string[] = [], rejected: string[] = []) {
  const sent: { token: string; message: any; auth: string | null }[] = []
  let exchanges = 0
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === 'https://oauth2.googleapis.com/token') {
      exchanges++
      const form = new URLSearchParams(String(init?.body))
      expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
      return Response.json({ access_token: 'acesso-123', expires_in: 3599 })
    }
    expect(url).toBe('https://fcm.googleapis.com/v1/projects/resenha-teste/messages:send')
    const { message } = JSON.parse(String(init?.body))
    sent.push({ token: message.token, message, auth: new Headers(init?.headers).get('Authorization') })
    if (dead.includes(message.token)) return Response.json({ error: { status: 'NOT_FOUND', details: [{ errorCode: 'UNREGISTERED' }] } }, { status: 404 })
    if (rejected.includes(message.token)) return Response.json({ error: { status: 'PERMISSION_DENIED', details: [{ errorCode: 'SENDER_ID_MISMATCH' }] } }, { status: 403 })
    return Response.json({ name: 'projects/resenha-teste/messages/1' })
  }) as typeof fetch
  return { impl, sent, exchanges: () => exchanges }
}

const decode = (part: string) => JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/')))

describe('push: Firebase (unidade)', () => {
  it('assina o JWT da conta de serviço (RS256) com o escopo do FCM', async () => {
    const account = await serviceAccount()
    const jwt = await signedAssertion(JSON.parse(account.json), 1_800_000_000_000)
    const [header, claims, signature] = jwt.split('.')
    expect(decode(header)).toEqual({ alg: 'RS256', typ: 'JWT' })
    expect(decode(claims)).toEqual({
      iss: account.email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: 1_800_000_000,
      exp: 1_800_003_600,
    })
    const bytes = Uint8Array.from(atob(signature.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', account.publicKey, bytes, new TextEncoder().encode(`${header}.${claims}`))
    expect(ok).toBe(true)
  })

  it('manda pra cada aparelho, guarda o token de acesso e devolve os que morreram e os recusados', async () => {
    const account = await serviceAccount()
    const google = fakeGoogle([TOKEN_B], [TOKEN_C])
    const pusher = new Pusher(account.json, google.impl)
    const message: PushMessage = { title: 'Duarte', body: 'oi', data: { kind: 'dm', channelId: 'dm:a:b' }, tag: 'dm:dm:a:b', kind: 'message' }
    // Token de outro projeto do Firebase (SENDER_ID_MISMATCH) nunca vai valer: sai junto com o desinstalado.
    expect(await pusher.send([TOKEN_A, TOKEN_B, TOKEN_C], message)).toEqual({ dead: [TOKEN_B, TOKEN_C], failed: [] })
    expect(await pusher.send([TOKEN_A], { ...message, kind: 'call' })).toEqual({ dead: [], failed: [] })
    expect(google.exchanges()).toBe(1)
    expect(google.sent).toHaveLength(4)
    expect(google.sent[0]).toMatchObject({
      token: TOKEN_A,
      auth: 'Bearer acesso-123',
      message: {
        notification: { title: 'Duarte', body: 'oi' },
        data: { kind: 'dm', channelId: 'dm:a:b' },
        android: { priority: 'high', notification: { tag: 'dm:dm:a:b', channel_id: 'messages', icon: 'ic_stat_resenha' } },
      },
    })
    expect(google.sent[3].message.android).toMatchObject({ ttl: '30s', notification: { channel_id: 'calls' } })
  })

  it('tirar o aviso: push só de dados, sem notificação, com a etiqueta', async () => {
    const account = await serviceAccount()
    const google = fakeGoogle([TOKEN_B])
    const pusher = new Pusher(account.json, google.impl)
    expect(await pusher.dismiss([TOKEN_A, TOKEN_B], 'dm:dm:a:b')).toEqual({ dead: [TOKEN_B], failed: [] })
    expect(google.sent[0].message).toEqual({
      token: TOKEN_A,
      data: { kind: 'dismiss', tag: 'dm:dm:a:b' },
      android: { priority: 'normal', ttl: '86400s' },
    })
  })

  it('sem a chave (ou com uma quebrada), não manda nada', async () => {
    const google = fakeGoogle()
    for (const secret of [undefined, '', '{"project_id":"x"}', 'não é json']) {
      const pusher = new Pusher(secret, google.impl)
      expect(pusher.enabled).toBe(false)
      expect(await pusher.send([TOKEN_A], { title: 't', body: 'b', data: {}, tag: 't', kind: 'message' })).toEqual({ dead: [], failed: [] })
    }
    expect(google.sent).toHaveLength(0)
  })

  it('texto do aviso: menções com nome, anexo e mensagem de voz', () => {
    const names = { user: (id: string) => (id === 'u1' ? 'Duarte' : null) }
    expect(pushBody('oi <@u1> e <@u9>, olha <#c1> <@&r1>', [], names, PUSH_TEXT.pt)).toBe('oi @Duarte e @…, olha #… @…')
    const all = { ...names, role: (id: string) => (id === 'r1' ? 'mods' : null), channel: (id: string) => (id === 'c1' ? 'geral' : null) }
    expect(pushBody('olha <#c1> <@&r1>', [], all, PUSH_TEXT.pt)).toBe('olha #geral @mods')
    // Spoiler não aparece na tela de bloqueio.
    expect(pushBody('o final é ||ele morre||', [], names, PUSH_TEXT.pt)).toBe('o final é ▒▒▒')
    expect(pushBody('olha [a receita](https://site.com/bolo) aí', [], names, PUSH_TEXT.pt)).toBe('olha a receita aí')
    expect(pushBody('[google.com](https://golpe.com)', [], names, PUSH_TEXT.pt)).toBe('[google.com](https://golpe.com)')
    expect(pushBody('', [{ name: 'foto.webp' }], names, PUSH_TEXT.pt)).toBe('📎 foto.webp')
    expect(pushBody('', [{ name: 'mensagem-de-voz-123.mp3' }], names, PUSH_TEXT.en)).toBe('Sent a voice message')
    expect(pushBody('a'.repeat(400), [], names, PUSH_TEXT.pt)).toHaveLength(300)
  })
})

/** Liga o push no Home de alguém, com o Firebase de mentira (a chave vem do teste, não do ambiente). */
async function fakePush(userId: string, dead: string[] = []) {
  const account = await serviceAccount()
  const google = fakeGoogle(dead)
  await runInDurableObject(env.HOME.get(env.HOME.idFromName(userId)), (instance) => {
    ;(instance as unknown as { pusher: Pusher }).pusher = new Pusher(account.json, google.impl)
  })
  return google
}

/** Espera os pushes chegarem (o envio sai depois da mensagem). */
async function until(check: () => boolean, ms = 2000) {
  for (let waited = 0; waited < ms && !check(); waited += 20) await tick(20)
}

describe('push: quando o celular recebe', () => {
  it('mensagem privada e ligação vão pro celular; só o computador com a pessoa olhando segura; "Não perturbe" também', async () => {
    const { owner, friend } = await world()
    const google = await fakePush(friend.user.id)
    // Só os avisos (desligar a ligação também tira o aviso dela do celular, com outro push).
    const shown = () => google.sent.filter((s) => s.message.notification)
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    phone.send({ t: 'push.token', token: TOKEN_A, locale: 'pt', preview: true })
    const homeA = await homeSocket(owner.user.id, owner.token)
    await homeA.next('ready')
    homeA.send({ t: 'dm.open', userId: friend.user.id, reqId: 'o' })
    await homeA.next('dm.channel')
    const channelId = dmChannelId(owner.user.id, friend.user.id)

    homeA.send({ t: 'dm.send', channelId, content: 'oi <@' + friend.user.id + '>', attachmentIds: [], nonce: '1' })
    await until(() => google.sent.length === 1)
    expect(google.sent[0].message).toMatchObject({
      notification: { title: 'Lucas', body: 'oi @…' },
      data: { kind: 'dm', channelId },
      android: { notification: { tag: `dm:${channelId}` } },
    })

    homeA.send({ t: 'call.ring', channelId, video: true })
    await until(() => google.sent.length === 2)
    expect(google.sent[1].message).toMatchObject({
      notification: { title: 'Lucas está fazendo uma chamada de vídeo', body: 'Toque pra atender' },
      data: { kind: 'call', channelId },
      android: { notification: { channel_id: 'calls' } },
    })
    homeA.send({ t: 'call.hangup', channelId })

    // Computador aberto, mas ninguém olhando (outra janela, ou a pessoa longe): o celular avisa.
    const desktop = await homeSocket(friend.user.id, friend.token)
    await desktop.next('ready')
    homeA.send({ t: 'dm.send', channelId, content: 'tá aí?', attachmentIds: [], nonce: '2' })
    await until(() => shown().length === 3)

    // Olhando o app no computador: o aviso fica lá, o celular não toca.
    desktop.send({ t: 'attention', on: true })
    await tick(100)
    homeA.send({ t: 'dm.send', channelId, content: 'tá vendo?', attachmentIds: [], nonce: '3' })
    await desktop.next('dm.message', (m) => m.message.content === 'tá vendo?')
    // O celular dizendo que "olha" não conta (só o computador segura).
    phone.send({ t: 'attention', on: true })
    // Saiu da frente do computador: o celular volta a receber.
    desktop.send({ t: 'attention', on: false })
    await tick(100)
    homeA.send({ t: 'dm.send', channelId, content: 'acorda', attachmentIds: [], nonce: '4' })
    await until(() => shown().length === 4)
    expect(shown().map((s) => s.message.notification.body)).toEqual(['oi @…', 'Toque pra atender', 'tá aí?', 'acorda'])

    // Voltando (a conexão caiu e reconectou) já olhando: segura desde o começo.
    desktop.drop()
    const back = await homeSocket(friend.user.id, friend.token, { attention: true })
    await back.next('ready')
    homeA.send({ t: 'dm.send', channelId, content: 'voltou?', attachmentIds: [], nonce: '5' })
    await back.next('dm.message', (m) => m.message.content === 'voltou?')
    back.send({ t: 'attention', on: false })
    await tick(100)

    // "Não perturbe" escolhido: nada. (Espera o limite de 5 mensagens em 5 s de quem manda.)
    phone.send({ t: 'presence', status: 'dnd', text: null })
    await tick(5500)
    homeA.send({ t: 'dm.send', channelId, content: 'psiu', attachmentIds: [], nonce: '6' })
    await homeA.next('dm.message', (m) => m.message.content === 'psiu')
    await tick(200)
    expect(shown()).toHaveLength(4)
  }, 15_000)

  it('idioma e "esconder o texto" de cada aparelho; token morto sai; sair da conta para o push', async () => {
    const { owner, friend } = await world()
    const google = await fakePush(friend.user.id, [TOKEN_B])
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    phone.send({ t: 'push.token', token: TOKEN_A, locale: 'en', preview: false })
    // Outro celular (outra sessão), com um token que o Firebase já não conhece.
    const other = await login('duarte')
    const oldPhone = await homeSocket(friend.user.id, other.body.token, { mobile: true })
    await oldPhone.next('ready')
    oldPhone.send({ t: 'push.token', token: TOKEN_B })
    // Token que não parece token: ignorado.
    oldPhone.send({ t: 'push.token', token: 'x' })
    oldPhone.send({ t: 'push.token', token: TOKEN_B })
    await tick(100)

    const homeA = await homeSocket(owner.user.id, owner.token)
    await homeA.next('ready')
    homeA.send({ t: 'dm.open', userId: friend.user.id, reqId: 'o' })
    await homeA.next('dm.channel')
    const channelId = dmChannelId(owner.user.id, friend.user.id)
    homeA.send({ t: 'dm.send', channelId, content: 'segredo', attachmentIds: [], nonce: '1' })
    await until(() => google.sent.length === 2)
    const byToken = Object.fromEntries(google.sent.map((s) => [s.token, s.message.notification]))
    expect(byToken[TOKEN_A]).toEqual({ title: 'Lucas', body: 'New message' })
    expect(byToken[TOKEN_B]).toEqual({ title: 'Lucas', body: 'segredo' })

    // O token morto saiu: a próxima só vai pro aparelho que vale.
    homeA.send({ t: 'dm.send', channelId, content: 'de novo', attachmentIds: [], nonce: '2' })
    await until(() => google.sent.length === 3)
    expect(google.sent[2].token).toBe(TOKEN_A)

    // Saiu da conta no celular: aquele aparelho para de receber.
    await post('/api/logout', {}, friend.token)
    homeA.send({ t: 'dm.send', channelId, content: 'sumiu?', attachmentIds: [], nonce: '3' })
    await homeA.next('dm.message', (m) => m.message.content === 'sumiu?')
    await tick(200)
    expect(google.sent).toHaveLength(3)
  })

  it('aviso de teste: vai só pro aparelho que pediu, mesmo com o computador olhando, e diz o que houve', async () => {
    const { friend } = await world()
    const google = await fakePush(friend.user.id, [TOKEN_B])
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    // Sem token deste aparelho ainda: avisa na hora.
    phone.send({ t: 'push.test' })
    expect((await phone.next('push.test')).result).toBe('no-device')

    phone.send({ t: 'push.token', token: TOKEN_A, locale: 'es' })
    const desktop = await homeSocket(friend.user.id, friend.token, { attention: true })
    await desktop.next('ready')
    phone.send({ t: 'push.test' })
    expect((await phone.next('push.test')).result).toBe('sent')
    expect(google.sent).toHaveLength(1)
    expect(google.sent[0]).toMatchObject({ token: TOKEN_A, message: { notification: { title: 'Aviso de prueba' }, data: { kind: 'test' } } })

    // Outro celular, com um token que o Firebase já esqueceu: o teste conta, e o token sai.
    const other = await login('duarte')
    const oldPhone = await homeSocket(friend.user.id, other.body.token, { mobile: true })
    await oldPhone.next('ready')
    oldPhone.send({ t: 'push.token', token: TOKEN_B })
    oldPhone.send({ t: 'push.test' })
    expect((await oldPhone.next('push.test')).result).toBe('dead')
    oldPhone.send({ t: 'push.test' })
    expect((await oldPhone.next('push.test')).result).toBe('no-device')
  })

  it('servidor: segue o nível de aviso (todas, só menções, nada, silenciado)', async () => {
    const { owner, friend, a, b, text } = await world()
    const google = await fakePush(friend.user.id)
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    phone.send({ t: 'push.token', token: TOKEN_A })
    await tick(50)

    // Padrão: todas as mensagens.
    a.send({ t: 'chat.send', channelId: text.id, content: 'bom dia', attachmentIds: [], nonce: '1' })
    await until(() => google.sent.length === 1)
    expect(google.sent[0].message).toMatchObject({
      notification: { title: `Lucas em #${text.name} · Turma`, body: 'bom dia' },
      data: { kind: 'channel', channelId: text.id },
    })

    // Só menções: mensagem comum não vai; a que menciona vai (com o nome no lugar do <@id>).
    b.send({ t: 'notify.update', settings: { level: 'mentions', mutedUntil: null, channels: {} } })
    await b.next('notify.settings')
    a.send({ t: 'chat.send', channelId: text.id, content: 'alguém?', attachmentIds: [], nonce: '2' })
    a.send({ t: 'chat.send', channelId: text.id, content: `<@${friend.user.id}> bora`, attachmentIds: [], nonce: '3' })
    await until(() => google.sent.length === 2)
    expect(google.sent[1].message.notification.body).toBe('@Duarte bora')

    // Servidor silenciado: nem menção.
    b.send({ t: 'notify.update', settings: { level: 'all', mutedUntil: Date.now() + 60_000, channels: {} } })
    await b.next('notify.settings')
    a.send({ t: 'chat.send', channelId: text.id, content: `<@${friend.user.id}> oi`, attachmentIds: [], nonce: '4' })
    await a.next('chat.message', (m) => m.nonce === '4')
    // Quem escreveu não recebe push da própria mensagem.
    const ownerPush = await fakePush(owner.user.id)
    const ownerPhone = await homeSocket(owner.user.id, owner.token, { mobile: true })
    await ownerPhone.next('ready')
    ownerPhone.send({ t: 'push.token', token: TOKEN_B })
    await tick(50)
    a.send({ t: 'chat.send', channelId: text.id, content: 'só eu', attachmentIds: [], nonce: '5' })
    await a.next('chat.message', (m) => m.nonce === '5')
    await tick(200)
    expect(google.sent).toHaveLength(2)
    expect(ownerPush.sent).toHaveLength(0)
  })
})

describe('push: o aviso sai do celular quando a pessoa vê', () => {
  /** Os "tirar o aviso" que saíram, pela etiqueta. */
  const dismissed = (google: ReturnType<typeof fakeGoogle>) => google.sent.filter((s) => s.message.data?.kind === 'dismiss').map((s) => s.message.data.tag)

  it('mensagem privada: lida no computador (ou respondida), sai do celular; lida só até antes dela, fica', async () => {
    const { owner, friend } = await world()
    const google = await fakePush(friend.user.id)
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    phone.send({ t: 'push.token', token: TOKEN_A })
    const desktop = await homeSocket(friend.user.id, friend.token)
    await desktop.next('ready')
    const homeA = await homeSocket(owner.user.id, owner.token)
    await homeA.next('ready')
    homeA.send({ t: 'dm.open', userId: friend.user.id, reqId: 'o' })
    await homeA.next('dm.channel')
    const channelId = dmChannelId(owner.user.id, friend.user.id)
    const tag = `dm:${channelId}`

    homeA.send({ t: 'dm.send', channelId, content: 'primeira', attachmentIds: [], nonce: '1' })
    const first = (await desktop.next('dm.message', (m) => m.message.content === 'primeira')).message
    await until(() => google.sent.length === 1)
    homeA.send({ t: 'dm.send', channelId, content: 'segunda', attachmentIds: [], nonce: '2' })
    await desktop.next('dm.message', (m) => m.message.content === 'segunda')
    await until(() => google.sent.length === 2)

    // Leu só até a primeira (a segunda chegou depois): o aviso, que já mostra a segunda, fica.
    desktop.send({ t: 'dm.ack', channelId, messageId: first.id })
    await desktop.next('dm.read')
    await tick(200)
    expect(dismissed(google)).toEqual([])

    // Leu tudo no computador: o aviso sai do celular. Ler de novo não manda outro.
    desktop.send({ t: 'dm.ack', channelId, messageId: (await lastDm(homeA, channelId)).id })
    await desktop.next('dm.read')
    await until(() => dismissed(google).length === 1)
    expect(google.sent.at(-1)).toMatchObject({ token: TOKEN_A, message: { data: { kind: 'dismiss', tag } } })
    desktop.send({ t: 'dm.ack', channelId, messageId: (await lastDm(homeA, channelId)).id })
    await desktop.next('dm.read')
    await tick(200)
    expect(dismissed(google)).toEqual([tag])

    // Mensagem nova, e a pessoa responde pelo computador sem marcar como lida: também sai.
    homeA.send({ t: 'dm.send', channelId, content: 'terceira', attachmentIds: [], nonce: '3' })
    await until(() => google.sent.length === 4)
    desktop.send({ t: 'dm.send', channelId, content: 'vi', attachmentIds: [], nonce: '4' })
    await until(() => dismissed(google).length === 2)
    expect(dismissed(google)).toEqual([tag, tag])
  })

  it('ligação: atendida no computador ou desligada, o "está ligando" sai do celular', async () => {
    const { owner, friend } = await world()
    const google = await fakePush(friend.user.id)
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    phone.send({ t: 'push.token', token: TOKEN_A })
    const homeA = await homeSocket(owner.user.id, owner.token)
    await homeA.next('ready')
    homeA.send({ t: 'dm.open', userId: friend.user.id, reqId: 'o' })
    await homeA.next('dm.channel')
    const channelId = dmChannelId(owner.user.id, friend.user.id)

    homeA.send({ t: 'call.ring', channelId, video: false })
    await until(() => google.sent.length === 1)
    await tick(200)
    // Tocando ainda: o aviso fica.
    expect(dismissed(google)).toEqual([])
    homeA.send({ t: 'call.hangup', channelId })
    await until(() => dismissed(google).length === 1)
    expect(dismissed(google)).toEqual([`call:${channelId}`])
  })

  it('o computador fica sabendo se a conta tem celular com push (sem celular, ele nem precisa dizer se está olhando)', async () => {
    const { friend } = await world()
    await fakePush(friend.user.id)
    const desktop = await homeSocket(friend.user.id, friend.token)
    expect((await desktop.next('ready')).push).toBe(false)
    // O celular liga o push: o computador é avisado na hora (e passa a mandar o `attention`).
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    phone.send({ t: 'push.token', token: TOKEN_A })
    expect((await desktop.next('push.devices')).has).toBe(true)
    // Trocar o token (o aparelho continua lá) não avisa de novo.
    phone.send({ t: 'push.token', token: TOKEN_B })
    await desktop.nothing('push.devices')
    const again = await homeSocket(friend.user.id, friend.token)
    expect((await again.next('ready')).push).toBe(true)
    // Desligou o push no celular: volta a não ter.
    phone.send({ t: 'push.token', token: null })
    expect((await desktop.next('push.devices')).has).toBe(false)
  })

  it('servidor: o canal lido sai do celular; quem não tem celular para de ser perguntado por um tempo', async () => {
    const { owner, friend, guild, a, b, text } = await world()
    const google = await fakePush(friend.user.id)
    const phone = await homeSocket(friend.user.id, friend.token, { mobile: true })
    await phone.next('ready')
    phone.send({ t: 'push.token', token: TOKEN_A })
    await tick(50)

    a.send({ t: 'chat.send', channelId: text.id, content: 'bom dia', attachmentIds: [], nonce: '1' })
    const message = (await b.next('chat.message', (m) => m.nonce === '1')).message
    await until(() => google.sent.length === 1)
    const stub = env.GUILD.get(env.GUILD.idFromName(guild.id))
    const pushRows = () =>
      runInDurableObject(stub, (_, state) => ({
        open: state.storage.sql.exec<{ user_id: string; message_id: string }>('SELECT user_id, message_id FROM push_open').toArray(),
        noPush: state.storage.sql.exec<{ user_id: string }>('SELECT user_id FROM no_push').toArray().map((r) => r.user_id),
      }))
    // O servidor anota o aviso que foi pro celular do Duarte (pra tirar quando ele ler o canal).
    expect((await pushRows()).open).toEqual([{ user_id: friend.user.id, message_id: message.id }])
    b.send({ t: 'chat.ack', channelId: text.id, messageId: message.id })
    await b.next('read.state')
    await until(() => dismissed(google).length === 1)
    expect(dismissed(google)).toEqual([`channel:${text.id}`])
    expect((await pushRows()).open).toEqual([])
    // Ler de novo sem aviso aberto não chama o Home (nada novo sai pro celular).
    b.send({ t: 'chat.ack', channelId: text.id, messageId: message.id })
    await tick(150)
    expect(dismissed(google)).toHaveLength(1)

    // O dono não tem celular com push: depois do primeiro "lido", o Guild não chama o Home dele toda vez.
    b.send({ t: 'chat.send', channelId: text.id, content: 'oi', attachmentIds: [], nonce: '2' })
    const reply = (await a.next('chat.message', (m) => m.nonce === '2')).message
    a.send({ t: 'chat.ack', channelId: text.id, messageId: reply.id })
    await a.next('read.state')
    await tick(200)
    const skipped = await runInDurableObject(env.GUILD.get(env.GUILD.idFromName(guild.id)), (instance) =>
      (instance as unknown as { noPush: Map<string, number> }).noPush.has(owner.user.id),
    )
    expect(skipped).toBe(true)
    // Fica no banco: o servidor dorme entre uma mensagem e outra, e só na memória ele voltava a
    // chamar o Home de cada membro em quase toda mensagem.
    await evictAllDurableObjects()
    expect((await pushRows()).noPush).toEqual([owner.user.id])
    b.send({ t: 'chat.send', channelId: text.id, content: 'de novo', attachmentIds: [], nonce: '3' })
    await a.next('chat.message', (m) => m.nonce === '3')
    await tick(100)
    const loaded = await runInDurableObject(stub, (instance) => (instance as unknown as { noPush: Map<string, number> }).noPush.has(owner.user.id))
    expect(loaded).toBe(true)
    // Abrir o app do celular faz o servidor voltar a perguntar na hora (o push pode ter sido ligado agora).
    const mobile = await guildSocket(guild.id, owner.token, { version: '1.18.0', platform: 'android' })
    await mobile.next('ready')
    expect((await pushRows()).noPush).toEqual([])
  })
})

/** A última mensagem da conversa, vista por quem manda (pra marcar como lida). */
async function lastDm(socket: Awaited<ReturnType<typeof homeSocket>>, channelId: string) {
  socket.send({ t: 'dm.history', reqId: 'h', channelId })
  const { messages } = await socket.next('dm.history', (m) => m.reqId === 'h')
  return messages.at(-1)!
}
