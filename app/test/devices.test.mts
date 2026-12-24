import assert from 'node:assert/strict'
import { test } from 'node:test'
import { micReturned } from '../src/renderer/lib/devices.ts'

const mic = (deviceId: string, label: string) => ({ kind: 'audioinput', deviceId, label }) as MediaDeviceInfo
const system = mic('default', 'Padrão')
const headset = mic('fone', 'Fone')

test('microfone escolhido: volta quando religa, e só nessa hora', () => {
  assert.equal(micReturned([system], [system, headset], 'fone'), true)
  assert.equal(micReturned([system, headset], [system], 'fone'), false)
  assert.equal(micReturned([system, headset], [system, headset, mic('outro', 'Outro')], 'fone'), false)
})

test('padrão do sistema: troca quando ele passa a ser outro aparelho', () => {
  assert.equal(micReturned([mic('default', 'Padrão - Notebook')], [mic('default', 'Padrão - Fone')], 'default'), true)
  assert.equal(micReturned([system], [system, headset], 'default'), false)
  // Nenhum microfone no computador, e ligaram um.
  assert.equal(micReturned([], [system, headset], 'default'), true)
})

test('uma saída de som com o mesmo id não conta como microfone', () => {
  const output = { kind: 'audiooutput', deviceId: 'default', label: 'Caixa' } as MediaDeviceInfo
  assert.equal(micReturned([system], [system, output], 'default'), false)
})
