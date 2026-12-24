import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inviteCode, isInviteCode } from '../src/renderer/lib/invite.ts'

test('código puro, com ou sem espaço em volta', () => {
  assert.equal(inviteCode('UZF4n_Qa'), 'UZF4n_Qa')
  assert.equal(inviteCode('  UZF4n_Qa \n'), 'UZF4n_Qa')
})

test('link do site e do app', () => {
  assert.equal(inviteCode('https://exemplo.dev/i/UZF4n_Qa'), 'UZF4n_Qa')
  assert.equal(inviteCode('https://exemplo.dev/i/UZF4n_Qa/'), 'UZF4n_Qa')
  assert.equal(inviteCode('resenha://invite/UZF4n_Qa'), 'UZF4n_Qa')
})

test('link com o que costuma vir junto quando se cola', () => {
  assert.equal(inviteCode('https://exemplo.dev/i/UZF4n_Qa?utm=x'), 'UZF4n_Qa')
  assert.equal(inviteCode('https://exemplo.dev/i/UZF4n_Qa.'), 'UZF4n_Qa')
  assert.equal(inviteCode('entra aí: https://exemplo.dev/i/UZF4n-Qa valeu'), 'UZF4n-Qa')
  assert.equal(inviteCode('<https://exemplo.dev/i/UZF4n_Qa>'), 'UZF4n_Qa')
})

test('o que não é convite não vira código', () => {
  assert.equal(isInviteCode(inviteCode('https://discord.gg/abc123')), false)
  assert.equal(isInviteCode(inviteCode('oi, tudo bem?')), false)
  assert.equal(isInviteCode(inviteCode('')), false)
  assert.equal(isInviteCode('abc'), false)
  assert.equal(isInviteCode('UZF4n_Qa'), true)
  // Comprido demais: não corta o código no meio.
  assert.equal(isInviteCode(inviteCode(`https://exemplo.dev/i/${'a'.repeat(40)}`)), false)
})
