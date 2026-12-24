// Formatação das mensagens, no mesmo estilo do Discord. O resultado é uma
// árvore de dados (nunca HTML): a interface monta os elementos, então nada que
// alguém escreva vira código na tela.

import { findLinks, looksLikeSite, wholeLink } from '../../../../shared/links'

export type Inline =
  | { t: 'text'; text: string }
  | { t: 'code'; text: string }
  | { t: 'bold' | 'italic' | 'underline' | 'strike' | 'spoiler'; children: Inline[] }
  /** `text`: o que aparece, quando não é o próprio endereço (`site.com.br`, `[nome](https://...)`). */
  | { t: 'link'; url: string; text?: string }
  | { t: 'user'; id: string }
  | { t: 'role'; id: string }
  | { t: 'channel'; id: string }
  | { t: 'everyone'; text: '@everyone' | '@here' }
  | { t: 'br' }

export type Block =
  | { t: 'paragraph'; children: Inline[] }
  | { t: 'code'; lang: string; text: string }
  | { t: 'quote'; children: Block[] }
  | { t: 'heading'; level: 1 | 2 | 3; children: Inline[] }
  | { t: 'list'; ordered: boolean; start: number; items: ListItem[] }

export interface ListItem {
  children: Inline[]
  /** Listas dentro deste item (as linhas mais recuadas). */
  lists: Block[]
}

interface Rule {
  re: RegExp
  /** `depth`: quantas formatações já tem por fora desta. */
  make(match: RegExpExecArray, before: string, depth: number): Inline | null
}

/**
 * Formatação dentro de formatação até aqui; mais fundo que isso, o miolo fica como texto. Sem
 * teto, 4000 asteriscos viravam 1000 negritos um dentro do outro: desenhar isso estourava a pilha
 * e o canal parava de mostrar mensagens pra todo mundo que tinha aquela na tela.
 */
const MAX_INLINE_DEPTH = 8

const wrap = (t: 'bold' | 'italic' | 'underline' | 'strike' | 'spoiler') => (m: RegExpExecArray, _before: string, depth: number) =>
  ({ t, children: parseInline(m[1], depth + 1) }) as Inline

const linkNode = ({ url, text }: { url: string; text: string }): Inline => (text === url ? { t: 'link', url } : { t: 'link', url, text })

const NAMED_LINK = /\[([^[\]\n]{1,300})\]\((<?)([^\s<>[\]]+)/y

/** `[nome](https://...)` começando em `at` (com `<...>` no endereço, sai sem prévia). */
function namedLink(text: string, at: number): { name: string; url: string; end: number } | null {
  NAMED_LINK.lastIndex = at
  const m = NAMED_LINK.exec(text)
  if (!m) return null
  let address = m[3]
  let end = NAMED_LINK.lastIndex
  if (m[2]) {
    if (!text.startsWith('>)', end)) return null
    end += 2
  } else {
    // Até o parêntese que fecha: o endereço pode ter outros dentro.
    let open = 0
    let close = 0
    while (close < address.length && !(address[close] === ')' && open === 0)) {
      if (address[close] === '(') open++
      else if (address[close] === ')') open--
      close++
    }
    if (close === address.length) return null
    end -= address.length - close - 1
    address = address.slice(0, close)
  }
  const link = wholeLink(address)
  const name = m[1].trim()
  // O nome é livre, menos parecer outro site: aí fica como foi escrito, com o endereço à mostra.
  if (!link || !name || (looksLikeSite(name) && wholeLink(name)?.url !== link.url)) return null
  return { name, url: link.url, end }
}

const RULES: Rule[] = [
  // \* escreve o asterisco em vez de formatar.
  { re: /\\([^\w\s])/y, make: (m) => ({ t: 'text', text: m[1] }) },
  {
    re: /(`+)([\s\S]*?[^`])\1(?!`)/y,
    make: (m) => {
      const text = m[2].startsWith(' ') && m[2].endsWith(' ') && m[2].trim() ? m[2].slice(1, -1) : m[2]
      return { t: 'code', text }
    },
  },
  { re: /<@!?([\w-]{1,64})>/y, make: (m) => ({ t: 'user', id: m[1] }) },
  { re: /<@&([\w-]{1,64})>/y, make: (m) => ({ t: 'role', id: m[1] }) },
  { re: /<#([\w-]{1,64})>/y, make: (m) => ({ t: 'channel', id: m[1] }) },
  {
    re: /@(everyone|here)(?![\w])/y,
    make: (m, before) => (/\w$/.test(before) ? null : { t: 'everyone', text: `@${m[1]}` as '@everyone' | '@here' }),
  },
  // <https://...> (ou <site.com.br>) é link sem prévia.
  {
    re: /<([^\s<>]+)>/y,
    make: (m) => {
      const link = wholeLink(m[1])
      return link && linkNode(link)
    },
  },
  { re: /\*\*([\s\S]+?)\*\*(?!\*)/y, make: wrap('bold') },
  { re: /__([\s\S]+?)__(?!_)/y, make: wrap('underline') },
  { re: /\*(?=\S)([\s\S]*?\S)\*(?!\*)/y, make: wrap('italic') },
  {
    re: /_(?=\S)([\s\S]*?\S)_(?![_\w])/y,
    // nome_de_arquivo não vira itálico: o _ precisa estar no começo de palavra.
    make: (m, before, depth) => (/\w$/.test(before) ? null : wrap('italic')(m, before, depth)),
  },
  { re: /~~([\s\S]+?)~~/y, make: wrap('strike') },
  { re: /\|\|([\s\S]+?)\|\|/y, make: wrap('spoiler') },
  { re: /\n/y, make: () => ({ t: 'br' }) },
]

const SPECIAL = /[\\`<@*_~|\n]/

export function parseInline(text: string, depth = 0): Inline[] {
  if (depth > MAX_INLINE_DEPTH) return text ? [{ t: 'text', text }] : []
  const out: Inline[] = []
  let buffer = ''
  const flush = () => {
    if (buffer) out.push({ t: 'text', text: buffer })
    buffer = ''
  }
  // Achados de uma vez, na ida: procurar a cada letra custaria o texto inteiro por letra.
  const links = findLinks(text)
  let next = 0
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    // O que começa dentro de um código ou de uma menção já passou.
    while (next < links.length && links[next].start < i) next++
    if (links[next]?.start === i) {
      flush()
      out.push(linkNode(links[next]))
      i = links[next].end
      continue
    }
    const named = ch === '[' ? namedLink(text, i) : null
    if (named) {
      flush()
      out.push(linkNode({ url: named.url, text: named.name }))
      i = named.end
      continue
    }
    let matched = false
    if (SPECIAL.test(ch)) {
      for (const rule of RULES) {
        rule.re.lastIndex = i
        const m = rule.re.exec(text)
        if (!m) continue
        const node = rule.make(m, buffer || text.slice(Math.max(0, i - 1), i), depth)
        if (!node) continue
        flush()
        out.push(node)
        i += m[0].length
        matched = true
        break
      }
    }
    if (!matched) {
      buffer += ch
      i += 1
    }
  }
  flush()
  return out
}

const LIST_LINE = /^(\s*)(?:[-*]|(\d{1,9})\.) (\S.*)$/

function listLine(line: string): { indent: number; number: number | null; text: string } | null {
  const m = LIST_LINE.exec(line)
  return m && { indent: m[1].replaceAll('\t', '    ').length, number: m[2] ? Number(m[2]) : null, text: m[3] }
}

/** A lista que começa na linha `from` (que é um item) e a linha onde ela acaba. */
function parseList(lines: string[], from: number, depth = 0): { list: Block; end: number } {
  const first = listLine(lines[from])!
  const ordered = first.number !== null
  const found: { text: string; lists: Block[] }[] = []
  let i = from
  while (i < lines.length) {
    const line = listLine(lines[i])
    const last = found.at(-1)
    if (!line) {
      // Linha recuada embaixo de um item é a continuação dele.
      if (!last || last.lists.length || !/^\s{2,}\S/.test(lines[i])) break
      last.text += `\n${lines[i].trim()}`
      i += 1
    } else if (last && line.indent >= first.indent + 2 && depth < MAX_INLINE_DEPTH) {
      const inner = parseList(lines, i, depth + 1)
      last.lists.push(inner.list)
      i = inner.end
    } else if ((line.number !== null) !== ordered || (depth > 0 && line.indent < first.indent)) {
      break
    } else {
      found.push({ text: line.text, lists: [] })
      i += 1
    }
  }
  const items = found.map(({ text, lists }) => ({ children: parseInline(text), lists }))
  return { list: { t: 'list', ordered, start: first.number ?? 1, items }, end: i }
}

/** Linhas (sem bloco de código) → citações, títulos, listas e parágrafos. */
function parseLines(text: string, allowQuote = true): Block[] {
  const blocks: Block[] = []
  const lines = text.split('\n')
  let paragraph: string[] = []
  const flushParagraph = () => {
    if (paragraph.length) blocks.push({ t: 'paragraph', children: parseInline(paragraph.join('\n')) })
    paragraph = []
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (allowQuote && line.startsWith('>>> ')) {
      flushParagraph()
      blocks.push({ t: 'quote', children: parseLines([line.slice(4), ...lines.slice(i + 1)].join('\n'), false) })
      return blocks
    }
    if (allowQuote && /^> ?/.test(line) && line !== '>') {
      flushParagraph()
      const quoted: string[] = []
      while (i < lines.length && /^> ?/.test(lines[i]) && lines[i] !== '>') quoted.push(lines[i++].replace(/^> ?/, ''))
      i -= 1
      blocks.push({ t: 'quote', children: parseLines(quoted.join('\n'), false) })
      continue
    }
    const heading = /^(#{1,3}) (\S.*)$/.exec(line)
    if (heading) {
      flushParagraph()
      blocks.push({ t: 'heading', level: heading[1].length as 1 | 2 | 3, children: parseInline(heading[2]) })
      continue
    }
    if (listLine(line)) {
      flushParagraph()
      const { list, end } = parseList(lines, i)
      blocks.push(list)
      i = end - 1
      continue
    }
    paragraph.push(line)
  }
  flushParagraph()
  return blocks
}

export function parseMarkdown(content: string): Block[] {
  const blocks: Block[] = []
  const fence = /```(?:([\w+#.-]{1,20})\n)?\n?([\s\S]*?)```/g
  let last = 0
  for (const m of content.matchAll(fence)) {
    const before = content.slice(last, m.index).replace(/\n$/, '')
    if (before.trim()) blocks.push(...parseLines(before))
    blocks.push({ t: 'code', lang: (m[1] ?? '').toLowerCase(), text: m[2].replace(/\n$/, '') })
    last = m.index + m[0].length
  }
  const rest = content.slice(last).replace(/^\n/, '')
  if (rest.trim() || blocks.length === 0) blocks.push(...parseLines(rest))
  return blocks
}

// Uma classe só. Antes eram alternativas que casavam o mesmo caractere (bandeira, ZWJ, variação e tecla
// já são `Emoji_Component`): numa mensagem de emojis seguidos de texto o motor tentava 2^n caminhos, e
// 14 bandeiras + uma palavra congelavam por segundos o app de todo mundo que abria o canal.
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}\s]+$/u
const EMOJI_UNIT = /\p{Regional_Indicator}{2}|(?:\p{Extended_Pictographic}|[#*0-9]️?⃣)(?:️|\p{Emoji_Modifier})*(?:‍(?:\p{Extended_Pictographic})(?:️|\p{Emoji_Modifier})*)*/gu

/** Mensagem só de emoji (até 27): aparece grande, como no Discord. */
export function isJumbo(content: string): boolean {
  const text = content.trim()
  // 27 emojis, mesmo os compostos (família, bandeira de região), cabem com folga em 400.
  if (!text || text.length > 400 || !EMOJI_ONLY.test(text)) return false
  const count = text.match(EMOJI_UNIT)?.length ?? 0
  // Número ou # solto junto do emoji ("2 🍕", "#1 🍕") não é emoji: a mensagem fica do tamanho normal.
  const rest = text.replace(EMOJI_UNIT, '').replace(/[\s️‍]/gu, '')
  return count > 0 && count <= 27 && rest === ''
}

type Names = { user(id: string): string; role(id: string): string; channel(id: string): string }

const withNames = (content: string, names: Names) =>
  content
    .replace(/<@!?([\w-]{1,64})>/g, (_, id) => `@${names.user(id)}`)
    .replace(/<@&([\w-]{1,64})>/g, (_, id) => `@${names.role(id)}`)
    .replace(/<#([\w-]{1,64})>/g, (_, id) => `#${names.channel(id)}`)

/** `[nome](https://...)` vira só o nome, e `<https://...>` só o endereço. */
function plainLinks(text: string): string {
  let out = ''
  let from = 0
  for (let at = text.indexOf('['); at >= 0; at = text.indexOf('[', Math.max(at + 1, from))) {
    const named = namedLink(text, at)
    if (!named) continue
    out += text.slice(from, at) + named.name
    from = named.end
  }
  return (out + text.slice(from)).replace(/<([^\s<>]+)>/g, (whole, inner: string) => (wholeLink(inner) ? inner : whole))
}

/** Texto puro (pra notificação, resposta, prévia): menções viram nomes. */
export function plainText(content: string, names: Names): string {
  const text = plainLinks(
    withNames(content, names)
      .replace(/```[\w+#.-]*\n?([\s\S]*?)```/g, '$1')
      .replace(/\|\|([\s\S]+?)\|\|/g, '▒▒▒'),
  )
  const clean = (part: string) => part.replace(/(\*\*|__|~~|\*|`)/g, '')
  // O endereço fica inteiro: `https://site.com/__x__` sem os `__` seria outro.
  let out = ''
  let from = 0
  for (const link of findLinks(text)) {
    out += clean(text.slice(from, link.start)) + text.slice(link.start, link.end)
    from = link.end
  }
  return out + clean(text.slice(from))
}

/** Texto pra copiar: as menções viram nomes e o resto fica como foi escrito (código, contas e formatação intactos). */
export function copyText(content: string, names: Names): string {
  return withNames(content, names)
}
