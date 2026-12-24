import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { test } from 'node:test'

// O app importa sem extensão (quem resolve é o Vite); aqui o Node tenta de novo com `.ts`.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context)
    } catch (err) {
      if (!specifier.startsWith('.') || /\.[a-z]+$/.test(specifier)) throw err
      return next(`${specifier}.ts`, context)
    }
  },
})

const { copyText, isJumbo, parseInline, parseMarkdown, plainText } = await import('../src/renderer/lib/markdown.ts')
const { findLinks } = await import('../../shared/links.ts')
const { toRaw } = await import('../src/renderer/ui/chat/mentions.ts')

test('negrito, itálico, sublinhado, riscado, spoiler e código', () => {
  assert.deepEqual(parseInline('**a** *b* __c__ ~~d~~ ||e|| `f`'), [
    { t: 'bold', children: [{ t: 'text', text: 'a' }] },
    { t: 'text', text: ' ' },
    { t: 'italic', children: [{ t: 'text', text: 'b' }] },
    { t: 'text', text: ' ' },
    { t: 'underline', children: [{ t: 'text', text: 'c' }] },
    { t: 'text', text: ' ' },
    { t: 'strike', children: [{ t: 'text', text: 'd' }] },
    { t: 'text', text: ' ' },
    { t: 'spoiler', children: [{ t: 'text', text: 'e' }] },
    { t: 'text', text: ' ' },
    { t: 'code', text: 'f' },
  ])
})

test('aninhado e escapado', () => {
  assert.deepEqual(parseInline('**negrito *e itálico***'), [
    { t: 'bold', children: [{ t: 'text', text: 'negrito ' }, { t: 'italic', children: [{ t: 'text', text: 'e itálico' }] }] },
  ])
  assert.deepEqual(parseInline('\\*não\\*'), [{ t: 'text', text: '*' }, { t: 'text', text: 'não' }, { t: 'text', text: '*' }])
  assert.deepEqual(parseInline('`**cru**`'), [{ t: 'code', text: '**cru**' }])
})

test('nome_de_arquivo não vira itálico, mas _isso_ vira', () => {
  assert.deepEqual(parseInline('meu_arquivo_novo.txt'), [{ t: 'text', text: 'meu_arquivo_novo.txt' }])
  assert.deepEqual(parseInline('um _isso_ aí'), [
    { t: 'text', text: 'um ' },
    { t: 'italic', children: [{ t: 'text', text: 'isso' }] },
    { t: 'text', text: ' aí' },
  ])
})

test('links, menções e @everyone', () => {
  assert.deepEqual(parseInline('veja https://a.com/x_(y), <@u1> <@&r1> <#c1> @everyone'), [
    { t: 'text', text: 'veja ' },
    { t: 'link', url: 'https://a.com/x_(y)' },
    { t: 'text', text: ', ' },
    { t: 'user', id: 'u1' },
    { t: 'text', text: ' ' },
    { t: 'role', id: 'r1' },
    { t: 'text', text: ' ' },
    { t: 'channel', id: 'c1' },
    { t: 'text', text: ' ' },
    { t: 'everyone', text: '@everyone' },
  ])
  assert.deepEqual(parseInline('email@everyone.com'), [{ t: 'text', text: 'email@everyone.com' }])
  assert.deepEqual(parseInline('<https://b.com>'), [{ t: 'link', url: 'https://b.com' }])
  assert.deepEqual(parseInline('javascript:alert(1)'), [{ t: 'text', text: 'javascript:alert(1)' }])
})

const item = (text: string, ...lists: unknown[]) => ({ children: [{ t: 'text', text }], lists })

test('lista dentro de lista, e a linha recuada continua o item', () => {
  assert.deepEqual(parseMarkdown('- a\n  - b\n    1. c\n  - d\n- e'), [
    {
      t: 'list',
      ordered: false,
      start: 1,
      items: [
        item('a', { t: 'list', ordered: false, start: 1, items: [item('b', { t: 'list', ordered: true, start: 1, items: [item('c')] }), item('d')] }),
        item('e'),
      ],
    },
  ])
  assert.deepEqual(parseMarkdown('1. a\n   segue\n2. b\nfim'), [
    {
      t: 'list',
      ordered: true,
      start: 1,
      items: [{ children: [{ t: 'text', text: 'a' }, { t: 'br' }, { t: 'text', text: 'segue' }], lists: [] }, item('b')],
    },
    { t: 'paragraph', children: [{ t: 'text', text: 'fim' }] },
  ])
  // Recuada desde o começo, com tab, e funda demais: nada se perde nem estoura a pilha.
  assert.deepEqual(parseMarkdown('  - a\n- b\n\t- c'), [
    { t: 'list', ordered: false, start: 1, items: [item('a'), item('b', { t: 'list', ordered: false, start: 1, items: [item('c')] })] },
  ])
  const deep = parseMarkdown(Array.from({ length: 80 }, (_, i) => `${' '.repeat(i * 2)}- n${i}`).join('\n'))
  assert.equal(JSON.stringify(deep).match(/"n\d+"/g)?.length, 80)
})

/** O que fica clicável num texto. */
const links = (text: string) => findLinks(text).map((l) => l.text)
/** Todo texto que aparece na tela, na ordem. */
const shown = (nodes: ReturnType<typeof parseInline>): string =>
  nodes.map((n) => ('children' in n ? shown(n.children) : n.t === 'link' ? (n.text ?? n.url) : 'text' in n ? n.text : '')).join('')

test('site sem https:// vira link, e o que aparece é o que a pessoa escreveu', () => {
  assert.deepEqual(parseInline('olha idail.com.br, e me diz'), [
    { t: 'text', text: 'olha ' },
    { t: 'link', url: 'https://idail.com.br', text: 'idail.com.br' },
    { t: 'text', text: ', e me diz' },
  ])
  for (const site of [
    'www.idail.com.br',
    'idail.com.br',
    'google.com/maps?q=1',
    'youtu.be/abc',
    'sub.dominio.gov.br:8080/x#y',
    'GOOGLE.COM.BR',
    'Google.com',
    'WWW.Site.com',
    'ação.com.br',
    'ação.com.br'.normalize('NFD'),
    'usp.br',
    'gov.br',
    'bbc.co.uk',
    'claude.ai',
    'www.loja.vip',
    'www.amazon.de',
    't.me/abc',
    'site.com.br/a_(b)',
    'web.archive.org/web/2020/https://b.com/x',
  ]) {
    assert.deepEqual(links(site), [site], site)
    for (const [before, after] of [['(', ')'], ['"', '"'], ['', '.'], ['', '!!!'], ['olha...', ''], ['olha:', '?'], ['**', '**'], ['_', '_'], ['||', '||'], ['“', '”']]) {
      assert.deepEqual(links(before + site + after), [site], before + site + after)
      assert.equal(findLinks(before + site + after)[0].url, `https://${site}`)
    }
  }
  assert.deepEqual(links('HTTPS://A.COM/x e http://localhost:3000/a'), ['HTTPS://A.COM/x', 'http://localhost:3000/a'])
  assert.deepEqual(parseInline('<idail.com.br> <div>'), [
    { t: 'link', url: 'https://idail.com.br', text: 'idail.com.br' },
    { t: 'text', text: ' <div>' },
  ])
  assert.deepEqual(parseInline('**idail.com.br**'), [{ t: 'bold', children: [{ t: 'link', url: 'https://idail.com.br', text: 'idail.com.br' }] }])
})

test('nome de arquivo, número, código, e-mail e frase sem espaço não viram link', () => {
  for (const text of [
    'arquivo.txt', 'main.ts', 'index.html', 'foto.png', 'node.js', '1.18.3', 'R$ 1.500', '12.30', '192.168.0.1:8080',
    'oi.tudo bem', 'e.g', 'etc.e', 'fim.Agora', 'sim.eu acho', 'olha.se der', 'tá.me liga', 'Fechou.Com certeza', 'J.K.Rowling',
    'leia.md', 'install.sh', 'main.rs', 'x.py', 'a.zip', 'v.mov', 'main.cc', 'player.gd', '.env.dev', 'src/app.dev',
    'obj.name', 'console.info(x)', 'x=google.com', 'foo_bar.com', '.com.br', 'com.br', 'www.com.br', 'www.google', 'www.',
    'a@b.com', 'joao.silva@gmail.com', 'contato@site.com.br', 'nome.me+tag@gmail.com', 'ftp://files.google.com', 'google.com:99999',
  ]) {
    assert.deepEqual(links(text), [], text)
  }
  assert.deepEqual(parseInline('`google.com`'), [{ t: 'code', text: 'google.com' }])
  assert.equal(parseMarkdown('```\ngoogle.com\n```')[0].t, 'code')
})

test('o link mostra o mesmo site que abre', () => {
  // Nome de usuário antes do @: abriria o golpe.com.
  assert.deepEqual(links('https://google.com@golpe.com https://google.com:80@golpe.com google.com@golpe.com'), [])
  // Letra de outro alfabeto parecida com a nossa: sem https:// não é link, com https:// mostra o endereço de verdade.
  const fake = 'g' + String.fromCodePoint(0x43e, 0x43e) + 'gle.com'
  assert.deepEqual(links(fake), [])
  assert.deepEqual(links(`https://${fake}/x`), ['https://xn--ggle-55da.com/x'])
  assert.deepEqual(links('http://2130706433/'), ['http://127.0.0.1/'])
  // Caractere invisível ou que inverte a escrita: o link acaba antes dele.
  for (const code of [0x200b, 0x202e, 0x2066, 0xfeff, 0xad]) {
    assert.deepEqual(links(`https://google.com${String.fromCodePoint(code)}moc.eplog`), ['https://google.com'], code.toString(16))
  }
  assert.deepEqual(parseInline('javascript:alert(1)'), [{ t: 'text', text: 'javascript:alert(1)' }])
})

test('[nome](link): o nome é livre, menos parecer outro site', () => {
  assert.deepEqual(parseInline('veja [o vídeo](https://a.com/x_(y)) e [aqui](a.com)'), [
    { t: 'text', text: 'veja ' },
    { t: 'link', url: 'https://a.com/x_(y)', text: 'o vídeo' },
    { t: 'text', text: ' e ' },
    { t: 'link', url: 'https://a.com', text: 'aqui' },
  ])
  assert.deepEqual(parseInline('[sem prévia](<https://a.com>)'), [{ t: 'link', url: 'https://a.com', text: 'sem prévia' }])
  assert.deepEqual(parseInline('[https://a.com](https://a.com)'), [{ t: 'link', url: 'https://a.com' }])
  for (const name of ['google.com', 'paypal.me', 'https://a.com', 'www.x', 'g' + String.fromCodePoint(0x43e) + 'ogle.com', 'a' + String.fromCodePoint(0x202e) + 'b']) {
    const written = `[${name}](https://golpe.com)`
    assert.equal(shown(parseInline(written)), written, name)
  }
  for (const text of ['[a](javascript:alert(1))', '[a](file:///etc/passwd)', '[a](b)', '[ ](https://a.com)', 'lista[0](x)', '[a](https://a.com']) {
    assert.ok(!JSON.stringify(parseInline(text)).includes('"text":"a"}'), text)
    assert.equal(shown(parseInline(text)), text)
  }
})

test('texto cheio de pedaços de link não trava o chat (a busca anda uma vez só)', () => {
  const hostile = ['a.', 'www.', 'a.co?', 'a.md/', 'a.md?', 'a.co ', 'a.co:99999?', 'https://', 'https://a.co/(', '[a](', '[a](https://a.co', '_a.co_', '-a.co-', `${'-'.repeat(3990)}a-.co `, 'a.co@', '<a.co>', '(((a.co)))']
  // A mensagem tem até 4000 caracteres; o tempo de 40 mil não pode crescer ao quadrado.
  for (const piece of hostile) {
    const text = piece.repeat(40_000 / piece.length)
    let started = performance.now()
    findLinks(text)
    let took = performance.now() - started
    assert.ok(took < 150, `findLinks ${piece}: ${Math.round(took)} ms`)
    started = performance.now()
    parseMarkdown(text.slice(0, 4000))
    plainText(text.slice(0, 4000), { user: String, role: String, channel: String })
    took = performance.now() - started
    assert.ok(took < 150, `parseMarkdown ${piece}: ${Math.round(took)} ms`)
  }
})

test('blocos: código, citação, título e lista', () => {
  assert.deepEqual(parseMarkdown('olha:\n```js\nconst a = 1\n```\n> citado\n> de novo\n# Título\n- um\n- dois\n1. a\n2. b'), [
    { t: 'paragraph', children: [{ t: 'text', text: 'olha:' }] },
    { t: 'code', lang: 'js', text: 'const a = 1' },
    { t: 'quote', children: [{ t: 'paragraph', children: [{ t: 'text', text: 'citado' }, { t: 'br' }, { t: 'text', text: 'de novo' }] }] },
    { t: 'heading', level: 1, children: [{ t: 'text', text: 'Título' }] },
    { t: 'list', ordered: false, start: 1, items: [item('um'), item('dois')] },
    { t: 'list', ordered: true, start: 1, items: [item('a'), item('b')] },
  ])
  assert.deepEqual(parseMarkdown('>>> tudo\ncitado'), [
    { t: 'quote', children: [{ t: 'paragraph', children: [{ t: 'text', text: 'tudo' }, { t: 'br' }, { t: 'text', text: 'citado' }] }] },
  ])
  assert.deepEqual(parseMarkdown('<script>alert(1)</script>'), [
    { t: 'paragraph', children: [{ t: 'text', text: '<script>alert(1)</script>' }] },
  ])
})

test('emoji grande só quando a mensagem é só emoji', () => {
  assert.equal(isJumbo('😂'), true)
  assert.equal(isJumbo('👍🏽 🇧🇷 👨‍👩‍👧'), true)
  assert.equal(isJumbo('oi 😂'), false)
  assert.equal(isJumbo('123'), false)
  assert.equal(isJumbo('😂'.repeat(28)), false)
  // Número junto do emoji não vira texto gigante; o emoji de tecla (1️⃣) continua grande.
  assert.equal(isJumbo('2 🍕'), false)
  assert.equal(isJumbo('1 2 3 😀'), false)
  assert.equal(isJumbo('#1 🍕'), false)
  assert.equal(isJumbo('1️⃣ 🔟'), true)
  assert.equal(isJumbo('❤️‍🔥 ☠️'), true)
})

test('texto puro com nomes', () => {
  const names = { user: () => 'Lucas', role: () => 'Mod', channel: () => 'geral' }
  assert.equal(plainText('**oi** <@1> <@&2> <#3> ||segredo||', names), 'oi @Lucas @Mod #geral ▒▒▒')
  assert.equal(plainText('**veja** [o vídeo](https://a.com) <https://b.com> ||c.com||', names), 'veja o vídeo https://b.com ▒▒▒')
  assert.equal(plainText('__https://a.com/__x__/y__ site.com/*a*b', names), 'https://a.com/__x__/y site.com/*a*b')
})

test('copiar texto: só as menções viram nomes, o resto fica como foi escrito', () => {
  const names = { user: () => 'Lucas', role: () => 'Mod', channel: () => 'geral' }
  assert.equal(copyText('def __init__(self, *args): return a * b', names), 'def __init__(self, *args): return a * b')
  assert.equal(copyText('2*3=6 `x` <@1> <@&2> <#3> ||segredo||', names), '2*3=6 `x` @Lucas @Mod #geral ||segredo||')
})

test('emoji seguido de texto não trava a conferência do "emoji grande" (era exponencial)', () => {
  const flag = String.fromCodePoint(0x1f1e7, 0x1f1f7)
  const heart = String.fromCodePoint(0x2764, 0xfe0f)
  const keycap = '1' + String.fromCodePoint(0xfe0f, 0x20e3)
  const started = performance.now()
  for (const emoji of [flag, heart, keycap]) {
    // 14 bandeiras + uma palavra levavam 4 s; 20, horas.
    assert.equal(isJumbo(emoji.repeat(40) + ' brasil'), false)
    assert.equal(isJumbo(emoji.repeat(600) + ' x'), false)
    assert.equal(isJumbo(emoji.repeat(5)), true)
  }
  assert.ok(performance.now() - started < 200, `levou ${Math.round(performance.now() - started)} ms`)
  // Muito emoji junto passa do limite de 27 (e do de tamanho): tamanho normal.
  assert.equal(isJumbo(flag.repeat(28)), false)
  assert.equal(isJumbo(flag.repeat(27)), true)
})

test('formatação dentro de formatação tem teto: milhares de asteriscos não viram mil negritos aninhados', () => {
  const depth = (nodes: ReturnType<typeof parseInline>): number =>
    1 + Math.max(0, ...nodes.map((n) => ('children' in n ? depth(n.children) : 0)))
  for (const mark of ['*', '_', '~', '|']) {
    const tree = parseInline(mark.repeat(4000))
    assert.ok(depth(tree) <= 12, `${mark}: profundidade ${depth(tree)}`)
  }
  // O que a pessoa escreveu continua todo lá (como texto, depois do teto).
  const text = (nodes: ReturnType<typeof parseInline>): string =>
    nodes.map((n) => ('children' in n ? text(n.children) : 'text' in n ? n.text : '')).join('')
  assert.ok(text(parseInline('**'.repeat(30) + 'oi' + '**'.repeat(30))).includes('oi'))
  // Aninhado de verdade, raso, continua valendo.
  assert.deepEqual(parseInline('**a __b *c* b__ a**'), [
    {
      t: 'bold',
      children: [
        { t: 'text', text: 'a ' },
        { t: 'underline', children: [{ t: 'text', text: 'b ' }, { t: 'italic', children: [{ t: 'text', text: 'c' }] }, { t: 'text', text: ' b' }] },
        { t: 'text', text: ' a' },
      ],
    },
  ])
})

test('menção: o nome escolhido na lista, ou escrito inteiro, vira o token (menos em código e em e-mail)', () => {
  const known: Record<string, string> = { '@duarte': '<@2>', '#geral': '<#c>' }
  const resolve = (sigil: '@' | '#', name: string) => known[sigil + name.toLowerCase()] ?? null
  const tokens = new Map([['@Ana Paula', '<@1>']])
  assert.equal(toRaw('oi @Ana Paula e @Duarte', tokens, resolve), 'oi <@1> e <@2>')
  assert.equal(toRaw('fala com @duarte. (@duarte) no #geral!', new Map(), resolve), 'fala com <@2>. (<@2>) no <#c>!')
  const same = 'a@duarte.com `@duarte` ```\n@duarte\n``` @duarteiro @everyone #outro'
  assert.equal(toRaw(same, new Map(), resolve), same)
})
