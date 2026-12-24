// Ausente automático: depois de quanto tempo parado a pessoa aparece "ausente".

export const IDLE_AFTER = 10 * 60_000
/** De quanto em quanto tempo pergunta pro sistema, enquanto a resposta pode mudar alguma coisa. */
export const ASK_EVERY = 10_000

/**
 * A pessoa está parada? `lastActive`: a última vez que mexeu no app ou falou na call. `system`: há
 * quanto tempo ninguém mexe no computador (null: o sistema não diz, como no Wayland, e aí só vale
 * o app). Jogando ou usando outro programa a pessoa não está ausente.
 */
export function isIdle(now: number, lastActive: number, system: number | null): boolean {
  const since = now - lastActive
  return (system === null ? since : Math.min(since, system)) >= IDLE_AFTER
}
