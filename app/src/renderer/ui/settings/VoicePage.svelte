<script lang="ts">
  import { onDestroy, onMount } from 'svelte'
  import { m } from '../../lib/i18n.svelte'
  import { getCameraStream, getMicTrack } from '../../lib/media'
  import { MicPipeline } from '../../lib/mic'
  import { settings, type VideoCodec } from '../../lib/settings.svelte'
  import { client } from '../../lib/client.svelte'
  import { isMissing, listDevices, namedDevices, setSink } from '../../lib/devices'
  import { ui } from '../../lib/ui.svelte'
  import { Button, Icon, Meter, PageHeader, Row, Section, Segmented, Select, Switch } from '../kit'
  import VideoTile from '../VideoTile.svelte'

  const call = client.call
  const t = $derived(m.settings.voice)

  let inputs = $state<MediaDeviceInfo[]>([])
  let outputs = $state<MediaDeviceInfo[]>([])
  let cameras = $state<MediaDeviceInfo[]>([])
  let loaded = $state(false)

  function options(list: MediaDeviceInfo[], fallback: string, chosen: string) {
    return [
      { value: 'default', label: t.systemDefault },
      ...namedDevices(list).map((d) => ({ value: d.deviceId, label: d.label || fallback })),
      // Continua escolhido (volta a valer quando ligar de novo), e o campo diz por que não está em uso.
      ...(loaded && isMissing(list, chosen) ? [{ value: chosen, label: t.unplugged }] : []),
    ]
  }

  async function loadDevices() {
    const found = await listDevices()
    inputs = found.inputs
    outputs = found.outputs
    cameras = found.cameras
    loaded = true
  }

  onMount(() => {
    loadDevices()
    navigator.mediaDevices.addEventListener('devicechange', loadDevices)
    return () => navigator.mediaDevices.removeEventListener('devicechange', loadDevices)
  })

  // --- teste do microfone: medidor + sua voz de volta no fone ---
  let testing = $state(false)
  let levelDb = $state(-100)
  let passing = $state(false)
  let testMic: MicPipeline | null = null
  let testAudio: HTMLAudioElement | null = null

  // Medidor ao vivo: do teste, ou da call se você estiver numa.
  const METER_MIN = -80
  const toMeter = (db: number) => Math.min(1, Math.max(0, (db - METER_MIN) / -METER_MIN))
  const fromMeter = (value: number) => Math.round(METER_MIN + value * -METER_MIN)
  const hasMic = $derived(testing || !!call.mic)
  const manualGate = $derived(settings.gate.enabled && !settings.gate.auto)

  onMount(() => {
    const timer = setInterval(() => {
      const mic = testMic ?? call.mic
      levelDb = mic ? mic.currentDb : -100
      passing = mic ? (settings.gate.enabled ? mic.open : mic.speaking) : false
    }, 50)
    return () => clearInterval(timer)
  })

  /**
   * Muda a cada começar e parar o teste (e ao fechar a página): o microfone que termina de abrir
   * depois disso fecha na hora, em vez de ficar tocando a sua voz no fone sem botão pra parar.
   */
  let testRun = 0

  async function startTest() {
    stopTest()
    const run = testRun
    let mic: MicPipeline | null = null
    let audio: HTMLAudioElement | null = null
    try {
      // O teste passa pelo mesmo processamento da call: você ouve o filtro e o limiar funcionando.
      mic = await MicPipeline.create(await getMicTrack())
      if (run !== testRun) return mic.close()
      audio = new Audio()
      audio.srcObject = new MediaStream([mic.track])
      await setSink(audio, settings.outputDevice)
      if (run !== testRun) throw new Error('cancelado')
      await audio.play()
      if (run !== testRun) throw new Error('cancelado')
      testMic = mic
      testAudio = audio
      testing = true
      loadDevices()
    } catch (err) {
      audio?.pause()
      if (audio) audio.srcObject = null
      mic?.close()
      if (run === testRun) {
        stopTest()
        client.toast(t.noMic((err as Error).message))
      }
    }
  }

  function stopTest() {
    testRun++
    testAudio?.pause()
    if (testAudio) testAudio.srcObject = null
    testAudio = null
    testMic?.close()
    testMic = null
    testing = false
  }

  onDestroy(stopTest)

  // --- prévia da câmera ---
  let preview = $state.raw<MediaStream | null>(null)
  /** Igual ao do teste: a câmera que termina de abrir depois de parar (ou de fechar a página) não fica acesa. */
  let previewRun = 0

  async function togglePreview() {
    if (preview) return stopPreview()
    const run = ++previewRun
    try {
      const stream = await getCameraStream()
      if (run !== previewRun) return stream.getTracks().forEach((track) => track.stop())
      preview = stream
      loadDevices()
    } catch (err) {
      if (run === previewRun) client.toast(t.noCamera((err as Error).message))
    }
  }

  function stopPreview() {
    previewRun++
    for (const track of preview?.getTracks() ?? []) track.stop()
    preview = null
  }

  onDestroy(stopPreview)

  function cameraChanged() {
    call.reloadCamera()
    if (preview) {
      stopPreview()
      togglePreview()
    }
  }

  function micChanged() {
    call.reloadMic()
    if (testing) startTest()
  }

  /** Limiar mudou: vale na hora, no teste e na call. */
  function processingChanged() {
    call.updateMicProcessing()
    testMic?.update()
  }

  function setNoise(mode: typeof settings.noiseReduction) {
    settings.noiseReduction = mode
    // Trocar pro filtro do Chromium (ou sair dele) precisa reabrir o microfone.
    micChanged()
  }

  let advanced = $state(false)
  // A busca (ou o Ctrl+K) achou uma opção que fica no "Avançado": abre ele.
  const ADVANCED = ['voice.codec', 'voice.stats']
  $effect(() => {
    if (ui.settingsTarget && ADVANCED.includes(ui.settingsTarget)) advanced = true
  })
</script>

<PageHeader title={m.settings.pages.voice} />

<Section title={t.audio.section}>
  <Row label={t.audio.input} setting="voice.input">
    <div class="select">
      <Select label={t.audio.input} options={options(inputs, t.audio.input, settings.inputDevice)} bind:value={settings.inputDevice} onchange={micChanged} />
    </div>
  </Row>
  <!-- Celular: o som sai pelo que o Android escolher (alto-falante ou fone). -->
  {#if client.desktop}
    <Row label={t.audio.output} setting="voice.output">
      <div class="select">
        <Select label={t.audio.outputLabel} options={options(outputs, t.audio.speaker, settings.outputDevice)} bind:value={settings.outputDevice} onchange={() => call.applyOutput()} />
      </div>
    </Row>
  {/if}
  <Row stack setting="voice.test" description={testing ? t.audio.testing : undefined}>
    <div class="test">
      <Button icon={testing ? 'x' : 'mic'} onclick={() => (testing ? stopTest() : startTest())}>
        {testing ? t.audio.stopTest : t.audio.test}
      </Button>
      <Meter
        level={toMeter(levelDb)}
        {passing}
        idle={!hasMic}
        threshold={manualGate ? toMeter(settings.gate.thresholdDb) : null}
        onthreshold={(value) => {
          settings.gate.thresholdDb = fromMeter(value)
          processingChanged()
        }}
      />
    </div>
  </Row>
</Section>

<Section title={t.processing.section}>
  <Row label={t.audio.noise} setting="voice.noise" description={t.audio.noiseDescription}>
    <Segmented
      label={t.audio.noise}
      options={[
        { value: 'rnnoise', label: t.audio.noiseStrong },
        { value: 'browser', label: t.audio.noiseLight },
        { value: 'off', label: t.audio.noiseOff },
      ]}
      value={settings.noiseReduction}
      onchange={setNoise}
    />
  </Row>
  <Row label={t.audio.gate} setting="voice.gate" for="voice-gate" description={t.audio.gateDescription}>
    <Switch id="voice-gate" bind:checked={settings.gate.enabled} onchange={processingChanged} />
  </Row>
  {#if settings.gate.enabled}
    <Row label={t.audio.detection} indent description={settings.gate.auto ? t.audio.detectionAuto : t.audio.detectionManual}>
      <Segmented
        label={t.audio.detection}
        options={[
          { value: 'auto', label: t.audio.auto },
          { value: 'manual', label: t.audio.manual },
        ]}
        value={settings.gate.auto ? 'auto' : 'manual'}
        onchange={(value) => {
          settings.gate.auto = value === 'auto'
          processingChanged()
        }}
      />
    </Row>
  {/if}
  <Row label={t.advanced.echo} setting="voice.echo" for="voice-echo" description={t.advanced.echoDescription}>
    <Switch id="voice-echo" bind:checked={settings.echoCancellation} onchange={micChanged} />
  </Row>
  <Row label={t.advanced.agc} setting="voice.agc" for="voice-agc" description={t.advanced.agcDescription}>
    <Switch id="voice-agc" bind:checked={settings.autoGainControl} onchange={micChanged} />
  </Row>
</Section>

<Section title={t.camera.section}>
  <!-- Celular: a câmera da frente ou a de trás, pelo botão na call. -->
  {#if client.desktop}
    <Row label={t.camera.device} setting="voice.camera">
      <div class="select">
        <Select label={t.camera.label} options={options(cameras, t.camera.label, settings.cameraDevice)} bind:value={settings.cameraDevice} onchange={cameraChanged} />
      </div>
    </Row>
  {/if}
  <Row label={t.camera.preview} setting="voice.preview">
    <Button icon={preview ? 'camera-off' : 'camera'} onclick={togglePreview}>{preview ? t.camera.close : t.camera.open}</Button>
  </Row>
  {#if preview}
    <div class="preview"><VideoTile stream={preview} mirror /></div>
  {/if}
</Section>

<Section title={t.call.section}>
  <Row label={t.call.smartRoute} for="voice-smart-route" setting="voice.smartRoute" description={t.call.smartRouteDescription}>
    <Switch id="voice-smart-route" bind:checked={settings.smartRoute} />
  </Row>
</Section>

<!-- Rabiscar e o codec são de quem compartilha a tela: o celular não compartilha. -->
{#if client.desktop}
  <Section title={t.stream.section}>
    <Row label={t.stream.ink} for="voice-ink" setting="voice.ink" description={t.stream.inkDescription}>
      <Switch id="voice-ink" checked={settings.inkAllowed} onchange={(e) => call.ink.setEnabled(e.currentTarget.checked)} />
    </Row>
  </Section>
{/if}

<section class="advanced">
  <button class="advanced-toggle" aria-expanded={advanced} onclick={() => (advanced = !advanced)}>
    <Icon name="chevron-right" size={16} />
    {t.advanced.section}
  </button>
  {#if advanced}
    <Section>
      {#if client.desktop}
        {#if client.platform?.nvenc}
          <Row label={t.advanced.nvenc} for="voice-nvenc" description={t.advanced.nvencDescription}>
            <Switch id="voice-nvenc" bind:checked={settings.nvenc} />
          </Row>
        {/if}
        <Row label={t.advanced.codec} setting="voice.codec" description={t.advanced.codecDescription}>
          <Segmented
            label={t.advanced.codec}
            options={[
              { value: 'auto', label: t.advanced.autoCodec },
              ...(['VP9', 'VP8', 'H264', 'AV1'] as VideoCodec[]).map((codec) => ({ value: codec, label: codec })),
            ]}
            bind:value={settings.codec}
            onchange={() => call.updateShare()}
          />
        </Row>
      {/if}
      <Row label={t.advanced.stats} setting="voice.stats" for="voice-stats" description={t.advanced.statsDescription}>
        <Switch id="voice-stats" bind:checked={settings.showStats} />
      </Row>
    </Section>
  {/if}
</section>

<style>
  .select {
    width: 260px;
  }

  .test {
    display: flex;
    align-items: center;
    gap: 16px;
    width: 100%;
  }

  /* Largura mínima: o botão não pula entre "testar" e "parar", e cabe o texto mais longo (espanhol). */
  .test :global(.btn) {
    flex: none;
    min-width: 156px;
  }

  .test :global(.meter) {
    flex: 1;
  }

  .preview {
    width: 320px;
    aspect-ratio: 16 / 9;
    margin: 0 16px 16px;
    border-radius: var(--r-lg);
    overflow: hidden;
    box-shadow: 0 0 0 1px var(--line);
  }

  .advanced {
    margin-top: var(--s-8);
  }

  .advanced-toggle {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    margin-bottom: 10px;
    padding: 4px 8px 4px 2px;
    border-radius: var(--r-md);
    color: var(--fg-2);
    font-weight: 600;
    transition: color var(--t-fast) var(--ease);
  }

  .advanced-toggle:hover {
    color: var(--fg);
  }

  .advanced-toggle :global(svg) {
    transition: transform var(--t) var(--ease);
  }

  .advanced-toggle[aria-expanded='true'] :global(svg) {
    transform: rotate(90deg);
  }
</style>
