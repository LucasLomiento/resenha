import assert from 'node:assert/strict'
import { test } from 'node:test'
import { IDLE_AFTER, isIdle } from '../src/renderer/lib/idle.ts'

const now = 1_000_000_000

test('sem mexer no app nem no computador por 10 min: ausente', () => {
  assert.equal(isIdle(now, now - IDLE_AFTER, IDLE_AFTER), true)
  assert.equal(isIdle(now, now - IDLE_AFTER + 1, IDLE_AFTER), false)
})

test('jogando (mexe no computador, não no app): não está ausente', () => {
  assert.equal(isIdle(now, now - 60 * 60_000, 2000), false)
})

test('sistema que não diz (Wayland): vale só o que foi mexido no app', () => {
  assert.equal(isIdle(now, now - 60 * 60_000, null), true)
  assert.equal(isIdle(now, now - 60_000, null), false)
})
