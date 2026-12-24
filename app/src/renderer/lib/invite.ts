// O convite como a pessoa cola: o código puro, o link, ou a mensagem inteira com o link no meio.

/** Um link de convite em qualquer lugar do texto: resenha://invite/x, https://…/i/x (com ou sem ?…, ponto final). */
const LINK = /(?:\binvite\/|\/i\/)([\w-]{4,32})(?![\w-])/

/** O código do convite; sem link no texto, devolve o próprio texto (sem os espaços em volta). */
export function inviteCode(input: string): string {
  const text = input.trim()
  return LINK.exec(text)?.[1] ?? text
}

/** Tem cara de código de convite (existir ou não é com o servidor). */
export function isInviteCode(code: string): boolean {
  return /^[\w-]{4,32}$/.test(code)
}
