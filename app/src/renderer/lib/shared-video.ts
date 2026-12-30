import type { Peer, VideoSendOptions } from './peer'
import { FORMATS, packets, type ScreenChannel } from './screen-channel'
import { nativeCapture, nvConfig } from './nvenc'
import { videoRate } from './encoder'
import { VideoLoad } from './video-load'

declare const MediaStreamTrackProcessor: new (options: { track: MediaStreamTrack; maxBufferSize: number }) => {
  readable: ReadableStream<VideoFrame>
}

const even = (n: number) => Math.max(2, 2 * Math.floor(n / 2))

/** Um leitor, um VideoEncoder e um único conjunto de bytes por quadro da tela. */
export class SharedVideo {
  static supported() {
    return typeof MediaStreamTrackProcessor === 'function' && typeof VideoEncoder === 'function'
  }

  private reader: ReadableStreamDefaultReader<VideoFrame>
  private encoder?: VideoEncoder
  private options: VideoSendOptions
  private channels = new Set<ScreenChannel>()
  private fail: () => void
  private last?: VideoFrame
  private running = true
  private hardware = true
  private key = true
  private lastKey = -Infinity
  private lastSent = -Infinity
  private config = ''
  private pending: number[] = []
  private skipped = 0
  private blocked = 0
  private submitted = 0
  private load = new VideoLoad()
  private timer: ReturnType<typeof setInterval>
  private lastOutput = performance.now()
  private copies = 1

  constructor(track: MediaStreamTrack, options: VideoSendOptions, fail: () => void) {
    this.options = options
    this.fail = fail
    this.reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 1 }).readable.getReader()
    this.timer = setInterval(() => this.check(), 1000)
    void this.read().catch(() => this.abort())
  }

  set(channels: ScreenChannel[], options: VideoSendOptions, copies: number) {
    const next = new Set(channels)
    for (const old of this.channels) if (!next.has(old)) old.end()
    const changed =
      this.options.codec !== options.codec ||
      this.options.fps !== options.fps ||
      this.options.bitrate !== options.bitrate ||
      this.options.mode !== options.mode
    const joined = channels.some((ch) => !this.channels.has(ch))
    this.channels = next
    this.options = options
    this.copies = copies
    if (changed) {
      this.hardware = true
      this.load = new VideoLoad()
      this.config = ''
    }
    if (changed || joined) {
      this.key = true
      // Tela parada pode ficar sem quadros novos. Quem chegou precisa de uma imagem completa.
      if (this.last && performance.now() - this.lastSent > 100) this.encode(this.last)
    }
  }

  private async read() {
    while (this.running) {
      const { value, done } = await this.reader.read()
      if (done) return this.abort()
      if (!this.running) return value.close()
      this.last?.close()
      this.last = value
      this.encode(value)
    }
  }

  private check() {
    const now = performance.now()
    if (this.pending.length && now - this.lastOutput > 3500) return this.retry()
    if (this.submitted + this.skipped > 5) {
      const busy = this.skipped > this.submitted * 0.12
      if (this.load.check(now, busy, this.copies)) this.config = ''
    }
    this.submitted = this.skipped = this.blocked = 0
    if (this.key && this.last && now - this.lastSent > 100) this.encode(this.last)
  }

  private encode(frame: VideoFrame) {
    if (!this.running) return
    const now = performance.now()
    const { codec, mode } = this.options
    const { fps, bitrate, scale } = this.load.limits(this.options.fps, this.options.bitrate, mode === 'detail')
    // Evita dividir os 60 fps ao meio por causa do arredondamento de um temporizador de 16 ms.
    if (!this.key && now - this.lastSent < 850 / fps) return
    // Com a transmissão atrasada, pula a captura antes de comprimir. Descartar um
    // quadro já codificado quebraria a cadeia de referências de quem está assistindo.
    for (const channel of this.channels) {
      if (channel.blocked(fps, bitrate)) {
        this.blocked++
        if (this.blocked >= Math.ceil(fps / 5) && this.load.congested()) {
          this.config = ''
          this.blocked = 0
        }
        return
      }
    }
    if (this.pending.length >= 3 || (this.encoder?.encodeQueueSize ?? 0) >= 2) {
      this.skipped++
      return
    }
    // Alguns capturadores ignoram as restrições da faixa. Respeita o preset também no encoder.
    const down = Math.max(1, frame.displayWidth / this.options.width, frame.displayHeight / this.options.height) * scale
    const width = even(frame.displayWidth / down)
    const height = even(frame.displayHeight / down)
    const id = [width, height, codec, bitrate, fps, this.hardware].join('/')
    try {
      if (this.config !== id) {
        this.config = id
        this.pending = []
        this.key = true
        if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
        const encoder: VideoEncoder = new VideoEncoder({
          output: (chunk) => {
            if (this.encoder !== encoder || !this.running) return
            // Em tempo real o encoder pode descartar quadros. Uma saída mais recente
            // libera também todos os anteriores, inclusive os que ele pulou.
            this.pending = this.pending.filter((timestamp) => timestamp > chunk.timestamp)
            this.lastOutput = performance.now()
            try {
              const parts = packets(chunk)
              for (const channel of this.channels) {
                if (!channel.active) {
                  if (chunk.type !== 'key') continue
                  channel.begin(codec, this.hardware ? 'unknown' : 'cpu')
                }
                channel.send(parts, width, height, chunk.byteLength, bitrate)
              }
            } catch {
              this.abort()
            }
          },
          error: () => {
            if (this.running && this.encoder === encoder) this.retry()
          },
        })
        this.encoder = encoder
        for (const channel of this.channels) channel.end()
        this.lastOutput = now
        encoder.configure({
          codec: FORMATS[codec],
          width,
          height,
          bitrate,
          bitrateMode: 'constant',
          framerate: fps,
          latencyMode: 'realtime',
          hardwareAcceleration: this.hardware ? 'prefer-hardware' : 'prefer-software',
          ...(codec === 'H264' ? { avc: { format: 'annexb' as const } } : {}),
        })
      }
      const keyFrame = this.key || now - this.lastKey > 3000
      this.encoder!.encode(frame, { keyFrame })
      if (!this.pending.length) this.lastOutput = now
      this.pending.push(frame.timestamp)
      this.submitted++
      this.key = false
      if (keyFrame) this.lastKey = now
      this.lastSent = now
    } catch {
      this.retry()
    }
  }

  private retry() {
    if (!this.hardware) return this.abort()
    this.hardware = false
    this.key = true
    this.pending = []
    this.config = ''
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
    this.encoder = undefined
    if (this.last) this.encode(this.last)
  }

  private abort() {
    if (!this.running) return
    this.close()
    this.fail()
  }

  close() {
    if (!this.running) return
    this.running = false
    clearInterval(this.timer)
    this.last?.close()
    this.last = undefined
    void this.reader.cancel().catch(() => {})
    if (this.encoder && this.encoder.state !== 'closed') this.encoder.close()
    for (const channel of this.channels) channel.end()
    this.channels.clear()
  }
}

/** Distribuição da sala direta. Uma conexão lenta ou antiga pode usar RTP sem tirar as outras do canal. */
export class DirectScreen {
  private shared: SharedVideo | null = null
  private participants = new Set<Peer>()
  private disabled = false
  private retry: () => void
  copies = 0

  constructor(retry: () => void) {
    this.retry = retry
  }

  sync(stream: MediaStream, options: VideoSendOptions, peers: Peer[], arriving?: Peer) {
    const groupOptions: VideoSendOptions = options.automatic
      ? { ...options, codec: 'H264', bitrate: videoRate('H264', options.height, options.bitrate) }
      : options
    const source = nativeCapture(stream.getVideoTracks()[0])
    const native = !!source && !!nvConfig(groupOptions)
    const capable = peers.filter((p) => p.screenChannel.capable)
    // Sem NVENC, começa no RTP e só abre WebCodecs a partir do segundo espectador.
    // Uma vez aberto, mantém o encoder compartilhado mesmo se sobrar apenas uma pessoa.
    if (native || !capable.length) {
      this.shared?.close()
      this.shared = null
    } else if (!this.shared && !this.disabled && capable.length >= 2 && SharedVideo.supported()) {
      try {
        this.shared = new SharedVideo(stream.getVideoTracks()[0], groupOptions, () => {
          this.disabled = true
          this.shared = null
          queueMicrotask(this.retry)
        })
      } catch {
        this.disabled = true
      }
    }
    // O NVENC já entrega os bytes prontos, inclusive com apenas um espectador.
    const next = new Set(native || this.shared ? capable : [])
    this.copies = peers.length - next.size + (next.size ? 1 : 0)
    source?.set(native ? capable.map((p) => p.screenChannel) : [], options, peers.length > 0 && (!native || peers.length > next.size))
    for (const peer of peers) {
      if (peer === arriving || next.has(peer) !== this.participants.has(peer)) {
        // Com o encoder único, mantém a faixa de áudio e retira a faixa de vídeo do RTP.
        void peer.sendScreen(stream, next.has(peer) ? null : options)
      }
    }
    this.participants = next
    this.shared?.set(
      capable.map((p) => p.screenChannel),
      groupOptions,
      this.copies,
    )
  }

  has(peer: Peer) {
    return this.participants.has(peer)
  }

  close() {
    this.shared?.close()
    this.shared = null
    this.participants.clear()
    this.disabled = false
    this.copies = 0
  }
}
