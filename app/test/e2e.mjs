// Teste de ponta a ponta com duas instâncias reais do app (janelas escondidas)
// contra o servidor local. Não usa microfone nem tela de verdade: o microfone
// é um oscilador e a "tela" é um canvas animado com o horário codificado em
// pixels, o que permite medir o atraso de ponta a ponta no lado de quem assiste.
//
// Por padrão roda leve (720p) e SEM áudio da tela, porque o venmic religa as
// saídas dos apps que estão tocando (Spotify, Discord...) e isso pode fazer o
// som do PC engasgar enquanto o teste roda. Opcional:
//   RESENHA_E2E_AUDIO=1  liga o venmic e confere no grafo do PipeWire que o
//                        áudio da tela pega outros apps mas não o próprio app
//   RESENHA_E2E_FULL=1   transmite em 1440p (duas codificações pesadas na CPU)
//
// Uso: npm run dev:server (em outro terminal) e depois npm -w app run e2e

import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import electronPath from 'electron'
import { _electron as electron } from 'playwright-core'
import { chatChecks } from './chat-checks.mjs'
import { TRACKS, startFakeSpotify } from './fake-spotify.mjs'
import { startServer } from './local-server.mjs'

/** RESENHA_SHOTS=pasta salva capturas da interface pra revisão visual. */
const SHOTS = process.env.RESENHA_SHOTS
const APP_DIR = new URL('..', import.meta.url).pathname
const withAudio = process.env.RESENHA_E2E_AUDIO === '1' && process.platform === 'linux'
const full = process.env.RESENHA_E2E_FULL === '1'
/**
 * RESENHA_E2E_SFU=1: a tela vai pelo SFU do Cloudflare de verdade já com uma pessoa
 * assistindo (precisa de REALTIME_APP_ID e REALTIME_APP_SECRET no server/.dev.vars). A sala
 * passa pelo Cloudflare durante a tela (sala direta nunca usa o SFU). Todas as checagens da
 * tela passam a valer pelo SFU.
 */
const viaSfu = process.env.RESENHA_E2E_SFU === '1'
const targetWidth = full ? 2560 : 1280

let failures = 0
/** Erros de console que indicam que o microfone caiu no plano B (sem processamento). */
const micFallbacks = []

/** Captura pelo processo principal: page.screenshot trava em janela escondida. */
async function shot(side, name) {
  if (!SHOTS) return
  // A janela escondida pinta fora da tela: espera o quadro novo (e as transições curtas) antes de capturar.
  await side.page.waitForTimeout(350)
  const png = await side.app.evaluate(async ({ BrowserWindow }) =>
    (await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString('base64'),
  )
  writeFileSync(join(SHOTS, `${name}.png`), Buffer.from(png, 'base64'))
}
function check(ok, label, detail = '') {
  console.log(`${ok ? '✔' : '✘'} ${label}${detail ? ` — ${detail}` : ''}`)
  if (!ok) failures++
}

async function launch(profile) {
  rmSync(join(homedir(), '.config', `resenha-${profile}`), { recursive: true, force: true })
  const app = await electron.launch({
    executablePath: electronPath,
    args: [APP_DIR],
    // RESENHA_INK_DRY: a camada dos rabiscos não abre de verdade, só registra o que chegou.
    // LANGUAGE: perfil novo segue o idioma do sistema; o teste procura os textos em português.
    env: { ...process.env, RESENHA_PROFILE: profile, RESENHA_HIDDEN: '1', RESENHA_INK_DRY: '1', LANGUAGE: 'pt_BR' },
  })
  // Os avisos do sistema ficam anotados no processo principal, sem aparecer na tela de quem roda o teste.
  await app.evaluate(({ Notification }) => {
    const log = (globalThis.__notices = [])
    Notification.prototype.show = function () {
      log.push({ title: this.title, body: this.body, closed: false, ref: this })
    }
    Notification.prototype.close = function () {
      for (const notice of log) if (notice.ref === this) notice.closed = true
    }
  })
  const page = await app.firstWindow()
  // As conexões com os servidores passam pelo teste, pra dar pra derrubar uma no meio (queda de rede).
  const guildSockets = []
  await page.routeWebSocket(/\/api\/g\/[^/]+\/ws$/, (ws) => {
    guildSockets.push({ ws, server: ws.connectToServer() })
  })
  // Sem sons do app durante o teste (nada toca na caixa de som de quem roda). Sem RNNoise
  // também: o microfone falso é um tom puro, e pro RNNoise apito não é voz.
  await page.evaluate(
    (sfu) =>
      localStorage.setItem(
        'resenha.settings',
        JSON.stringify({ sounds: false, noiseReduction: 'off', streamVolume: 0, musicVolume: 0, ...(sfu ? { sfuMinViewers: 1 } : {}) }),
      ),
    viaSfu,
  )
  await page.reload()
  page.on('console', (msg) => {
    // Erros, e os avisos do SFU (quando a tela desiste do Cloudflare e segue direta, o motivo aparece aqui).
    if (msg.type() !== 'error' && !msg.text().startsWith('[sfu]')) return
    console.log(`   [${profile}] ${msg.text()}`)
    if (/processamento do microfone indisponível|RNNoise não carregou|processador do microfone parou/.test(msg.text())) {
      micFallbacks.push(profile)
    }
  })
  page.on('pageerror', (err) => console.log(`   [${profile}] pageerror: ${err.message}`))
  /** Derruba a conexão com o servidor como uma queda de rede (sem aviso dos dois lados) e espera o app voltar. */
  async function dropGuild() {
    const before = guildSockets.length
    const { ws, server } = guildSockets[before - 1]
    server.close({ code: 4000, reason: 'queda' })
    ws.close({ code: 4000, reason: 'queda' })
    for (let i = 0; i < 100 && guildSockets.length === before; i++) await page.waitForTimeout(100)
    return guildSockets.length > before
  }
  return { app, page, dropGuild, guildSockets }
}

/** Os avisos do sistema de um dos lados (anotados no processo principal). */
const notices = (side) => side.app.evaluate(() => globalThis.__notices.map(({ title, body, closed }) => ({ title, body, closed })))

/**
 * A janela escondida do teste responde que está em foco, e com foco o app não manda aviso do
 * sistema: `away` faz a pessoa "sair da frente" (e voltar) só pro app daquele lado.
 */
const away = (side, on) =>
  side.page.evaluate((on) => {
    if (on) document.hasFocus = () => false
    else delete document.hasFocus
  }, on)

/** Espera um aviso aparecer (`closed: false`) ou sumir (`closed: true`); devolve o último com esse texto. */
async function noticeFor(side, text, closed) {
  let found = null
  for (let i = 0; i < 50; i++) {
    found = (await notices(side)).filter((n) => n.title.includes(text) || n.body.includes(text)).at(-1) ?? null
    if (found && found.closed === closed) return found
    await side.page.waitForTimeout(100)
  }
  return found
}

/**
 * Outro aparelho da mesma pessoa (como o celular): uma conexão à parte com o Home dela, que
 * manda uma mensagem privada (`content`) ou marca a conversa com `peerId` como lida.
 */
async function otherDevice(account, peerId, content = null) {
  // Um nonce por mensagem: o servidor trata nonce repetido como reenvio da mesma.
  const nonce = crypto.randomUUID()
  const ws = new WebSocket(`${SERVER.replace('http', 'ws')}/api/home/${account.user.id}/ws`)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('o outro aparelho não terminou')), 10_000)
    const done = () => {
      clearTimeout(timer)
      ws.close()
      resolve()
    }
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token: account.token }))
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.t === 'ready') ws.send(JSON.stringify({ t: 'dm.open', userId: peerId, reqId: 'o' }))
      if (msg.t === 'dm.channel' && msg.reqId === 'o') {
        if (content) ws.send(JSON.stringify({ t: 'dm.send', channelId: msg.channel.id, content, attachmentIds: [], nonce }))
        else ws.send(JSON.stringify({ t: 'dm.history', reqId: 'h', channelId: msg.channel.id }))
      }
      if (msg.t === 'dm.message' && msg.nonce === nonce) done()
      if (msg.t === 'dm.history' && msg.reqId === 'h') {
        ws.send(JSON.stringify({ t: 'dm.ack', channelId: msg.channelId, messageId: msg.messages.at(-1).id }))
      }
      if (msg.t === 'dm.read') done()
    }
  })
}

/** Família de IP do caminho em uso na primeira conexão da call (pelas estatísticas do WebRTC). */
async function pathFamily(page) {
  return page.evaluate(async () => {
    const pc = window.__call.peerList[0]?.pc
    if (!pc) return null
    const report = await pc.getStats()
    let family = null
    report.forEach((s) => {
      if (s.type !== 'transport' || !s.selectedCandidatePairId) return
      const local = report.get(report.get(s.selectedCandidatePairId)?.localCandidateId)
      if (local?.address) family = local.address.includes(':') ? 'ipv6' : 'ipv4'
    })
    return family
  })
}

/** Voz que chega da primeira conexão: amostras recebidas e as disfarçadas (pacote que faltou). */
async function voiceStats(page) {
  return page.evaluate(async () => {
    let out = { samples: 0, concealed: 0 }
    ;(await window.__call.peerList[0].pc.getStats()).forEach((s) => {
      if (s.type === 'inbound-rtp' && s.kind === 'audio' && s.totalSamplesReceived > out.samples) {
        out = { samples: s.totalSamplesReceived, concealed: s.concealedSamples ?? 0 }
      }
    })
    return out
  })
}

/** Microfone falso (oscilador) no lugar do real; o microfone virtual do venmic passa direto. */
async function fakeMic(page) {
  await page.evaluate(installFakeMic)
}

/** Roda na página (também antes do app carregar, num recarregamento: `page.addInitScript`). */
function installFakeMic() {
  {
    const ctx = new AudioContext()
    const osc = ctx.createOscillator()
    osc.frequency.value = 440
    const gain = ctx.createGain()
    gain.gain.value = 0
    const dest = ctx.createMediaStreamDestination()
    osc.connect(gain).connect(dest)
    osc.start()
    window.__micGain = gain
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    // Câmera falsa: um canvas pequeno animado.
    const cam = document.createElement('canvas')
    cam.width = 640
    cam.height = 360
    const g = cam.getContext('2d')
    let t = 0
    setInterval(() => {
      g.fillStyle = `hsl(${(t += 4) % 360} 60% 45%)`
      g.fillRect(0, 0, 640, 360)
    }, 33)
    const camStream = cam.captureStream(30)
    // Duas câmeras de mentira (o PC de quem roda o teste pode ter qualquer número delas).
    const realEnumerate = navigator.mediaDevices.enumerateDevices.bind(navigator.mediaDevices)
    navigator.mediaDevices.enumerateDevices = async () => [
      ...(await realEnumerate()).filter((d) => d.kind !== 'videoinput'),
      ...[1, 2].map((n) => ({ kind: 'videoinput', deviceId: `fake-cam-${n}`, groupId: 'fake-cams', label: `Câmera de teste ${n}`, toJSON: () => ({}) })),
    ]
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints?.video) {
        // A última câmera pedida (a prévia do diálogo pede cada uma; a de verdade vem depois).
        window.__lastCamera = constraints.video.deviceId?.exact ?? 'default'
        return new MediaStream([camStream.getVideoTracks()[0].clone()])
      }
      if (constraints?.audio?.deviceId?.exact) return real(constraints)
      return new MediaStream([dest.stream.getAudioTracks()[0].clone()])
    }
  }
}

/**
 * "Tela" falsa: canvas 2560x1440 a 60 fps com movimento e o Date.now() em 48 blocos no topo.
 * `stereo`: com áudio de teste gerado na memória (440 Hz só na esquerda, 1500 Hz só na direita),
 * que não toca em lugar nenhum (quem assiste está com o volume da tela em 0).
 */
async function fakeScreen({ page, app }, stereo = false) {
  await app.evaluate(({ desktopCapturer, nativeImage }) => {
    desktopCapturer.getSources = async () => [{ id: 'screen:1', name: 'Teste', thumbnail: nativeImage.createEmpty() }]
  })
  await page.evaluate((stereo) => {
    const canvas = document.createElement('canvas')
    canvas.width = 2560
    canvas.height = 1440
    const g = canvas.getContext('2d')
    let frame = 0
    setInterval(() => {
      frame++
      if (window.__staticScreen) {
        // Fundo liso: o teste dos rabiscos compara pixel a pixel.
        g.fillStyle = '#202028'
        g.fillRect(0, 0, 2560, 1440)
      } else {
        g.fillStyle = `hsl(${frame % 360} 50% 35%)`
        g.fillRect(0, 0, 2560, 1440)
        for (let i = 0; i < 24; i++) {
          g.fillStyle = `hsl(${(frame * 7 + i * 30) % 360} 80% 60%)`
          g.fillRect((frame * 17 + i * 113) % 2400, 80 + ((i * 61) % 1300), 160, 100)
        }
      }
      // Traços de caneta como a camada de lá desenha (ink-overlay.py), com o nome no começo.
      const u = 1440 / 1080
      for (const s of window.__inkStrokes?.values() ?? []) {
        if (s.points.length < 2) continue
        g.lineCap = 'round'
        g.lineJoin = 'round'
        for (const [width, style, alpha] of [[8 * u, '#000', 0.45], [4.8 * u, s.color, 1]]) {
          g.globalAlpha = alpha
          g.strokeStyle = style
          g.lineWidth = width
          g.beginPath()
          s.points.forEach(([x, y], i) => (i ? g.lineTo(x * 2560, y * 1440) : g.moveTo(x * 2560, y * 1440)))
          g.stroke()
        }
        if (performance.now() - s.updated < 1600) {
          g.font = `bold ${13 * u}px sans-serif`
          const [x, y] = [s.points[0][0] * 2560 + 12 * u, s.points[0][1] * 1440 + 12 * u]
          const w = g.measureText(s.name).width + 14 * u
          const h = 21 * u
          g.globalAlpha = 0.95
          g.fillStyle = s.color
          g.beginPath()
          g.roundRect(x, y, w, h, h / 2)
          g.fill()
          g.globalAlpha = 0.9
          g.fillStyle = '#0d0b17'
          g.fillText(s.name, x + 7 * u, y + 4 * u + 13 * u * 0.8)
        }
        g.globalAlpha = 1
      }
      const t = Date.now()
      for (let b = 0; b < 48; b++) {
        g.fillStyle = Math.floor(t / 2 ** b) % 2 ? '#fff' : '#000'
        g.fillRect(b * 40, 0, 40, 40)
      }
      // O quadradinho que a camada dos rabiscos desenharia no monitor (o teste liga quando ela está no "certo").
      if (window.__inkProbe) {
        g.fillStyle = '#ff00ff'
        g.fillRect(0, 0, 48, 48)
      }
    }, 1000 / 60)
    const stream = canvas.captureStream(60)
    let audio = null
    if (stereo) {
      const ctx = new AudioContext()
      const merger = ctx.createChannelMerger(2)
      for (const [hz, channel] of [
        [440, 0],
        [1500, 1],
      ]) {
        const osc = ctx.createOscillator()
        osc.frequency.value = hz
        osc.connect(merger, 0, channel)
        osc.start()
      }
      const dest = ctx.createMediaStreamDestination()
      dest.channelCount = 2
      merger.connect(dest)
      audio = dest.stream.getAudioTracks()[0]
    }
    navigator.mediaDevices.getDisplayMedia = async () => {
      // Como no Wayland: o Electron diz "janela" até pra monitor inteiro.
      const video = stream.getVideoTracks()[0].clone()
      const real = video.getSettings.bind(video)
      video.getSettings = () => ({ ...real(), displaySurface: 'window' })
      return new MediaStream([video, ...(audio ? [audio.clone()] : [])])
    }
  }, stereo)
}

/** Nível (dB) de cada tom em cada canal do áudio da tela que chega em quem assiste. */
async function stereoLevels(page) {
  return page.evaluate(async () => {
    const track = document.querySelector('.stream video')?.srcObject?.getAudioTracks?.()[0]
    if (!track) return null
    const ctx = new AudioContext()
    const split = ctx.createChannelSplitter(2)
    ctx.createMediaStreamSource(new MediaStream([track])).connect(split)
    const silent = ctx.createGain()
    silent.gain.value = 0
    silent.connect(ctx.destination)
    const analysers = [0, 1].map((channel) => {
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 8192
      split.connect(analyser, channel)
      analyser.connect(silent)
      return analyser
    })
    await new Promise((r) => setTimeout(r, 1500))
    const level = (analyser, hz) => {
      const bins = new Float32Array(analyser.frequencyBinCount)
      analyser.getFloatFrequencyData(bins)
      const i = Math.round(hz / (ctx.sampleRate / analyser.fftSize))
      return Math.round(Math.max(bins[i - 1], bins[i], bins[i + 1]))
    }
    const [left, right] = analysers
    const out = { left440: level(left, 440), left1500: level(left, 1500), right440: level(right, 440), right1500: level(right, 1500) }
    await ctx.close()
    return out
  })
}

/**
 * Nível (dB) dos tons do Spotify de mentira no som do bot que chega em quem ouve (pela conexão com
 * quem pôs o bot): esquerda na frequência da música, direita em 1500 Hz. Lê a faixa, não a caixa de som.
 */
async function musicLevels(page, leftHz, beforeHz = 0) {
  return page.evaluate(async ([leftHz, beforeHz]) => {
    const peer = window.__call?.peerList.find((p) => p.musicAudio.srcObject)
    const track = peer?.musicAudio.srcObject?.getAudioTracks?.()[0]
    if (!track) return null
    const ctx = new AudioContext()
    const split = ctx.createChannelSplitter(2)
    ctx.createMediaStreamSource(new MediaStream([track])).connect(split)
    const silent = ctx.createGain()
    silent.gain.value = 0
    silent.connect(ctx.destination)
    const analysers = [0, 1].map((channel) => {
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 8192
      split.connect(analyser, channel)
      analyser.connect(silent)
      return analyser
    })
    await new Promise((r) => setTimeout(r, 1500))
    const level = (analyser, hz) => {
      const bins = new Float32Array(analyser.frequencyBinCount)
      analyser.getFloatFrequencyData(bins)
      const i = Math.round(hz / (ctx.sampleRate / analyser.fftSize))
      return Math.round(Math.max(bins[i - 1], bins[i], bins[i + 1]))
    }
    const [left, right] = analysers
    const out = {
      left: level(left, leftHz),
      leftCross: level(left, 1500),
      right: level(right, 1500),
      rightCross: level(right, leftHz),
      // A frequência da música anterior (depois de pular, tem que ter sumido).
      before: beforeHz ? level(left, beforeHz) : null,
      volume: peer.musicAudio.volume,
    }
    await ctx.close()
    return out
  }, [leftHz, beforeHz])
}

/** Lê o horário dos pixels de cada quadro recebido: atraso = agora - horário desenhado. */
async function measureLatency(page, samples = 90) {
  return page.evaluate(async (samples) => {
    const video = document.querySelector('.stream video')
    const c = document.createElement('canvas')
    const g = c.getContext('2d', { willReadFrequently: true })
    const out = []
    const deadline = Date.now() + 15_000
    while (out.length < samples && Date.now() < deadline) {
      await new Promise((resolve) => {
        if ('requestVideoFrameCallback' in video) {
          const timer = setTimeout(resolve, 50)
          video.requestVideoFrameCallback(() => {
            clearTimeout(timer)
            resolve()
          })
        } else setTimeout(resolve, 16)
      })
      if (!video.videoWidth) continue
      const now = Date.now()
      c.width = video.videoWidth
      c.height = video.videoHeight
      g.drawImage(video, 0, 0)
      const sx = c.width / 2560
      const sy = c.height / 1440
      let t = 0
      for (let b = 0; b < 48; b++) {
        const px = g.getImageData(Math.floor((b * 40 + 20) * sx), Math.floor(20 * sy), 1, 1).data
        if (px[0] + px[1] + px[2] > 384) t += 2 ** b
      }
      const delay = now - t
      if (delay >= 0 && delay < 5000) out.push(delay)
    }
    return { delays: out, width: video.videoWidth, height: video.videoHeight }
  }, samples)
}

/** Posição e largura de um botão (pelo nome acessível), pra conferir que nada muda de lugar entre estados. */
function rectOf(page, name) {
  return page.getByRole('button', { name, exact: true }).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)}`
  })
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/** Entra pela tela de login (a conta já foi criada pela API). */
async function login(side, username) {
  const { page } = side
  await page.getByLabel('Nome de usuário').waitFor({ timeout: 10_000 })
  // Abre em "Entrar" (com convite pendente ou servidor vazio abriria em "Criar conta"): garante a aba.
  const toLogin = page.getByRole('tab', { name: 'Entrar', exact: true })
  if ((await toLogin.getAttribute('aria-selected')) !== 'true') await toLogin.click({ force: true })
  await page.getByLabel('Nome de usuário').fill(username)
  await page.getByLabel('Senha').fill(PASSWORD)
  await shot(side, '0-entrar')
  await page.getByRole('button', { name: 'Entrar', exact: true }).click({ force: true })
  await page.locator('.shell[data-status=open]').waitFor({ timeout: 15_000 })
}

/** Botão da barra lateral pelo nome exato (canal de texto "geral" ≠ voz "Geral"). */
function channel(page, name) {
  return page.locator('nav button.channel').filter({ hasText: new RegExp(`^\\s*${name}\\s*\\d*\\s*$`) }).first()
}

// ---------- Servidor local só do teste (porta própria, dados num diretório temporário) ----------

const PORT = Number(process.env.RESENHA_E2E_PORT ?? 8797)
const SERVER = `http://127.0.0.1:${PORT}`
const PASSWORD = 'senha-de-teste-1'
/** App próprio no Spotify ("Melhorar a conexão"), no Spotify de mentira. */
const OWN_SPOTIFY_APP = '0123456789abcdef0123456789abcdef'

/** Quadros que chegam no player de quem assiste durante `ms` (e o menor número de gente na call nesse tempo). */
async function watchFor(page, ms) {
  return page.evaluate(async (ms) => {
    let frames = 0
    let fewest = Infinity
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      const video = document.querySelector('.stream video')
      fewest = Math.min(fewest, document.querySelectorAll('nav .members .member').length)
      if (video && 'requestVideoFrameCallback' in video) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, 100)
          video.requestVideoFrameCallback(() => {
            clearTimeout(timer)
            frames++
            resolve()
          })
        })
      } else await new Promise((r) => setTimeout(r, 100))
    }
    return { frames, fewest }
  }, ms)
}

async function api(path, body, token) {
  const res = await fetch(SERVER + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const data = await res.json()
  if (!res.ok) throw new Error(`${path}: ${data.error}`)
  return data
}

/** Gera um convite pelo WebSocket do servidor (como o app faz). */
async function inviteFor(guildId, token) {
  const ws = new WebSocket(`${SERVER.replace('http', 'ws')}/api/g/${guildId}/ws`)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('convite não chegou')), 10_000)
    ws.onopen = () => ws.send(JSON.stringify({ t: 'auth', token }))
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data)
      if (msg.t === 'ready') ws.send(JSON.stringify({ t: 'invite.create', maxAge: 0, maxUses: null }))
      if (msg.t === 'invite.created') {
        clearTimeout(timer)
        ws.close()
        resolve(msg.code)
      }
    }
  })
}

/** Tom silencioso tocando no alto-falante padrão: um "outro app" pro venmic capturar. */
function silentPlayer() {
  const dir = mkdtempSync(join(tmpdir(), 'resenha-e2e-'))
  const file = join(dir, 'tom.wav')
  const rate = 48_000
  const seconds = 30
  const data = Buffer.alloc(rate * seconds * 2)
  for (let i = 0; i < rate * seconds; i++) data.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 8000), i * 2)
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVEfmt ', 8)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(rate, 24)
  header.writeUInt32LE(rate * 2, 28)
  header.writeUInt16LE(2, 32)
  header.writeUInt16LE(16, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  writeFileSync(file, Buffer.concat([header, data]))
  const proc = spawn('pw-play', ['--volume', '0', file], { stdio: 'ignore' })
  return { proc, cleanup: () => (proc.kill(), rmSync(dir, { recursive: true, force: true })) }
}

/**
 * Quais apps estão alimentando o áudio da tela, pelo pw-dump. O venmic liga
 * cada app ao "vencord-sink" através de um nó próprio chamado
 * venmic-loopback-playback-<id do app>-<id do destino>.
 */
function venmicSources() {
  const dump = JSON.parse(execFileSync('pw-dump', { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }))
  const nodes = new Map(dump.filter((o) => o.type === 'PipeWire:Interface:Node').map((n) => [n.id, n]))
  const sink = [...nodes.values()].find((n) => n.info?.props?.['node.name'] === 'vencord-sink')
  if (!sink) return null
  const links = dump.filter((o) => o.type === 'PipeWire:Interface:Link' && o.info?.['input-node-id'] === sink.id)
  const feeding = [...new Set(links.map((l) => l.info['output-node-id']))]
  return feeding.map((id) => {
    const name = nodes.get(id)?.info?.props?.['node.name'] ?? ''
    const from = Number(name.match(/^venmic-loopback-playback-(\d+)-/)?.[1] ?? id)
    const props = nodes.get(from)?.info?.props ?? {}
    return {
      id: from,
      name: props['node.name'],
      app: props['application.name'],
      binary: props['application.process.binary'],
      // O pw-dump às vezes traz número, às vezes string.
      pid: props['application.process.id'] != null ? String(props['application.process.id']) : undefined,
    }
  })
}

/** Centro do mapa na tela (lng, lat, zoom), como o app mostra no `data-center`. */
async function mapCenter(page) {
  const text = await page.locator('.map-pane .stage').getAttribute('data-center')
  return text.split(',').map(Number)
}

/** Espera o mapa parar (o voo até um lugar leva alguns segundos) e devolve onde ficou. */
async function settled(page, ms = 10_000) {
  let last = await mapCenter(page)
  for (const deadline = Date.now() + ms; Date.now() < deadline; ) {
    await page.waitForTimeout(400)
    const now = await mapCenter(page)
    if (now.every((v, i) => Math.abs(v - last[i]) < 1e-6)) return now
    last = now
  }
  return last
}

/** Espera o centro do mapa de quem acompanha chegar perto do de quem mexeu. */
async function follows(page, [lng, lat, zoom], ms = 6000) {
  for (const deadline = Date.now() + ms; Date.now() < deadline; ) {
    const [x, y, z] = await mapCenter(page)
    if (Math.abs(x - lng) < 1e-3 && Math.abs(y - lat) < 1e-3 && Math.abs(z - zoom) < 0.02) return true
    await page.waitForTimeout(100)
  }
  return false
}

/**
 * Mapa compartilhado: A e B abrem o mapa do servidor; A arrasta e o de B vai
 * junto; o cursor de A aparece pra B; A busca um lugar e marca, e B vê o marcador.
 * As janelas do teste pintam fora da tela, mas o WebGL funciona nelas (o MapLibre desenha).
 */
async function checkMap() {
  for (const side of [a, b]) await side.page.getByRole('button', { name: /^Mapa/ }).click({ force: true })
  const opened = []
  for (const side of [a, b]) {
    await side.page.locator('.map-pane .stage[data-ready], .map-pane .veil.failed').first().waitFor({ timeout: 30_000 })
    opened.push((await side.page.locator('.map-pane .stage[data-ready]').count()) === 1)
  }
  check(opened.every(Boolean), 'mapa abre (MapLibre com WebGL e os mapas do OpenFreeMap)', opened.join(', '))
  await b.page.locator('nav .map-people .avatar').nth(1).waitFor({ timeout: 5000 })
  check(true, 'lista de canais mostra quem está no mapa')
  if (!opened.every(Boolean)) return

  // A arrasta o mapa: o de B segue.
  const box = await a.page.locator('.map-pane .stage').boundingBox()
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  await a.page.mouse.move(cx, cy)
  await a.page.mouse.down()
  await a.page.mouse.move(cx - 220, cy - 140, { steps: 12 })
  await a.page.mouse.up()
  await a.page.waitForTimeout(900)
  const dragged = await mapCenter(a.page)
  check(await follows(b.page, dragged), 'A arrasta o mapa e o de B vai junto', dragged.join(', '))

  // Cursor de A aparece pra B, com o nome.
  await a.page.mouse.move(cx + 60, cy + 40, { steps: 4 })
  await b.page
    .locator('.map-cursor:not(.gone) .map-cursor-name', { hasText: 'Lucas' })
    .waitFor({ timeout: 5000 })
    .then(() => check(true, 'cursor de A aparece pra B'))
    .catch(() => check(false, 'cursor de A aparece pra B'))
  await shot(b, '2c-mapa-cursor')

  // Busca (Nominatim, ao apertar Enter): A voa até o lugar e B vai junto.
  const search = a.page.getByLabel('Buscar lugar')
  await search.fill('Curitiba, Paraná')
  await search.press('Enter')
  await a.page.locator('.results .result').first().waitFor({ timeout: 15_000 })
  await shot(a, '2d-mapa-busca')
  await a.page.locator('.results .result').first().click({ force: true })
  const found = await settled(a.page)
  check(Math.abs(found[1] + 25.4) < 0.5 && (await follows(b.page, found)), 'busca leva A até o lugar e B vai junto', found.join(', '))

  // A marca um lugar e B vê o marcador (no mapa e na lista).
  await a.page.getByRole('button', { name: 'Marcar lugar', exact: true }).click({ force: true })
  await a.page.mouse.click(cx, cy)
  await a.page.getByLabel('Nome do lugar').fill('Padaria do Zé')
  await shot(a, '2e-mapa-marcar')
  await a.page.getByLabel('Nome do lugar').press('Enter')
  await b.page.locator('.map-pin[aria-label="Padaria do Zé"]').waitFor({ state: 'attached', timeout: 5000 })
  await b.page.getByRole('button', { name: 'Marcadores', exact: true }).click({ force: true })
  await b.page.locator('.aside .pin-label', { hasText: 'Padaria do Zé' }).waitFor({ timeout: 5000 })
  check(true, 'A marca um lugar e B vê o marcador')
  await b.page.locator('.map-pin[aria-label="Padaria do Zé"]').click({ force: true })
  await shot(b, '2f-mapa-marcadores')
  const google = await a.page.locator('a.gmaps').first().getAttribute('href')
  check(/^https:\/\/www\.google\.com\/maps\/@-?\d+\.\d+,-?\d+\.\d+,\d+\.\d+z$/.test(google), '"Google Maps" aponta pro mesmo lugar', google)

  // Street View: B abre no marcador; A vê o bonequinho de B no mapa e, clicando nele, vai junto.
  await b.page.locator('.pin-card').getByRole('button', { name: 'Street View', exact: true }).click({ force: true })
  const frameB = await b.page.locator('iframe.street-frame').getAttribute('src', { timeout: 5000 })
  const walker = a.page.locator('.map-walker', { hasText: 'Duarte' })
  await walker.waitFor({ state: 'attached', timeout: 5000 })
  await shot(a, '2g-mapa-street-view-alguem')
  await walker.click({ force: true })
  const frameA = await a.page.locator('iframe.street-frame').getAttribute('src', { timeout: 5000 })
  await shot(b, '2h-mapa-street-view')
  check(
    /^https:\/\/www\.google\.com\/maps\/embed\?/.test(frameB ?? '') && frameA === frameB,
    'Street View: B abre no marcador, A vê onde B está e vai junto',
    frameB ?? '',
  )
  for (const page of [a.page, b.page]) await page.getByRole('button', { name: 'Fechar o Street View', exact: true }).first().click({ force: true })
  // Os dois bonecos (o meu e o de quem estava) somem: espera até não sobrar nenhum.
  await a.page.locator('.map-walker').first().waitFor({ state: 'detached', timeout: 5000 })
  await b.page.getByRole('button', { name: 'Marcadores', exact: true }).click({ force: true })
}

// ---------------------------------------------------------------------------

const server = await startServer(PORT)
// Spotify de mentira (login, Web API e o librespot): os dois apps sobem apontando pra ele.
const spotify = await startFakeSpotify()
Object.assign(process.env, spotify.env)
const owner = await api('/api/register', { username: 'lucas', name: 'Lucas', password: PASSWORD })
const guild = await api('/api/guilds', { name: 'Turma' }, owner.token)
const code = await inviteFor(guild.id, owner.token)
const duarte = await api('/api/register', { username: 'duarte', name: 'Duarte', password: PASSWORD, invite: code })
check(true, 'contas, servidor e convite criados pela API', code)
// Personalização do perfil de B (A confere no cartão e na lista de membros).
const styled = await fetch(`${SERVER}/api/me`, {
  method: 'PATCH',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${duarte.token}` },
  body: JSON.stringify({ style: { theme: [0x2e8bff, 0x2ad4b0], pronouns: 'ele/dele', decoration: 'headset', effect: 'sparkles', nameFont: 'rounded', nameEffect: 'gradient' } }),
})
if (!styled.ok) throw new Error(`personalização: ${(await styled.json()).error}`)
// A primeira conta é a dona do Resenha: só ela usa a moldura e o nome exclusivos.
const patchStyle = (token, style) =>
  fetch(`${SERVER}/api/me`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ style }) })
const founderStyle = await patchStyle(owner.token, { decoration: 'founder', nameEffect: 'holo' })
const notFounder = await patchStyle(duarte.token, { decoration: 'founder' })
check(founderStyle.ok && notFounder.status === 400, 'moldura e nome do Fundador: o dono usa, os outros levam recusa', `${founderStyle.status}/${notFounder.status}`)
// A segunda conta é a do Pioneiro: só ela usa a moldura e o nome dele (volta pros fones depois).
const pioneerStyle = await patchStyle(duarte.token, { decoration: 'pioneer', nameEffect: 'horizon' })
const notPioneer = await patchStyle(owner.token, { nameEffect: 'horizon' })
await patchStyle(duarte.token, { decoration: 'headset', nameEffect: 'gradient' })
check(pioneerStyle.ok && notPioneer.status === 400, 'moldura e nome do Pioneiro: a primeira conta depois do dono usa, o dono leva recusa', `${pioneerStyle.status}/${notPioneer.status}`)

// Prefixo dos perfis: dá pra rodar dois e2e ao mesmo tempo (com RESENHA_E2E_PORT diferente também).
const PROFILE = process.env.RESENHA_E2E_PROFILE ?? 'e2e'

if (process.env.RESENHA_E2E_GROUP === '1') {
  try {
    const { screenGroup } = await import('./screen-group.mjs')
    await api('/api/register', {username: 'bia', name: 'Bia', password: PASSWORD, invite: code})
    await screenGroup({profile: PROFILE, launch, login, fakeMic, fakeScreen, watchFor, check, shot})
  } finally {
    server.stop()
    spotify.close()
  }
  process.exit(failures ? 1 : 0)
}

// Ganho automático: no Windows vem ligado e liga uma vez pra quem já usava lá, menos no Estúdio
// (sem processamento de propósito). O renderer sabe que é Windows pelo user agent. No Linux, nada muda.
{
  const w = await launch(`${PROFILE}-w`)
  /** Abre de novo com essas configurações gravadas (null: instalação nova) e devolve o ganho automático que ficou. */
  const reopen = async (stored) => {
    await w.page.evaluate((s) => (s ? localStorage.setItem('resenha.settings', JSON.stringify(s)) : localStorage.removeItem('resenha.settings')), stored)
    await w.page.reload()
    await w.page.waitForFunction(() => JSON.parse(localStorage.getItem('resenha.settings') ?? '{}').revision >= 2, null, { timeout: 5000 })
    return w.page.evaluate(() => JSON.parse(localStorage.getItem('resenha.settings')).autoGainControl)
  }
  try {
    const old = { language: 'pt', noiseReduction: 'rnnoise', echoCancellation: true, autoGainControl: false, gate: { enabled: false, auto: true, thresholdDb: -50 } }
    const linux = await reopen({ ...old, revision: 1, codec: 'VP9' })
    const codec = () => w.page.evaluate(() => JSON.parse(localStorage.getItem('resenha.settings')).codec)
    const automatic = await codec()
    await reopen({ ...old, revision: 2, codec: 'VP9' })
    const manual = await codec()
    await reopen({ ...old, revision: 1, codec: 'H264' })
    check(automatic === 'auto' && manual === 'VP9' && await codec() === 'H264', 'o VP9 anterior migra uma vez para Auto e as outras escolhas continuam valendo')
    await w.page.addInitScript(() => {
      const ua = navigator.userAgent.replace(/\([^)]*\)/, '(Windows NT 10.0; Win64; x64)')
      Object.defineProperty(navigator, 'userAgent', { get: () => ua })
    })
    const fresh = await reopen(null)
    const updated = await reopen(old)
    const kept = await reopen({ ...old, revision: 1 })
    const studio = await reopen({ ...old, noiseReduction: 'off', echoCancellation: false })
    check(
      !linux && fresh && updated && !kept && !studio,
      'ganho automático: vem ligado no Windows e liga uma vez pra quem já usava lá (menos no Estúdio); no Linux continua desligado',
      `Linux ${linux} · Windows: novo ${fresh}, antigo ${updated}, desligado depois ${kept}, Estúdio ${studio}`,
    )
  } catch (err) {
    check(false, 'ganho automático no Windows', err.message)
  } finally {
    await w.app.close()
  }
}

const a = await launch(`${PROFILE}-a`)
const b = await launch(`${PROFILE}-b`)
let closedA = false

try {
  await login(a, 'lucas')
  await login(b, 'duarte')
  check(true, 'A e B entraram pela tela de login')

  // Trilho: o servidor aparece e abre na barra do servidor.
  for (const side of [a, b]) {
    await side.page.getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
    await channel(side.page, 'geral').waitFor({ timeout: 10_000 })
  }
  check(true, 'servidor aparece no trilho e abre com os canais')
  await shot(a, '1-servidor')

  // Organizar arrastando (A é o dono): a categoria de voz sobe e o #geral entra nela; B vê na hora.
  const header = (page, name) => page.locator('nav .category', { hasText: name })
  const row = (page, name) =>
    page.locator('nav .channel-row').filter({ has: page.locator('button.channel', { hasText: new RegExp(`^\\s*${name}\\s*\\d*\\s*$`) }) })
  const navOrder = (page) => page.locator('nav .category-toggle, nav button.channel').allInnerTexts()
  const settles = async (page, expected) => {
    for (let i = 0; i < 50; i++) {
      const now = (await navOrder(page)).map((t) => t.trim().split('\n')[0])
      if (now.join('|') === expected.join('|')) return true
      await page.waitForTimeout(100)
    }
    return false
  }
  await header(a.page, 'Canais de voz').dragTo(header(a.page, 'Canais de texto'), { targetPosition: { x: 24, y: 4 } })
  await row(a.page, 'geral').dragTo(header(a.page, 'Canais de voz'))
  const arranged = await settles(b.page, ['Canais de voz', 'geral', 'Geral'])
  // E volta como estava (o resto do teste usa a ordem padrão).
  await row(a.page, 'geral').dragTo(header(a.page, 'Canais de texto'))
  await header(a.page, 'Canais de texto').dragTo(header(a.page, 'Canais de voz'), { targetPosition: { x: 24, y: 4 } })
  const restored = await settles(b.page, ['Canais de texto', 'geral', 'Canais de voz', 'Geral'])
  check(arranged && restored, 'dono organiza canais e categorias arrastando, e todo mundo vê na hora')

  // Chat, menção e resposta.
  const composerA = a.page.getByPlaceholder('Mensagem em #geral')
  const composerB = b.page.getByPlaceholder('Mensagem em #geral')
  await composerB.fill('salve, tá me ouvindo?')
  await b.page.keyboard.press('Enter')
  await a.page.getByText('salve, tá me ouvindo?').waitFor({ timeout: 5000 })
  check(true, 'mensagem de B chegou em A')

  await composerA.fill('ei @dua')
  await composerA.press('End')
  await a.page.locator('.picker .option').first().waitFor({ timeout: 5000 })
  await shot(a, '1b-sugestao-mencao')
  await composerA.press('Tab')
  await composerA.type('olha isso')
  await composerA.press('Enter')
  await b.page.locator('article.mentioned').filter({ hasText: 'olha isso' }).waitFor({ timeout: 5000 })
  check(true, 'menção pela sugestão chega destacada pra quem foi mencionado')

  const target = b.page.locator('article', { hasText: 'olha isso' })
  await target.hover({ force: true })
  await target.getByRole('button', { name: 'Responder', exact: true }).click({ force: true })
  await composerB.fill('respondendo aqui')
  await composerB.press('Enter')
  await a.page.locator('article.has-reply', { hasText: 'respondendo aqui' }).waitFor({ timeout: 5000 })
  check(true, 'resposta aparece com a mensagem original')

  // Reação pelo seletor de emoji.
  const reply = a.page.locator('article', { hasText: 'respondendo aqui' })
  await reply.hover({ force: true })
  await reply.getByRole('button', { name: 'Reagir', exact: true }).first().click({ force: true })
  await a.page.getByLabel('Procurar emoji').fill('joinha')
  await a.page.getByLabel('Procurar emoji').press('Enter')
  await b.page.locator('article', { hasText: 'respondendo aqui' }).locator('.reaction', { hasText: '👍' }).waitFor({ timeout: 5000 })
  check(true, 'reação chega pro outro')

  // Formatação: negrito e código viram elementos, script não roda.
  await composerB.fill('**forte** e `codigo` e <img src=x onerror=alert(1)>')
  await composerB.press('Enter')
  await a.page.locator('article strong', { hasText: 'forte' }).waitFor({ timeout: 5000 })
  const injected = await a.page.locator('article img[src="x"]').count()
  check(injected === 0, 'formatação funciona e HTML na mensagem não vira elemento')

  // Bloco de código com linguagem: ganha cores (o highlight.js chega sob demanda), com o mesmo texto.
  // Quem manda é A: B já mandou várias, e o servidor segura mais de 5 mensagens a cada 5 s.
  const code = 'const total: number = itens.length // <b>conta</b>'
  await composerA.fill('```ts\n' + code + '\n```')
  await composerA.press('Enter')
  const block = b.page.locator('article pre[data-lang="ts"]')
  await block
    .locator('.hljs-keyword', { hasText: 'const' })
    .waitFor({ timeout: 10_000 })
    .catch(() => {})
  const painted = await block.evaluate((el) => [el.textContent, el.querySelectorAll('span[class^="hljs-"]').length, el.querySelectorAll('b').length])
  const keywordColor = await block.locator('.hljs-keyword').first().evaluate((el) => [getComputedStyle(el).color, getComputedStyle(el.closest('pre')).color])
  check(
    painted[0] === code && painted[1] >= 3 && painted[2] === 0 && keywordColor[0] !== keywordColor[1],
    'bloco de código com linguagem ganha cores, com o mesmo texto e sem virar HTML',
    `${painted[1]} trechos, ${keywordColor[0]}`,
  )
  await shot(b, 'chat-codigo')

  // Enquete: A cria, B vota, os dois veem o resultado na hora, e A encerra.
  await a.page.getByRole('button', { name: 'Criar enquete', exact: true }).click()
  const pollDialog = a.page.getByRole('dialog', { name: 'Nova enquete' })
  await pollDialog.getByLabel('Pergunta').fill('Pizza ou hambúrguer?')
  await pollDialog.getByPlaceholder('Opção 1').fill('Pizza')
  await pollDialog.getByPlaceholder('Opção 2').fill('Hambúrguer')
  await pollDialog.getByPlaceholder('Opção 2').press('Enter')
  await pollDialog.getByPlaceholder('Opção 3').fill('Os dois')
  await shot(a, 'enquete-criar')
  await pollDialog.getByRole('button', { name: 'Criar enquete', exact: true }).click()
  const pollB = b.page.locator('article .poll', { hasText: 'Pizza ou hambúrguer?' })
  await pollB.waitFor({ timeout: 5000 })
  await pollB.getByRole('radio', { name: /^Pizza:/ }).click()
  const pollA = a.page.locator('article .poll', { hasText: 'Pizza ou hambúrguer?' })
  await pollA.getByRole('radio', { name: 'Pizza: 1 voto, 100%' }).waitFor({ timeout: 5000 })
  await pollA.getByRole('radio', { name: /^Os dois:/ }).click()
  await pollB.getByRole('radio', { name: 'Os dois: 1 voto, 50%' }).waitFor({ timeout: 5000 })
  const voted = await pollB.evaluate((el) => [
    el.querySelectorAll('.option').length,
    el.querySelector('.option.voted .text')?.textContent,
    el.querySelector('footer')?.textContent?.includes('2 votos'),
    // Só quem criou (ou modera) vê o "Encerrar enquete".
    el.querySelectorAll('footer .close').length,
  ])
  await shot(a, 'enquete-votada')
  await pollA.getByRole('button', { name: 'Encerrar enquete' }).click()
  await a.page.getByRole('dialog', { name: 'Encerrar a enquete?' }).getByRole('button', { name: 'Encerrar', exact: true }).click()
  await pollB.locator('.hint', { hasText: 'Encerrada' }).waitFor({ timeout: 5000 })
  const afterClose = await pollB.evaluate((el) => [...el.querySelectorAll('.option')].every((o) => o.disabled))
  check(
    voted[0] === 3 && voted[1] === 'Pizza' && voted[2] === true && voted[3] === 0 && afterClose,
    'enquete: A cria, B vota, o resultado aparece pros dois e encerrar trava os votos',
    JSON.stringify(voted),
  )
  await shot(b, 'enquete-encerrada')

  await chatChecks({ a, b, check, shot })

  // Anexo.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  )
  await b.page.locator('input[type=file]').setInputFiles({ name: 'print.png', mimeType: 'image/png', buffer: png })
  await b.page.locator('.upload .upload-meta', { hasText: /\d+ B$/ }).waitFor({ timeout: 10_000 })
  await composerB.press('Enter')
  const img = a.page.locator('article img[alt="print.png"]')
  await img.waitFor({ timeout: 5000 })
  const loaded = await img.evaluate((el) => (el.complete ? el.naturalWidth : new Promise((r) => (el.onload = () => r(el.naturalWidth)))))
  check(loaded === 1, 'imagem enviada por B aparece em A (URL assinada)')

  // Mensagem de voz: B grava (microfone falso, nunca o de verdade), envia, e A recebe um MP3 de verdade.
  await fakeMic(b.page)
  const micButton = b.page.getByRole('button', { name: 'Gravar mensagem de voz', exact: true })
  await micButton.click({ force: true })
  await b.page
    .locator('.voice-row .rec-time', { hasText: '0:01' })
    .waitFor({ timeout: 5000 })
    .catch(async (err) => {
      const debug = await micButton.evaluate((el) => {
        const box = el.getBoundingClientRect()
        const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
        return { box: [box.x, box.y, box.width, box.height].map(Math.round), top: top?.outerHTML.slice(0, 200), toasts: document.querySelector('.toasts')?.textContent }
      })
      console.log('   gravação não começou:', JSON.stringify(debug))
      throw err
    })
  await b.page.waitForTimeout(500)
  await shot(b, '2a-gravando-voz')
  await b.page.getByRole('button', { name: 'Enviar (Enter)', exact: true }).click({ force: true })
  const voice = a.page.locator('article .voice').last()
  await voice.waitFor({ timeout: 20_000 }).catch(async (err) => {
    const debug = await b.page.evaluate(() => ({
      row: document.querySelector('.voice-row')?.textContent?.trim() ?? null,
      toasts: document.querySelector('.toasts')?.textContent ?? null,
    }))
    console.log('   a mensagem de voz não chegou:', JSON.stringify(debug))
    throw err
  })
  const voiceInfo = await voice.evaluate(async (el) => {
    const audio = el.querySelector('audio')
    if (!audio.duration) await new Promise((r) => audio.addEventListener('loadedmetadata', r, { once: true }))
    const res = await fetch(audio.src)
    const bytes = new Uint8Array(await res.arrayBuffer())
    // Quadro de MP3 (MPEG-1 Layer III): começa com 0xFFFB/0xFFFA, ou com a etiqueta ID3.
    const mp3 = (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) || String.fromCharCode(...bytes.slice(0, 3)) === 'ID3'
    return { type: res.headers.get('content-type'), mp3, seconds: Math.round(audio.duration * 10) / 10 }
  })
  const download = await voice.getByRole('button', { name: 'Baixar o áudio (.mp3)', exact: true }).count()
  await shot(a, '2a-mensagem-de-voz')
  check(
    voiceInfo.type === 'audio/mpeg' && voiceInfo.mp3 && voiceInfo.seconds >= 1 && voiceInfo.seconds <= 4 && download === 1,
    'mensagem de voz: B grava e envia, A recebe o player com um MP3 de verdade (e o botão de baixar)',
    JSON.stringify(voiceInfo),
  )
  await shot(a, '2-chat')

  // Rolagem do chat: com mensagem suficiente, a lista tem que rolar. Mensagens altas e com
  // calma (o servidor segura mais de 5 a cada 5 s).
  const oneLine = await composerB.evaluate((el) => el.offsetHeight)
  for (let i = 0; i < 6; i++) {
    await composerB.fill(`mensagem ${i}`)
    for (let line = 0; line < 8; line++) await composerB.press('Shift+Enter')
    await composerB.type('fim')
    await composerB.press('Enter')
    await b.page.waitForTimeout(1100)
  }
  await a.page.getByText('mensagem 5').waitFor({ timeout: 15_000 })
  const scroll = await a.page.locator('.scroller').evaluate((el) => {
    const before = el.scrollTop
    el.scrollTop = 0
    return { scrollable: el.scrollHeight > el.clientHeight + 50, moved: before !== el.scrollTop }
  })
  check(scroll.scrollable && scroll.moved, 'chat rola quando tem mensagem que não cabe')
  // Depois de enviar texto de várias linhas, a caixa volta a ter uma linha e quem mandou continua no fim da conversa.
  const afterSend = await b.page.evaluate(() => {
    const box = document.querySelector('.composer textarea')
    const list = document.querySelector('.scroller')
    return { height: box?.offsetHeight ?? -1, gap: list ? Math.round(list.scrollHeight - list.scrollTop - list.clientHeight) : -1 }
  })
  check(
    afterSend.height <= oneLine + 2 && afterSend.gap >= 0 && afterSend.gap < 40,
    'depois de enviar texto de várias linhas, a caixa volta ao tamanho de uma linha e a conversa fica no fim',
    `${oneLine} → ${afterSend.height} px, ${afterSend.gap} px do fim`,
  )

  // Queda rápida da conexão com o servidor (o comum no Cloudflare): volta sozinha, sem o aviso de
  // "Conectando…" e sem esvaziar o chat; a mensagem que chegou enquanto estava fora aparece.
  await b.page.waitForTimeout(5000)
  await a.page.evaluate(() => {
    window.__dropWatch = { fewest: Infinity, notice: false }
    window.__dropTimer = setInterval(() => {
      const watch = window.__dropWatch
      watch.fewest = Math.min(watch.fewest, document.querySelectorAll('.scroller article').length)
      if (document.querySelector('.offline[role=status]')) watch.notice = true
    }, 20)
  })
  const dropping = a.dropGuild()
  await composerB.fill('chegou durante a queda')
  await composerB.press('Enter')
  const cameBack = await dropping
  await a.page.getByText('chegou durante a queda').waitFor({ timeout: 10_000 }).catch(() => {})
  await a.page.waitForTimeout(1000)
  const dropWatch = await a.page.evaluate(() => (clearInterval(window.__dropTimer), window.__dropWatch))
  const arrivedInDrop = await a.page.getByText('chegou durante a queda').count()
  check(
    cameBack && dropWatch.fewest > 0 && !dropWatch.notice && arrivedInDrop === 1,
    'queda rápida da conexão: volta sem aviso de "Conectando…", o chat não esvazia e o que chegou nela aparece',
    JSON.stringify({ ...dropWatch, arrivedInDrop }),
  )

  await checkMap()
  for (const side of [a, b]) await channel(side.page, 'geral').click({ force: true })

  // Não lidas: A vai pro início; B manda; o servidor ganha a marquinha no trilho de A.
  await a.page.getByRole('button', { name: 'Início', exact: true }).click({ force: true })
  await composerB.fill('tem novidade')
  await composerB.press('Enter')
  await a.page.locator('.slot.unread').first().waitFor({ timeout: 5000 })
  check(true, 'servidor com mensagem nova ganha a marquinha no trilho')
  await a.page.getByRole('button', { name: 'Turma', exact: true }).click({ force: true })

  // Mensagem privada: A abre o perfil de B pela lista de membros e manda mensagem.
  await a.page.locator('.members button.member', { hasText: 'Duarte' }).click({ force: true })
  await a.page.getByRole('button', { name: 'Mensagem', exact: true }).waitFor({ timeout: 5000 })
  await shot(a, '2b-perfil')
  const card = a.page.locator('.profile-pop')
  const personalized = await Promise.all([
    card.locator('.pronouns', { hasText: 'ele/dele' }).count(),
    card.locator('.shell.themed').count(),
    card.locator('.deco.headset').count(),
    card.locator('.effect.sparkles').count(),
    card.locator('h2 .name-font-rounded.name-fx-gradient').count(),
    a.page.locator('.members button.member', { hasText: 'Duarte' }).locator('.deco.headset').count(),
  ])
  check(personalized.every((n) => n === 1), 'A vê a personalização de B (tema, pronomes, moldura, efeito, nome) no cartão e na lista', personalized.join(','))
  // O dono do Resenha (A) aparece pra B com o selo, a moldura e o nome holográfico.
  const lucasForB = b.page.locator('.members button.member', { hasText: 'Lucas' })
  const founder = await Promise.all([
    lucasForB.locator('.founder-badge').count(),
    lucasForB.locator('.deco.founder').count(),
    lucasForB.locator('.name-fx-holo').count(),
    b.page.locator('.members button.member', { hasText: 'Duarte' }).locator('.founder-badge').count(),
  ])
  check(founder.join(',') === '1,1,1,0', 'B vê o selo de Fundador, a moldura e o nome holográfico só no dono', founder.join(','))
  const pioneer = await Promise.all([
    a.page.locator('.members button.member', { hasText: 'Duarte' }).locator('.pioneer-badge').count(),
    lucasForB.locator('.pioneer-badge').count(),
  ])
  check(pioneer.join(',') === '1,0', 'A vê o selo de Pioneiro no Duarte (a primeira conta depois do dono), e só nele', pioneer.join(','))
  await a.page.getByRole('button', { name: 'Mensagem', exact: true }).click({ force: true })
  await away(b, true)
  await a.page.getByPlaceholder('Mensagem pra Duarte').fill('oi no privado')
  await a.page.keyboard.press('Enter')
  await b.page.getByRole('button', { name: 'Mensagem de Lucas', exact: true }).waitFor({ timeout: 5000 })
  await shot(b, '3-dm-nao-lida')
  const dmNotice = await noticeFor(b, 'oi no privado', false)
  check(dmNotice?.title === 'Lucas' && !dmNotice.closed, 'a mensagem privada vira aviso do sistema (com a janela fora de foco)', JSON.stringify(dmNotice))
  await away(b, false)
  await b.page.getByRole('button', { name: 'Mensagem de Lucas', exact: true }).click({ force: true })
  await b.page.locator('.scroller').getByText('oi no privado').waitFor({ timeout: 5000 })
  check(true, 'mensagem privada chega, aparece no trilho e abre')
  check((await noticeFor(b, 'oi no privado', true))?.closed === true, 'abrir a conversa tira o aviso dela da tela')
  await shot(b, '3b-dm')

  // Ligação privada: A liga, B atende, os dois ficam na call; A desliga.
  await fakeMic(a.page)
  await fakeMic(b.page)
  await away(b, true)
  await a.page.getByRole('button', { name: 'Ligar', exact: true }).first().click({ force: true })
  await b.page.getByRole('button', { name: 'Atender', exact: true }).waitFor({ timeout: 10_000 })
  await shot(b, '4-ligacao')
  const ringNotice = await noticeFor(b, 'está te ligando', false)
  await away(b, false)
  await b.page.getByRole('button', { name: 'Atender', exact: true }).click({ force: true })
  await a.page.locator('.dock .status', { hasText: 'Na call' }).waitFor({ timeout: 10_000 })
  await b.page.locator('.dock .status', { hasText: 'Na call' }).waitFor({ timeout: 10_000 })
  check(true, 'ligação privada: B atende e os dois entram na call')
  check(
    ringNotice?.closed === false && (await noticeFor(b, 'está te ligando', true))?.closed === true,
    'o aviso "está te ligando" aparece e sai quando B atende',
    JSON.stringify(ringNotice),
  )
  // Como no Discord: quem fica sozinho continua na chamada até desligar também.
  await a.page.getByRole('button', { name: 'Sair da call', exact: true }).click({ force: true })
  await a.page.locator('.dock .status').waitFor({ state: 'detached', timeout: 10_000 })
  await b.page.getByRole('button', { name: 'Sair da call', exact: true }).click({ force: true })
  await b.page.locator('.dock .status').waitFor({ state: 'detached', timeout: 10_000 })
  check(true, 'cada um desliga e sai da ligação')

  for (const side of [a, b]) {
    await side.page.getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
    await channel(side.page, 'geral').click({ force: true })
  }

  // Lida em outro aparelho (o celular de B): o aviso some do computador, como no Discord.
  await away(b, true)
  await otherDevice(owner, duarte.user.id, 'viu no celular?')
  const elsewhere = await noticeFor(b, 'viu no celular?', false)
  await otherDevice(duarte, owner.user.id)
  check(
    elsewhere?.closed === false && (await noticeFor(b, 'viu no celular?', true))?.closed === true,
    'lida em outro aparelho, a mensagem privada sai dos avisos do computador',
    JSON.stringify(elsewhere),
  )
  await away(b, false)

  // Call P2P no canal de voz. O servidor do teste não tem TURN: A ganha um de mentira, pra conferir
  // que a sala direta não usa (tudo P2P; o TURN só vale na sala pelo Cloudflare).
  await a.page.evaluate(() => {
    const call = window.__call
    const servers = call.ice?.servers ?? [{ urls: ['stun:stun.cloudflare.com:3478'] }]
    // `scope: 'direct'`: o que a sala direta pede (o servidor de verdade nem mandaria o TURN pra ela).
    call.ice = { servers: [...servers, { urls: ['turn:127.0.0.1:9?transport=udp'], username: 'teste', credential: 'teste' }], at: Date.now(), scope: 'direct' }
  })
  const micBefore = await rectOf(a.page, 'Mutar')
  await a.page.getByRole('button', { name: 'Geral: entrar na call', exact: true }).click({ force: true })
  await b.page.getByRole('button', { name: 'Geral: entrar na call', exact: true }).click({ force: true })
  await a.page.locator('.dock .status', { hasText: 'Na call' }).waitFor({ timeout: 10_000 })
  const micAfter = await rectOf(a.page, 'Mutar')
  check(micBefore === micAfter, 'mutar/ensurdecer/configurações não mudam de lugar ao entrar na call', `${micBefore} → ${micAfter}`)
  // As barras do sinal aparecem já medindo; o ping (em texto pra leitor de tela) chega em seguida.
  const ping = a.page.locator('.member .ping').first()
  await ping.waitFor({ state: 'attached', timeout: 15_000 })
  await a.page.waitForFunction(() => /\d+ ms/.test(document.querySelector('.member .ping')?.textContent ?? ''), null, { timeout: 15_000 })
  const pingText = await ping.textContent()
  check(!pingText.includes('relay'), 'A e B conectados direto (P2P)', pingText.trim())
  const peerUrls = await a.page.evaluate(() => {
    const urls = window.__call.peerList[0].pc.getConfiguration().iceServers.flatMap((s) => [s.urls].flat())
    // Tira o TURN de mentira (a sala pelo Cloudflare, mais adiante, testa o "sem TURN").
    window.__call.ice.servers = window.__call.ice.servers.filter((s) => ![s.urls].flat().some((u) => u.startsWith('turn')))
    return urls
  })
  check(peerUrls.length > 0 && peerUrls.every((url) => url.startsWith('stun')), 'sala direta: a conexão não tem o TURN, mesmo com ele disponível', peerUrls.join(' '))
  // O ícone de conexão de cada um só aparece passando o mouse na pessoa.
  const pingAtRest = await ping.isVisible()
  await a.page.locator('.member-main', { hasText: 'Duarte' }).hover({ force: true })
  const pingOnHover = await ping.isVisible()
  await a.page.mouse.move(0, 0)
  check(!pingAtRest && pingOnHover, 'ícone de conexão de cada um só aparece passando o mouse')

  // Volume acima de 100% (até 200%, como no Discord): a voz é amplificada dentro do app (o elemento
  // de áudio fica mudo e o som passa por um ganho), sem mexer no volume do sistema. Os tons ainda estão em 0.
  await b.page.locator('.member-main', { hasText: 'Lucas' }).click({ force: true })
  await b.page.locator('.volume input[type=range]').fill('1.5')
  const voiceOf = () =>
    b.page.evaluate(() => {
      const peer = window.__call.peerList[0]
      return { muted: peer.audio.muted, gain: peer.boost?.gain.gain.value ?? null, label: document.querySelector('nav .volume .tabular')?.textContent }
    })
  const boosted = await voiceOf()
  await b.page.locator('.volume input[type=range]').fill('0.8')
  const normal = await voiceOf()
  await b.page.locator('.member-main', { hasText: 'Lucas' }).click({ force: true })
  check(
    boosted.muted && Math.abs(boosted.gain - 1.5) < 0.01 && boosted.label === '150%' && !normal.muted && normal.gain === null,
    'volume de alguém passa de 100% (amplificado no app) e volta pro normal abaixo disso',
    JSON.stringify({ boosted, normal }),
  )

  // Volume de cada um pro outro em 0 (nada sai na caixa de som) e o tom liga.
  for (const [page, other] of [
    [a.page, 'Duarte'],
    [b.page, 'Lucas'],
  ]) {
    await page.locator('.member-main', { hasText: other }).click({ force: true })
    await page.locator('.volume input[type=range]').fill('0')
    await page.evaluate(() => (window.__micGain.gain.value = 0.3))
  }
  await a.page.waitForTimeout(800)
  const speaking = await a.page.locator('.member', { hasText: 'Duarte' }).locator('.avatar.speaking').count()
  check(speaking === 1, 'A vê o indicador de fala de B')

  // Fone religado no meio da call: o microfone volta pro escolhido, e A continua ouvindo B.
  const headset = await b.page.evaluate(async () => {
    const call = window.__call
    const devices = navigator.mediaDevices
    const list = devices.enumerateDevices
    const before = call.mic
    const replug = async (label) => {
      devices.enumerateDevices = async () => [{ kind: 'audioinput', deviceId: 'default', groupId: 'x', label, toJSON: () => ({}) }]
      devices.dispatchEvent(new Event('devicechange'))
      await new Promise((r) => setTimeout(r, 1600))
    }
    await replug('Fone de teste')
    const back = call.mic
    await replug('Fone de teste')
    const same = call.mic === back
    devices.enumerateDevices = list
    const sent = call.peerList[0].pc.getSenders().some((s) => s.track === call.mic.track)
    return { reopened: back !== before, same, sent }
  })
  await a.page.waitForTimeout(800)
  const talking = await a.page.locator('.member', { hasText: 'Duarte' }).locator('.avatar.speaking').count()
  check(headset.reopened && headset.same && headset.sent && talking === 1, `microfone religado no meio da call volta sozinho (${JSON.stringify(headset)}, fala=${talking})`)

  // Rota da conexão direta: presa só no IPv4 (ou só no IPv6), a conexão é refeita só com essa
  // família e a voz volta em seguida; solta, volta pro caminho de antes. (Refazer o ICE não
  // basta: o Chromium não larga o caminho antigo, que tem prioridade.) Só com IPv4 e IPv6 na máquina.
  const families = await a.page.evaluate(async () => {
    const found = new Set()
    ;(await window.__call.peerList[0].pc.getStats()).forEach((s) => {
      if (s.type === 'local-candidate' && s.candidateType === 'host' && s.address) found.add(s.address.includes(':') ? 'ipv6' : 'ipv4')
    })
    return [...found]
  })
  let routeSettledAt = 0
  if (families.length < 2) console.log('   (esta máquina não tem IPv4 e IPv6 juntos: troca de rota não testada)')
  else {
    const natural = await pathFamily(a.page)
    const target = natural === 'ipv6' ? 'ipv4' : 'ipv6'
    /** Prende (ou solta) e espera a conexão nova ficar na família e a voz voltar a chegar. */
    const pinAndWait = async (family, expected) => {
      const started = Date.now()
      await a.page.evaluate((f) => window.__call.pinRoute(window.__call.peerList[0].connId, f), family)
      let now = null
      let voice = { samples: 0, concealed: 0 }
      for (let i = 0; i < 100 && !(now === expected && voice.samples > 0); i++) {
        await a.page.waitForTimeout(100)
        now = await pathFamily(a.page)
        voice = await voiceStats(a.page)
      }
      return { now, gap: Date.now() - started }
    }
    const pinned = await pinAndWait(target, target)
    const seenByB = await pathFamily(b.page)
    const before = await voiceStats(a.page)
    await a.page.waitForTimeout(2000)
    const after = await voiceStats(a.page)
    const concealed = (after.concealed - before.concealed) / Math.max(1, after.samples - before.samples)
    const released = await pinAndWait(null, natural)
    routeSettledAt = Date.now()
    check(
      pinned.now === target && seenByB === target && pinned.gap < 5000 && concealed < 0.05 && released.now === natural,
      `rota presa no ${target}: a conexão é refeita nele e a voz volta logo; solta, volta pro ${natural}`,
      `${natural} → ${pinned.now} (B: ${seenByB}) em ${pinned.gap} ms, ${(concealed * 100).toFixed(1)}% de som disfarçado depois → ${released.now} em ${released.gap} ms`,
    )
  }
  // Na dock, a sua foto também fica verde ao falar, por cima da moldura (A tem a do Fundador).
  const dockAvatar = a.page.locator('.dock .me .avatar').first()
  const dockRing = await dockAvatar.evaluate((el) => [el.className, getComputedStyle(el, '::after').borderTopColor])
  check(/\bspeaking\b/.test(dockRing[0]) && /\bdecorated\b/.test(dockRing[0]) && /^rgb/.test(dockRing[1]), 'a foto na dock fica verde quando você fala, por cima da moldura', dockRing.join(' · '))
  // Setinha do microfone: aparelho e perfil (o teste nunca escolhe aparelho: abriria o microfone de verdade).
  const savedMic = () => a.page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('resenha.settings') ?? '{}')
    return [s.noiseReduction, s.echoCancellation, s.autoGainControl, s.gate?.enabled].join(',')
  })
  const micMenu = () => a.page.locator('.dock').getByRole('button', { name: 'Opções do microfone', exact: true }).click({ force: true })
  // O menu abre depois de listar os aparelhos: espera o item antes de olhar a marca.
  const checkedIn = async (name) => {
    const item = a.page.getByRole('menuitem', { name })
    await item.waitFor({ timeout: 3000 })
    return item.locator('.check').count()
  }
  await micMenu()
  await a.page.getByRole('menuitem', { name: 'Estúdio' }).waitFor({ timeout: 3000 })
  const defaultListed = await a.page.getByRole('menu').getByText('Padrão do sistema').count()
  const customBefore = await checkedIn('Personalizado')
  await shot(a, '4c-menu-microfone')
  await a.page.getByRole('menuitem', { name: 'Estúdio' }).click({ force: true })
  await a.page.waitForTimeout(300)
  const studio = await savedMic()
  await micMenu()
  const studioChecked = await checkedIn('Estúdio')
  await a.page.keyboard.press('Escape')
  check(
    defaultListed === 1 && customBefore === 1 && studio === 'off,false,false,false' && studioChecked === 1,
    'setinha do microfone: lista os aparelhos e o modo estúdio desliga todo o processamento',
    `${defaultListed}/${customBefore}/${studio}/${studioChecked}`,
  )
  await a.page.locator('.dock').getByRole('button', { name: 'Opções de áudio', exact: true }).click({ force: true })
  const outputDefault = await checkedIn('Padrão do sistema')
  await a.page.keyboard.press('Escape')
  await a.page.waitForTimeout(800)
  const stillSpeaking = await b.page.locator('.member', { hasText: 'Lucas' }).locator('.avatar.speaking').count()
  check(outputDefault === 1 && stillSpeaking === 1, 'setinha do fone mostra a saída, e a voz continua chegando depois de trocar o perfil', `${outputDefault}/${stillSpeaking}`)
  check(micFallbacks.length === 0, 'microfone passa pelo processador (RNNoise/limiar) carregado no AudioWorklet')

  // Apertar pra falar: com a tecla escolhida, o microfone de A só abre enquanto ela está apertada.
  // O teste manda o "desceu"/"subiu" que o sistema mandaria (atalho global não se aperta daqui).
  if (await a.page.evaluate(() => window.resenha.platform().then((p) => !!p.pushToTalk))) {
    const lucasSpeaking = b.page.locator('.member', { hasText: 'Lucas' }).locator('.avatar.speaking')
    const gone = () => lucasSpeaking.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false)
    const there = () => lucasSpeaking.waitFor({ timeout: 5000 }).then(() => true, () => false)
    const talk = (down) => a.app.evaluate(({ BrowserWindow }, down) => BrowserWindow.getAllWindows()[0].webContents.send('ptt', down), down)
    const shortcutsPage = async () => {
      await a.page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
      await a.page.locator('.settings-nav button', { hasText: 'Atalhos' }).first().click({ force: true })
    }
    await shortcutsPage()
    await a.page.getByRole('button', { name: 'Mudar a tecla de falar', exact: true }).click({ force: true })
    await a.page.keyboard.press('F9')
    const talkKey = await a.page.locator('[data-setting="shortcuts.push-to-talk"] .key').innerText()
    await shot(a, 'atalhos-apertar-pra-falar')
    await a.page.locator('.settings button.close').click({ force: true })
    const closedMic = await gone()
    await talk(true)
    const opened = await there()
    await talk(false)
    const closedAgain = await gone()
    // Sem a tecla, o microfone volta a ficar aberto o tempo todo.
    await shortcutsPage()
    await a.page.getByRole('button', { name: 'Tirar a tecla de falar', exact: true }).click({ force: true })
    await a.page.locator('.settings button.close').click({ force: true })
    const openAgain = await there()
    check(
      talkKey.includes('F9') && closedMic && opened && closedAgain && openAgain,
      'apertar pra falar: com a tecla escolhida o microfone só abre enquanto ela está apertada, e sem a tecla volta ao normal',
      `${talkKey.trim()} · ${closedMic}/${opened}/${closedAgain}/${openAgain}`,
    )
  }

  // Webcam: B tem duas câmeras, então ligar abre a escolha (com as duas ao vivo); B liga a segunda.
  // A abre a tela da call e vê o vídeo; B desliga e volta o avatar.
  const camBefore = await rectOf(b.page, 'Ligar câmera')
  await b.page.getByRole('button', { name: 'Ligar câmera', exact: true }).click({ force: true })
  const camDialog = b.page.getByRole('dialog', { name: 'Escolher câmera' })
  const camPreviews = await camDialog
    .waitFor({ timeout: 5000 })
    .then(() => b.page.waitForFunction(() => [...document.querySelectorAll('[role="dialog"] .camera video')].filter((v) => v.videoWidth > 0).length === 2, null, { timeout: 8000 }))
    .then(() => true, () => false)
  await shot(b, '2a-escolher-camera')
  await camDialog.getByRole('option', { name: /Câmera de teste 2/ }).click({ force: true })
  await camDialog.getByRole('button', { name: 'Ligar câmera', exact: true }).click({ force: true })
  await a.page.locator('li.member', { hasText: 'Duarte' }).locator('.soft').waitFor({ timeout: 10_000 })
  const camChosen = await b.page.evaluate(() => window.__lastCamera)
  check(
    camPreviews && camChosen === 'fake-cam-2' && (await camDialog.count()) === 0,
    'com duas câmeras, ligar abre a escolha com as duas ao vivo e liga a escolhida',
    `${camPreviews}/${camChosen}`,
  )
  const camAfter = await rectOf(b.page, 'Desligar câmera')
  check(camBefore === camAfter, 'botão da câmera fica no mesmo lugar ligado e desligado', `${camBefore} → ${camAfter}`)
  await a.page.getByRole('button', { name: 'Abrir a call', exact: true }).click({ force: true })
  await a.page
    .waitForFunction(() => [...document.querySelectorAll('.tile video')].some((v) => v.videoWidth > 0), null, { timeout: 15_000 })
    .then(() => check(true, 'A vê a câmera de B na tela da call'))
    .catch(() => check(false, 'A vê a câmera de B na tela da call'))
  await shot(a, '2b-camera')
  await b.page.getByRole('button', { name: 'Desligar câmera', exact: true }).click({ force: true })
  await a.page
    .waitForFunction(() => document.querySelectorAll('.tile video').length === 0, null, { timeout: 10_000 })
    .then(() => check(true, 'desligar a câmera volta o avatar'))
    .catch(() => check(false, 'desligar a câmera volta o avatar'))
  await channel(a.page, 'geral').click({ force: true })
  await shot(a, '5-call')

  // Com o SFU de verdade: a sala passa pelo Cloudflare (sala direta nunca usa o SFU). Sem TURN no
  // teste, a voz segue direta (avisando) e só a tela vai pelo Cloudflare.
  const voiceRoom = (page) => page.getByRole('navigation', { name: 'Canais' }).locator('.channel-row', { hasText: /Geral/ }).first()
  const toggleCloudflare = async () => {
    await voiceRoom(a.page).click({ button: 'right', force: true })
    await a.page.getByRole('menuitem', { name: /Passar pelo Cloudflare/ }).click({ force: true })
  }
  if (viaSfu) {
    await toggleCloudflare()
    await voiceRoom(b.page).locator('.relay').waitFor({ timeout: 5000 })
  }

  // Tela: A compartilha (áudio pelo venmic no Linux) e B assiste.
  const player = withAudio ? silentPlayer() : null
  await a.page.waitForTimeout(500)
  await fakeScreen(a, !withAudio)
  const screenBefore = await rectOf(a.page, 'Compartilhar tela')
  await a.page.getByRole('button', { name: 'Compartilhar tela', exact: true }).click({ force: true })
  await a.page.locator('.modal').waitFor()
  await a.page.waitForTimeout(300)
  await shot(a, '3-compartilhar')
  await a.page.locator('.segmented button', { hasText: full ? '1440p' : '720p' }).click({ force: true })
  const audioBox = a.page.locator('.modal #share-audio')
  if ((await audioBox.isChecked()) !== withAudio) await audioBox.click({ force: true })
  // A "tela" é o monitor TESTE-2 (o da direita): o quadradinho só aparece na captura quando a camada está lá.
  let probing = true
  const probeBridge = (async () => {
    for (let i = 0; probing && i < 400; i++) {
      const log = await a.app.evaluate(() => globalThis.__resenhaInk)
      const last = log.events.filter((e) => e.t === 'probe').at(-1)
      await a.page.evaluate((on) => (window.__inkProbe = on), log.started === 'TESTE-2' && last?.on === true)
      await a.page.waitForTimeout(25)
    }
  })()
  await a.page.locator('.modal').getByRole('button', { name: 'Compartilhar', exact: true }).click({ force: true })
  const live = b.page.locator('button.live')
  await live.waitFor({ timeout: 10_000 })
  await live.click({ force: true })
  await b.page.waitForFunction(() => document.querySelector('.stream video')?.videoWidth > 0, null, { timeout: 15_000 })
  check(true, 'B recebeu o vídeo da tela de A')
  // Controles da transmissão: somem sozinhos, mexer no meio da imagem não traz de volta, a faixa de baixo traz.
  {
    const box = await b.page.locator('.stream').boundingBox()
    const shown = () => b.page.locator('.stream.shown').count()
    await b.page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await b.page.waitForTimeout(3200)
    const hidden = (await shown()) === 0
    await b.page.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 20)
    await b.page.waitForTimeout(200)
    const middle = (await shown()) === 0
    await b.page.mouse.move(box.x + box.width / 2, box.y + box.height - 30)
    await b.page.waitForTimeout(200)
    const bottom = (await shown()) === 1
    check(hidden && middle && bottom, 'controles da transmissão somem sozinhos e voltam com o mouse na parte de baixo', `${hidden}/${middle}/${bottom}`)
  }
  if (viaSfu) {
    // Com uma pessoa assistindo (sfuMinViewers 1), A publica no SFU e B troca pra lá.
    await b.page.getByRole('button', { name: 'Estatísticas', exact: true }).click({ force: true })
    const started = Date.now()
    const onSfu = await b.page
      .waitForFunction(() => document.querySelector('.stats')?.textContent?.includes('via Cloudflare'), null, { timeout: 40_000 })
      .then(() => true, () => false)
    const seen = (await b.page.locator('.stats').innerText({ timeout: 1000 }).catch(() => '(sem estatísticas)')).replace(/\n/g, ' | ')
    check(onSfu, 'tela troca pro SFU do Cloudflare (uma cópia só, distribuída por lá)', onSfu ? `${Date.now() - started} ms` : seen)
    await b.page.waitForFunction(() => document.querySelector('.stream video')?.videoWidth > 0, null, { timeout: 15_000 })
    await b.page.getByRole('button', { name: 'Estatísticas', exact: true }).click({ force: true })
  }

  if (withAudio) {
    const audioPid = (side) => side.app.evaluate(({ app }) => app.getAppMetrics().find((p) => p.name === 'Audio Service')?.pid?.toString())
    const pid = await audioPid(a)
    const otherPid = await audioPid(b)
    await a.page.waitForTimeout(1500)
    const sources = venmicSources()
    check(sources !== null, 'venmic criou o microfone virtual')
    if (sources) {
      console.log('   ligado no venmic:', sources.map((s) => `${s.app ?? s.name} [${s.binary ?? '?'} pid ${s.pid}]`).join(', ') || 'nada')
      check(sources.some((s) => s.pid === String(player.proc.pid) || /pw-play/i.test(`${s.name} ${s.app} ${s.binary}`)), 'áudio de outro app (pw-play) entra no áudio da tela')
      check(!sources.some((s) => s.pid === pid), 'som do próprio app (Audio Service) NÃO entra no áudio da tela', `pid ${pid}`)
      // A outra instância é "outro app" pra quem compartilha: tem que entrar. Prova que o teste enxerga o Electron.
      check(sources.some((s) => s.pid === otherPid), 'som de outro Electron (a instância B) entra', `pid ${otherPid}`)
    }
    const audioTracks = await b.page.evaluate(() => document.querySelector('.stream video')?.srcObject?.getAudioTracks().length ?? 0)
    check(audioTracks === 1, 'B recebe o áudio da tela junto com o vídeo')
  } else {
    // Áudio da tela em estéreo de verdade: cada tom chega só no seu lado.
    const levels = await stereoLevels(b.page)
    const separated = !!levels && levels.left440 - levels.left1500 > 30 && levels.right1500 - levels.right440 > 30
    check(separated, 'áudio da tela chega em estéreo (esquerda e direita separadas)', JSON.stringify(levels))
  }

  // Atraso e estatísticas do lado de quem assiste, já na resolução cheia (o WebRTC começa baixo e sobe).
  await b.page
    .waitForFunction((w) => document.querySelector('.stream video')?.videoWidth >= w, targetWidth, { timeout: 30_000 })
    .catch(() => console.log(`   (não chegou a ${targetWidth}px de largura em 30 s)`))
  await b.page.waitForTimeout(2000)
  const { delays, width, height } = await measureLatency(b.page)
  const med = median(delays)
  const p95 = [...delays].sort((x, y) => x - y)[Math.floor(delays.length * 0.95)]
  check(delays.length > 30, `atraso de ponta a ponta (${delays.length} quadros)`, `mediana ${med} ms, p95 ${p95} ms, ${width}x${height}`)
  if (!viaSfu) {
    // Tela presa no atraso: o app pede de novo sozinho. Aqui o pedido é forçado, e o que se confere é
    // que ele passa despercebido: mesma imagem no lugar, sem piscar, e pra quem transmite ninguém saiu.
    const fewest = a.page.evaluate(async () => {
      let fewest = Infinity
      for (const end = Date.now() + 4000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) fewest = Math.min(fewest, window.__call.viewerCount)
      return fewest
    })
    const again = await b.page.evaluate(async () => {
      const video = document.querySelector('.stream video')
      const { srcObject, videoWidth: width } = video
      const peer = window.__call.peers.get(window.__call.watching)
      let last = performance.now()
      let gap = 0
      let frames = 0
      let blank = false
      let on = true
      const tick = () => {
        gap = Math.max(gap, performance.now() - last)
        last = performance.now()
        frames++
        if (on) video.requestVideoFrameCallback(tick)
      }
      video.requestVideoFrameCallback(tick)
      await peer.refreshScreen()
      frames = 0
      for (const end = Date.now() + 3000; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) blank ||= !video.videoWidth
      on = false
      const now = document.querySelector('.stream video')
      return { gap: Math.round(gap), frames, blank, same: now === video && now.srcObject === srcObject, sound: srcObject.getAudioTracks().some((t) => !t.muted), before: width, after: now.videoWidth }
    })
    const viewers = await fewest
    check(
      again.frames > 30 && again.gap < 2000 && !again.blank && again.same && again.after >= again.before && viewers === 1,
      'pedir a tela de novo (pra zerar o atraso) não pisca nem conta como saída',
      JSON.stringify({ ...again, viewers }),
    )
  }
  await b.page.getByRole('button', { name: 'Estatísticas', exact: true }).click({ force: true })
  await b.page.locator('.stats').waitFor()
  await b.page.waitForTimeout(2500)
  console.log('   estatísticas em B:', (await b.page.locator('.stats').innerText()).replace(/\n/g, ' | '))
  // Muda a qualidade pelo painel de quem transmite e o codec pelas configurações (Avançado), com a transmissão rolando.
  const livePanel = () => a.page.getByRole('button', { name: 'Ao vivo: opções da transmissão', exact: true }).click({ force: true })
  const screenAfter = await rectOf(a.page, 'Ao vivo: opções da transmissão')
  check(screenBefore === screenAfter, 'botão da tela fica no mesmo lugar antes e durante a transmissão', `${screenBefore} → ${screenAfter}`)
  await livePanel()
  const viewers = await a.page.locator('.share-panel .viewers').textContent()
  check(viewers?.includes('1 pessoa'), 'quem transmite vê quantas pessoas assistem', viewers ?? '')
  await shot(a, '3b-ao-vivo')
  await a.page.locator('.share-panel .segmented button', { hasText: '1080p' }).click({ force: true })
  await a.page.keyboard.press('Escape')
  await a.page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
  await a.page.getByRole('button', { name: 'Voz e vídeo', exact: true }).click({ force: true })
  await a.page.getByRole('button', { name: 'Avançado', exact: true }).click({ force: true })
  await a.page.locator('.settings .segmented button', { hasText: 'H264' }).click({ force: true })
  await a.page.keyboard.press('Escape')
  // Pelo SFU o codec fica o do começo da transmissão (trocar exigiria renegociar com o Cloudflare).
  if (!viaSfu)
    await b.page.waitForFunction(() => document.querySelector('.stats')?.textContent?.includes('H264'), null, { timeout: 20_000 })
      .then(() => check(true, 'codec trocou pra H264 ao vivo'))
      .catch(() => check(false, 'codec trocou pra H264 ao vivo', 'continuou o mesmo'))
  await b.page.waitForFunction(() => document.querySelector('.stream video')?.videoWidth > 1280, null, { timeout: 30_000 })
    .then(() => check(true, 'resolução subiu de 720p pra 1080p ao vivo'))
    .catch(() => check(false, 'resolução subiu de 720p pra 1080p ao vivo'))
  console.log('   estatísticas em B depois da troca:', (await b.page.locator('.stats').innerText()).replace(/\n/g, ' | '))

  // A escolha de rota depende do ICE continuar testando o caminho que não está em uso (a cada
  // ~25 s): passado um minuto da última troca, as duas famílias têm ping recente.
  if (routeSettledAt) {
    await a.page.waitForTimeout(Math.max(0, routeSettledAt + 65_000 - Date.now()))
    // Direto da conexão (o `call.links` só muda quando o ping mostrado muda).
    const paths = await a.page.evaluate(async () => {
      const link = await window.__call.peerList[0].linkStats()
      return { family: link.family, ages: Object.fromEntries(Object.entries(link.paths ?? {}).map(([f, p]) => [f, Math.round((Date.now() - p.at) / 1000)])) }
    })
    const other = paths.family === 'ipv4' ? 'ipv6' : 'ipv4'
    check(paths.ages[other] != null && paths.ages[other] < 40, 'o caminho que não está em uso continua sendo medido (pra escolher a rota)', JSON.stringify(paths))
  }

  // Quedas de conexão no meio da transmissão: voz e tela são P2P e não podem cair junto, e
  // ninguém sai da call pros outros. Quem assiste continua assistindo, sem clicar em nada.
  for (const [who, side] of [['quem transmite', a], ['quem assiste', b]]) {
    const watching = watchFor(b.page, 4000)
    const back = await side.dropGuild()
    const { frames, fewest } = await watching
    check(back && frames > 100 && fewest === 2, `conexão de ${who} cai e volta: B continua assistindo e ninguém sai da call`, `${frames} quadros em 4 s`)
  }
  // O servidor reinicia (o Cloudflare faz isso umas vezes por dia, e todo mundo cai junto): a tela
  // segue, e a call fica guardada no banco, então pros dois ninguém sai dela em momento nenhum
  // (até a 1.15.2 cada um via o outro sair e entrar, com os sons) e tudo volta sozinho.
  const before = { a: a.guildSockets.length, b: b.guildSockets.length }
  const countCall = (page) =>
    page.evaluate(() => {
      const watch = (window.__restartWatch = { fewest: Infinity })
      const look = () => (watch.fewest = Math.min(watch.fewest, document.querySelectorAll('nav .members .member').length))
      look()
      watch.timer = setInterval(look, 50)
    })
  const fewestInCall = (page) => page.evaluate(() => (clearInterval(window.__restartWatch.timer), window.__restartWatch.fewest))
  await Promise.all([countCall(a.page), countCall(b.page)])
  const duringRestart = watchFor(b.page, 3000)
  await server.restart()
  const { frames: framesDuring } = await duringRestart
  for (let i = 0; i < 300 && (a.guildSockets.length === before.a || b.guildSockets.length === before.b); i++) await a.page.waitForTimeout(100)
  await b.page.waitForTimeout(1500)
  const after = await watchFor(b.page, 3000)
  const liveBadges = await b.page.locator('nav button.live').count()
  check(
    framesDuring > 60 && after.frames > 90 && after.fewest === 2 && liveBadges === 1,
    'servidor reinicia no meio da transmissão: a tela não para e a call volta sozinha',
    `${framesDuring} quadros durante, ${after.frames} depois`,
  )
  const restartFewest = { a: await fewestInCall(a.page), b: await fewestInCall(b.page) }
  check(
    restartFewest.a === 2 && restartFewest.b === 2,
    'servidor reinicia: ninguém sai da call pros outros, nem por um instante (sem som de sair e entrar)',
    `menos gente na call vista por A: ${restartFewest.a}, por B: ${restartFewest.b}`,
  )

  // Tirar e devolver o som da transmissão volta pro volume de antes (B ensurdecido: nada toca).
  await b.page.getByRole('button', { name: 'Ensurdecer', exact: true }).click({ force: true })
  await b.page.locator('.stream').hover({ force: true })
  const streamVolume = b.page.getByLabel('Volume da transmissão')
  await streamVolume.fill('0.3')
  await b.page.getByRole('button', { name: 'Tirar o som', exact: true }).click({ force: true })
  const whileMuted = await streamVolume.inputValue()
  await b.page.getByRole('button', { name: 'Ativar o som', exact: true }).click({ force: true })
  const volumeBack = await streamVolume.inputValue()
  check(whileMuted === '0' && volumeBack === '0.3', 'tirar e devolver o som da transmissão volta pro volume de antes', `${whileMuted} → ${volumeBack}`)
  await streamVolume.fill('0')
  await b.page.getByRole('button', { name: 'Voltar a ouvir', exact: true }).click({ force: true })

  // Rabiscos: B desenha e clica na tela de A; os traços chegam em A em 0..1 (a resolução não importa).
  const inkLog = () => a.app.evaluate(() => globalThis.__resenhaInk)
  const scribble = b.page.getByRole('button', { name: 'Rabiscar na tela', exact: true })
  await b.page.locator('.stream').hover({ force: true })
  const offered = await scribble.waitFor({ timeout: 10_000 }).then(() => true, () => false)
  probing = false
  await probeBridge
  check(
    offered && (await inkLog()).started === 'TESTE-2',
    'monitor inteiro (mesmo o Electron dizendo "janela", como no Wayland): quem assiste pode rabiscar, e a camada vai pro monitor transmitido',
    `camada em ${(await inkLog()).started}`,
  )
  if (offered) {
    await scribble.click({ force: true })
    const inkBox = await b.page.locator('.ink-layer').boundingBox()
    const view = await b.page.evaluate(() => {
      const v = document.querySelector('.stream video')
      const r = v.getBoundingClientRect()
      const scale = Math.min(r.width / v.videoWidth, r.height / v.videoHeight)
      return { left: r.left + (r.width - v.videoWidth * scale) / 2, top: r.top + (r.height - v.videoHeight * scale) / 2, w: v.videoWidth * scale, h: v.videoHeight * scale }
    })
    const at = (x, y) => [view.left + x * view.w, view.top + y * view.h]
    await b.page.mouse.move(...at(0.25, 0.5))
    await b.page.mouse.down()
    await b.page.mouse.move(...at(0.75, 0.5), { steps: 20 })
    await b.page.mouse.up()
    await b.page.waitForTimeout(150)
    await b.page.mouse.click(...at(0.5, 0.25))
    await shot(b, '4c-rabiscando')
    let events = []
    for (let i = 0; i < 30; i++) {
      events = (await inkLog()).events
      if (events.some((e) => e.t === 'ping')) break
      await a.page.waitForTimeout(100)
    }
    const strokes = events.filter((e) => e.t === 'stroke')
    const points = strokes.flatMap((e) => e.points)
    const xs = points.filter((_, i) => i % 2 === 0)
    const ys = points.filter((_, i) => i % 2 === 1)
    const near = (v, want) => Math.abs(v - want) < 0.03
    const ping = events.find((e) => e.t === 'ping')
    check(
      !!inkBox && strokes.length > 0 && strokes.at(-1).end && near(Math.min(...xs), 0.25) && near(Math.max(...xs), 0.75) && ys.every((y) => near(y, 0.5)) && strokes[0].name === 'Duarte',
      'traço de B chega em A na posição certa, com o nome de quem desenhou',
      `${strokes.length} pedaços, x ${Math.min(...xs).toFixed(3)}..${Math.max(...xs).toFixed(3)}`,
    )
    check(!!ping && near(ping.x, 0.5) && near(ping.y, 0.25), 'clique rápido vira um aviso ("ping") no lugar certo', ping ? `${ping.x.toFixed(3)}, ${ping.y.toFixed(3)}` : 'não chegou')

    // Sem rabisco dobrado: o traço de B volta pelo vídeo (a "tela" de A desenha o que chega,
    // como a camada de verdade), e o eco de B tem que cobrir essa cópia inteira.
    await a.page.evaluate(() => {
      window.__staticScreen = true
      window.__inkStrokes = new Map()
    })
    let bridging = true
    let seen = (await inkLog()).events.length
    const bridge = (async () => {
      while (bridging) {
        const events = (await inkLog()).events
        const fresh = events.slice(seen)
        seen = events.length
        if (fresh.length)
          await a.page.evaluate((list) => {
            for (const e of list) {
              if (e.t !== 'stroke') continue
              const s = window.__inkStrokes.get(e.id) ?? { color: e.color, name: e.name, points: [], updated: 0 }
              for (let i = 0; i + 1 < e.points.length; i += 2) s.points.push([e.points[i], e.points[i + 1]])
              s.updated = performance.now()
              window.__inkStrokes.set(e.id, s)
            }
          }, fresh)
        await a.page.waitForTimeout(16)
      }
    })()
    await b.page.getByRole('radio', { name: 'Caneta' }).click({ force: true })
    await b.page.waitForTimeout(400)
    const wave = (k) => at(0.3 + 0.4 * k, 0.62 + 0.12 * Math.sin(k * Math.PI * 2))
    await b.page.mouse.move(...wave(0))
    await b.page.mouse.down()
    for (let k = 1; k <= 20; k++) await b.page.mouse.move(...wave(k / 40))
    await shot(b, '4d-rabiscando-no-meio')
    for (let k = 21; k <= 40; k++) await b.page.mouse.move(...wave(k / 40))
    await b.page.mouse.up()
    const coverage = () =>
      b.page.evaluate(() => {
        const video = document.querySelector('.stream video')
        const echo = document.querySelector('.ink-layer')
        const er = echo.getBoundingClientRect()
        const vr = video.getBoundingClientRect()
        const scale = Math.min(vr.width / video.videoWidth, vr.height / video.videoHeight)
        const [bw, bh] = [video.videoWidth * scale, video.videoHeight * scale]
        const [bl, bt] = [vr.left + (vr.width - bw) / 2 - er.left, vr.top + (vr.height - bh) / 2 - er.top]
        const [W, H] = [Math.round(er.width), Math.round(er.height)]
        const frame = Object.assign(document.createElement('canvas'), { width: W, height: H })
        const fg = frame.getContext('2d')
        fg.drawImage(video, bl, bt, bw, bh)
        const vid = fg.getImageData(0, 0, W, H).data
        const ratio = echo.width / er.width
        const ech = echo.getContext('2d').getImageData(0, 0, echo.width, echo.height).data
        let copy = 0
        let uncovered = 0
        // Pula a faixa de cima (os blocos do relógio) e a borda.
        for (let y = Math.ceil(bt + bh * 0.1); y < bt + bh - 2; y++)
          for (let x = Math.ceil(bl + 2); x < bl + bw - 2; x++) {
            const i = (y * W + x) * 4
            if (Math.abs(vid[i] - 0x20) + Math.abs(vid[i + 1] - 0x20) + Math.abs(vid[i + 2] - 0x28) < 40) continue
            copy++
            if (ech[(Math.floor(y * ratio) * echo.width + Math.floor(x * ratio)) * 4 + 3] === 0) uncovered++
          }
        return { copy, uncovered }
      })
    let cover = { copy: 0, uncovered: 0 }
    for (let i = 0; i < 30 && cover.copy < 400; i++) {
      await b.page.waitForTimeout(100)
      cover = await coverage()
    }
    await b.page.waitForTimeout(300)
    cover = await coverage()
    await shot(b, '4e-rabisco-sem-dobro')
    await b.page.evaluate(() => (document.querySelector('.ink-layer').style.visibility = 'hidden'))
    await shot(b, '4f-so-a-copia-do-video')
    await b.page.evaluate(() => (document.querySelector('.ink-layer').style.visibility = ''))
    check(
      cover.copy > 400 && cover.uncovered / cover.copy < 0.04,
      'quem rabisca não vê o próprio traço dobrado: o eco cobre a cópia que volta pelo vídeo',
      `${cover.copy} px da cópia no vídeo, ${cover.uncovered} de fora do eco (${((100 * cover.uncovered) / Math.max(1, cover.copy)).toFixed(1)}%)`,
    )
    bridging = false
    await bridge
    await a.page.evaluate(() => {
      window.__staticScreen = false
      window.__inkStrokes = new Map()
    })
    await b.page.getByRole('radio', { name: 'Laser' }).click({ force: true })

    await b.page.keyboard.press('Escape')
    check((await b.page.locator('.ink-layer.active').count()) === 0, 'Esc sai do modo de rabiscar')
    // Quem compartilha apaga tudo e desliga: quem assiste perde o botão na hora.
    await livePanel()
    await a.page.getByRole('button', { name: 'Limpar rabiscos', exact: true }).click({ force: true })
    check((await inkLog()).events.at(-1)?.t === 'clear', 'quem compartilha apaga os rabiscos')
    await a.page.locator('.share-panel').getByRole('switch', { name: 'Rabiscos de quem assiste', exact: true }).click({ force: true })
    await a.page.keyboard.press('Escape')
    await b.page.locator('.stream').hover({ force: true })
    const gone = await scribble.waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false)
    const blocked = await b.page.getByRole('button', { name: 'Lucas não deixou rabiscar', exact: true }).waitFor({ timeout: 3000 }).then(() => true, () => false)
    check(gone && blocked, 'desligar os rabiscos tira o lápis de quem assiste (fica apagado, dizendo por quê)')
  }

  await b.page.locator('.stream').hover({ force: true })
  await shot(b, '4-assistindo')
  await b.page.getByRole('button', { name: 'Minimizar', exact: true }).click({ force: true })
  await b.page.waitForTimeout(500)
  await shot(b, '5-miniatura')

  await livePanel()
  await a.page.getByRole('button', { name: 'Ver minha tela' }).click({ force: true })
  await a.page.getByRole('button', { name: 'Estatísticas', exact: true }).click({ force: true })
  await a.page.waitForTimeout(2500)
  console.log('   estatísticas em A:', (await a.page.locator('.stats').innerText()).replace(/\n/g, ' | '))
  await a.page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
  await a.page.waitForTimeout(300)
  await shot(a, '6-configuracoes')
  // Linha empilhada sem sobra: na 1.14.0, a base de 200 px do texto (pensada pro celular) virou
  // altura e abriu um buraco em cima da foto e do banner.
  const photoRow = await a.page.evaluate(() =>
    Math.round(document.querySelector('.settings-content [data-setting="profile.photo"]')?.getBoundingClientRect().height ?? -1),
  )
  check(photoRow > 0 && photoRow < 200, 'a linha da foto no Perfil não tem espaço sobrando', `${photoRow} px`)
  // O servidor do e2e não tem as chaves das análises do Cloudflare: o uso do dia, quem mais gastou e
  // os barrados pelo servidor entram de mentira por cima do /api/admin (só pra A, o dono).
  const fakeUser = (id, name) => ({ id, username: name.toLowerCase(), name, avatar: null, bio: '', accent: null, admin: false })
  await a.page.route('**/api/admin', async (route) => {
    const res = await route.fetch()
    const now = Date.now()
    const zeca = fakeUser('e2e-zeca', 'Zeca')
    const bia = fakeUser('e2e-bia', 'Bia')
    await route.fulfill({
      response: res,
      json: {
        ...(await res.json()),
        usage: {
          limit: 100_000,
          resetAt: Date.parse(new Date(now).toISOString().slice(0, 10)) + 86_400_000,
          economy: false,
          measuredAt: now - 4 * 60_000,
          requests: 64_210,
          perMinute: 950,
          limitAt: now + 38 * 60_000,
          top: [
            { kind: 'user', requests: 21_400, user: zeca },
            { kind: 'dm', requests: 20_950, user: zeca, peer: bia },
            { kind: 'user', requests: 20_870, user: bia },
            { kind: 'guild', requests: 610, guild: { id: 'g', name: 'Turma' } },
            { kind: 'directory', requests: 240 },
          ],
        },
        incidents: [{ at: now - 20 * 60_000, userId: zeca.id, kind: 'call-loop', user: zeca }],
      },
    })
  })
  // Configurações em tela cheia: a navegação e o título da página não mudam de lugar entre as páginas.
  const positions = () =>
    a.page.evaluate(() => {
      const nav = document.querySelector('.settings-nav button')?.getBoundingClientRect()
      const title = document.querySelector('.settings-content h1')?.getBoundingClientRect()
      return `${Math.round(nav?.top ?? -1)}/${Math.round(title?.top ?? -1)}`
    })
  const tops = []
  const pages = await a.page.locator('.settings-nav button').allInnerTexts()
  for (const page of pages.filter((p) => !/Sair/.test(p))) {
    await a.page.locator('.settings-nav button', { hasText: page.trim() }).first().click({ force: true })
    tops.push(await positions())
    await shot(a, `6-configuracoes-${page.trim().toLowerCase().replace(/\s+/g, '-').normalize('NFD').replace(/[\u0300-\u036f]/g, '')}`)
  }
  check(new Set(tops).size === 1, 'navegação e título das configurações ficam no mesmo lugar em todas as páginas', tops.join(','))
  // A última página é a Plataforma: o dono vê os números (com os convites), o cadastro e as contas.
  // Os números e o cadastro esperam o /api/admin; a lista de contas aparece antes.
  await a.page.locator('.settings-content [data-setting="platform.invites"]').waitFor({ timeout: 5000 }).catch(() => {})
  const ownerPanel = await Promise.all(
    ['platform.invites', 'platform.signup', 'platform.accounts'].map((id) => a.page.locator(`.settings-content [data-setting="${id}"]`).count()),
  )
  check(ownerPanel.join(',') === '1,1,1', 'o dono vê a Plataforma inteira: números, convites, cadastro e contas', ownerPanel.join(','))
  const usageCard = (await a.page.locator('.settings-content [data-setting="platform.usage"]').innerText().catch(() => '')).replace(/\s+/g, ' ')
  check(/64\.210/.test(usageCard) && /acaba às/.test(usageCard), 'a Plataforma mostra os pedidos do dia no Cloudflare e quando acabam no ritmo de agora', usageCard)
  const platformText = await a.page.locator('.settings-content').innerText()
  check(
    /Quem mais gastou hoje/.test(platformText) && /Zeca e Bia/.test(platformText) && /Chamada privada em laço/.test(platformText),
    'quem mais gastou aparece com o nome (a conversa com as duas contas) e os barrados pelo servidor também',
  )
  await a.page.locator('.settings-content [data-setting="platform.usage"]').scrollIntoViewIfNeeded()
  await shot(a, '6f-plataforma-uso')
  await a.page.locator('.settings-content h3', { hasText: 'Barrados pelo servidor' }).scrollIntoViewIfNeeded()
  await shot(a, '6g-plataforma-quem-gastou')
  await a.page.unroute('**/api/admin')
  // Idiomas: Aplicativo → Idioma troca a interface na hora (inglês, espanhol) e volta pro português.
  await a.page.locator('.settings-nav button', { hasText: 'Aplicativo' }).first().click({ force: true })
  const pageTitle = () => a.page.locator('.settings-content h1').innerText()
  await a.page.getByLabel('Idioma do Resenha').selectOption('en')
  const inEnglish = [await pageTitle(), await a.page.evaluate(() => document.documentElement.lang)]
  await shot(a, '6d-idioma-ingles')
  await a.page.getByLabel('Resenha language').selectOption('es')
  const inSpanish = await pageTitle()
  await shot(a, '6e-idioma-espanhol')
  await a.page.getByLabel('Idioma de Resenha').selectOption('pt')
  const backInPortuguese = await pageTitle()
  check(
    inEnglish.join('/') === 'App/en-US' && inSpanish === 'Aplicación' && backInPortuguese === 'Aplicativo',
    'trocar o idioma muda a interface na hora (inglês, espanhol) e volta pro português',
    `${inEnglish.join('/')} · ${inSpanish} · ${backInPortuguese}`,
  )
  // Inglês e espanhol de ponta a ponta: em cada um, passa pelas configurações, pela tela do servidor,
  // pelas configurações do servidor e pelo início, procurando texto que ficou em português.
  const UI_IN = {
    en: { settings: 'Settings', app: 'App', serverSettings: 'Server settings', home: 'Home' },
    es: { settings: 'Configuración', app: 'Aplicación', serverSettings: 'Configuración del servidor', home: 'Inicio' },
  }
  const portugueseOnScreen = (where) =>
    a.page.evaluate((where) => {
      // Palavras e letras que só o português tem (nem o inglês nem o espanhol usam).
      const word = /(?<![\p{L}])(não|você|pra|mensagens?|configurações|configuração|sair|ligar|chamada|tela|salvar|fechar|voltar|aparelhos?|notificações|atalhos|ouvir|mutar|ensurdecer|compartilhar|assistir|convidar|convites?|membros|excluir|carregando|digitando|agora|ontem|hoje|nenhuma?|também|quem|onde|senha|contas?|uma|um|sem|já|só|isso|esse|essa|pessoas?)(?![\p{L}])/iu
      const letters = /[ãõçêâôà]/i
      const visible = (el) => !!el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden'
      // O que as pessoas escreveram (mensagens e a citação da resposta) é dado, não texto do app.
      const written = (el) => !!el?.closest('.md, .reply-text')
      const found = new Set()
      const test = (text) => {
        const clean = text.replace(/\s+/g, ' ').trim()
        if (clean && (word.test(clean) || letters.test(clean))) found.add(clean.slice(0, 90))
      }
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
      for (let node = walker.nextNode(); node; node = walker.nextNode()) if (visible(node.parentElement) && !written(node.parentElement)) test(node.textContent ?? '')
      for (const el of document.querySelectorAll('[aria-label], [title], [placeholder], [alt]')) {
        if (!visible(el) || written(el)) continue
        for (const attr of ['aria-label', 'title', 'placeholder', 'alt']) if (el.getAttribute(attr)) test(el.getAttribute(attr))
      }
      return [...found].map((text) => `${where}: ${text}`)
    }, where)
  const leftovers = []
  for (const lang of ['en', 'es']) {
    const ui = UI_IN[lang]
    await a.page.locator('[data-setting="app.language"] select').selectOption(lang)
    for (const button of await a.page.locator('.settings-nav button').all()) {
      const name = (await button.innerText()).trim()
      if (/log out|cerrar sesi/i.test(name)) continue
      await button.click({ force: true })
      await a.page.waitForTimeout(150)
      leftovers.push(...(await portugueseOnScreen(`${lang} · ${name}`)))
      await shot(a, `7-${lang}-config-${name.toLowerCase().replace(/\W+/g, '-')}`)
    }
    const closeSettings = () => a.page.locator('.settings button.close').click({ force: true })
    await closeSettings()
    await a.page.waitForTimeout(200)
    leftovers.push(...(await portugueseOnScreen(`${lang} · servidor`)))
    await shot(a, `7-${lang}-servidor`)
    await a.page.locator('header button.server').click({ force: true })
    await a.page.getByRole('menuitem', { name: ui.serverSettings }).click({ force: true })
    for (const button of await a.page.locator('.settings-nav button').all()) {
      const name = (await button.innerText()).trim()
      if (!name) continue
      await button.click({ force: true })
      await a.page.waitForTimeout(150)
      leftovers.push(...(await portugueseOnScreen(`${lang} · ${name}`)))
      await shot(a, `7-${lang}-servidor-${name.toLowerCase().replace(/\W+/g, '-')}`)
    }
    await closeSettings()
    await a.page.locator('nav.rail button.home').click({ force: true })
    await a.page.waitForTimeout(200)
    leftovers.push(...(await portugueseOnScreen(`${lang} · início`)))
    await shot(a, `7-${lang}-inicio`)
    await a.page.locator('nav.rail').getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
    await a.page.locator('.dock').getByRole('button', { name: ui.settings, exact: true }).click({ force: true })
    await a.page.locator('.settings-nav').getByRole('button', { name: ui.app, exact: true }).click({ force: true })
  }
  await a.page.locator('[data-setting="app.language"] select').selectOption('pt')
  console.log(leftovers.length ? `   português que sobrou:\n     ${leftovers.join('\n     ')}` : '   nada em português no inglês e no espanhol')
  check(leftovers.length === 0, 'em inglês e em espanhol não sobra texto em português na tela', `${leftovers.length} trechos`)
  // Busca nas configurações: "ruido" (sem acento) leva pra "Redução de ruído", que pisca.
  const settingsSearch = a.page.getByLabel('Buscar nas configurações')
  await settingsSearch.fill('ruido')
  const firstResult = a.page.locator('.settings-nav .result').first()
  await firstResult.waitFor({ timeout: 3000 })
  const resultText = (await firstResult.innerText()).replace(/\n/g, ' · ')
  await shot(a, '6b-busca-configuracoes')
  await settingsSearch.press('Enter')
  const flashed = (id) =>
    a.page.locator(`.settings-content [data-setting="${id}"].setting-flash`).waitFor({ timeout: 3000 }).then(() => true, () => false)
  check(
    resultText.startsWith('Redução de ruído') && (await flashed('voice.noise')) && (await a.page.locator('.settings-content h1').innerText()) === 'Voz e vídeo',
    'busca nas configurações ("ruido") abre a página certa e destaca a opção',
    resultText,
  )
  await a.page.keyboard.press('Escape')
  // Pelo Ctrl+K, de fora das configurações: uma opção escondida no "Avançado".
  await a.page.keyboard.press('Control+k')
  await a.page.locator('.switcher input').fill('codec')
  const settingItem = a.page.locator('.switcher .item', { hasText: 'Codec da transmissão' })
  const listed = await settingItem.waitFor({ timeout: 3000 }).then(() => true, () => false)
  if (listed) await settingItem.click({ force: true })
  check(listed && (await flashed('voice.codec')), 'Ctrl+K acha configuração e abre direto nela (até dentro do "Avançado")')
  await a.page.keyboard.press('Escape')
  // O melhor amigo do dono (B, o Pioneiro) abre a Plataforma só pra ver: os números, sem cadastro nem contas.
  await b.page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
  await b.page.locator('.settings-nav button', { hasText: 'Plataforma' }).first().click({ force: true })
  const invitesForB = b.page.locator('.settings-content [data-setting="platform.invites"] .stat-value')
  const invitesText = await invitesForB.waitFor({ timeout: 5000 }).then(() => invitesForB.innerText(), () => null)
  const ownerOnly = await Promise.all([
    b.page.locator('.settings-content [data-setting="platform.signup"]').count(),
    b.page.locator('.settings-content [data-setting="platform.accounts"]').count(),
  ])
  await shot(b, '6c-plataforma-melhor-amigo')
  await b.page.keyboard.press('Escape')
  check(
    invitesText !== null && Number(invitesText) >= 1 && ownerOnly.join(',') === '0,0',
    'o melhor amigo do dono vê os números da Plataforma (com os convites ativos), sem cadastro nem contas',
    `${invitesText}/${ownerOnly.join(',')}`,
  )

  // Parar de compartilhar some com o player de B.
  await livePanel()
  await a.page.locator('.share-panel').getByRole('button', { name: 'Parar', exact: true }).click({ force: true })
  await b.page.locator('.stream').waitFor({ state: 'detached', timeout: 5000 })
  check(true, 'parar de compartilhar fecha o player de B')
  if (viaSfu) {
    await toggleCloudflare()
    await voiceRoom(b.page).locator('.relay').waitFor({ state: 'detached', timeout: 5000 })
  }

  // ---------- Bot do Spotify ----------
  // A conecta a conta (no Spotify de mentira), põe o bot e toca; B ouve em estéreo, no volume dele,
  // e controla o bot de A (pular, buscar, pôr na fila). Nada sai na caixa de som (volume do bot em 0).
  await a.page.locator('.dock').getByRole('button', { name: 'Spotify', exact: true }).click({ force: true })
  const panelA = a.page.locator('.music-panel')
  await panelA.getByText('Instalado').waitFor({ timeout: 8000 })
  // O app da pessoa no Spotify (a busca e os controles vão por ele): o passo a passo mostra o endereço
  // pra cadastrar, e "Conectar" só libera com um client ID de verdade.
  const connectA = panelA.getByRole('button', { name: 'Conectar', exact: true })
  const redirectShown = await panelA.locator('code').innerText()
  await panelA.getByPlaceholder('Client ID').fill('nao-e-um-client-id')
  const refused = await connectA.isDisabled()
  await panelA.getByPlaceholder('Client ID').fill(OWN_SPOTIFY_APP)
  await shot(a, '7a-spotify-conectar')
  // Dois logins em seguida: o app da pessoa (Web API) e o app de computador do Spotify (só pro librespot).
  await connectA.click({ force: true })
  await panelA.getByText('Conectado como Lucas no Spotify').waitFor({ timeout: 10_000 })
  const [own, desktop] = spotify.state.logins.slice(-2)
  check(
    redirectShown === 'http://127.0.0.1:5589/spotify' &&
      refused &&
      own?.clientId === OWN_SPOTIFY_APP &&
      own.redirect === 'http://127.0.0.1:5589/spotify' &&
      desktop?.clientId === '65b708073fc0480ea92a077233ca87bd' &&
      desktop.redirect === 'http://127.0.0.1:8898/login' &&
      desktop.scope === 'streaming',
    'Spotify: com o client ID do app da pessoa, conectar faz os dois logins (o app dela e o do Spotify, pro librespot)',
    `${redirectShown} · ${own?.clientId} ${own?.redirect} · ${desktop?.clientId} ${desktop?.redirect}`,
  )
  // Sobrou credencial do librespot de antes de 08/2026 (como na 1.11.2): o Spotify recusa o Spotify Connect
  // com ela, e o app tem que apagar e entrar de novo com o login do app de computador, sozinho.
  const librespotCache = join(homedir(), '.config', `resenha-${PROFILE}-a`, 'spotify', 'librespot')
  mkdirSync(librespotCache, { recursive: true })
  writeFileSync(join(librespotCache, 'credentials.json'), JSON.stringify({ old: true }))
  await panelA.getByRole('button', { name: 'Pôr o Spotify na call', exact: true }).click({ force: true })
  await panelA.getByText('Nada tocando ainda', { exact: false }).waitFor({ timeout: 20_000 })
  const librespotArgs = spotify.state.started?.args ?? []
  const attempts = spotify.state.starts.map((s) => s.token ?? 'credencial guardada')
  check(
    attempts.join(',') === 'credencial guardada,token-do-player',
    'credencial antiga que o Spotify não aceita mais: o app apaga e entra de novo com o login do app de computador',
    attempts.join(' → '),
  )
  check(
    // O librespot entra com o login do app de computador (a Web API, que dá 429 com ele, vai pelo app da pessoa).
    spotify.state.started?.token === 'token-do-player' &&
      !librespotArgs.includes('--access-token') &&
      // Som pelo FIFO (--device); com RESENHA_SPOTIFY_STDOUT=1 (o caminho do Windows), pelo stdout.
      librespotArgs.includes('--device') !== (process.env.RESENHA_SPOTIFY_STDOUT === '1') &&
      spotify.state.log.some((c) => c.route === 'PUT /v1/me/player'),
    `Spotify: A conecta a conta e o bot entra (librespot com o token do login pelo ambiente, som pelo ${process.env.RESENHA_SPOTIFY_STDOUT === '1' ? 'stdout' : 'FIFO'}, Spotify passado pro bot)`,
    librespotArgs.filter((x) => x.startsWith('--')).join(' '),
  )
  await panelA.getByPlaceholder('Música, artista, playlist ou álbum').fill('evid')
  await panelA.locator('.item', { hasText: 'Evidências' }).first().waitFor({ timeout: 8000 })
  await panelA.locator('.item', { hasText: 'Evidências' }).first().getByRole('button', { name: 'Tocar agora', exact: true }).click({ force: true })
  await panelA.locator('.title', { hasText: 'Evidências' }).waitFor({ timeout: 10_000 })
  await shot(a, '7b-spotify-tocando')
  await a.page.keyboard.press('Escape')

  // B: o bot aparece logo abaixo de A na lista do canal (pelo servidor, com a música) e na tela da call.
  const botRowB = b.page.locator('nav li.bot', { hasText: 'Evidências' })
  const botListed = await botRowB.waitFor({ timeout: 10_000 }).then(() => true, () => false)
  await b.page.getByRole('button', { name: 'Abrir a call', exact: true }).click({ force: true })
  const tile = await b.page.locator('.tile.music', { hasText: 'Evidências' }).waitFor({ timeout: 10_000 }).then(() => true, () => false)
  check(botListed && tile, 'B vê o Spotify de A como mais um na call (na lista do canal e um bloco na tela da call)', `${botListed}/${tile}`)
  await shot(b, '7c-spotify-na-call')
  const heard = await musicLevels(b.page, 440)
  check(
    !!heard && heard.left > -60 && heard.right > -60 && heard.left - heard.leftCross > 25 && heard.right - heard.rightCross > 25,
    'B ouve o Spotify de A numa faixa à parte, em estéreo (esquerda e direita separadas)',
    JSON.stringify(heard),
  )
  const lit = await b.page.locator('.tile.music.speaking').waitFor({ timeout: 5000 }).then(() => true, () => false)
  check(lit, 'o bloco do Spotify acende enquanto sai som dele')
  // O librespot anda no ritmo em que o som toca (sem isso, o Spotify acharia que a música acabou bem antes).
  const pace0 = { ...spotify.state.written }
  await b.page.waitForTimeout(4000)
  const pace1 = { ...spotify.state.written }
  const pace = (pace1.audio - pace0.audio) / (pace1.playing - pace0.playing)
  check(pace > 0.75 && pace < 1.3, 'o som do bot vem no ritmo em que toca (o librespot não dispara na frente)', `${pace.toFixed(2)} s de som por segundo tocando`)

  // Volume do bot: B mexe no dele (na lista do canal), só pra ele.
  await channel(b.page, 'geral').click({ force: true })
  await b.page.locator('nav li.bot .member-main').click({ force: true })
  await b.page.locator('nav .volume input[type=range]').fill('0.25')
  const volumeB = (await musicLevels(b.page, 440))?.volume
  // A (que pôs o bot) ouve pelo próprio app, no volume dele.
  const volumeA = await a.page.evaluate(() => window.__call.bot.local.volume)
  await b.page.locator('nav .volume input[type=range]').fill('0')
  check(volumeB === 0.25 && volumeA === 0, 'cada um escolhe o volume do bot (o de B mudou, o de A não)', `${volumeB}/${volumeA}`)

  // B controla o bot de A pelo painel: pula a música (o som troca junto) e põe uma na fila pela busca.
  await b.page.locator('nav li.bot').getByRole('button', { name: 'Spotify de Lucas', exact: true }).click({ force: true })
  const panelB = b.page.locator('.music-panel')
  // Busca vazia: os estilos prontos pra escolher.
  const styles = await panelB.locator('.styles .genre').count()
  await panelB.getByRole('button', { name: 'Próxima', exact: true }).click({ force: true })
  await panelB.locator('.title', { hasText: 'Lenda' }).waitFor({ timeout: 10_000 })
  const skipped = await musicLevels(b.page, 660, 440)
  check(
    spotify.state.log.some((c) => c.route === 'POST /v1/me/player/next') && !!skipped && skipped.left > -60 && skipped.left - skipped.before > 25,
    'B pula a música no bot de A e o som troca junto (a anterior para)',
    JSON.stringify(skipped),
  )
  // Estilo: a música tocando mostra o estilo do artista ao lado do nome, e clicar nele busca músicas do estilo.
  await panelB.locator('.now .genre').first().waitFor({ timeout: 8000 })
  const tags = await panelB.locator('.now .genre').allInnerTexts()
  await panelB.locator('.now .genre', { hasText: 'mpb' }).click({ force: true })
  const sameStyle = await panelB.locator('.item', { hasText: 'Tempo Perdido' }).waitFor({ timeout: 8000 }).then(() => true, () => false)
  const styleQuery = await panelB.getByPlaceholder('Música, artista, playlist ou álbum').inputValue()
  const rowTags = await panelB.locator('.item', { hasText: 'Tempo Perdido' }).locator('.genre').allInnerTexts()
  const artistCalls = spotify.state.artistCalls
  check(
    styles === 20 && tags.join(',') === 'mpb,pop' && sameStyle && styleQuery === 'genre:"mpb"' && rowTags.join(',') === 'rock,mpb' && artistCalls <= 4,
    'estilo da música: tag ao lado do artista, clicar busca músicas do estilo (e os estilos prontos na busca vazia)',
    `${styles} prontos · ${tags.join('/')} · ${styleQuery} · ${rowTags.join('/')} · ${artistCalls} pedidos de artista`,
  )
  await shot(b, '7f-spotify-estilos')
  await panelB.getByPlaceholder('Música, artista, playlist ou álbum').fill('tempo')
  await panelB.getByPlaceholder('Música, artista, playlist ou álbum').press('Enter')
  const result = panelB.locator('.item', { hasText: 'Tempo Perdido' }).first()
  await result.waitFor({ timeout: 8000 })
  await result.getByRole('button', { name: 'Pôr na fila', exact: true }).click({ force: true })
  await b.page.locator('.toast', { hasText: 'entrou na fila' }).waitFor({ timeout: 5000 })
  await panelB.getByRole('tab', { name: /Fila/ }).click({ force: true })
  const queued = await panelB.locator('.item', { hasText: 'Tempo Perdido' }).waitFor({ timeout: 8000 }).then(() => true, () => false)
  check(queued && spotify.state.queue.some((t) => t.uri === TRACKS[2].uri), 'B busca pelo bot de A e põe na fila, e a fila aparece pra B', `${queued}`)
  // Muitos resultados: o diálogo não passa da tela, o player fica parado em cima e só a lista rola.
  await panelB.getByRole('tab', { name: 'Buscar', exact: true }).click({ force: true })
  await panelB.getByPlaceholder('Música, artista, playlist ou álbum').fill('lista')
  await panelB.getByPlaceholder('Música, artista, playlist ou álbum').press('Enter')
  await panelB.locator('.item', { hasText: 'Playlist 09' }).waitFor({ timeout: 8000 })
  const fits = await b.page.evaluate(() => {
    const panel = document.querySelector('.music-panel').getBoundingClientRect()
    const pane = document.querySelector('.music-panel .pane')
    const player = document.querySelector('.music-panel .controls').getBoundingClientRect()
    const before = pane.scrollTop
    pane.scrollTop = 400
    const scrolled = pane.scrollTop > before
    const playerAfter = document.querySelector('.music-panel .controls').getBoundingClientRect().top
    // A busca fica fora da lista: rolando, as músicas não passam por baixo (nem por cima) dela.
    const searchBox = document.querySelector('.music-panel .search')
    const searchClear = !searchBox || (!pane.contains(searchBox) && searchBox.getBoundingClientRect().bottom <= pane.getBoundingClientRect().top + 1)
    pane.scrollTop = 0
    return { inside: panel.top >= 0 && panel.bottom <= innerHeight, scrolled, playerStays: Math.abs(playerAfter - player.top) < 1, searchClear }
  })
  // Artista com nome comprido (quebra em várias linhas): a capa encolhe e o volume continua aparecendo.
  fits.volume = await b.page.evaluate(async () => {
    document.querySelector('.music-panel .artists').textContent = 'MC Fulano, DJ Ciclano, Beltrano da Quebrada, Tropa do Teste e Convidados Especiais'
    document.querySelector('.music-panel .title').textContent = 'Uma música com o nome bem comprido pra quebrar a linha'
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
    const player = document.querySelector('.music-panel .player')
    const volume = document.querySelector('.music-panel .volume').getBoundingClientRect()
    return volume.bottom <= player.getBoundingClientRect().bottom + 1 && player.scrollHeight <= player.clientHeight + 1
  })
  await shot(b, '7e-spotify-muitos-resultados')
  check(
    fits.inside && fits.scrolled && fits.playerStays && fits.searchClear && fits.volume,
    'painel do Spotify com muitos resultados: cabe na tela, só a lista rola (a busca e o player ficam parados), e o volume aparece mesmo com nome comprido',
    JSON.stringify(fits),
  )
  await panelB.getByRole('tab', { name: 'Playlists', exact: true }).click({ force: true })
  const playlistsOfA = await panelB.locator('.item', { hasText: 'Resenha de sexta' }).waitFor({ timeout: 8000 }).then(() => true, () => false)
  check(playlistsOfA, 'B vê as playlists da conta de A pelo bot')
  await shot(b, '7d-spotify-painel-de-b')
  // Pausar: o som para na hora (o que estava guardado vai fora) e o bloco apaga.
  await panelB.getByRole('button', { name: 'Pausar', exact: true }).click({ force: true })
  await panelB.getByRole('button', { name: 'Tocar', exact: true }).waitFor({ timeout: 8000 })
  const quiet = await b.page.locator('nav li.bot .bot-song.paused').waitFor({ timeout: 8000 }).then(() => true, () => false)
  // O som para (o que estava guardado vai fora): o bot "apaga" na lista de B.
  const silent = await b.page.locator('nav li.bot .bot-face.playing').waitFor({ state: 'detached', timeout: 6000 }).then(() => true, () => false)
  const levelAfter = await b.page.evaluate(() => window.__call.peerList.map((p) => p.musicLevel().toFixed(3)).join(','))
  check(quiet && silent, 'pausar pelo painel de B pausa o bot de A: o som para e a lista do canal mostra', `${quiet}/${silent}, nível ${levelAfter}`)
  await b.page.keyboard.press('Escape')

  // A tira o bot: some da call pros dois.
  await a.page.locator('.dock').getByRole('button', { name: 'Spotify', exact: true }).click({ force: true })
  await a.page.locator('.music-panel').getByRole('button', { name: 'Tirar o Spotify da call', exact: true }).click({ force: true })
  await a.page.keyboard.press('Escape')
  const gone = await b.page.locator('nav li.bot').waitFor({ state: 'detached', timeout: 10_000 }).then(() => true, () => false)
  check(gone, 'tirar o Spotify some com o bot da call pra todo mundo')

  // Sala pelo Cloudflare: só o dono do Resenha (A) tem a opção; os dois veem a nuvem. Sem TURN no
  // servidor do teste, a call continua direta e avisa (o caminho de verdade só existe em produção).
  // "Geral" com G maiúsculo (a busca por texto comum ignora maiúsculas e pegaria o canal de texto "geral").
  const voiceRow = (page) => page.getByRole('navigation', { name: 'Canais' }).locator('.channel-row', { hasText: /Geral/ }).first()
  await voiceRow(b.page).click({ button: 'right', force: true })
  const bHasOption = await b.page.getByRole('menuitem', { name: /Passar pelo Cloudflare/ }).count()
  await b.page.keyboard.press('Escape')
  await voiceRow(a.page).click({ button: 'right', force: true })
  await a.page.getByRole('menuitem', { name: /Passar pelo Cloudflare/ }).click({ force: true })
  const cloudForB = await voiceRow(b.page).locator('.relay').waitFor({ timeout: 5000 }).then(() => true, () => false)
  const warned = await a.page.locator('.toast', { hasText: 'não está disponível agora' }).waitFor({ timeout: 5000 }).then(() => true, () => false)
  const stillInCall = await a.page.getByRole('button', { name: 'Sair da call', exact: true }).isEnabled()
  check(bHasOption === 0 && cloudForB && warned && stillInCall, 'sala pelo Cloudflare: só o dono liga, todo mundo vê a nuvem, e sem TURN a call segue direta avisando', `${bHasOption}/${cloudForB}/${warned}/${stillInCall}`)
  await voiceRow(a.page).click({ button: 'right', force: true })
  await a.page.getByRole('menuitem', { name: /Passar pelo Cloudflare/ }).click({ force: true })
  await voiceRow(b.page).locator('.relay').waitFor({ state: 'detached', timeout: 5000 })
  // O dono libera B na Plataforma (Contas): a opção aparece pra B na hora e ele consegue; tirando, some.
  const relayOption = async () => {
    await voiceRow(b.page).click({ button: 'right', force: true })
    const count = await b.page.getByRole('menuitem', { name: /Passar pelo Cloudflare/ }).count()
    await b.page.keyboard.press('Escape')
    return count
  }
  await a.page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
  await a.page.locator('.settings-nav button', { hasText: 'Plataforma' }).first().click({ force: true })
  await a.page.getByRole('button', { name: 'Deixar Duarte passar salas pelo Cloudflare', exact: true }).click({ force: true })
  await a.page.getByRole('button', { name: 'Duarte pode passar salas pelo Cloudflare (clique pra tirar)', exact: true }).waitFor({ timeout: 5000 })
  await shot(a, '6d-plataforma-cloudflare-por-pessoa')
  await b.page.waitForTimeout(500)
  const allowedOption = await relayOption()
  await voiceRow(b.page).click({ button: 'right', force: true })
  await b.page.getByRole('menuitem', { name: /Passar pelo Cloudflare/ }).click({ force: true })
  const byB = await voiceRow(a.page).locator('.relay').waitFor({ timeout: 5000 }).then(() => true, () => false)
  await voiceRow(b.page).click({ button: 'right', force: true })
  await b.page.getByRole('menuitem', { name: /Passar pelo Cloudflare/ }).click({ force: true })
  await voiceRow(a.page).locator('.relay').waitFor({ state: 'detached', timeout: 5000 })
  await a.page.getByRole('button', { name: 'Duarte pode passar salas pelo Cloudflare (clique pra tirar)', exact: true }).click({ force: true })
  await a.page.getByRole('button', { name: 'Deixar Duarte passar salas pelo Cloudflare', exact: true }).waitFor({ timeout: 5000 })
  await a.page.keyboard.press('Escape')
  await b.page.waitForTimeout(500)
  const revokedOption = await relayOption()
  check(allowedOption === 1 && byB && revokedOption === 0, 'o dono libera (e tira) alguém pra passar a sala pelo Cloudflare, valendo na hora', `${allowedOption}/${byB}/${revokedOption}`)
  if (withAudio) {
    await a.page.waitForTimeout(500)
    check(venmicSources() === null, 'venmic desfez o microfone virtual ao parar')
  }
  player?.cleanup()

  // Janela no tamanho mínimo (940x560): nada pode cortar nem sair do lugar.
  if (SHOTS) {
    await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(940, 560))
    await a.page.waitForTimeout(400)
    await shot(a, '9-janela-minima')
    await a.page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
    await a.page.waitForTimeout(300)
    await shot(a, '9b-janela-minima-configuracoes')
    await a.page.keyboard.press('Escape')
    await a.page.getByRole('button', { name: /^Mapa/ }).click({ force: true })
    await a.page.locator('.map-pane .stage[data-ready]').waitFor({ timeout: 30_000 }).catch(() => {})
    await a.page.getByRole('button', { name: 'Marcadores', exact: true }).click({ force: true })
    await a.page.locator('.map-pin').first().click({ force: true })
    await shot(a, '9c-janela-minima-mapa')
    await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1280, 820))
    await a.page.keyboard.press('Control+/')
    await a.page.locator('.modal').waitFor({ timeout: 5000 })
    await shot(a, '9c-atalhos')
    await a.page.keyboard.press('Escape')
  }

  // Lista de canais mais larga: arrasta a borda; duplo clique volta ao normal.
  await a.page.getByRole('navigation', { name: 'Servidores' }).getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
  const sidebarWidth = () => a.page.evaluate(() => Math.round(document.querySelector('.shell > .sidebar').getBoundingClientRect().width))
  const widthBefore = await sidebarWidth()
  const grip = await a.page.locator('.sidebar-resize').boundingBox()
  await a.page.mouse.move(grip.x + grip.width / 2, grip.y + 200)
  await a.page.mouse.down()
  await a.page.mouse.move(grip.x + grip.width / 2 + 100, grip.y + 200, { steps: 8 })
  await a.page.mouse.up()
  const widthWide = await sidebarWidth()
  await a.page.locator('.sidebar-resize').dblclick({ force: true })
  const widthReset = await sidebarWidth()
  check(widthBefore === 248 && widthWide === 348 && widthReset === 248, 'lista de canais alarga arrastando a borda (e o duplo clique volta)', `${widthBefore} → ${widthWide} → ${widthReset}`)

  // Importar do Discord por print. Quem lê o print é o Workers AI (fora do teste): aqui a
  // resposta é a que o modelo deu de verdade pro print de exemplo (test/fixtures).
  const READ = {
    server: 'Resenha dos Amigos ✨',
    channels: [{ name: '📜┃regras', kind: 'text' }],
    categories: [
      { name: 'BATE-PAPO', channels: [{ name: '💬┃geral', kind: 'text' }, { name: '😂┃memes', kind: 'text' }] },
      { name: 'CALLS', channels: [{ name: '🎮 Jogatina', kind: 'voice' }, { name: '💤 AFK', kind: 'voice' }] },
    ],
  }
  let prints = 0
  await a.page.route('**/api/import/discord', (route) => {
    const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    prints++
    return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify(READ) })
  })
  const printFile = { name: 'discord.png', mimeType: 'image/png', buffer: readFileSync(new URL('./fixtures/discord-print.png', import.meta.url)) }
  // Num servidor que existe: menu do servidor → importar; tira os emojis e cria.
  await a.page.locator('aside header button.server').click({ force: true })
  await a.page.getByRole('menuitem', { name: 'Importar canais do Discord' }).click({ force: true })
  await a.page.locator('.modal input[type=file]').setInputFiles(printFile)
  await a.page.locator('.modal .tree').waitFor({ timeout: 10_000 })
  await shot(a, '10-importar-discord')
  await a.page.locator('.modal .emoji input[role=switch]').click({ force: true })
  const names = await a.page.locator('.modal .tree input').evaluateAll((inputs) => inputs.map((i) => i.value))
  check(
    prints === 1 && names.join('|') === 'regras|Bate-papo|geral|memes|Calls|Jogatina|AFK',
    'print do Discord vira a lista pra conferir (categoria em caixa normal, sem emoji se quiser)',
    names.join(' · '),
  )
  await a.page.locator('.modal').getByRole('button', { name: /^Criar \d+ canais$/ }).click({ force: true })
  const imported = await b.page
    .locator('nav .category', { hasText: 'Calls' })
    .waitFor({ timeout: 10_000 })
    .then(() => b.page.locator('nav button.channel', { hasText: 'Jogatina' }).count())
    .catch(() => 0)
  check(imported === 1, 'canais importados aparecem pra todo mundo do servidor, nas categorias certas')

  // Mudar de sala com clique duplo (Aplicativo → Comportamento): já na call, um clique só em outro canal de voz não tira B de lá; o duplo leva.
  await b.page.getByRole('button', { name: 'Configurações', exact: true }).click({ force: true })
  await b.page.getByRole('button', { name: 'Aplicativo', exact: true }).click({ force: true })
  await b.page.locator('#app-double-click').click({ force: true })
  await b.page.keyboard.press('Escape')
  const jogatina = b.page.getByRole('button', { name: 'Jogatina: entrar na call', exact: true })
  await jogatina.click({ force: true })
  const hinted = await b.page.locator('.toast', { hasText: 'Clique duas vezes pra mudar de sala' }).waitFor({ timeout: 3000 }).then(() => true, () => false)
  const stayed = await b.page.locator('.dock .where').innerText()
  await jogatina.dblclick({ force: true })
  const moved = await b.page.locator('.dock .where', { hasText: 'Jogatina' }).waitFor({ timeout: 10_000 }).then(() => true, () => false)
  check(hinted && stayed.startsWith('Geral') && moved, 'com a opção ligada, um clique só não muda de sala (avisa) e o clique duplo muda', `${hinted}/${stayed}/${moved}`)
  await b.page.getByRole('button', { name: 'Geral: entrar na call', exact: true }).dblclick({ force: true })
  await b.page.locator('.dock .where', { hasText: 'Geral' }).waitFor({ timeout: 10_000 })

  // Arrastar pra outra sala: A (dono, pode mover gente) arrasta B pra Jogatina e de volta; B, sem a
  // permissão de mover, não arrasta ninguém.
  const channelsA = a.page.getByRole('navigation', { name: 'Canais' })
  const draggableForB = await b.page.getByRole('navigation', { name: 'Canais' }).locator('li.member', { hasText: 'Lucas' }).first().getAttribute('draggable')
  await channelsA.locator('li.member', { hasText: 'Duarte' }).first().dragTo(channelsA.locator('.channel-row', { hasText: 'Jogatina' }))
  const draggedAway = await b.page.locator('.dock .where', { hasText: 'Jogatina' }).waitFor({ timeout: 10_000 }).then(() => true, () => false)
  await channelsA.locator('li.member', { hasText: 'Duarte' }).first().dragTo(channelsA.locator('.channel-row', { hasText: /Geral/ }).first())
  const draggedBack = await b.page.locator('.dock .where', { hasText: 'Geral' }).waitFor({ timeout: 10_000 }).then(() => true, () => false)
  check(
    draggedAway && draggedBack && draggableForB !== 'true',
    'quem pode mover gente arrasta alguém pra outra sala (e quem não pode não arrasta)',
    `${draggedAway}/${draggedBack}/${draggableForB}`,
  )

  // Servidor novo direto do print: nome do print e só os canais importados.
  await a.page.getByRole('button', { name: 'Criar ou entrar num servidor', exact: true }).click({ force: true })
  await a.page.getByRole('button', { name: /Trazer do Discord/ }).click({ force: true })
  await a.page.locator('.modal input[type=file]').setInputFiles(printFile)
  await a.page.locator('.modal .tree').waitFor({ timeout: 10_000 })
  const suggested = await a.page.getByLabel('Nome do servidor').inputValue()
  await a.page.locator('.modal').getByRole('button', { name: 'Criar servidor', exact: true }).click({ force: true })
  const fresh = await a.page
    .getByRole('navigation', { name: 'Servidores' })
    .getByRole('button', { name: 'Resenha dos Amigos', exact: true })
    .waitFor({ timeout: 15_000 })
    .then(async () => {
      for (let i = 0; i < 50; i++) {
        const list = (await a.page.locator('nav .category-toggle, nav button.channel').allInnerTexts()).map((t) => t.trim().split('\n')[0])
        if (list.join('|') === '📜┃regras|Bate-papo|💬┃geral|😂┃memes|Calls|🎮 Jogatina|💤 AFK') return true
        await a.page.waitForTimeout(100)
      }
      return (await a.page.locator('nav .category-toggle, nav button.channel').allInnerTexts()).join(' · ')
    })
    .catch(() => false)
  check(suggested === 'Resenha dos Amigos' && fresh === true, '"Trazer do Discord" cria o servidor com o nome e só os canais do print', `${suggested} · ${fresh}`)

  // Trilho: arrastar um servidor pra cima do outro muda a ordem, e ela fica guardada neste aparelho.
  const railOrder = () => a.page.locator('nav.rail button.guild[draggable]').evaluateAll((els) => els.map((el) => el.getAttribute('aria-label')))
  const railBefore = await railOrder()
  await a.page
    .locator('nav.rail')
    .getByRole('button', { name: 'Resenha dos Amigos', exact: true })
    .dragTo(a.page.locator('nav.rail').getByRole('button', { name: 'Turma', exact: true }), { targetPosition: { x: 22, y: 4 } })
  const railAfter = await railOrder()
  // As configurações são gravadas em rajadas de até 300 ms.
  await a.page.waitForTimeout(450)
  const savedOrder = await a.page.evaluate(() => JSON.parse(localStorage.getItem('resenha.settings') ?? '{}').guildOrder?.length ?? 0)
  check(
    railBefore.join(' > ') === 'Turma > Resenha dos Amigos' && railAfter.join(' > ') === 'Resenha dos Amigos > Turma' && savedOrder === 2,
    'arrastar um servidor no trilho muda a ordem e ela fica guardada',
    `${railBefore.join(' > ')} → ${railAfter.join(' > ')}`,
  )
  await shot(a, 'trilho-reordenado')
  await shot(a, '10b-servidor-do-discord')

  // Atualizar no meio da call: o app grava a sala ao reiniciar e, ao abrir de novo, oferece
  // voltar pra ela (numa pílula em cima), mutado como estava. (Sem atualização de verdade aqui: o processo principal não instala
  // nada, e recarregar a página faz o papel do app reabrindo.)
  await a.page.getByRole('button', { name: 'Mutar', exact: true }).click({ force: true })
  await a.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('update:state', { status: 'ready', version: '9.9.9' }))
  const restartUpdate = a.page.getByRole('button', { name: 'Reiniciar pra atualizar', exact: true })
  await restartUpdate.waitFor({ timeout: 5000 })
  await restartUpdate.click({ force: true })
  // O processo principal grava a call num arquivo, na hora (o app fecha logo depois pra instalar).
  const rejoinFile = join(homedir(), '.config', `resenha-${PROFILE}-a`, 'rejoin.json')
  let savedCall = null
  for (let i = 0; i < 20 && !savedCall; i++) {
    savedCall = existsSync(rejoinFile) ? readFileSync(rejoinFile, 'utf8') : null
    if (!savedCall) await a.page.waitForTimeout(100)
  }
  // O app volta pra call logo ao abrir: o microfone falso tem que estar lá antes dele (nunca o de verdade).
  await a.page.addInitScript(installFakeMic)
  await a.page.reload()
  // Ao abrir, uma pílula em cima pergunta se quer voltar pra call (com o nome do canal e do servidor).
  const offer = a.page.locator('.rejoin')
  const offerText = await offer.waitFor({ timeout: 15_000 }).then(() => offer.innerText(), () => '')
  await a.page.getByRole('button', { name: 'Reconectar', exact: true }).click({ force: true }).catch(() => {})
  // Entrar na call leva um instante (microfone, conexão): espera o "Sair da call" ficar ativo.
  const rejoined = await a.page
    .waitForFunction(() => {
      const leave = document.querySelector('button[aria-label="Sair da call"]')
      return !!leave && !leave.disabled && !!document.querySelector('button[aria-label="Desmutar"]')
    }, null, { timeout: 20_000 })
    .then(() => true, () => false)
  const callName = await a.page.locator('.dock').innerText().catch(() => '')
  if (!rejoined) console.log('   tela de A depois de reabrir:', (await a.page.locator('body').innerText()).replace(/\n+/g, ' | ').slice(0, 400))
  check(
    !!savedCall && /Geral/.test(offerText) && /Turma/.test(offerText) && rejoined && callName.includes('Geral') && (await offer.count()) === 0,
    'reiniciar pra atualizar no meio da call: ao abrir, a pílula oferece voltar e "Reconectar" volta pra mesma sala, mutado',
    `${offerText.replace(/\n/g, ' ')} · ${savedCall ?? 'nada gravado'}`,
  )
  await a.page.getByRole('button', { name: 'Desmutar', exact: true }).click({ force: true })

  // Fechar o app sai da call na hora (não fica "esperando voltar" como numa queda de rede).
  closedA = true
  await a.app.close()
  await b.page
    .waitForFunction(() => document.querySelectorAll('nav .members .member').length === 1, null, { timeout: 8000 })
    .then(() => check(true, 'fechar o app tira da call na hora'))
    .catch(() => check(false, 'fechar o app tira da call na hora', 'continuou na call'))
} catch (err) {
  failures++
  console.error('✘ falhou:', err)
  for (const [name, side] of [['A', a], ['B', b]]) {
    console.error(`   tela de ${name}:`, (await side.page.locator('body').innerText().catch(() => '')).replace(/\n+/g, ' | ').slice(0, 600))
  }
} finally {
  if (!closedA) await a.app.close()
  await b.app.close()
  server.stop()
  spotify.close()
}

console.log(failures ? `\n${failures} falha(s)` : '\nTudo certo.')
process.exit(failures ? 1 : 0)
