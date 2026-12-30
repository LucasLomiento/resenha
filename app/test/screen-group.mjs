// Três janelas reais, dois espectadores. Conta chamadas ao encoder, não só o que o player mostra.
export async function screenGroup({ profile, launch, login, fakeMic, fakeScreen, watchFor, check, shot }) {
  const apps = []
  const wait = (page, fn) => page.waitForFunction(fn, null, { timeout: 15_000 })
  try {
    for (const username of ['lucas', 'duarte', 'bia']) {
      const side = await launch(`${profile}-grupo-${username}`)
      apps.push(side)
      const { page } = side
      await login(side, username)
      await fakeMic(page)
      await page.getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
      await page.getByRole('button', { name: 'Geral: entrar na call', exact: true }).click({ force: true })
      await page.locator('.dock .status', { hasText: 'Na call' }).waitFor()
    }
    const [sender, b, c] = apps
    const { page } = sender
    await wait(page, () => window.__call.peerList.length === 2 && window.__call.peerList.every((p) => p.screenChannel.capable))
    await fakeScreen(sender, true)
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
    await modal.getByRole('radio', { name: /720p/ }).click({ force: true })
    await modal.getByRole('radio', { name: /30 fps/ }).click({ force: true })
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
