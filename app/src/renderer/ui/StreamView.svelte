<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { setSink } from '../lib/devices'
  import { formatBitrate, userColor } from '../lib/format'
  import { m } from '../lib/i18n.svelte'
  import type { VideoStats } from '../lib/peer'
  import { nativeCapture } from '../lib/nvenc'
  import { settings } from '../lib/settings.svelte'
  import { client } from '../lib/client.svelte'
  import { activity, ui } from '../lib/ui.svelte'
  import BackButton from './BackButton.svelte'
  import { Avatar, Badge, Icon, IconButton, Slider, Spinner } from './kit'
  import InkLayer from './InkLayer.svelte'

  let { full }: { full: boolean } = $props()

  const call = client.call
  const stream = $derived(call.watchedStream)
  const self = $derived(call.watching === client.callConnId)
  const sharer = $derived(client.callMembers.find((m) => m.connId === call.watching))
  const user = $derived(sharer ? client.user(sharer.userId, call.guildId) : null)
  const link = $derived(call.watching ? call.links[call.watching] : undefined)
  const t = $derived(m.app.stream)
  /** Celular: sem janelinha flutuante do sistema nem tela cheia (a transmissão já ocupa a tela). */
  const mobile = $derived(!!client.platform?.mobile)

  let video = $state<HTMLVideoElement>()
  let container = $state<HTMLDivElement>()
  let fullscreen = $state(false)
  let nativePip = $state(false)
  let stats = $state<{ inbound: VideoStats | null; outbound: { userId: string; label?: string; stats: VideoStats }[] } | null>(null)

  /** Quem compartilha deixa rabiscar (monitor inteiro e camada aberta lá do outro lado). */
  const inkPolicy = $derived(call.watching ? call.inkPolicy[call.watching] : undefined)
  const canInk = $derived(!self && !!inkPolicy?.allowed && !!stream)
  /** Lápis apagado, com o motivo: quem compartilha desligou, ou é janela em vez de monitor. */
  const inkBlocked = $derived.by(() => {
    if (self || !stream || !inkPolicy || inkPolicy.allowed) return null
    if (inkPolicy.reason === 'disabled') return t.inkDisabled(user?.name)
    if (inkPolicy.reason === 'window') return t.inkWindow(user?.name)
    return null
  })
  const myName = $derived(client.me ? (client.user(client.me.id, call.guildId)?.name ?? client.me.name) : '')
  let inking = $state(false)

  // ---------- Controles que somem sozinhos ----------
  // Aparecem quando o mouse entra (e quando a transmissão abre) e somem um tempo depois. Mexer o
  // mouse no meio da imagem não traz de volta: só levar o mouse pra faixa de baixo, onde eles
  // ficam, ou sair e entrar de novo. Com o mouse em cima deles, não somem.
  const HIDE_AFTER = 2500
  /** Altura da faixa de baixo que traz os controles de volta (no máximo um terço da transmissão). */
  const BOTTOM_ZONE = 120
  let shown = $state(true)
  let overControls = false
  let hideTimer: ReturnType<typeof setTimeout> | null = null

  function showControls() {
    shown = true
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (!overControls) shown = false
    }, HIDE_AFTER)
  }

  function hideControls() {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = null
    shown = false
  }

  function onPointerMove(event: PointerEvent) {
    if (!container || event.pointerType === 'touch') return
    const box = container.getBoundingClientRect()
    if (box.bottom - event.clientY <= Math.min(BOTTOM_ZONE, box.height / 3)) showControls()
  }

  onMount(showControls)
  onDestroy(() => hideTimer && clearTimeout(hideTimer))
  $effect(() => {
    if (!canInk) inking = false
  })

  // Desanexa só o player local. Parar ou desabilitar a faixa cortaria a tela dos espectadores.
  const previewPaused = $derived(self && !nativePip && (!activity.focused || !activity.visible))
  $effect(() => {
    if (!stream || !self || previewPaused) return
    const capture = nativeCapture(stream.getVideoTracks()[0])
    capture?.need('preview', true)
    return () => capture?.need('preview', false)
  })
  $effect(() => {
    if (!video) return
    const source = previewPaused ? null : stream
    if (video.srcObject === source) return
    video.srcObject = source
    if (source) video.play().catch(() => {})
    else video.pause()
  })

  $effect(() => {
    if (!video) return
    // A prévia da própria tela fica muda, senão o som volta pro alto-falante em dobro. Ensurdecido
    // (por mim ou pela moderação) não ouve a transmissão também.
    video.muted = self || call.deafened || call.serverDeafened || settings.streamMuted
    video.volume = settings.streamVolume
  })

  $effect(() => {
    void setSink(video, settings.outputDevice)
  })

  $effect(() => {
    if (!settings.showStats || !full) {
      stats = null
      return
    }
    // A leitura que termina depois de desligar não pode trazer de volta números parados.
    let cancelled = false
    const timer = setInterval(async () => {
      const next = await call.videoStats()
      if (!cancelled) stats = next
    }, 1000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  })

  // Os eventos da janela flutuante saem do próprio <video>.
  $effect(() => {
    if (!video) return
    const enter = () => (nativePip = true)
    const leave = () => (nativePip = false)
    video.addEventListener('enterpictureinpicture', enter)
    video.addEventListener('leavepictureinpicture', leave)
    return () => {
      video?.removeEventListener('enterpictureinpicture', enter)
      video?.removeEventListener('leavepictureinpicture', leave)
    }
  })

  /** Sem som: pelo botão ou com o volume em zero. */
  const silent = $derived(settings.streamMuted || settings.streamVolume === 0)

  /** O botão tira e devolve o som sem mexer no volume escolhido. */
  function toggleSound() {
    if (silent) {
      settings.streamMuted = false
      if (settings.streamVolume === 0) settings.streamVolume = 0.5
    } else settings.streamMuted = true
  }

  /** Mexer no volume já devolve o som. */
  function setVolume(value: number) {
    settings.streamVolume = value
    if (value > 0) settings.streamMuted = false
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen()
    else container?.requestFullscreen()
  }

  /** Janela flutuante do próprio sistema: fica por cima de tudo, dá pra mover e redimensionar. */
  async function togglePip() {
    if (!video) return
    if (document.pictureInPictureElement) await document.exitPictureInPicture()
    else await video.requestPictureInPicture().catch(() => client.toast(m.app.stream.pipFailed))
  }

  function describe(s: VideoStats) {
    return `${s.width}×${s.height} · ${s.fps} fps · ${formatBitrate(s.bitrate)} · ${s.codec}`
  }

  // ---------- Miniatura: arrastar e redimensionar ----------

  const MIN_WIDTH = 240
  let pip = $state(settings.pip ?? { x: -1, y: -1, width: 360 })

  /** Mantém a miniatura inteira dentro da janela (e no canto inferior direito na primeira vez). */
  function clamp(next: { x: number; y: number; width: number }) {
    const width = Math.min(Math.max(next.width, MIN_WIDTH), window.innerWidth - 24)
    const height = (width * 9) / 16
    const x = next.x < 0 ? window.innerWidth - width - 24 : Math.min(Math.max(next.x, 8), window.innerWidth - width - 8)
    const y = next.y < 0 ? window.innerHeight - height - 96 : Math.min(Math.max(next.y, 8), window.innerHeight - height - 8)
    return { x, y, width }
  }

  const placed = $derived(clamp(pip))

  function startDrag(event: PointerEvent, mode: 'move' | 'resize') {
    if (full || event.button !== 0) return
    if (mode === 'move' && (event.target as HTMLElement).closest('button:not(.drag-surface)')) return
    event.preventDefault()
    const start = { px: event.clientX, py: event.clientY, ...placed }
    let moved = false
    const target = event.currentTarget as HTMLElement
    target.setPointerCapture(event.pointerId)

    const move = (e: PointerEvent) => {
      const dx = e.clientX - start.px
      const dy = e.clientY - start.py
      if (Math.abs(dx) + Math.abs(dy) > 4) moved = true
      pip =
        mode === 'move'
          ? { x: start.x + dx, y: start.y + dy, width: start.width }
          : { x: start.x, y: start.y, width: start.width + dx }
    }
    const up = () => {
      target.removeEventListener('pointermove', move)
      target.removeEventListener('pointerup', up)
      pip = clamp(pip)
      settings.pip = { ...pip }
      // Clique sem arrastar na miniatura abre a transmissão grande.
      if (!moved && mode === 'move') client.view = 'stream'
    }
    target.addEventListener('pointermove', move)
    target.addEventListener('pointerup', up)
  }
</script>

<svelte:document onfullscreenchange={() => (fullscreen = !!document.fullscreenElement)} />
<svelte:window
  onresize={() => (pip = clamp(pip))}
  onkeydown={(e) => {
    if (inking && e.key === 'Escape') {
      e.preventDefault()
      inking = false
    }
  }}
/>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  class="stream"
  class:full
  class:mini={!full}
  class:shown
  bind:this={container}
  onpointerenter={(e) => e.pointerType !== 'touch' && showControls()}
  onpointerleave={(e) => e.pointerType !== 'touch' && hideControls()}
  onpointermove={onPointerMove}
  onpointerdown={(e) => e.pointerType === 'touch' && (shown ? hideControls() : showControls())}
  style:left={full ? null : `${placed.x}px`}
  style:top={full ? null : `${placed.y}px`}
  style:width={full ? null : `${placed.width}px`}
>
  <!-- svelte-ignore a11y_media_has_caption -->
  <video bind:this={video} autoplay playsinline ondblclick={toggleFullscreen}></video>

  {#if !stream}
    <div class="waiting"><Spinner size={18} /> {t.connecting}</div>
  {:else if previewPaused}
    <div class="waiting">{t.previewPaused}</div>
  {:else if nativePip}
    <div class="waiting"><Icon name="pip" size={18} /> {t.inPip}</div>
  {/if}

  {#if !self && video && call.watching}
    {@const target = call.watching}
    {#key target}
      <InkLayer
        {video}
        active={inking}
        tool={settings.inkTool}
        color={userColor(client.me?.id ?? '')}
        name={myName}
        screen={inkPolicy?.screen}
        viewersOnly={!!inkPolicy?.viewersOnly}
        subscribe={(show) => call.onPlayerInk(target, show)}
        cleared={call.inkCleared[target] ?? 0}
        onsend={(msg) => call.sendInk(target, msg)}
      />
    {/key}
  {/if}
  {#if inking}
    <div class="ink-bar">
      <span class="ink-title">{t.inking(user?.name)}</span>
      <div class="ink-tools" role="radiogroup" aria-label={t.tool}>
        <button role="radio" aria-checked={settings.inkTool === 'laser'} class:on={settings.inkTool === 'laser'} onclick={() => (settings.inkTool = 'laser')}>
          <Icon name="laser" size={14} /> {t.laser}
        </button>
        <button role="radio" aria-checked={settings.inkTool === 'pen'} class:on={settings.inkTool === 'pen'} onclick={() => (settings.inkTool = 'pen')}>
          <Icon name="pen" size={14} /> {t.pen}
        </button>
      </div>
      <IconButton variant="glass" size="sm" icon="x" label={t.stopInkEsc} onclick={() => (inking = false)} />
    </div>
  {/if}

  {#if !full}
    <button class="drag-surface" aria-label={t.open} onpointerdown={(e) => startDrag(e, 'move')}></button>
  {/if}

  {#if full && ui.compact}
    <div class="back"><BackButton variant="glass" /></div>
  {/if}

  {#if user && sharer}
    <div class="who" class:after-back={full && ui.compact}>
      <Avatar id={sharer.userId} name={user.name} size={20} src={client.avatarOf(sharer.userId, call.guildId)} />
      <span>{self ? t.yourScreen : user.name}</span>
      <Badge tone="live">{m.app.liveBadge}</Badge>
    </div>
  {/if}

  <!-- Controles sempre centralizados embaixo, na mesma ordem, em qualquer tamanho de tela. -->
  <div
    class="controls"
    role="toolbar"
    tabindex="-1"
    onpointerenter={() => (overControls = true)}
    onpointerleave={() => {
      overControls = false
      showControls()
    }}
  >
    {#if full}
      <div class="volume">
        <IconButton
          variant="glass"
          icon={self || silent ? 'volume-off' : 'volume'}
          label={self ? t.previewMuted : silent ? t.soundOn : t.soundOff}
          disabled={self}
          onclick={toggleSound}
        />
        <Slider
          label={t.volume}
          disabled={self}
          value={settings.streamMuted ? 0 : settings.streamVolume}
          oninput={(e) => setVolume(Number(e.currentTarget.value))}
        />
      </div>
      <span class="divider"></span>
      <IconButton
        variant="glass"
        icon="activity"
        label={t.stats}
        active={settings.showStats}
        onclick={() => (settings.showStats = !settings.showStats)}
      />
    {/if}
    {#if canInk}
      <IconButton variant="glass" icon="pen" label={inking ? t.stopInk : t.ink} active={inking} onclick={() => (inking = !inking)} />
    {:else if inkBlocked}
      <IconButton variant="glass" icon="pen" label={inkBlocked} class="ink-blocked" onclick={() => client.toast(inkBlocked, 'info')} />
    {/if}
    {#if !mobile}
      <IconButton variant="glass" icon="pip" label={t.pip} active={nativePip} onclick={togglePip} />
    {/if}
    {#if full}
      <IconButton variant="glass" icon="minimize" label={t.minimize} onclick={() => (client.view = 'chat')} />
      {#if !mobile}
        <IconButton variant="glass" icon="fullscreen" label={fullscreen ? t.exitFullscreen : t.fullscreen} onclick={toggleFullscreen} />
      {/if}
    {:else}
      <IconButton variant="glass" icon="maximize" label={t.expand} onclick={() => (client.view = 'stream')} />
    {/if}
    <span class="divider"></span>
    <IconButton variant="glass" icon="x" label={t.stopWatching} tone="danger" onclick={() => call.unwatch()} />
  </div>

  {#if !full}
    <button class="resize" aria-label={t.resize} onpointerdown={(e) => startDrag(e, 'resize')}></button>
  {/if}

  {#if stats}
    <div class="stats">
      {#if stats.inbound}
        <div>{describe(stats.inbound)}</div>
        <div>
          {#if stats.inbound.implementation !== '?'}{t.decoder(stats.inbound.implementation)}{/if}
          {#if stats.inbound.jitterBuffer != null}{t.buffer(stats.inbound.jitterBuffer)}{/if}
          {#if stats.inbound.dropped}{t.dropped(stats.inbound.dropped)}{/if}
        </div>
        {#if call.viaSfu}<div>{t.viaSfu}</div>{:else if link?.rtt != null}<div>{t.ping(link.rtt, link.route ? t.routes[link.route] : '')}</div>{/if}
      {/if}
      {#each stats.outbound as out}
        <div>
          → {out.label ?? client.displayName(out.userId, call.guildId)}: {describe(out.stats)}{out.stats.implementation !== '?' ? ` · ${out.stats.implementation}` : ''}
          {#if out.stats.limitation && out.stats.limitation !== 'none'}{t.limited(out.stats.limitation)}{/if}
        </div>
      {/each}
      {#if self && stats.outbound.length === 0}<div>{t.nobody}</div>{/if}
    </div>
  {/if}
</div>

<style>
  .stream {
    background: #000;
    overflow: hidden;
  }

  .full {
    position: absolute;
    inset: 0;
    z-index: 10;
  }

  .mini {
    position: fixed;
    z-index: var(--z-float);
    aspect-ratio: 16 / 9;
    border-radius: var(--r-xl);
    box-shadow:
      0 0 0 1px var(--line-strong),
      var(--shadow-lg);
    animation: rs-pop-in var(--t-slow) var(--ease);
  }

  video {
    display: block;
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  .waiting {
    position: absolute;
    inset: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 10px;
    color: var(--fg-2);
    font-size: var(--text-sm);
    pointer-events: none;
  }

  .drag-surface {
    position: absolute;
    inset: 0;
    cursor: grab;
  }

  .drag-surface:active {
    cursor: grabbing;
  }

  .back {
    position: absolute;
    top: 12px;
    left: 12px;
    z-index: 4;
  }

  .who {
    position: absolute;
    top: 12px;
    left: 12px;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 32px;
    padding: 0 6px 0 6px;
    border-radius: var(--r-full);
    background: var(--glass);
    backdrop-filter: blur(12px);
    box-shadow: 0 0 0 1px rgb(255 255 255 / 0.08);
    color: var(--glass-fg);
    font-size: var(--text-sm);
    font-weight: 600;
    pointer-events: none;
    opacity: 0;
    transition: opacity var(--t) var(--ease);
  }

  .who.after-back {
    left: 56px;
  }

  .mini .who {
    top: 8px;
    left: 8px;
    height: 28px;
  }

  .controls {
    position: absolute;
    z-index: 4;
    left: 50%;
    bottom: 16px;
    display: flex;
    align-items: center;
    gap: 2px;
    padding: 4px;
    border-radius: var(--r-xl);
    background: var(--glass);
    backdrop-filter: blur(16px);
    box-shadow:
      0 0 0 1px rgb(255 255 255 / 0.09),
      var(--shadow-md);
    white-space: nowrap;
    translate: -50% 0;
    opacity: 0;
    transition: opacity var(--t) var(--ease);
  }

  .mini .controls {
    bottom: 8px;
    padding: 2px;
    border-radius: 12px;
  }

  .stream.shown .controls,
  .stream.shown .who,
  .controls:has(:focus-visible) {
    opacity: 1;
  }


  .divider {
    width: 1px;
    height: 18px;
    margin: 0 4px;
    background: rgb(255 255 255 / 0.12);
  }

  .volume {
    display: flex;
    align-items: center;
    gap: 2px;
    padding-right: 8px;
  }

  .volume :global(.slider) {
    width: 96px;
  }

  .resize {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 20px;
    height: 20px;
    cursor: nwse-resize;
    background: linear-gradient(135deg, transparent 55%, rgb(255 255 255 / 0.4) 55%, rgb(255 255 255 / 0.4) 62%, transparent 62%, transparent 72%, rgb(255 255 255 / 0.4) 72%, rgb(255 255 255 / 0.4) 79%, transparent 79%);
    border-bottom-right-radius: var(--r-xl);
    opacity: 0;
    transition: opacity var(--t) var(--ease);
  }

  .mini:hover .resize {
    opacity: 1;
  }

  .controls :global(.ink-blocked) {
    opacity: 0.4;
  }

  .ink-bar {
    position: absolute;
    top: 12px;
    left: 50%;
    z-index: 4;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 4px 4px 4px 14px;
    border-radius: var(--r-full);
    background: var(--glass-strong);
    backdrop-filter: blur(16px);
    box-shadow:
      0 0 0 1px rgb(255 255 255 / 0.09),
      var(--shadow-md);
    color: var(--glass-fg);
    font-size: var(--text-sm);
    font-weight: 600;
    white-space: nowrap;
    translate: -50% 0;
    animation: rs-pop-in var(--t-slow) var(--ease);
  }

  .mini .ink-bar {
    top: 8px;
    padding-left: 4px;
  }

  .mini .ink-title {
    display: none;
  }

  .ink-tools {
    display: flex;
    gap: 2px;
    padding: 2px;
    border-radius: var(--r-full);
    background: rgb(255 255 255 / 0.06);
  }

  .ink-tools button {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 10px;
    border-radius: var(--r-full);
    color: #bdbdc6;
    font-size: var(--text-xs);
    font-weight: 600;
  }

  .ink-tools button:hover {
    color: var(--glass-fg);
  }

  .ink-tools button.on {
    background: rgb(255 255 255 / 0.14);
    color: #fff;
  }

  .stats {
    position: absolute;
    left: 12px;
    top: 56px;
    padding: 10px 12px;
    border-radius: var(--r-lg);
    background: var(--glass);
    backdrop-filter: blur(12px);
    box-shadow: 0 0 0 1px rgb(255 255 255 / 0.08);
    color: #c8dcff;
    font: 12px/1.65 var(--mono);
    pointer-events: none;
  }
</style>
