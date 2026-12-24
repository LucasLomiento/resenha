// Tamanho, lugar e "maximizada" da janela, pra ela reabrir como estava. Fica num JSON no userData.
// Sem importar o Electron (só os tipos): as contas rodam no teste do Node.

import { readFileSync, writeFileSync } from 'node:fs'
import type { BrowserWindow, Rectangle } from 'electron'

export const MIN_SIZE = { width: 940, height: 560 }
const DEFAULT_SIZE = { width: 1280, height: 820 }
/** Quanto do topo da janela precisa estar à vista pra dar pra arrastar ela de volta. */
const GRAB = 120

export interface WindowState {
  width: number
  height: number
  /** Sem lugar guardado (ou num monitor que não existe mais): o sistema escolhe. */
  x?: number
  y?: number
  maximized: boolean
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** O que foi guardado, ajustado aos monitores de agora (`areas`: a área útil de cada um, o principal primeiro). */
export function fitWindow(saved: unknown, areas: Rectangle[]): WindowState {
  const old = (saved && typeof saved === 'object' ? saved : {}) as Partial<WindowState>
  const wanted = {
    width: finite(old.width) ? Math.round(old.width) : DEFAULT_SIZE.width,
    height: finite(old.height) ? Math.round(old.height) : DEFAULT_SIZE.height,
  }
  const place = finite(old.x) && finite(old.y) ? { x: Math.round(old.x), y: Math.round(old.y) } : null
  // O monitor em que a barra de cima da janela aparece o bastante pra ser arrastada.
  const home = place
    ? areas.find((a) => {
        const visible = Math.min(place.x + wanted.width, a.x + a.width) - Math.max(place.x, a.x)
        return visible >= GRAB && place.y >= a.y - 8 && place.y <= a.y + a.height - 40
      })
    : undefined
  const area = home ?? areas[0]
  const size = (axis: 'width' | 'height') => Math.max(MIN_SIZE[axis], area ? Math.min(wanted[axis], area[axis]) : wanted[axis])
  return {
    width: size('width'),
    height: size('height'),
    ...(home && place),
    maximized: old.maximized === true,
  }
}

export function loadWindow(file: string, areas: Rectangle[]): WindowState {
  let saved: unknown = null
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    // primeira vez (ou arquivo estragado): o tamanho padrão
  }
  return fitWindow(saved, areas)
}

/**
 * Guarda a janela sempre que ela muda. `maximized`: estava maximizada e ainda não apareceu
 * (abriu na bandeja), então a janela não sabe dizer.
 */
export function trackWindow(win: BrowserWindow, file: string, maximized: () => boolean) {
  let timer: NodeJS.Timeout | null = null
  const save = () => {
    if (timer) clearTimeout(timer)
    timer = null
    if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return
    try {
      const state: WindowState = { ...win.getNormalBounds(), maximized: win.isMaximized() || maximized() }
      writeFileSync(file, JSON.stringify(state))
    } catch (err) {
      console.warn('janela: não deu pra guardar o tamanho', err)
    }
  }
  // Arrastando, os avisos vêm aos montes: guarda quando para.
  const later = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(save, 500)
  }
  win.on('resize', later)
  win.on('move', later)
  win.on('maximize', later)
  win.on('unmaximize', later)
  win.on('close', save)
}
