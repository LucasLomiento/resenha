// Nitidez da tela que eu transmito com prioridade na fluidez. Nesse modo o WebRTC encolhe a imagem
// quando acha que a internet não dá conta, e demora muito pra devolver: na abertura (a conexão só
// levou voz até ali) e depois de uma queda, ficava em 960x540 por uns 20 s com internet de sobra.
// Trocar por um instante pra "segura a resolução" faz ele voltar pro tamanho cheio na hora. E quando a
// internet despenca, ele também demora pra encolher, e a imagem trava. Aqui se decide quando fazer
// cada coisa, pela conexão medida.

import type { ScreenMode } from './settings.svelte'

export interface SendSample {
  at: number
  /** Quanto a conexão aguenta, pela medição do WebRTC (bits/s). */
  available: number | null
  /** A imagem está saindo no tamanho cheio? (null: ainda não saiu quadro nenhum) */
  full: boolean | null
  /** Quem está limitando é o processador: segurar a resolução só pioraria. */
  cpu: boolean
}

/** Ao abrir, espera a medição da conexão sair (costuma levar uns 0,3 s), no máximo isso (ms). */
const OPENING = 1_500
/** Medindo pelo menos essa parte do que a qualidade pede, vale abrir (e segurar) no tamanho cheio. */
const TRY = 0.5
/** Pra tirar a imagem do tamanho menor em que ela ficou, só com mais folga: perto do limite ela encolheria de novo. */
const ENOUGH = 0.75
/**
 * Estava boa e caiu abaixo disso: metade do tamanho na hora, senão saem 2 ou 3 quadros enormes por
 * segundo. Internet fraca desde o começo fica com o WebRTC, que aí acerta o tamanho sozinho.
 */
const LOW = 0.3
/** Tempo encolhida com internet de sobra até forçar a volta. */
const STUCK = 2_000
/** Quanto segura a resolução pra ela voltar. */
const HOLD = 1_500
/** Se encolher de novo, espera mais antes da próxima (dobra até o máximo), pra imagem não ficar pulando. */
const WAIT = 5_000
const MAX_WAIT = 60_000
/** Esse tempo no tamanho cheio, a espera volta pro começo. */
const SETTLED = 15_000

export class Sharpness {
  /** Segurando a resolução até quando (0: não está). */
  private until = 0
  private opening = true
  private smallSince = 0
  private fullSince = 0
  private wait = WAIT
  private next = 0
  private okSince = 0
  private good = false
  private started: number
  /** O que a qualidade escolhida pede (bits/s). */
  wanted: number
  /** Por quanto dividir a largura e a altura antes de mandar. */
  scale: 1 | 2 = 1

  constructor(started: number, wanted: number) {
    this.started = started
    this.wanted = wanted
  }

  /** Acabou de abrir: vale conferir mais vezes. */
  get busy(): boolean {
    return this.opening
  }

  check(sample: SendSample): ScreenMode {
    const { at } = sample
    const part = (sample.available ?? 0) / this.wanted
    if (this.opening) {
      if (part >= TRY) this.hold(at)
      else if (at - this.started < OPENING) return 'motion'
      this.opening = false
    }
    if (part >= TRY) this.good = true
    else if (this.good && part > 0 && part < LOW) {
      this.good = false
      this.scale = 2
    }
    if (this.scale === 2) {
      this.until = 0
      if (part < TRY) this.okSince = 0
      else this.okSince ||= at
      if (!this.okSince || at - this.okSince < STUCK) return 'motion'
      this.okSince = 0
      this.scale = 1
      this.hold(at)
    }
    if (at < this.until && part >= TRY && !sample.cpu) return 'detail'
    this.until = 0

    if (sample.full) {
      this.smallSince = 0
      this.fullSince ||= at
      if (at - this.fullSince >= SETTLED) this.wait = WAIT
      return 'motion'
    }
    this.fullSince = 0
    if (sample.full === null || sample.cpu || part < ENOUGH) {
      this.smallSince = 0
      return 'motion'
    }
    this.smallSince ||= at
    if (at - this.smallSince < STUCK || at < this.next) return 'motion'
    this.smallSince = 0
    this.hold(at)
    this.next = this.until + this.wait
    this.wait = Math.min(MAX_WAIT, this.wait * 2)
    return 'detail'
  }

  private hold(at: number) {
    this.until = at + HOLD
  }
}

/** Lê as estatísticas do envio e avisa quando o modo tem que mudar. Um por tela sendo enviada. */
export class SharpKeeper {
  mode: ScreenMode = 'motion'
  scale = 1
  private logic: Sharpness
  private timer: ReturnType<typeof setTimeout> | undefined
  private stopped = false
  private sender: () => RTCRtpSender | undefined
  private changed: () => void

  constructor(sender: () => RTCRtpSender | undefined, wanted: number, changed: () => void) {
    this.sender = sender
    this.changed = changed
    this.logic = new Sharpness(Date.now(), wanted)
    this.again()
  }

  set wanted(bitrate: number) {
    this.logic.wanted = bitrate
  }

  stop() {
    this.stopped = true
    clearTimeout(this.timer)
  }

  private again() {
    if (!this.stopped) this.timer = setTimeout(() => void this.look().finally(() => this.again()), this.logic.busy ? 100 : 500)
  }

  private async look() {
    const report = await this.sender()?.getStats().catch(() => null)
    if (!report || this.stopped) return
    const sample: SendSample = { at: Date.now(), available: null, full: null, cpu: false }
    let width = 0
    let source = 0
    report.forEach((s) => {
      if (s.type === 'transport') sample.available = report.get(s.selectedCandidatePairId)?.availableOutgoingBitrate ?? null
      if (s.type === 'media-source') source = s.width ?? 0
      if (s.type !== 'outbound-rtp') return
      width = s.frameWidth ?? 0
      sample.cpu = s.qualityLimitationReason === 'cpu'
    })
    // Alguns codecs arredondam o tamanho em poucos pixels.
    if (width && source) sample.full = width >= (source / this.scale) * 0.95
    const mode = this.logic.check(sample)
    if (mode === this.mode && this.logic.scale === this.scale) return
    this.mode = mode
    this.scale = this.logic.scale
    this.changed()
  }
}
