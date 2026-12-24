// Os links dentro de um texto. O app (que desenha) e o servidor (que busca a prévia) usam a mesma
// conta: o que aparece azul é o que ganha prévia.
//
// Tudo aqui anda uma vez só pelo texto, com uma classe por repetição: roda em cima do que os outros
// escrevem, e uma expressão que volta atrás já congelou o app de todo mundo.

export interface TextLink {
  start: number
  end: number
  /** Pra onde vai (sempre com `http(s)://`). */
  url: string
  /** O que aparece: o que a pessoa escreveu. */
  text: string
}

const words = (list: string) => new Set(list.trim().split(/\s+/))

/**
 * Finais que viram link sem o `https://`. Só os comuns: com a lista inteira da internet, "oi.tudo" e
 * "obj.name" virariam link.
 */
const COMMON = words(`
  com net org info biz edu gov int io gg tv dev app ai co xyz site online store shop tech cloud blog wiki club games
  social news page network website host space agency software email studio design fm ly
  br pt ar uy cl mx pe bo ec ca uk fr nl ch dk fi ie il jp kr cn tw hk sg th vn nz za tr gr cz hu ro ua ru lu au mz
`)

/**
 * Finais que também são extensão de arquivo (`leia.md`, `main.rs`) ou palavra que começa frase ("sim.eu
 * acho", "olha.se der"): só com `www.` ou com caminho (`t.me/x`, `youtu.be/abc`).
 */
const DOUBTFUL = words(`
  md sh rs py pl ps zip mov cc gd ml ms st
  me se no de do to la so vc eu ao pro top live link one fun art bet vip it is in at be by my us am as es id pa na ne ni ma im si ir cv ve
`)

/** O "com" de `.com.br`, `.co.uk`: com um nome antes, vale em qualquer país. */
const SECOND_LEVEL = words('com net org gov gob edu co ac mil')

// Letras, números, acento solto e hífen: um pedaço do domínio, entre os pontos.
const LABEL = /[\p{L}\p{M}\p{N}-]+/gu
const NEXT_LABEL = /[\p{L}\p{M}\p{N}-]+/uy
const EXPLICIT = /https?:\/\/[^\s<>"'`\p{C}]+/giu
const PORT = /:\d{1,5}(?![\p{L}\p{N}_])/uy
const PATH = /[/?#][^\s<>"'`\p{C}]*/uy
/** Um caminho de verdade depois do domínio: `/abc`, `:8080/abc`. */
const HAS_PATH = /(?::\d{1,5})?\/[\p{L}\p{N}@%~+_-]/uy
const WORD = /[\p{L}\p{N}]/u
/** Letra com acento das línguas daqui (à, ç, ñ, ü). Outro alfabeto imita letra: "gооgle" com "о" russo. */
const LATIN_LABEL = /^[a-z0-9\u00df-\u00f6\u00f8-\u00ff-]+$/

/** Pontuação do fim é da frase, não do link; parêntese, só se estiver sobrando. */
export function trimUrl(raw: string): string {
  let end = raw.length
  let extra = 0
  for (const ch of raw) extra += ch === ')' ? 1 : ch === '(' ? -1 : 0
  for (; end > 0; end--) {
    const last = raw[end - 1]
    if (last === ')' && extra > 0) extra--
    else if (!'.,;:!?\'"]}*_~|…”’»'.includes(last)) break
  }
  return raw.slice(0, end)
}

/** Link escrito com `https://`. Null quando mostraria um site e abriria outro. */
function explicitLink(raw: string): { url: string; text: string } | null {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return null
  }
  // https://google.com@golpe.com abre o golpe.com: o "google.com" é só um nome de usuário.
  if (parsed.username || parsed.password) return null
  const host = raw.replace(/^https?:\/\//i, '').split(/[/\\?#:]/, 1)[0].normalize('NFC').toLowerCase()
  // Endereço que o navegador lê de outro jeito (outro alfabeto, número no lugar do nome): mostra o de verdade.
  const honest = host === parsed.hostname || raw.includes('://[') || LATIN_LABEL.test(host.replaceAll('.', ''))
  return { url: raw, text: honest && !numericHost(host, parsed) ? raw : parsed.href }
}

/** `http://2130706433` é o 127.0.0.1. */
const numericHost = (host: string, parsed: URL) => /^[\d.]+$/.test(parsed.hostname) && host !== parsed.hostname

/** `labels`: os pedaços do domínio. `path`: tem um caminho (`/x`) depois. */
function knownSite(labels: string[], path: boolean): boolean {
  if (labels.length < 2 || labels.length > 20) return false
  for (const label of labels) {
    const plain = label.normalize('NFC').toLowerCase()
    if (plain.length > 63 || plain.startsWith('-') || plain.endsWith('-') || !LATIN_LABEL.test(plain)) return false
  }
  const written = labels[labels.length - 1]
  const tld = written.toLowerCase()
  if (!/^[a-z]{2,24}$/.test(tld)) return false
  const www = labels[0].toLowerCase() === 'www'
  const name = www ? labels.slice(1) : labels
  if (name.length < 2) return false
  const second = name[name.length - 2].toLowerCase()
  // "com.br" sozinho é só o final (o gov.br existe).
  if (name.length === 2 && tld.length === 2 && second !== 'gov' && SECOND_LEVEL.has(second)) return false
  if (www) return true
  const known = COMMON.has(tld)
  if (!known && !DOUBTFUL.has(tld)) return false
  if (path) return true
  if (name.length > 2 && tld.length === 2 && SECOND_LEVEL.has(second)) return true
  // "Fechou.Com certeza": frase grudada na outra.
  return known && !(name.length === 2 && /^[A-Z][a-z]+$/.test(written))
}

/** Site sem `https://` entre `from` e `to`. */
function bareLinks(text: string, from: number, to: number, out: TextLink[]) {
  LABEL.lastIndex = from
  for (let m = LABEL.exec(text); m && m.index < to; m = LABEL.exec(text)) {
    const start = m.index
    let end = LABEL.lastIndex
    const labels = [m[0]]
    while (text[end] === '.') {
      NEXT_LABEL.lastIndex = end + 1
      const next = NEXT_LABEL.exec(text)
      if (!next) break
      labels.push(next[0])
      end = NEXT_LABEL.lastIndex
    }
    // O pedaço que não vira link não é olhado de novo.
    LABEL.lastIndex = end
    if (labels.length < 2 || end > to) continue
    // Hífen no fim é da frase ("site.com- e depois").
    const last = labels[labels.length - 1]
    let tail = 0
    while (last[last.length - 1 - tail] === '-') tail++
    labels[labels.length - 1] = last.slice(0, last.length - tail)
    end -= tail
    if (!opens(text, start) || !(tail || closes(text, end))) continue
    HAS_PATH.lastIndex = end
    if (!knownSite(labels, !tail && HAS_PATH.test(text))) continue
    let stop = end
    if (!tail) {
      PORT.lastIndex = stop
      if (PORT.test(text)) stop = PORT.lastIndex
      PATH.lastIndex = stop
      if (PATH.test(text)) stop = PATH.lastIndex
    }
    const raw = trimUrl(text.slice(start, stop))
    LABEL.lastIndex = start + raw.length
    const url = `https://${raw}`
    try {
      const parsed = new URL(url)
      // `site.com:80@golpe.com` abriria o golpe.com.
      if (!parsed.username && !parsed.password) out.push({ start, end: start + raw.length, url, text: raw })
    } catch {
      // Porta que não existe: fica como texto.
    }
  }
}

/** Antes do site: começo de palavra. E-mail, caminho de arquivo e pedaço de outro endereço não são. */
function opens(text: string, start: number): boolean {
  let i = start - 1
  // _site.com_ é itálico; nome_site.com é um nome só.
  while (text[i] === '_') i--
  if (i < start - 1) return i < 0 || !(WORD.test(text[i]) || '.@/\\-'.includes(text[i]))
  if (i < 0) return true
  // "olha...site.com" vale; ".site.com" é nome de arquivo escondido ou o final de um domínio.
  if (text[i] === '.') return text[i - 1] === '.'
  return !'@/\\#$%&=+-'.includes(text[i])
}

/** Depois do site: o que vem não pode ser o resto de um e-mail, de uma conta ou de código (`console.info(x)`). */
function closes(text: string, end: number): boolean {
  let i = end
  while (text[i] === '_') i++
  if (i > end) return i >= text.length || !(WORD.test(text[i]) || '@-'.includes(text[i]))
  return i >= text.length || !'@\\%&=+$(['.includes(text[i])
}

/** Todos os links do texto, na ordem. */
export function findLinks(text: string): TextLink[] {
  const out: TextLink[] = []
  let from = 0
  for (const m of text.matchAll(EXPLICIT)) {
    if (m.index > from) {
      bareLinks(text, from, m.index, out)
      from = Math.max(from, out.at(-1)?.end ?? 0)
    }
    // Endereço dentro do caminho de outro (`site.com/?u=https://...`): é um link só.
    if (m.index < from) continue
    const raw = trimUrl(m[0])
    const link = explicitLink(raw)
    from = m.index + raw.length
    if (link) out.push({ start: m.index, end: from, ...link })
  }
  if (from < text.length) bareLinks(text, from, text.length, out)
  return out
}

/** O texto inteiro é um link só (o miolo de `<...>`, o destino de `[nome](...)`)? */
export function wholeLink(text: string): { url: string; text: string } | null {
  if (/^https?:\/\/./i.test(text)) return /[\s<>\p{C}]/u.test(text) ? null : explicitLink(text)
  const [link] = findLinks(text)
  return link && link.start === 0 && link.end === text.length ? { url: link.url, text: link.text } : null
}

/**
 * O texto tem cara de endereço? É o que o nome de um `[nome](link)` não pode ter: "[google.com](https://golpe.com)"
 * mostraria um site e abriria outro. Mais desconfiado que o `findLinks`, de propósito.
 */
export function looksLikeSite(text: string): boolean {
  if (/:\/\/|\p{C}|www\./iu.test(text)) return true
  for (const m of text.matchAll(/[\p{L}\p{M}\p{N}-][.\u3002\uff0e\uff61]([\p{L}\p{M}-]+)/gu)) {
    const tld = m[1].toLowerCase()
    if (!/^[a-z-]+$/.test(tld) || COMMON.has(tld) || DOUBTFUL.has(tld)) return true
  }
  return false
}
