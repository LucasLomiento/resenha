import assert from 'node:assert/strict'
import { test } from 'node:test'
import { foldName, nameScore, nearScore } from '../src/renderer/lib/match.ts'

const score = (name: string, query: string) => nameScore(name, foldName(query))
const near = (name: string, query: string) => nearScore(name, foldName(query))

test('acento, maiúscula e separador não atrapalham', () => {
  assert.equal(score('Vídeos', 'videos'), 3)
  assert.equal(score('geral', 'GÉRAL'), 3)
  assert.equal(score('sala-de-jogo', 'sala de jogo'), 3)
  assert.equal(score('Sala de jogo', 'sala-de'), 3)
  assert.equal(score('maria_silva', 'silva'), 2)
})

test('começar com o nome vale mais que ter no meio', () => {
  assert.ok(score('geral', 'ger') > score('papo geral', 'ger'))
  assert.ok(score('papo geral', 'ger') > score('logeral', 'ger'))
  assert.equal(score('geral', 'voz'), 0)
})

test('dobrar não muda o tamanho do nome (o trecho marcado cai no lugar certo)', () => {
  for (const name of ['Vídeos', 'sala-de-jogo', 'João.P', 'São Paulo']) assert.equal(foldName(name).length, name.length)
})

test('um erro de digitação ainda acha', () => {
  assert.ok(near('Duarte', 'duarti') > 0)
  assert.ok(near('Turma', 'turna') > 0)
  assert.ok(near('Papo geral', 'geeral') > 0)
  assert.ok(near('configurações', 'confguracoes') > 0)
  // Palavra curta não tem folga: qualquer coisa pareceria com qualquer coisa.
  assert.equal(near('bia', 'lia'), 0)
  assert.equal(near('Duarte', 'marina'), 0)
})
