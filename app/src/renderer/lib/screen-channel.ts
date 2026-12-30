// Vídeo já comprimido, em um canal ordenado da própria conexão P2P. O áudio continua em Opus/RTP.
// Os controles e as partes de cada quadro chegam em ordem. App antigo não anuncia suporte.
import type { EncoderKind } from './encoder'
import type { VideoStats } from './peer'
import type { VideoCodec } from './settings.svelte'

export const FORMATS: Record<VideoCodec, string> = {
  VP9: 'vp09.00.51.08',
  VP8: 'vp8',
  H264: 'avc1.42E033',
  AV1: 'av01.0.13M.08',
}

const MAX_FRAME = 2 * 1024 * 1024
const PART = 16 * 1024 - 1
const KEY = 1
const LAST = 2

/** Uma única cópia do quadro em partes pequenas, reaproveitada em todos os envios. */
export function packets(chunk: EncodedVideoChunk): Uint8Array<ArrayBuffer>[] {
  if (!chunk.byteLength || chunk.byteLength > MAX_FRAME) throw new Error('tamanho do quadro')
  const bytes = new Uint8Array(chunk.byteLength)
  chunk.copyTo(bytes)
  return packetBytes(bytes, chunk.type === 'key')
}

export function packetBytes(bytes: Uint8Array, key: boolean): Uint8Array<ArrayBuffer>[] {
  if (!bytes.length || bytes.length > MAX_FRAME) throw new Error('tamanho do quadro')
  const parts = []
  for (let i = 0; i < bytes.length; i += PART) {
    const end = Math.min(i + PART, bytes.length)
    const packet = new Uint8Array(end - i + 1)
    packet[0] = (key ? KEY : 0) | (end === bytes.length ? LAST : 0)
    packet.set(bytes.subarray(i, end), 1)
    parts.push(packet)
  }
  return parts
}

class Meter {
  private at = performance.now()
  private frames = 0
  private bytes = 0
  width = 0
  height = 0
  codec = ''
  implementation = 'WebCodecs P2P'
  encoder: EncoderKind = 'unknown'
  frame(width: number, height: number, bytes: number) {
    this.frames++
    this.bytes += bytes
    this.width = width
    this.height = height
  }
  read(): VideoStats {
    const now = performance.now()
    const seconds = Math.max((now - this.at) / 1000, 0.01)
    const fps = Math.round(this.frames / seconds)
    const bitrate = (this.bytes * 8) / seconds
    this.frames = this.bytes = 0
    this.at = now
    return {
      fps,
      bitrate,
      width: this.width,
      height: this.height,
      implementation: this.implementation,
      codec: this.codec,
      encoder: this.encoder,
    }
  }
}

// O Electron expõe a versão de MediaStreamTrackGenerator do Chromium.
declare const MediaStreamTrackGenerator: new (init: { kind: 'video' }) => MediaStreamTrack & { writable: WritableStream<VideoFrame> }

class ScreenDecoder {
  readonly track = new MediaStreamTrackGenerator({ kind: 'video' })
  private writer = this.track.writable.getWriter()
  private decoder: VideoDecoder
  private parts: Uint8Array[] = []
  private length = 0
  private closed = false
  private first = true
  private received = 0
  private ack = -Infinity
  private delayedAck?: ReturnType<typeof setTimeout>
  readonly meter = new Meter()

  constructor(codec: VideoCodec, ready: (first: boolean, count: number) => void, fail: () => void) {
    this.meter.codec = codec
    this.decoder = new VideoDecoder({
      output: (frame) => {
        if (this.closed) return frame.close()
        if (frame.displayWidth > 2560 || frame.displayHeight > 1440 || (this.writer.desiredSize ?? 0) < -3) {
          frame.close()
          return fail()
        }
        this.meter.width = frame.displayWidth
        this.meter.height = frame.displayHeight
        void this.writer
          .write(frame)
          .then(() => {
            if (this.closed || this.delayedAck) return
            // Confirma inclusive o último quadro de uma tela que ficou parada.
            const confirm = () => {
              this.delayedAck = undefined
              this.ack = performance.now()
              ready(this.first, this.received)
              this.first = false
            }
            const wait = this.ack + 65 - performance.now()
            if (wait > 0) this.delayedAck = setTimeout(confirm, wait)
            else confirm()
          })
          .catch(() => {
            if (!this.closed) fail()
          })
          .finally(() => frame.close())
      },
      error: () => {
        if (!this.closed) fail()
      },
    })
    try {
      this.decoder.configure({ codec: FORMATS[codec], optimizeForLatency: true })
    } catch (err) {
      this.close()
      throw err
    }
  }

  receive(data: ArrayBuffer) {
    const flags = new Uint8Array(data)[0]
    if (
      data.byteLength < 2 ||
      data.byteLength > PART + 1 ||
      flags > 3 ||
      this.parts.length >= 129 ||
      this.length + data.byteLength - 1 > MAX_FRAME ||
      this.decoder.decodeQueueSize > 8
    )
      throw new Error('quadro inválido ou atrasado')
    this.parts.push(new Uint8Array(data, 1))
    this.length += data.byteLength - 1
    if (!(flags & LAST)) return
    const bytes = new Uint8Array(this.length)
    let offset = 0
    for (const part of this.parts) {
      bytes.set(part, offset)
      offset += part.length
    }
    this.parts = []
    this.length = 0
    this.received++
    this.meter.frame(this.meter.width, this.meter.height, bytes.length)
    this.decoder.decode(
      new EncodedVideoChunk({
        type: flags & KEY ? 'key' : 'delta',
        timestamp: Math.round(performance.now() * 1000),
        data: bytes,
      }),
    )
  }

  close() {
    this.closed = true
    clearTimeout(this.delayedAck)
    if (this.decoder.state !== 'closed') this.decoder.close()
    void this.writer.abort().catch(() => {})
    this.track.stop()
  }
}

export class ScreenChannel {
  private channel: RTCDataChannel
  private supported = false
  private decoder: ScreenDecoder | null = null
  private timeout?: ReturnType<typeof setInterval>
  private congestedAt = 0
  private lastAck = 0
  private sent = 0
  private confirmed = 0
  private waitingSince = 0
  private meter = new Meter()
  private sending = false
  private wanted = false
  private failed = false
  private changed: () => void
  private show: () => void
  private watchId = 0
  private sendingId = 0

  constructor(pc: RTCPeerConnection, changed: () => void, show: () => void) {
    this.changed = changed
    this.show = show
    const ch = pc.createDataChannel('screen-v1', { negotiated: true, id: 4, ordered: true })
    this.channel = ch
    ch.binaryType = 'arraybuffer'
    ch.onopen = () => {
      if (typeof VideoDecoder === 'function' && typeof MediaStreamTrackGenerator === 'function') this.control('hello')
    }
    ch.onmessage = ({ data }) => this.receive(data)
    ch.onclose = () => {
      this.stopDecoder()
      this.fail()
    }
  }

  get capable() {
    return this.supported && !this.failed && this.channel.readyState === 'open'
  }
  get video() {
    return this.decoder?.track
  }
  get active() {
    return this.sending
  }
  // O SCTP pode ter retirado os bytes da fila do navegador enquanto ainda estão em trânsito.
  // Limita também o número de quadros enviados sem confirmação do receptor.
  blocked(fps: number, bitrate: number) {
    if (!this.sending) return false
    return this.sent - this.confirmed >= Math.ceil(fps * 0.24) || this.channel.bufferedAmount > Math.max(96_000, (bitrate / 8) * 0.18)
  }

  stats(direction: 'inbound' | 'outbound') {
    if (direction === 'outbound') return this.sending ? this.meter.read() : null
    return this.decoder?.meter.read() ?? null
  }

  watch(on: boolean) {
    this.wanted = on
    if (!on) this.stopDecoder()
  }

  private control(value: string) {
    if (this.channel.readyState !== 'open') return
    try {
      this.channel.send(value)
    } catch {
      /* o outro lado volta a RTP se não houver confirmação */
    }
  }

  private receive(data: unknown) {
    if (data === 'hello' && !this.supported) {
      this.supported = true
      this.changed()
      return
    }
    if (this.sending && typeof data === 'string' && data.length < 48 && data.startsWith('ok:' + this.sendingId + ':')) {
      const count = Number(data.split(':')[2])
      if (Number.isSafeInteger(count) && count > this.confirmed && count <= this.sent) {
        this.confirmed = count
        this.lastAck = performance.now()
        this.waitingSince = count === this.sent ? 0 : this.lastAck
      }
      return
    }
    if (data === 'fail:' + this.sendingId && this.sending) return this.fail()
    if (data === 'stop') return this.stopDecoder()
    if (!this.wanted) return
    try {
      if (data instanceof ArrayBuffer) return this.decoder?.receive(data)
      if (typeof data !== 'string' || data.length > 48) return
      const match = /^start:(\d{1,10}):(H264|VP9|VP8|AV1)$/.exec(data)
      if (!match) return
      this.stopDecoder()
      this.watchId = Number(match[1])
      this.decoder = new ScreenDecoder(
        match[2] as VideoCodec,
        (first, count) => {
          if (first) this.show()
          this.control('ok:' + this.watchId + ':' + count)
        },
        () => this.reject(),
      )
    } catch {
      this.reject()
    }
  }

  private reject() {
    this.stopDecoder()
    this.control('fail:' + this.watchId)
  }

  private stopDecoder() {
    if (!this.decoder) return
    this.decoder.close()
    this.decoder = null
    // A volta ao RTP pode chegar antes do "stop" pelo canal de dados.
    if (this.wanted) this.show()
  }

  get encoder() {
    return this.sending ? { kind: this.meter.encoder, codec: this.meter.codec } : null
  }

  begin(codec: VideoCodec, encoder: EncoderKind = 'unknown') {
    this.sending = true
    this.meter = new Meter()
    this.meter.codec = codec
    this.meter.encoder = encoder
    if (encoder === 'nvenc') this.meter.implementation = 'NVIDIA NVENC'
    if (encoder === 'cpu') this.meter.implementation = 'WebCodecs P2P · CPU'
    this.control('start:' + ++this.sendingId + ':' + codec)
    this.sent = this.confirmed = 0
    this.lastAck = this.waitingSince = 0
    this.congestedAt = 0
    clearInterval(this.timeout)
    this.timeout = setInterval(() => {
      if (this.waitingSince && performance.now() - this.waitingSince > (this.lastAck ? 1500 : 3500)) this.fail()
    }, 500)
  }

  send(parts: Uint8Array<ArrayBuffer>[], width: number, height: number, size: number, bitrate: number) {
    if (!this.sending) return
    // Uma conexão lenta volta sozinha ao RTP, sem atrasar o restante da sala.
    // Um quadro-chave sozinho pode passar do limite por alguns milissegundos, mesmo na LAN.
    const queued = this.channel.bufferedAmount
    if (queued > Math.max(128_000, (bitrate / 8) * 0.3)) this.congestedAt ||= performance.now()
    else this.congestedAt = 0
    if (!this.capable || queued > MAX_FRAME || (this.congestedAt && performance.now() - this.congestedAt > 800)) return this.fail()
    try {
      for (const part of parts) this.channel.send(part)
      this.sent++
      this.meter.frame(width, height, size)
      this.waitingSince ||= performance.now()
    } catch {
      this.fail()
    }
  }

  private fail() {
    if (this.failed) return
    this.failed = true
    this.end()
    this.changed()
  }

  end() {
    if (this.sending) this.control('stop')
    this.sending = false
    clearInterval(this.timeout)
  }

  reset() {
    this.end()
    this.failed = false
  }

  close() {
    this.wanted = false
    this.channel.onclose = this.channel.onmessage = this.channel.onopen = null
    this.end()
    this.stopDecoder()
    this.channel.close()
  }
}
