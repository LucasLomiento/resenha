// Foco dos flutuantes: ele entra no que abriu e, ao fechar, volta pra onde estava.

import { tick } from 'svelte'

const focused = () => document.activeElement as HTMLElement | null

/**
 * Guarda quem tem o foco agora (chame ao abrir, no corpo do componente) e devolve a função que
 * põe ele de volta (chame ao fechar, com o elemento que está fechando). Se nesse meio o foco já
 * foi pra outro lugar (um clique, um modal que abriu), fica lá.
 */
export function rememberFocus(): (closing?: HTMLElement | null) => void {
  const previous = focused()
  return (closing) => {
    const now = focused()
    if (now && now !== document.body && !closing?.contains(now)) return
    previous?.focus({ preventScroll: true })
  }
}

/**
 * Ação Svelte: a camada (configurações, imagem ampliada) fica com o foco enquanto está aberta.
 * O teclado não mexe no que ficou escondido atrás dela.
 */
export function holdFocus(node: HTMLElement) {
  const restore = rememberFocus()
  node.tabIndex = -1
  node.focus({ preventScroll: true })
  return { destroy: () => restore(node) }
}

/**
 * Ação Svelte dos menus: o foco entra ao abrir, e as setas, Home e End andam pelos itens. Aberto
 * pelo teclado, já começa no primeiro item; pelo mouse, nenhum aparece marcado até a primeira seta.
 */
export function menuKeys(node: HTMLElement, close?: () => void) {
  let onclose = close
  const items = () => [...node.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
  const byKeyboard = !!focused()?.matches('button:focus-visible')
  node.tabIndex = -1
  // O flutuante nasce invisível, até saber onde encosta, e elemento invisível não recebe foco.
  void tick().then(() => {
    if (!node.isConnected || node.contains(focused())) return
    ;((byKeyboard && items()[0]) || node).focus({ preventScroll: true })
  })

  function onkeydown(event: KeyboardEvent) {
    if ((event.target as HTMLElement).tagName === 'INPUT') return
    const all = items()
    const index = all.indexOf(focused() as HTMLButtonElement)
    const next = {
      ArrowDown: index + 1,
      ArrowUp: index < 0 ? all.length - 1 : index - 1,
      Home: 0,
      End: all.length - 1,
    }[event.key]
    if (next !== undefined) {
      event.preventDefault()
      all[(next + all.length) % all.length]?.focus()
    } else if (event.key === 'Tab') {
      event.preventDefault()
      onclose?.()
    }
  }
  node.addEventListener('keydown', onkeydown)
  return {
    update: (next?: () => void) => (onclose = next),
    destroy: () => node.removeEventListener('keydown', onkeydown),
  }
}
