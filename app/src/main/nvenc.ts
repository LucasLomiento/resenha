import { app, type WebContents } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { NvConfig, NvControl, NvStart } from '../preload/api'

const testSource = !app.isPackaged && process.env.RESENHA_HIDDEN === '1' && process.env.RESENHA_NVENC_TEST === '1'
const python = '/usr/bin/python3'
const helper = app.isPackaged ? join(process.resourcesPath, 'nvenc.py') : join(__dirname, '../../resources/nvenc.py')
export const hasNvenc =
  process.platform === 'linux' &&
  existsSync(python) &&
  existsSync(helper) &&
  (testSource || (!!process.env.WAYLAND_DISPLAY && existsSync('/dev/nvidiactl')))

// O renderer não escolhe nomes de programas, argumentos do GStreamer nem fontes PipeWire.
export function config(value: NvConfig): NvConfig | null {
  if (!value || typeof value !== 'object') return null
  const { codec, width, height, bitrate, fps } = value
  if (codec !== 'AV1' && codec !== 'H264') return null
  if (![width, height, bitrate].every(Number.isSafeInteger) || (fps !== 30 && fps !== 60)) return null
  if (width < 192 || width > 2560 || height < 128 || height > 1440 || bitrate < 100_000 || bitrate > 24_000_000) return null
  return { codec, width, height, bitrate, fps }
}

let current: Session | undefined
let generation = 0
class Session {
  readonly id = ++generation
  private child: ChildProcessWithoutNullStreams
  private pending = 0
  private input: Buffer = Buffer.alloc(0)
  private ready = false
  private subscribed = false
  private resolve: (result: NvStart) => void
  private target: WebContents

  constructor(target: WebContents, options: NvConfig, resolve: (result: NvStart) => void) {
    this.target = target
    this.resolve = resolve
    const path = testSource ? join(__dirname, '../../test/nvenc-source.py') : helper
    const env = { ...process.env }
    // O Python e os plugins do sistema usam as bibliotecas da distribuição.
    if (env.APPIMAGE) delete env.LD_LIBRARY_PATH
    const child = (this.child = spawn(python, ['-IB', path, JSON.stringify(options)], { env, stdio: 'pipe' }))
    child.once('error', () => this.finish(false))
    child.once('close', (code) => this.finish(code === 2))
    child.stdin.on('error', () => this.finish(false))
    child.stderr.on('data', (data) => console.warn('[nvenc]', String(data).trim().slice(0, 600)))
    child.stdout.on('data', (data: Buffer) => {
      this.input = this.input.length ? Buffer.concat([this.input, data]) : data
      this.drain()
    })
  }

  private drain() {
    // O stdout é um fluxo, e um quadro pode atravessar várias leituras.
    while (this === current && this.input.length >= 9 && this.pending < 3) {
      const data = this.input
      const size = data.readUInt32BE(0)
      const flags = data[4]
      const width = data.readUInt16BE(5)
      const height = data.readUInt16BE(7)
      if (!size || size > 2 * 1024 * 1024 || flags > 7 || !width || width > 2560 || !height || height > 1440) return this.finish(false)
      if (data.length < size + 9) break
      this.input = data.subarray(size + 9)
      if (!this.ready) {
        // Só oferece NVENC quando a placa já entregou o primeiro quadro.
        this.ready = true
        this.resolve({ id: this.id, monitor: !!(flags & 4) })
        continue
      }
      // A inscrição no preload só existe depois que open() volta e o renderer pede play.
      if (!this.subscribed) continue
      if (this.target.isDestroyed()) return this.finish(true)
      this.pending++
      this.target.send('nvenc:frame', this.id, {
        bytes: data.subarray(9, 9 + size),
        width,
        height,
        key: !!(flags & 1),
        codec: flags & 2 ? 'AV1' : 'H264',
      })
    }
    // No máximo três quadros à espera da interface. A fila leaky antes do NVENC
    // descarta capturas antigas quando o consumidor demora.
    if (this.pending >= 3) this.child.stdout.pause()
    else this.child.stdout.resume()
  }

  command(msg: NvControl) {
    if (!this.ready) return
    if (msg === 'ack') {
      if (this.pending) this.pending--
      this.drain()
      return
    }
    if (typeof msg === 'string') {
      if (msg === 'play') this.subscribed = true
      if (['play', 'pause', 'key', 'block', 'resume'].includes(msg)) this.child.stdin.write(msg + '\n')
    } else {
      const opts = config(msg)
      if (opts) this.child.stdin.write(JSON.stringify(opts) + '\n')
    }
  }

  finish(cancelled: boolean) {
    if (current !== this) return
    current = undefined
    const child = this.child
    child.stdout.resume()
    child.stdin.end()
    if (child.exitCode == null && !child.signalCode) {
      child.kill('SIGTERM')
      const timeout = setTimeout(() => child.kill('SIGKILL'), 1500)
      timeout.unref()
      child.once('close', () => clearTimeout(timeout))
    }
    if (!this.ready) this.resolve(cancelled ? 'cancelled' : null)
    else if (!this.target.isDestroyed()) this.target.send('nvenc:frame', this.id, null)
  }
}

export async function openNvenc(target: WebContents, value: NvConfig): Promise<NvStart> {
  const options = config(value)
  if (!hasNvenc || !options || current) return null
  return new Promise((resolve) => {
    current = new Session(target, options, resolve)
  })
}
export function controlNvenc(id: number, msg: NvControl) {
  if (current?.id === id) current?.command(msg)
}
export function stopNvenc(id?: number) {
  if (id === undefined || current?.id === id) current?.finish(true)
}
