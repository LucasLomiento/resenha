import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fitWindow, loadWindow } from '../src/main/window-state.ts'

const main = { x: 0, y: 0, width: 1920, height: 1040 }
const second = { x: 1920, y: 0, width: 2560, height: 1400 }

test('primeira vez: tamanho padrão, no lugar que o sistema quiser', () => {
  assert.deepEqual(fitWindow(null, [main]), { width: 1280, height: 820, maximized: false })
})

test('reabre no mesmo lugar, tamanho e monitor', () => {
  const saved = { x: 2100, y: 60, width: 1600, height: 1000, maximized: true }
  assert.deepEqual(fitWindow(saved, [main, second]), saved)
})

test('o monitor saiu: mantém o tamanho que couber e não abre fora da tela', () => {
  assert.deepEqual(fitWindow({ x: 2100, y: 60, width: 2200, height: 1300, maximized: false }, [main]), {
    width: 1920,
    height: 1040,
    maximized: false,
  })
})

test('janela quase toda pra fora volta pra tela; um pedaço pra fora fica onde estava', () => {
  assert.equal(fitWindow({ x: 1890, y: 100, width: 1000, height: 700 }, [main]).x, undefined)
  assert.equal(fitWindow({ x: 100, y: 1035, width: 1000, height: 700 }, [main]).x, undefined)
  assert.equal(fitWindow({ x: 100, y: -300, width: 1000, height: 700 }, [main]).x, undefined)
  assert.equal(fitWindow({ x: -200, y: 100, width: 1000, height: 700 }, [main]).x, -200)
})

test('notebook pequeno: o tamanho padrão não passa da tela', () => {
  assert.deepEqual(fitWindow(null, [{ x: 0, y: 0, width: 1366, height: 728 }]), { width: 1280, height: 728, maximized: false })
})

test('nunca menor que o mínimo, e lixo no arquivo não derruba', () => {
  assert.deepEqual(fitWindow({ width: 10, height: 10 }, [main]), { width: 940, height: 560, maximized: false })
  assert.deepEqual(fitWindow({ width: 'x', x: null, maximized: 'sim' }, [main]), { width: 1280, height: 820, maximized: false })
  const dir = mkdtempSync(join(tmpdir(), 'resenha-janela-'))
  try {
    writeFileSync(join(dir, 'window.json'), '{"width": 12')
    assert.equal(loadWindow(join(dir, 'window.json'), [main]).width, 1280)
    assert.equal(loadWindow(join(dir, 'nada.json'), [main]).width, 1280)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
