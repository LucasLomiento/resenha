import type { NvConfig, NvControl, NvFrame } from '../../preload/api'
import type { VideoSendOptions } from './peer'
import { videoRate } from './encoder'
import { FORMATS, packetBytes, type ScreenChannel } from './screen-channel'
import { VideoLoad } from './video-load'

declare const MediaStreamTrackGenerator: new (init: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> }

const sources = new WeakMap<MediaStreamTrack, NativeCapture>()
export function nativeCapture(track: MediaStreamTrack) {
  return sources.get(track)
}

export function nvConfig(options: VideoSendOptions): NvConfig | null {
  const codec = options.automatic ? 'H264' : options.codec
  if (codec !== 'AV1' && codec !== 'H264') return null
  const { width, height, fps, bitrate } = options
  return { codec, width, height, fps, bitrate: videoRate(codec, height, bitrate) }
}

export async function openNative(options: VideoSendOptions) {
  const api = window.resenha.nvenc
  const config = nvConfig(options)
  if (!api || !config || typeof MediaStreamTrackGenerator !== 'function' || typeof VideoDecoder !== 'function') return null
  const result = await api.open(config)
  if (result === 'cancelled') throw new DOMException('Cancelado', 'NotAllowedError')
  if (!result) return null
  try {
    const source = new NativeCapture(result.id, result.monitor, config)
    sources.set(source.track, source)
    return new MediaStream([source.track])
  } catch (error) {
    api.stop(result.id)
    throw error
  }
}

/**
 * A captura segue pelo PipeWire até o NVENC. Só decodifica no transmissor
 * quando a prévia, a identificação do monitor ou uma saída RTP precisam da imagem.
 */
class NativeCapture {
  readonly track = new MediaStreamTrackGenerator({ kind: 'video' })
  private writer = this.track.writable.getWriter()
  private decoder?: VideoDecoder
  private channels = new Set<ScreenChannel>()
  private unsubscribe: () => void
  private id: number
  readonly monitor: boolean
  private playing = false
  private closed = false
  private consumers = new Set<string>()
  private config: NvConfig
  private target: NvConfig
  private output = ''
  private input = ''
  private load = new VideoLoad()
  private timer?: ReturnType<typeof setTimeout>
  private blockedAt = 0
  private blockedMs = 0
  private lastRateCheck = 0
  private detail = false

  constructor(id: number, monitor: boolean, config: NvConfig) {
    this.id = id
    this.monitor = monitor
    this.config = this.target = config
    this.unsubscribe = window.resenha.nvenc!.subscribe(id, (frame) => {
      if (this.closed) return
      if (frame) this.receive(frame)
      else {
        this.close()
        this.track.dispatchEvent(new Event('ended'))
      }
    })
  }

  private control(msg: NvControl) {
    if (!this.closed) window.resenha.nvenc!.control(this.id, msg)
  }

  need(reason: 'preview' | 'ink' | 'rtp', enabled: boolean) {
    if (this.closed) return
    const before = this.consumers.size > 0
    if (enabled) this.consumers.add(reason)
    else this.consumers.delete(reason)
    if (!this.consumers.size) this.stopDecoder()
    const play = !!(this.consumers.size || this.channels.size)
    if (this.playing !== play) {
      this.playing = play
      this.control(play ? 'play' : 'pause')
    } else if (!before && enabled) this.control('key')
  }

  set(channels: ScreenChannel[], options: VideoSendOptions, legacy: boolean) {
    if (this.closed) return
    const target = nvConfig(options) ?? nvConfig({ ...options, codec: 'H264' })!
    const next = new Set(channels)
    const joined = channels.some((ch) => !this.channels.has(ch))
    for (const old of this.channels) if (!next.has(old)) old.end()
    this.channels = next
    this.detail = options.mode === 'detail'
    if (!channels.length || JSON.stringify(target) !== JSON.stringify(this.target)) {
      this.target = target
      this.blockedMs = 0
      this.load = new VideoLoad()
      this.apply()
    }
    if (!channels.length) this.unblock()
    if (joined && this.playing) this.control('key')
    this.need('rtp', legacy)
  }

  private apply() {
    const { codec, width, height, fps, bitrate } = this.target
    const limits = this.load.limits(fps, bitrate, this.detail)
    const scaled = (n: number) => Math.floor(n / limits.scale / 2) * 2
    const next = { codec, width: scaled(width), height: scaled(height), fps: limits.fps, bitrate: limits.bitrate }
    if (JSON.stringify(next) === JSON.stringify(this.config)) return
    this.config = next
    this.control(next)
  }

  private receive(frame: NvFrame) {
    if (frame.codec !== this.config.codec) return
    if (this.consumers.size) this.decode(frame)
    if (!this.channels.size) return
    const { width, height, bytes, codec, key } = frame
    const format = [codec, width, height].join('/')
    if (format !== this.output) {
      if (!key) return
      for (const channel of this.channels) channel.end()
      this.output = format
    }
    const parts = packetBytes(bytes, key)
    for (const channel of this.channels) {
      if (!channel.active) {
        if (!key) continue
        channel.begin(codec, 'nvenc')
      }
      channel.send(parts, width, height, bytes.length, this.config.bitrate)
    }
    const now = performance.now()
    if (now - this.lastRateCheck > 1000) {
      this.lastRateCheck = now
      // Conta também várias pausas curtas na mesma janela, entre confirmações.
      if (this.load.check(now, this.blockedMs >= 120 || !!this.blockedAt)) this.apply()
      this.blockedMs = 0
    }
    if (!this.blockedAt) this.checkQueue()
  }

  // O bloqueio fica antes do encoder. Um delta perdido depois de comprimir invalidaria
  // os quadros seguintes de todos os espectadores até o próximo quadro-chave.
  private checkQueue() {
    const { fps, bitrate } = this.config
    if (![...this.channels].some((ch) => ch.blocked(fps, bitrate))) return this.unblock()
    const now = performance.now()
    if (!this.blockedAt) {
      this.control('block')
      this.blockedAt = now
    } else if (now - this.blockedAt >= 180 && this.load.congested()) {
      this.apply()
      this.blockedAt = now
    }
    this.timer = setTimeout(() => this.checkQueue(), 20)
  }

  private unblock() {
    clearTimeout(this.timer)
    if (this.blockedAt) {
      this.blockedMs += performance.now() - this.blockedAt
      this.control('resume')
    }
    this.blockedAt = 0
  }

  private stopDecoder() {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close()
    this.decoder = undefined
    this.input = ''
  }

  private decode({ codec, bytes, key, width, height }: NvFrame) {
    const format = [codec, width, height].join('/')
    try {
      if (this.input !== format || !this.decoder) {
        if (!key) return
        this.stopDecoder()
        this.input = format
        const decoder: VideoDecoder = new VideoDecoder({
          output: (frame) => {
            if (this.closed || this.decoder !== decoder || (this.writer.desiredSize ?? 0) < 0) return frame.close()
            void this.writer
              .write(frame)
              .catch(() => {})
              .finally(() => frame.close())
          },
          error: () => {
            if (decoder === this.decoder) this.stopDecoder()
          },
        })
        this.decoder = decoder
        decoder.configure({ codec: FORMATS[codec], optimizeForLatency: true })
      }
      if (this.decoder.decodeQueueSize > 4) {
        this.stopDecoder()
        this.control('key')
        return
      }
      this.decoder.decode(
        new EncodedVideoChunk({
          data: bytes,
          type: key ? 'key' : 'delta',
          timestamp: Math.round(performance.now() * 1000),
        }),
      )
    } catch {
      this.stopDecoder()
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.unsubscribe()
    this.unblock()
    for (const ch of this.channels) ch.end()
    this.channels.clear()
    this.stopDecoder()
    this.track.stop()
    void this.writer.abort().catch(() => {})
    sources.delete(this.track)
    window.resenha.nvenc!.stop(this.id)
  }
}
