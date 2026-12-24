import type { MentionNames } from './Markdown.svelte'

// No campo de texto a pessoa vê "@Fulano" e "#canal"; pro servidor vai
// "<@id>" e "<#id>". Aqui ficam as duas conversões.

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** O token do nome digitado depois do `@` ou do `#`, se for o nome exato de um só. */
export type Resolve = (sigil: '@' | '#', name: string) => string | null

/** Quem escreveu "@lucas" inteiro, sem escolher na lista, também quer mencionar (no Discord é assim). */
function typedNames(text: string, resolve: Resolve): string {
  // Dentro de código é texto.
  return text
    .split(/(```[\s\S]*?```|`[^`\n]*`)/)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part.replace(/(^|[\s(])([@#])([\p{L}\p{N}_.-]+)/gu, (whole, before: string, sigil: '@' | '#', name: string) => {
            // O ponto do fim pode ser da frase ("fala com @lucas.").
            const short = name.replace(/[.-]+$/, '')
            const exact = resolve(sigil, name)
            if (exact) return before + exact
            const token = short && short !== name ? resolve(sigil, short) : null
            return token ? before + token + name.slice(short.length) : whole
          }),
    )
    .join('')
}

/** Converte o texto digitado: cada "@Nome" escolhido na lista (ou escrito inteiro) vira o token com id. */
export function toRaw(text: string, tokens: Map<string, string>, resolve?: Resolve): string {
  let out = text
  // Nomes mais compridos primeiro: "@Ana Paula" antes de "@Ana".
  for (const display of [...tokens.keys()].sort((a, b) => b.length - a.length)) {
    out = out.replace(new RegExp(`${escape(display)}(?![\\p{L}\\p{N}_])`, 'gu'), tokens.get(display)!)
  }
  return resolve ? typedNames(out, resolve) : out
}

/** Pra editar uma mensagem: os tokens viram nomes de novo (e o mapa volta junto). */
export function toEditable(content: string, names: MentionNames): { text: string; tokens: Map<string, string> } {
  const tokens = new Map<string, string>()
  const text = content
    .replace(/<@!?([\w-]{1,64})>/g, (raw, id: string) => {
      const display = `@${names.user(id)}`
      tokens.set(display, `<@${id}>`)
      return display
    })
    .replace(/<@&([\w-]{1,64})>/g, (raw, id: string) => {
      const role = names.role(id)
      if (!role) return raw
      const display = `@${role.name}`
      tokens.set(display, raw)
      return display
    })
    .replace(/<#([\w-]{1,64})>/g, (raw, id: string) => {
      const channel = names.channel(id)
      if (!channel) return raw
      const display = `#${channel.name}`
      tokens.set(display, raw)
      return display
    })
  return { text, tokens }
}
