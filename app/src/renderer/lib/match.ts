// Achar um nome pelo que a pessoa digitou: sem acento, sem maiúscula, com o separador que for e
// perdoando um erro de digitação. Sem runes: roda também no teste do Node.

/**
 * Sem acento, minúsculo, e com hífen, sublinhado e ponto valendo espaço ("sala de jogo" acha
 * "sala-de-jogo"). Um caractere por caractere, pra dar pra marcar o trecho no nome original.
 */
export function foldName(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[\s_.-]/g, ' ')
}

/** Quanto o nome bate com a busca (já dobrada): começar com ela vale mais que ter no meio; 0 = não bate. */
export function nameScore(name: string, q: string): number {
  if (!q) return 1
  const folded = foldName(name)
  if (folded.startsWith(q)) return 3
  if (folded.includes(` ${q}`)) return 2
  return folded.includes(q) ? 1 : 0
}

/** Bate com um erro de digitação ("duarti" acha "duarte"). Só vale quando nada bateu direito. */
export function nearScore(name: string, q: string): number {
  const folded = foldName(name)
  return [folded, ...folded.split(' ')].some((word) => nearly(q, word)) ? 0.5 : 0
}

/** Erro de digitação: uma letra (duas nas palavras compridas), comparando também com o começo da palavra. */
export function nearly(term: string, word: string): boolean {
  if (term.length < 4) return false
  const max = term.length >= 7 ? 2 : 1
  return distance(term, word, max) <= max || distance(term, word.slice(0, term.length + 1), max) <= max
}

/** Quantas letras trocar, tirar ou pôr pra ir de `a` a `b` (para cedo passando de `max`). */
function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let best = i
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      best = Math.min(best, row[j])
    }
    if (best > max) return max + 1
    prev = row
  }
  return prev[b.length]
}
