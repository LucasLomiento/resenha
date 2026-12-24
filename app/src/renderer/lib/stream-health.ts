// Saúde da tela que eu assisto. Depois de um engasgo da internet, o som (ou a imagem) pode ficar
// guardado com quase 1 s de atraso, e o WebRTC leva de 15 a 30 s pra devolver esse tempo; sair da
// transmissão e entrar de novo zerava na hora. Aqui o app percebe isso e faz a mesma coisa sozinho.

export interface StreamSample {
  /** Quando foi medido (ms). */
  at: number
  /** Ping da conexão agora (ms). */
  rtt: number | null
  /** Quanto o som e a imagem esperaram guardados antes de tocar, na média desde a leitura anterior (ms). */
  audioDelay: number | null
  videoDelay: number | null
  /** Quadros mostrados e bytes de vídeo que chegaram desde a leitura anterior. */
  frames: number
  bytes: number
}

/** Guardado além disso já se percebe (o normal fica entre 5 e 110 ms). */
const LATE = 250
/** Ping até isso acima do melhor: a internet já se acalmou. Antes disso, pedir de novo não adianta. */
const CALM = 40
/** Vídeo chegando (bytes por segundo) sem nenhum quadro novo: travou. */
const STALLED_BYTES = 10_000
/** Quantas leituras ruins seguidas (uma a cada 2 s) até pedir a tela de novo. */
const STRIKES = 2
/** Espera entre um pedido e outro: dobra enquanto não resolve, pra não ficar piscando nem gastar pedido. */
const WAIT = 15_000
const MAX_WAIT = 5 * 60_000
/** Esse tempo sem problema, a espera volta pro começo. */
const HEALTHY = 2 * 60_000

export class StreamHealth {
  private best = Infinity
  private late = 0
  private stalled = 0
  private last = 0
  private wait = WAIT
  private refreshedAt = -Infinity
  private troubleAt = -Infinity

  /** Confere uma leitura. `true`: a tela ficou presa no atraso (ou travou) e vale pedir de novo. */
  check(sample: StreamSample): boolean {
    const seconds = this.last ? (sample.at - this.last) / 1000 : 0
    this.last = sample.at
    if (sample.rtt !== null) this.best = Math.min(this.best, sample.rtt)

    const calm = sample.rtt !== null && sample.rtt <= this.best + CALM
    const late = Math.max(sample.audioDelay ?? 0, sample.videoDelay ?? 0) > LATE
    this.late = late && calm ? this.late + 1 : 0
    const stalled = seconds > 0 && sample.frames === 0 && sample.bytes / seconds > STALLED_BYTES
    this.stalled = stalled ? this.stalled + 1 : 0

    if (late || stalled) this.troubleAt = sample.at
    else if (sample.at - Math.max(this.troubleAt, this.refreshedAt) > HEALTHY) {
      this.wait = WAIT
      this.refreshedAt = -Infinity
    }

    if (this.late < STRIKES && this.stalled < STRIKES) return false
    if (sample.at - this.refreshedAt < this.wait) return false
    if (this.refreshedAt > -Infinity) this.wait = Math.min(MAX_WAIT, this.wait * 2)
    this.refreshedAt = sample.at
    this.late = 0
    this.stalled = 0
    return true
  }
}

type Mark = { frames: number; bytes: number; video: [delay: number, count: number]; audio: [delay: number, count: number] }

/** Lê as estatísticas do que chega e passa pro `StreamHealth`. Um por transmissão assistida. */
export class ScreenMonitor {
  private health = new StreamHealth()
  private mark: Mark | null = null

  /** Confere agora (a cada ~2 s). `true`: vale pedir a tela de novo. */
  async stuck(receivers: { video?: RTCRtpReceiver; audio?: RTCRtpReceiver }): Promise<boolean> {
    const next: Mark = { frames: 0, bytes: 0, video: [0, 0], audio: [0, 0] }
    let rtt: number | null = null
    for (const kind of ['video', 'audio'] as const) {
      const report = await receivers[kind]?.getStats()
      report?.forEach((s) => {
        if (s.type === 'transport') rtt = (report.get(s.selectedCandidatePairId)?.currentRoundTripTime ?? NaN) * 1000 || null
        if (s.type !== 'inbound-rtp') return
        next[kind] = [s.jitterBufferDelay ?? 0, s.jitterBufferEmittedCount ?? 0]
        if (kind === 'video') Object.assign(next, { frames: s.framesDecoded ?? 0, bytes: s.bytesReceived ?? 0 })
      })
    }
    const mark = this.mark
    this.mark = next
    // Primeira leitura, ou a contagem recomeçou (a tela foi pedida de novo): ainda não dá pra comparar.
    if (!mark || next.bytes < mark.bytes || next.video[1] < mark.video[1]) return false
    const delay = (kind: 'video' | 'audio') => {
      const count = next[kind][1] - mark[kind][1]
      return count > 0 ? ((next[kind][0] - mark[kind][0]) / count) * 1000 : null
    }
    return this.health.check({
      at: Date.now(),
      rtt,
      audioDelay: delay('audio'),
      videoDelay: delay('video'),
      frames: next.frames - mark.frames,
      bytes: next.bytes - mark.bytes,
    })
  }
}
