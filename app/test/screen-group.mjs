// Três janelas reais, dois espectadores. Conta chamadas ao encoder, não só o que o player mostra.
export async function screenGroup({ profile, launch, login, fakeMic, fakeScreen, watchFor, check, shot }) {
  const apps = []
  const native = process.env.RESENHA_NVENC_TEST === '1'
  const codec = process.env.TEST_CODEC === 'AV1' ? 'AV1' : 'H264'
  const wait = (page, fn) => page.waitForFunction(fn, null, { timeout: 15_000 })
  try {
    for (const username of ['lucas', 'duarte', 'bia']) {
      const side = await launch(`${profile}-grupo-${username}`)
      apps.push(side)
      const { page } = side
      if (native && username === 'lucas') {
        await page.evaluate((codec) => {
          const key = 'resenha.settings'
          localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), codec, inkAllowed: true }))
        }, codec)
        await page.reload()
        side.app.process().stderr.on('data', (chunk) => {
          if (String(chunk).includes('[nvenc]')) console.log(String(chunk).slice(0, 500))
        })
      }
      await login(side, username)
      await fakeMic(page)
      await page.getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
      await page.getByRole('button', { name: 'Geral: entrar na call', exact: true }).click({ force: true })
      await page.locator('.dock .status', { hasText: 'Na call' }).waitFor()
    }
    const [sender, b, c] = apps
    const { page } = sender
    await wait(page, () => window.__call.peerList.length === 2 && window.__call.peerList.every((p) => p.screenChannel.capable))
    if (!native) await fakeScreen(sender, true)
    else
      await page.evaluate(() => {
        navigator.mediaDevices.getDisplayMedia = async () => {
          throw new Error('NVENC indisponível no teste')
        }
      })
    await page.evaluate(() => {
      const encode = VideoEncoder.prototype.encode
      window.encodes = 0
      VideoEncoder.prototype.encode = function (...args) {
        window.encodes++
        return encode.apply(this, args)
      }
    })
    await page.getByRole('button', { name: 'Compartilhar tela', exact: true }).click({ force: true })
    const modal = page.locator('.modal')
    await modal.getByRole('radio', { name: native ? /1440p/ : /720p/ }).click({ force: true })
    await modal.getByRole('radio', { name: native ? /60 fps/ : /30 fps/ }).click({ force: true })
    const players = modal.locator('#share-players')
    if (!(await players.isChecked())) await players.click({ force: true })
    const audio = modal.locator('#share-audio')
    if (await audio.isChecked()) await audio.click({ force: true })
    await modal.getByRole('button', { name: 'Compartilhar', exact: true }).evaluate((el) => {
      if (el.disabled) throw new Error('seletor sem fonte para compartilhar')
    })
    await shot(sender, 'grupo-compartilhar')
    await modal.getByRole('button', { name: 'Compartilhar', exact: true }).click({ force: true })
    await wait(page, () => window.__call.sharing)
    const watch = async ({ page }) => {
      await page.locator('button.live').first().click({ force: true })
      await wait(page, () => document.querySelector('.stream video')?.videoWidth > 0)
    }
    await watch(b)
    const rtp = () =>
      page.evaluate(() => window.__call.peerList.flatMap((p) => p.pc.getSenders()).filter((s) => s.track?.kind === 'video').length)
    if (native) {
      const status = () =>
        page.evaluate(async () =>
          (await window.__call.videoStats()).outbound.map(({ stats }) => [
            stats.codec,
            stats.implementation,
            stats.width,
            stats.height,
            stats.fps,
          ]),
        )
      const first = await status()
      check(
        (await rtp()) === 0 && first.length === 1 && first[0][1] === 'NVIDIA NVENC' && first[0][0] === codec,
        'NVENC desde o primeiro espectador',
        JSON.stringify(first),
      )
      await watch(c)
      await page.waitForTimeout(1500)
      const group = await status()
      const received = await Promise.all([b, c].map((x) => watchFor(x.page, 1800)))
      check(
        (await rtp()) === 0 &&
          group.length === 2 &&
          group.every((s) => s[1] === 'NVIDIA NVENC' && s[2] === 2560) &&
          received.every((r) => r.frames > 25) &&
          (await page.evaluate(() => window.encodes)) === 0,
        'NVENC em 1440p nos dois destinos sem nova codificação no Electron',
        JSON.stringify({ group, received }),
      )
      await viewerInk(sender, b, c, wait, check)
      await preview(sender, b, wait, watchFor, check)
      await page.getByRole('button', { name: 'Ao vivo: opções da transmissão', exact: true }).click({ force: true })
      await page
        .locator('.share-panel')
        .getByText(/NVIDIA NVENC/)
        .first()
        .waitFor()
      await page.locator('.share-panel').getByRole('radio', { name: '1080p' }).click({ force: true })
      await page.keyboard.press('Escape')
      await Promise.all([b, c].map((x) => wait(x.page, () => document.querySelector('.stream video')?.videoWidth === 1920)))
      check((await rtp()) === 0, 'troca ao vivo mantém NVENC')
      await b.page.evaluate(() => window.__call.peers.get(window.__call.watching).screenChannel.reject())
      await wait(b.page, () => {
        const peer = window.__call.peers.get(window.__call.watching)
        return (
          !peer.screenChannel.video && !peer.screenRx.video?.receiver.track.muted && document.querySelector('.stream video')?.videoWidth > 0
        )
      })
      const fallback = await watchFor(b.page, 1200)
      check(
        (await rtp()) === 1 && fallback.frames > 0,
        'RTP continua disponível para quem não decodifica o canal',
        JSON.stringify(fallback),
      )
      await page.evaluate(() => window.__call.stopShare())
      await wait(page, () => !window.__call.sharing && window.__call.peerList.every((p) => !p.screenChannel.active))
      return
    }
    check((await rtp()) === 1, 'um espectador usa o vídeo RTP')
    await watch(c)
    const shared = () =>
      Promise.all(
        [b, c].map(({ page }) =>
          wait(page, () => {
            const video = document.querySelector('.stream video')
            const peer = window.__call.peers.get(window.__call.watching)
            return (
              video?.videoWidth > 0 &&
              peer?.screenChannel.video &&
              video.srcObject.getVideoTracks()[0] === peer.screenChannel.video &&
              video.srcObject.getAudioTracks().length === 1
            )
          }),
        ),
      )
    await shared()
    const start = await page.evaluate(() => window.encodes)
    const received = await Promise.all([b, c].map((x) => watchFor(x.page, 1800)))
    const count = (await page.evaluate(() => window.encodes)) - start
    check(
      (await rtp()) === 0 && count >= 15 && count < 68 && received.every((r) => r.frames >= count * 0.6),
      'uma codificação a 30 fps alimenta os dois vídeos com áudio, sem cópia RTP de vídeo',
      JSON.stringify({ count, received }),
    )
    const openPanel = () => page.getByRole('button', { name: 'Ao vivo: opções da transmissão', exact: true }).click({ force: true })
    await openPanel()
    await shot(sender, 'grupo-opcoes')
    await page.locator('.share-panel').getByRole('radio', { name: '60 fps' }).click({ force: true })
    await page.keyboard.press('Escape')
    await shared()
    await wait(page, () => window.__call.direct.shared?.options.fps === 60)
    await page.waitForTimeout(1000)
    const start60 = await page.evaluate(() => window.encodes)
    const received60 = await Promise.all([b, c].map((x) => watchFor(x.page, 1600)))
    const count60 = (await page.evaluate(() => window.encodes)) - start60
    check(
      count60 > 55 && received60.every((r) => r.frames >= 35) && (await rtp()) === 0,
      'troca ao vivo para 60 fps mantém os dois players',
      JSON.stringify({ count60, received60 }),
    )

    await openPanel()
    await page.locator('.share-panel').getByRole('radio', { name: '1080p' }).click({ force: true })
    await page.keyboard.press('Escape')
    await Promise.all([b, c].map((x) => wait(x.page, () => document.querySelector('.stream video')?.videoWidth === 1920)))
    check((await rtp()) === 0, 'os dois recebem a mudança de resolução pelo canal compartilhado')

    await viewerInk(sender, b, c, wait, check)
    await preview(sender, b, wait, watchFor, check)

    // Quem já estava assistindo pode sair e voltar sem criar outro encoder.
    const senderId = await b.page.evaluate(() => window.__call.watching)
    await b.page.evaluate(() => window.__call.unwatch())
    await wait(page, () => window.__call.viewerCount === 1)
    await b.page.evaluate((id) => window.__call.watch(id), senderId)
    await shared()
    check((await rtp()) === 0, 'quem volta a assistir recebe um quadro-chave no mesmo canal')

    // Simula um decodificador que falhou em uma única máquina.
    await b.page.evaluate(() => window.__call.peers.get(window.__call.watching).screenChannel.reject())
    await wait(page, () => window.__call.peerList.filter((p) => p.screenChannel.active).length === 1)
    await wait(b.page, () => {
      const video = document.querySelector('.stream video')
      const peer = window.__call.peers.get(window.__call.watching)
      const track = video?.srcObject?.getVideoTracks()[0]
      return track && track === peer.screenRx.video?.receiver.track && !track.muted && video.videoWidth > 16 && !video.paused
    })
    const after = await Promise.all([b, c].map((x) => watchFor(x.page, 1600)))
    check(
      (await rtp()) === 1 && after.every((r) => r.frames > 0),
      'só o espectador que recusou o canal volta ao RTP',
      JSON.stringify(after),
    )
    await Promise.all([b, c].map((x) => x.page.evaluate(() => window.__call.unwatch())))
    await wait(page, () => !window.__call.viewerCount && !window.__call.direct.shared)
    await page.waitForTimeout(500)
    const finish = await page.evaluate(() => window.encodes)
    await page.waitForTimeout(600)
    check(finish === (await page.evaluate(() => window.encodes)) && (await rtp()) === 0, 'ninguém assistindo encerra todos os encoders')
    await page.evaluate(() => window.__call.stopShare())
  } catch (error) {
    for (const side of apps) {
      console.error(
        await side.page
          .evaluate(() =>
            window.__call.peerList.map((p) => ({
              state: p.pc.connectionState,
              signaling: p.pc.signalingState,
              channel: p.screenChannel.channel.readyState,
              supports: p.screenChannel.capable,
              sending: p.screenChannel.active,
              receiving: !!p.screenChannel.video,
              width: document.querySelector('.stream video')?.videoWidth,
            })),
          )
          .catch(() => []),
      )
    }
    throw error
  } finally {
    for (const side of apps) await side.app.close().catch(() => {})
  }
}

async function preview({ page }, viewer, wait, watchFor, check) {
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    window.__call.watch(window.__call.connId())
  })
  await wait(page, () => document.querySelector('.stream video')?.videoWidth > 0)
  const focused = await watchFor(page, 1000)
  await page.evaluate(() => window.dispatchEvent(new Event('blur')))
  await wait(page, () => document.querySelector('.stream video')?.srcObject === null)
  const paused = await watchFor(page, 1000)
  const remote = await watchFor(viewer.page, 1000)
  check(
    focused.frames > 0 && !paused.frames && remote.frames > 0,
    'perder foco pausa só a prévia',
    JSON.stringify({ focused, paused, remote }),
  )
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await wait(page, () => document.querySelector('.stream video')?.videoWidth > 0)
  await page.evaluate(() => window.__call.unwatch())
}

async function viewerInk(sender, b, c, wait, check) {
  for (const side of [b, c]) {
    await wait(side.page, () => window.__call.inkPolicy[window.__call.watching]?.viewersOnly)
  }
  const hasInk = () => {
    const canvas = document.querySelector('.ink-layer')
    if (!canvas) return false
    return canvas
      .getContext('2d')
      .getImageData(canvas.width / 2 - 6, canvas.height / 2 - 6, 12, 12)
      .data.some((v) => v > 0)
  }
  await b.page.evaluate(() => {
    window.__call.sendInk(window.__call.watching, { t: 'ink.stroke', tool: 'pen', id: 'a', points: [0.3, 0.5, 0.7, 0.5], end: true })
  })
  await wait(c.page, hasInk)
  const layer = await sender.app.evaluate(() => globalThis.__resenhaInk)
  check(
    !layer.started && !layer.events.length && !(await b.page.evaluate(hasInk)),
    'rabisco do primeiro player chega ao segundo, sem abrir a camada no jogo e sem eco para o autor',
  )
  await sender.page.evaluate(() => window.__call.ink.clear())
  await c.page.waitForTimeout(250)
  check(!(await c.page.evaluate(hasInk)), 'quem transmite limpa os rabiscos dos players')
  await sender.page.evaluate(() => window.__call.ink.setEnabled(false))
  await wait(b.page, () => !window.__call.inkPolicy[window.__call.watching]?.allowed)
  await b.page.evaluate(() =>
    window.__call.sendInk(window.__call.watching, { t: 'ink.stroke', id: 'x', tool: 'pen', points: [0.3, 0.5, 0.7, 0.5] }),
  )
  await c.page.waitForTimeout(200)
  check(!(await c.page.evaluate(hasInk)), 'desativar os rabiscos impede o repasse')
}
