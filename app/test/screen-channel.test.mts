import assert from 'node:assert/strict'
import { test } from 'node:test'
import { encoderKind, videoRate } from '../src/renderer/lib/encoder.ts'
import { packetBytes, packets, ScreenChannel } from '../src/renderer/lib/screen-channel.ts'
import { VideoLoad } from '../src/renderer/lib/video-load.ts'

function image(size: number, key: boolean) {
  const source = Uint8Array.from({ length: size }, (_, i) => i % 251)
  const chunk = {
    type: key ? 'key' : 'delta',
    byteLength: size,
    copyTo: (buffer: Uint8Array) => buffer.set(source),
  } as EncodedVideoChunk
  return { source, chunk }
}

test('cada mensagem cabe em 16 KiB, só a última termina o quadro e os bytes voltam na ordem', () => {
  for (const size of [1, 16_383, 16_384, 930_000, 2_097_152]) {
    for (const key of [true, false]) {
      const { source, chunk } = image(size, key)
      const parts = packets(chunk)
      assert.deepEqual(packetBytes(source, key), parts)
      assert.ok(parts.every((part) => part.length <= 16_384))
      assert.ok(parts.every((part, i) => part[0] === Number(key) + (i === parts.length - 1 ? 2 : 0)))
      assert.deepEqual(Buffer.concat(parts.map((p) => p.subarray(1))), Buffer.from(source))
    }
  }
  assert.throws(() => packets(image(0, true).chunk))
  assert.throws(() => packets(image(2_097_153, true).chunk))
})

test('a identificação do encoder respeita as estatísticas disponíveis', () => {
  assert.equal(encoderKind({ encoderImplementation: 'NVENC' }), 'nvenc')
  assert.equal(encoderKind({ encoderImplementation: 'libaom' }), 'cpu')
  assert.equal(encoderKind({ encoderImplementation: 'OpenH264' }), 'cpu')
  assert.equal(encoderKind({ encoderImplementation: 'VAAPI' }), 'hardware')
  assert.equal(encoderKind({ powerEfficientEncoder: true }), 'hardware')
  assert.equal(encoderKind({ encoderImplementation: 'ExternalEncoder' }), 'unknown')
  assert.equal(encoderKind({}), 'unknown')
})

test('apenas H264 a 1440p recebe o teto de 18 Mbps', () => {
  assert.equal(videoRate('H264', 1440, 12_000_000), 18_000_000)
  assert.equal(videoRate('H264', 1080, 8_000_000), 8_000_000)
  assert.equal(videoRate('AV1', 1440, 12_000_000), 12_000_000)
  assert.equal(videoRate('VP9', 1440, 12_000_000), 12_000_000)
})

function viewer() {
  const sent: (string | Uint8Array)[] = []
  const channel = {
    readyState: 'open',
    bufferedAmount: 0,
    send: (data: string | Uint8Array) => sent.push(data),
    close: () => {},
    onmessage: (_event: { data: string }) => {},
  }
  const link = new ScreenChannel(
    { createDataChannel: () => channel } as unknown as RTCPeerConnection,
    () => {},
    () => {},
  )
  return { link, channel, sent }
}

test('quem não anunciou suporte continua no RTP e dois espectadores recebem os mesmos pacotes', () => {
  const first = viewer()
  const second = viewer()
  const parts = packets(image(40_000, true).chunk)
  try {
    for (const v of [first, second]) {
      assert.equal(v.link.capable, false)
      v.channel.onmessage({ data: 'hello' })
      assert.equal(v.link.capable, true)
      v.link.begin('H264')
      v.link.send(parts, 1920, 1080, 40_000, 8_000_000)
      assert.equal(v.sent.length, parts.length + 1)
      assert.ok(parts.every((p, i) => v.sent[i + 1] === p))
    }
    first.channel.onmessage({ data: 'fail:1' })
    assert.equal(first.link.capable, false)
    assert.equal(second.link.active, true)
    first.link.reset()
    assert.equal(first.link.capable, true)
    second.link.end()
    second.link.send(parts, 1920, 1080, 40_000, 8_000_000)
    assert.equal(second.sent.at(-1), 'stop')
  } finally {
    first.link.close()
    second.link.close()
  }
})

test('quadros em trânsito limitam o envio mesmo com a fila local vazia e só a geração atual os libera', () => {
  const { link, channel } = viewer()
  try {
    channel.onmessage({ data: 'hello' })
    const parts = packets(image(100, true).chunk)
    const blocked = () => link.blocked(60, 4_000_000)
    for (const generation of [1, 2]) {
      link.begin('H264')
      assert.equal(blocked(), false)
      for (let i = 0; i < 15; i++) link.send(parts, 1280, 720, 100, 4_000_000)
      assert.equal(blocked(), true)
      channel.onmessage({ data: 'ok:' + (generation - 1) + ':15' })
      channel.onmessage({ data: 'ok:' + generation + ':200' })
      assert.equal(blocked(), true)
      channel.onmessage({ data: 'ok:' + generation + ':15' })
      assert.equal(blocked(), false)
      link.end()
    }
  } finally {
    link.close()
  }
})

test('fila de um quadro-chave pode esvaziar, fila acima do teto volta a RTP', () => {
  const { link, channel } = viewer()
  try {
    channel.onmessage({ data: 'hello' })
    link.begin('H264')
    const send = () => link.send(packets(image(100, false).chunk), 2560, 1440, 100, 12_000_000)
    channel.bufferedAmount = 900_000
    send()
    channel.bufferedAmount = 0
    send()
    assert.equal(link.active, true)
    channel.bufferedAmount = 3_000_000
    send()
    assert.equal(link.active, false)
  } finally {
    link.close()
  }
})

test('pressão sustentada reduz a resolução antes dos fps em fluidez e recupera devagar', () => {
  const load = new VideoLoad()
  const limits = () => load.limits(60, 12_000_000, false)
  load.check(0, true)
  load.check(500, true)
  assert.equal(limits().scale, 1)
  load.check(1000, true)
  assert.ok(limits().scale > 1)
  assert.equal(limits().fps, 60)
  assert.equal(load.limits(60, 12_000_000, true).fps, 30)
  load.check(2000, true)
  load.check(3000, true)
  assert.equal(limits().fps, 30)
  for (let n = 4; n < 24; n++) load.check(n * 1000, false)
  assert.equal(limits().fps, 60)
  assert.ok(limits().scale > 1)
  for (let n = 24; n < 44; n++) load.check(n * 1000, false)
  assert.equal(limits().scale, 1)
  assert.equal(load.limits(30, 12_000_000, false).fps, 30)
})

test('a fila de rede reduz a taxa comum antes do retorno individual ao RTP', () => {
  const load = new VideoLoad()
  const rate = () => load.limits(60, 12_000_000, false).bitrate
  assert.equal(load.congested(), true)
  const reduced = rate()
  assert.ok(reduced < 12_000_000)
  assert.equal(load.congested(), true)
  assert.ok(rate() < reduced)
  assert.equal(load.congested(), false)
})

test('o limite de carga conta encoders independentes, não espectadores do mesmo vídeo', () => {
  const load = new VideoLoad()
  load.check(0, false, 1)
  assert.equal(load.limits(60, 12_000_000, false).bitrate, 12_000_000)
  load.check(2000, false, 3)
  assert.equal(load.limits(60, 12_000_000, false).fps, 30)
  assert.ok(load.limits(60, 12_000_000, false).bitrate < 12_000_000)
})
