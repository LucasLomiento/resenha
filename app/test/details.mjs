// Teste das coisas miúdas da interface: a tela de entrada, foco e teclado nos menus, Ctrl+K,
// convite colado, janela que reabre como estava. É o app de verdade (janelas escondidas) contra
// o servidor local, sem call nem mídia: leva menos de um minuto.
//
// Uso: npm -w app run e2e:details (porta e perfis: RESENHA_E2E_PORT e RESENHA_E2E_PROFILE;
// RESENHA_SHOTS=pasta salva capturas).

import { rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright-core'
import { startServer } from './local-server.mjs'

const SHOTS = process.env.RESENHA_SHOTS
const APP_DIR = new URL('..', import.meta.url).pathname
const PORT = Number(process.env.RESENHA_E2E_PORT ?? 8797)
const PROFILE = `${process.env.RESENHA_E2E_PROFILE ?? 'e2e'}-miudo`
const SERVER = `http://127.0.0.1:${PORT}`
const PASSWORD = 'senha-de-teste-1'

let failures = 0
function check(ok, label, detail = '') {
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}
/** Um passo que quebra (elemento que não aparece) conta como falha e o teste segue. */
async function step(label, run) {
  try {
    await run()
  } catch (err) {
    check(false, label, err.message.split('\n')[0])
  }
}

async function shot(side, name) {
  if (!SHOTS) return
  await side.page.waitForTimeout(350)
  const png = await side.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
  )
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
}

async function api(path, body, token, method = body === undefined ? 'GET' : 'POST') {
  const res = await fetch(SERVER + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`${path}: ${data.error}`)
  return data
}

async function inviteFor(guildId, token) {
  const ws = new WebSocket(`${SERVER.replace('http', 'ws')}/api/g/${guildId}/ws`)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('convite não chegou')), 10_000)
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token }))
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.t === 'ready') ws.send(JSON.stringify({ t: 'invite.create', maxAge: 0, maxUses: null }))
      if (msg.t !== 'invite.created') return
      clearTimeout(timer)
      ws.close()
      resolve(msg.code)
    }
  })
}

async function launch(profile, fresh = true) {
  if (fresh) rmSync(join(homedir(), '.config', `resenha-${profile}`), { recursive: true, force: true })
  const app = await electron.launch({
    executablePath: electronPath,
    args: [APP_DIR],
    env: { ...process.env, RESENHA_PROFILE: profile, RESENHA_HIDDEN: '1', RESENHA_INK_DRY: '1', LANGUAGE: 'pt_BR' },
  })
  const page = await app.firstWindow()
  if (fresh) {
    await page.evaluate(() => localStorage.setItem('resenha.settings', JSON.stringify({ sounds: false, noiseReduction: 'off' })))
    await page.reload()
  }
  page.on('pageerror', (err) => {
    check(false, `erro na página (${profile})`, err.message)
  })
  return { app, page }
}

async function login({ page }, username) {
  const toLogin = page.getByRole('tab', { name: 'Entrar', exact: true })
  await toLogin.waitFor({ timeout: 10_000 })
  if ((await toLogin.getAttribute('aria-selected')) !== 'true') await toLogin.click({ force: true })
  await page.getByLabel('Nome de usuário').fill(username)
  await page.getByLabel('Senha').fill(PASSWORD)
  await page.getByLabel('Senha').press('Enter')
  await page.locator('.shell[data-status=open]').waitFor({ timeout: 15_000 })
}

/** Manda pro app o que o processo principal mandaria (convite aberto por link, estado da atualização). */
const fromMain = (side, channel, data) =>
  side.app.evaluate(({ BrowserWindow }, [channel, data]) => BrowserWindow.getAllWindows()[0].webContents.send(channel, data), [channel, data])

/** Quem está com o foco: a etiqueta, ou o texto. */
const focused = (page) =>
  page.evaluate(() => {
    const el = document.activeElement
    return el === document.body ? 'nada' : (el?.getAttribute('aria-label') ?? el?.getAttribute('placeholder') ?? el?.textContent ?? '').trim().slice(0, 60)
  })

/** Espera a condição valer por até `ms`; devolve se valeu. */
async function until(run, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (await run()) return true
    await new Promise((r) => setTimeout(r, 60))
  }
  return false
}

const server = await startServer(PORT)
const lucas = await api('/api/register', { username: 'lucas', name: 'Lucas', password: PASSWORD })
const turma = await api('/api/guilds', { name: 'Turma' }, lucas.token)
const turmaCode = await inviteFor(turma.id, lucas.token)
await api('/api/register', { username: 'duarte', name: 'Duarte', password: PASSWORD, invite: turmaCode })
const marina = await api('/api/register', { username: 'marina', name: 'Marina', password: PASSWORD, invite: turmaCode })
const outro = await api('/api/guilds', { name: 'Outro Servidor' }, lucas.token)
const outroCode = await inviteFor(outro.id, lucas.token)

let a = null
let b = null
try {
  a = await launch(`${PROFILE}-a`)
  b = await launch(`${PROFILE}-b`)

  // ---------- Tela de entrada ----------

  await step('tela de entrada: versão e atualização', async () => {
    const { page } = b
    await page.getByLabel('Nome de usuário').waitFor({ timeout: 10_000 })
    check(await until(() => page.evaluate(() => document.activeElement?.autocomplete === 'username')), 'tela de entrada já abre com o cursor no nome de usuário')
    const foot = page.locator('.side .version')
    const version = await b.app.evaluate(({ app }) => app.getVersion())
    check((await foot.innerText()).trim() === `Resenha ${version}`, 'tela de entrada mostra a versão instalada', await foot.innerText())
    await fromMain(b, 'update:state', { status: 'downloading', version: '9.9.9', percent: 42 })
    check(await until(async () => (await foot.innerText()).includes('Baixando a 9.9.9 (42%)')), 'tela de entrada mostra a atualização baixando')
    await fromMain(b, 'update:state', { status: 'ready', version: '9.9.9' })
    await foot.getByRole('button', { name: 'Reiniciar e atualizar' }).waitFor({ timeout: 3000 })
    check(true, 'tela de entrada deixa atualizar antes de entrar')
    await shot(b, 'miudo-entrar-atualizar')
    await fromMain(b, 'update:state', { status: 'none' })
  })

  await step('senha: mostrar e Caps Lock', async () => {
    const { page } = b
    const field = page.getByLabel('Senha')
    await field.fill('abc')
    await page.getByRole('button', { name: 'Mostrar', exact: true }).click({ force: true })
    const shown = await field.getAttribute('type')
    await page.getByRole('button', { name: 'Esconder', exact: true }).click({ force: true })
    check(shown === 'text' && (await field.getAttribute('type')) === 'password' && (await field.inputValue()) === 'abc', 'dá pra ver a senha digitada e esconder de novo')
    await field.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'A', bubbles: true, modifierCapsLock: true })))
    check(await until(() => page.getByText('O Caps Lock está ligado.').isVisible()), 'Caps Lock ligado avisa no campo da senha')
    await field.fill('')
  })

  await step('tela de entrada aberta sem internet', async () => {
    const { page } = b
    let asked = 0
    await page.route('**/api/status', (route) => (++asked === 1 ? route.abort() : route.continue()))
    await page.reload()
    await page.getByLabel('Nome de usuário').waitFor({ timeout: 10_000 })
    await until(() => asked === 1)
    await page.evaluate(() => window.dispatchEvent(new Event('online')))
    check(await until(() => asked === 2, 3000), 'tela de entrada aberta sem internet confere o cadastro de novo quando ela volta')
    await page.unroute('**/api/status')
  })

  await step('convite com a tela de entrada aberta', async () => {
    const { page } = b
    await fromMain(b, 'invite', outroCode)
    const filled = await until(async () => (await page.getByLabel('Convite').count()) === 1 && (await page.getByLabel('Convite').inputValue()) === outroCode)
    check(filled, 'link de convite com a tela de entrada já aberta preenche o convite')
    await page.locator('.invite strong', { hasText: 'Outro Servidor' }).waitFor({ timeout: 5000 })
    await shot(b, 'miudo-entrar-convite')
  })

  await step('nome de usuário com @', async () => {
    await login(b, '@Duarte ')
    check(true, 'entrar com @ e maiúscula no nome de usuário funciona')
  })

  await login(a, 'lucas')
  const page = a.page
  const switcher = page.locator('.switcher input')
  const composer = page.getByPlaceholder('Mensagem em #geral')
  const settings = page.locator('.settings')
  const openTurma = async () => {
    await page.getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
    await composer.waitFor({ timeout: 10_000 })
  }
  await openTurma()

  // ---------- Convite colado ----------

  await step('convite colado', async () => {
    const dialog = b.page.getByRole('dialog', { name: /convite/i })
    const field = dialog.locator('input')
    await field.waitFor({ timeout: 5000 }) // o convite aberto no login espera a pessoa entrar
    const found = () => until(() => dialog.locator('.preview-name', { hasText: 'Outro Servidor' }).isVisible(), 3000)
    const results = []
    for (const text of [`${SERVER}/i/${outroCode}?x=1`, `entra aí: ${SERVER}/i/${outroCode} valeu`, `${SERVER}/i/${outroCode}.`, ` ${outroCode} `]) {
      await field.fill('')
      await field.fill(text)
      results.push(await found())
    }
    check(results.every(Boolean), 'convite colado com sobra em volta (?x=1, ponto, a mensagem inteira) é achado', results.join(', '))
    await field.fill('https://discord.gg/abc123')
    check(await until(() => dialog.getByText('Convite inválido, vencido ou já usado.').isVisible()), 'link que não é convite avisa em vez de ficar calado')
    await field.fill('abc')
    await field.press('Enter')
    check(await until(() => dialog.getByText('Convite inválido, vencido ou já usado.').isVisible()), 'código pela metade avisa ao apertar Enter')
    await shot(b, 'miudo-convite-invalido')
    await field.fill(outroCode)
    await field.press('Enter')
    await b.page.getByRole('button', { name: 'Outro Servidor', exact: true }).first().waitFor({ timeout: 8000 })
    check(await until(async () => (await dialog.count()) === 0), 'colar o convite e apertar Enter na hora entra no servidor')
  })

  // ---------- Menus: foco e teclado ----------

  await step('menu pelo teclado', async () => {
    await composer.click({ force: true })
    const status = page.getByRole('button', { name: /^Status:/ }).first()
    await status.focus()
    await page.keyboard.press('Enter')
    const menu = page.locator('.popover .menu')
    await menu.waitFor({ timeout: 3000 })
    await until(() => menu.evaluate((el) => el.contains(document.activeElement)))
    await page.keyboard.press('End')
    const last = await focused(page)
    await page.keyboard.press('ArrowDown')
    const wrapped = await focused(page)
    await page.keyboard.press('Escape')
    await menu.waitFor({ state: 'detached', timeout: 3000 })
    check(last === 'Editar perfil' && wrapped !== last && /^Status:/.test(await focused(page)), 'menu de status: End e setas andam pelos itens, e o Esc devolve o foco', `${last} → ${wrapped} → ${await focused(page)}`)
  })

  await step('menu pelo botão direito', async () => {
    const row = page.locator('nav button.channel').first()
    await row.click({ button: 'right', force: true })
    const menu = page.locator('.popover.menu')
    await menu.waitFor({ timeout: 3000 })
    await until(() => menu.evaluate((el) => el.contains(document.activeElement)))
    const none = await menu.locator('button:focus').count()
    await page.keyboard.press('ArrowDown')
    const first = await focused(page)
    await page.keyboard.press('ArrowUp')
    const last = await focused(page)
    check(none === 0 && first === 'Marcar como lido' && last === 'Apagar canal', 'menu do botão direito: nada marcado ao abrir, e as setas andam (dando a volta)', `${first} → ${last}`)
    // Abre a confirmação pelo teclado e desiste: o foco volta pro canal.
    await page.keyboard.press('Enter')
    await page.getByRole('dialog', { name: /Apagar/ }).waitFor({ timeout: 3000 })
    await page.keyboard.press('Escape')
    check(await until(() => row.evaluate((el) => el === document.activeElement)), 'cancelar a confirmação aberta pelo menu devolve o foco')
  })

  await step('menu mais alto que a janela', async () => {
    await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 560))
    await page.waitForTimeout(300)
    const bounds = await page.evaluate(async () => {
      const row = document.querySelector('nav button.channel')
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 540 }))
      await new Promise((r) => setTimeout(r, 200))
      const list = document.querySelector('.popover.menu .list')
      const button = list.querySelector('button')
      for (let i = 0; i < 30; i++) list.append(button.cloneNode(true))
      await new Promise((r) => setTimeout(r, 200))
      const box = list.getBoundingClientRect()
      return { top: box.top, bottom: box.bottom, height: innerHeight, scrolls: list.scrollHeight > list.clientHeight, item: button.offsetHeight }
    })
    check(bounds.top >= 0 && bounds.bottom <= bounds.height && bounds.scrolls && bounds.item === 32, 'menu comprido cabe na janela e rola', JSON.stringify(bounds))
    await page.keyboard.press('Escape')
    await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 700))
  })

  // ---------- Ctrl+K ----------

  await step('Ctrl+K: foco e busca', async () => {
    await composer.click({ force: true })
    await page.keyboard.press('Control+k')
    await until(() => switcher.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Escape')
    check(await until(() => composer.evaluate((el) => el === document.activeElement)), 'fechar o Ctrl+K devolve o cursor pro campo de mensagem')

    await page.keyboard.press('Control+k')
    const names = async (query) => {
      await switcher.fill(query)
      await page.waitForTimeout(80)
      return (await page.locator('.switcher .item .name').allInnerTexts()).map((n) => n.trim())
    }
    const everyone = await names('@')
    check(everyone.includes('Duarte') && everyone.includes('Marina'), 'Ctrl+K com só o @ lista as pessoas', everyone.join(', '))
    const typo = [await names('duarti'), await names('turna'), await names('GÉRAL')]
    check((await names('configurações'))[0] === 'Configurações', 'Ctrl+K acha a tela de configurações pelo nome')
    check(typo[0][0] === 'Duarte' && typo[1][0] === 'Turma' && typo[2][0] === 'geral', 'Ctrl+K perdoa um erro de digitação, acento e maiúscula', typo.map((n) => n[0]).join(', '))
    await switcher.fill('duarte')
    await switcher.evaluate((el) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true })))
    await page.waitForTimeout(150)
    check((await switcher.count()) === 1, 'Enter que confirma o teclado japonês não escolhe o item do Ctrl+K')
    await page.keyboard.press('Escape')
  })

  await step('ir pra outro lugar com as configurações abertas', async () => {
    await page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
    await settings.waitFor({ timeout: 3000 })
    await page.keyboard.press('Control+k')
    await switcher.fill('geral')
    await switcher.press('Enter')
    check(await until(async () => (await settings.count()) === 0), 'Ctrl+K pra um canal sai das configurações')

    // Com o perfil por salvar, fica: nem o Ctrl+K nem a busca das configurações jogam a alteração fora.
    await page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
    await page.locator('.settings-nav button', { hasText: 'Perfil' }).first().click({ force: true })
    const name = page.locator('[data-setting="profile.name"] input').first()
    await name.fill('Lucas Novo')
    await page.waitForTimeout(150)
    await page.keyboard.press('Control+k')
    await switcher.fill('geral')
    await switcher.press('Enter')
    await page.waitForTimeout(250)
    const afterSwitcher = (await settings.count()) === 1 && (await name.inputValue())
    await page.locator('.settings-nav input').fill('volume')
    await page.locator('.settings-nav input').press('Enter')
    await page.waitForTimeout(250)
    const afterSearch = (await name.count()) === 1 && (await name.inputValue())
    check(afterSwitcher === 'Lucas Novo' && afterSearch === 'Lucas Novo', 'perfil por salvar não se perde pelo Ctrl+K nem pela busca', `${afterSwitcher} / ${afterSearch}`)
    await shot(a, 'miudo-perfil-por-salvar')
    await page.getByRole('button', { name: /^(Desfazer|Descartar|Redefinir)/ }).first().click({ force: true })
    await page.keyboard.press('Escape')
    check(await until(async () => (await settings.count()) === 0), 'desfeita a alteração, as configurações fecham')
  })

  await step('Enter salva o nome do servidor', async () => {
    await page.getByRole('button', { name: 'Outro Servidor', exact: true }).first().click({ button: 'right', force: true })
    await page.getByRole('menuitem', { name: /Configurações/ }).click({ force: true })
    const name = page.locator('.settings-content input:not([type=file])').first()
    await name.fill('Servidor Novo')
    await name.press('Enter')
    check(await until(async () => (await page.locator('.settings-nav .heading', { hasText: 'Servidor Novo' }).count()) === 1), 'Enter no nome do servidor salva')
    await page.keyboard.press('Escape')
    check(await until(async () => (await settings.count()) === 0), 'depois de salvar, o Esc fecha as configurações do servidor')
  })

  // ---------- Conversas privadas ----------

  await step('fechar a conversa aberta', async () => {
    await page.keyboard.press('Control+k')
    await switcher.fill('duarte')
    await switcher.press('Enter')
    await page.getByPlaceholder(/Mensagem .*Duarte/).waitFor({ timeout: 5000 })
    await page.getByRole('button', { name: 'Fechar conversa', exact: true }).first().click({ force: true })
    check(await until(async () => (await page.getByRole('tab', { name: /^Online/ }).count()) === 1), 'fechar a conversa aberta volta pros amigos')
  })

  await step('ligar pra quem não aceita mensagem', async () => {
    await api('/api/me', { dmPolicy: 'friends' }, marina.token, 'PATCH')
    await page.keyboard.press('Control+k')
    await switcher.fill('duarte')
    await switcher.press('Enter')
    await page.getByPlaceholder(/Mensagem .*Duarte/).waitFor({ timeout: 5000 })
    await page.evaluate(() => {
      window.__joined = []
      const real = window.__call.join.bind(window.__call)
      window.__call.join = async (transport) => void window.__joined.push(transport.channelId)
      window.__restoreJoin = () => (window.__call.join = real)
    })
    // Na conversa com o Duarte, uma menção à Marina abre o cartão dela.
    const field = page.getByPlaceholder(/Mensagem .*Duarte/)
    await field.fill(`chama a <@${marina.user.id}>`)
    await field.press('Enter')
    await page.locator('article .mention', { hasText: 'Marina' }).first().click({ force: true })
    const card = page.locator('.profile-pop')
    await card.waitFor({ timeout: 3000 })
    await shot(a, 'miudo-cartao')
    await card.getByRole('button', { name: 'Ligar', exact: true }).click({ force: true })
    await page.getByText('Essa pessoa só recebe mensagem de amigos.').first().waitFor({ timeout: 10_000 })
    await page.waitForTimeout(200)
    const joined = await page.evaluate(() => (window.__restoreJoin(), window.__joined))
    check(joined.length === 0, 'ligação recusada (não aceita mensagens) não liga pra outra pessoa', `ligou: ${joined.length}`)
    await page.keyboard.press('Escape')
  })

  // ---------- Ausente automático ----------

  await step('ausente automático', async () => {
    const status = page.getByRole('button', { name: /^Status:/ }).first()
    // O sistema de mentira diz há quanto tempo ninguém mexe no computador, e o relógio do app anda 11 min.
    const system = (seconds) =>
      a.app.evaluate(({ ipcMain }, seconds) => {
        ipcMain.removeHandler('idle:seconds')
        ipcMain.handle('idle:seconds', () => seconds)
      }, seconds)
    await system(3)
    await page.evaluate(() => {
      const real = Date.now.bind(Date)
      window.__clock = 0
      Date.now = () => real() + window.__clock
      document.hasFocus = () => false
      window.__clock = 11 * 60_000
    })
    await page.waitForTimeout(2500)
    const playing = await status.getAttribute('aria-label')
    await system(700)
    await page.evaluate(() => (window.__clock += 11_000))
    const gone = await until(async () => /Ausente/.test(await status.getAttribute('aria-label')), 4000)
    await system(1)
    await page.evaluate(() => (window.__clock += 11_000))
    const back = await until(async () => /Online/.test(await status.getAttribute('aria-label')), 4000)
    check(/Online/.test(playing) && gone && back, 'usando outro programa a pessoa não fica ausente; com o computador parado, fica, e volta sozinha', `${playing} / ${gone} / ${back}`)
  })

  // ---------- Aparelho desligado ----------

  await step('microfone escolhido que foi desligado', async () => {
    await page.evaluate(() => {
      const s = JSON.parse(localStorage.getItem('resenha.settings'))
      localStorage.setItem('resenha.settings', JSON.stringify({ ...s, inputDevice: 'sumiu', outputDevice: 'sumiu' }))
    })
    await page.reload()
    await page.locator('.shell[data-status=open]').waitFor({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Opções do microfone', exact: true }).click({ force: true })
    const standard = page.locator('.popover.menu button', { hasText: 'Padrão do sistema' })
    await standard.waitFor({ timeout: 5000 })
    const checked = await standard.locator('.check').count()
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
    await page.locator('.settings-nav button', { hasText: 'Voz e vídeo' }).first().click({ force: true })
    const select = page.locator('[data-setting="voice.input"] select')
    const label = () => select.evaluate((el) => el.selectedOptions[0]?.textContent ?? '(vazio)')
    await until(async () => (await label()).startsWith('Desconectado'))
    const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('resenha.settings')).inputDevice)
    check(checked === 1 && (await label()).startsWith('Desconectado') && kept === 'sumiu', 'microfone desligado: o campo diz isso (em vez de ficar vazio) e a escolha fica guardada', await label())
    await shot(a, 'miudo-microfone-desligado')
  })

  // ---------- Sair da conta ----------

  await step('sair da conta', async () => {
    await page.locator('.settings-nav button', { hasText: 'Sair da conta' }).first().click({ force: true })
    // Rede travada: o pedido de sair nunca é respondido.
    await page.route('**/api/logout', () => {})
    await page.locator('.modal button', { hasText: 'Sair' }).last().click({ force: true })
    const out = await until(async () => (await page.getByLabel('Nome de usuário').count()) === 1, 8000)
    check(out, 'com a rede travada, sair da conta não fica preso esperando o servidor')
    await page.unroute('**/api/logout')
    await login(a, 'lucas')
    await page.waitForTimeout(300)
    check((await settings.count()) === 0, 'sair e entrar de novo não abre as configurações sozinho')
  })

  // ---------- Janela ----------

  await step('janela reabre como estava', async () => {
    await page.waitForTimeout(700)
    await a.app.close()
    a = await launch(`${PROFILE}-a`, false)
    const size = await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getSize())
    check(size.join('x') === '1100x700', 'a janela reabre do tamanho que estava', size.join('x'))
  })
} finally {
  await a?.app.close().catch(() => {})
  await b?.app.close().catch(() => {})
  server.stop()
}

console.log(failures ? `\n${failures} falha(s)` : '\nTudo certo.')
process.exit(failures ? 1 : 0)
