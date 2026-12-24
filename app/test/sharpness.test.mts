import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Sharpness, type SendSample } from '../src/renderer/lib/sharpness.ts'

const M = 1_000_000

/** Confere de `step` em `step` ms até `until` e devolve os trechos em que segurou a resolução (ms). */
function holds(logic: Sharpness, until: number, sample: (at: number) => Partial<SendSample>, step = 100): [number, number][] {
  const out: [number, number][] = []
  let on = false
  for (let at = 0; at <= until; at += step) {
    const detail = logic.check({ at, available: 20 * M, full: true, cpu: false, ...sample(at) }) === 'detail'
    if (detail && !on) out.push([at, at])
    if (detail) out[out.length - 1][1] = at
    on = detail
  }
  return out
}

test('abre medindo e segura a resolução assim que a medição mostra que dá', () => {
  assert.deepEqual(holds(new Sharpness(0, 12 * M), 5000, (at) => ({ available: at < 300 ? 0.3 * M : 14 * M })), [[300, 1700]])
})

test('internet fraca: nunca segura (a imagem encolhe e continua fluida)', () => {
  assert.deepEqual(holds(new Sharpness(0, 12 * M), 60_000, () => ({ available: 2.5 * M, full: false })), [])
})

test('a medição caiu no meio: larga na hora', () => {
  assert.deepEqual(holds(new Sharpness(0, 12 * M), 5000, (at) => ({ available: at < 600 ? 14 * M : 3 * M })), [[0, 500]])
})

test('sem medição nenhuma, nada muda', () => {
  assert.deepEqual(holds(new Sharpness(0, 12 * M), 10_000, () => ({ available: null, full: null })), [])
})

test('encolhida com internet de sobra: força a volta uma vez e para quando resolve', () => {
  const logic = new Sharpness(0, 12 * M)
  let small = true
  const out = holds(logic, 60_000, (at) => {
    if (at < 5000) return { available: 3 * M, full: false }
    if (at >= 7500) small = false
    return { full: !small }
  })
  assert.equal(out.length, 1)
  assert.equal(out[0][0], 7000)
})

test('se encolhe de novo, espera cada vez mais até 1 min', () => {
  const out = holds(new Sharpness(0, 12 * M), 400_000, (at) => (at < 2000 ? { available: 5 * M, full: false } : { full: false }), 500)
  const gaps = out.slice(1).map(([start], i) => Math.round((start - out[i][0]) / 1000))
  assert.deepEqual(gaps.slice(0, 5).map((g) => g >= 60), [false, false, false, false, true])
  assert.ok(gaps.every((g, i) => i === 0 || g >= gaps[i - 1]), gaps.join())
})

test('perto do limite da internet, ou com o processador no limite, não insiste', () => {
  const late = (sample: Partial<SendSample>) => holds(new Sharpness(0, 12 * M), 60_000, (at) => ({ full: false, ...(at < 2000 ? { available: 5 * M } : sample) }))
  assert.deepEqual(late({ available: 8 * M }), [])
  assert.deepEqual(late({ cpu: true }), [])
})

test('a internet despencou: metade do tamanho na hora, e volta depois de 2 s com folga', () => {
  const logic = new Sharpness(0, 12 * M)
  const seen: [number, number][] = []
  holds(logic, 20_000, (at) => {
    if (seen.at(-1)?.[1] !== logic.scale) seen.push([at, logic.scale])
    return { available: at >= 5000 && at < 9000 ? 2 * M : 14 * M }
  })
  assert.deepEqual(seen, [[0, 1], [5100, 2], [11_100, 1]])
})

test('caiu e ficou no meio do caminho: encolhe uma vez e não fica trocando de tamanho', () => {
  const logic = new Sharpness(0, 12 * M)
  let changes = 0
  let last = 1
  holds(logic, 60_000, (at) => {
    if (logic.scale !== last) changes++
    last = logic.scale
    return { available: at < 3000 ? 14 * M : at < 4000 ? 2 * M : at % 1000 ? 5 * M : 5.5 * M }
  })
  assert.deepEqual([changes, last], [1, 2])
})

test('internet fraca desde o começo: o tamanho fica com o WebRTC', () => {
  const logic = new Sharpness(0, 12 * M)
  holds(logic, 30_000, () => ({ full: false, available: 2.5 * M }))
  assert.equal(logic.scale, 1)
})
