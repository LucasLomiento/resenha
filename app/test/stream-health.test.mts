import assert from 'node:assert/strict'
import { test } from 'node:test'
import { StreamHealth, type StreamSample } from '../src/renderer/lib/stream-health.ts'

/** Uma leitura a cada 2 s, em ordem. Devolve em que segundos o app pediria a tela de novo. */
function run(samples: Partial<StreamSample>[], health = new StreamHealth()): number[] {
  const asked: number[] = []
  samples.forEach((sample, i) => {
    const at = (i + 1) * 2000
    if (health.check({ at, rtt: 25, audioDelay: 40, videoDelay: 60, frames: 120, bytes: 2_000_000, ...sample })) asked.push(at / 1000)
  })
  return asked
}
const times = (n: number, sample: Partial<StreamSample> = {}) => Array.from({ length: n }, () => sample)

test('tela normal nunca pede de novo', () => {
  assert.deepEqual(run(times(500)), [])
})

test('som preso no atraso com a internet já calma: pede uma vez, e para quando resolve', () => {
  assert.deepEqual(run([...times(5), ...times(2, { audioDelay: 800 }), ...times(50)]), [14])
})

test('imagem presa no atraso também vale', () => {
  assert.deepEqual(run([...times(5), ...times(2, { videoDelay: 600 }), ...times(50)]), [14])
})

test('uma leitura ruim sozinha não conta', () => {
  assert.deepEqual(run([...times(5), { audioDelay: 800 }, ...times(5), { audioDelay: 800 }, ...times(5)]), [])
})

test('com a internet ainda engasgada espera ela se acalmar', () => {
  assert.deepEqual(run([...times(5), ...times(10, { audioDelay: 800, rtt: 400 }), ...times(3, { audioDelay: 800 })]), [34])
})

test('sem ping medido não pede por atraso', () => {
  assert.deepEqual(run(times(20, { audioDelay: 800, rtt: null })), [])
})

test('vídeo chegando sem quadro novo é travamento; tela parada (sem vídeo chegando) não é', () => {
  assert.deepEqual(run([...times(5), ...times(2, { frames: 0, videoDelay: null, bytes: 500_000 }), ...times(5)]), [14])
  assert.deepEqual(run([...times(5), ...times(50, { frames: 0, videoDelay: null, bytes: 0 })]), [])
})

test('se pedir de novo não resolve, a espera dobra até 5 min', () => {
  const asked = run(times(600, { audioDelay: 800 }))
  const gaps = asked.slice(1).map((at, i) => at - asked[i])
  assert.deepEqual(gaps, [16, 30, 60, 120, 240, 300, 300])
})

test('depois de 2 min sem problema a espera volta pro começo', () => {
  const late = { audioDelay: 800 }
  const asked = run([...times(100, late), ...times(65), ...times(30, late)])
  const back = asked.filter((at) => at > 330)
  assert.equal(back[0], 334)
  assert.equal(back[1] - back[0], 16)
})
