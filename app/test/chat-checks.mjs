// As miudezas do chat, conferidas com o app de verdade (chamado pelo e2e.mjs): o que alguém
// acostumado com Discord ou WhatsApp tenta sem pensar e tem que funcionar.

/** Um PNG de `size` px cheio de ruído (não comprime: quanto maior, mais demora pra subir). */
const noise = (page, size) =>
  page.evaluate(async (size) => {
    const canvas = new OffscreenCanvas(size, size)
    const ctx = canvas.getContext('2d')
    const image = ctx.createImageData(size, size)
    for (let at = 0; at < image.data.length; at += 65_536) crypto.getRandomValues(image.data.subarray(at, at + 65_536))
    for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255
    ctx.putImageData(image, 0, 0)
    const bytes = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 32_768) text += String.fromCharCode(...bytes.subarray(i, i + 32_768))
    return btoa(text)
  }, size)

/**
 * Cola na caixa de texto sem mexer na área de transferência de quem roda o teste. Devolve se o app
 * tratou a colagem (se não tratou, o navegador cola o texto como sempre).
 */
const paste = (field, data, file) =>
  field.evaluate(
    (el, { data, file }) => {
      const transfer = new DataTransfer()
      for (const [type, value] of Object.entries(data)) transfer.setData(type, value)
      if (file) transfer.items.add(new File([new Uint8Array([1])], file, { type: 'image/png' }))
      const event = new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true })
      el.dispatchEvent(event)
      return event.defaultPrevented
    },
    { data, file },
  )

export async function chatChecks({ a, b, check, shot }) {
  const fieldA = a.page.getByPlaceholder('Mensagem em #geral')
  const fieldB = b.page.getByPlaceholder('Mensagem em #geral')

  // Site sem https://, link com nome e lista dentro de lista. (Endereços que não existem: o servidor do teste
  // busca a prévia na internet de verdade.)
  await fieldB.fill('olha resenha-teste-que-nao-existe.com.br e www.resenha-teste.invalid/x, não o leia.md nem o a@b.com; [o vídeo](https://resenha-teste.invalid/v)\n- um\n  - dois')
  await fieldB.press('Enter')
  const linked = a.page.locator('article', { hasText: 'olha resenha-teste' })
  await linked.waitFor({ timeout: 5000 })
  const links = await linked.locator('.md a').evaluateAll((list) => list.map((el) => `${el.textContent}→${el.href}`))
  const nested = await linked.locator('.md li li').innerText()
  await shot(a, 'chat-links')
  check(
    links.join(' ') ===
      'resenha-teste-que-nao-existe.com.br→https://resenha-teste-que-nao-existe.com.br/ www.resenha-teste.invalid/x→https://www.resenha-teste.invalid/x o vídeo→https://resenha-teste.invalid/v' &&
      nested === 'dois',
    'site sem https:// vira link (arquivo e e-mail não), [nome](link) e lista dentro de lista',
    links.join(' '),
  )

  // Emoji pelo nome, e o Ctrl+Z desfaz só ele (antes apagava o histórico do campo).
  await fieldA.click()
  await fieldA.pressSequentially('que calor :fogo:')
  await a.page.waitForTimeout(100)
  const withEmoji = await fieldA.inputValue()
  await fieldA.press('Control+z')
  const undone = await fieldA.inputValue()
  await fieldA.fill('')
  await fieldA.pressSequentially('ei @dua')
  await a.page.locator('.picker .option').first().waitFor({ timeout: 5000 })
  await fieldA.press('Tab')
  const mentioned = await fieldA.inputValue()
  await fieldA.press('Control+z')
  const unmentioned = await fieldA.inputValue()
  check(
    withEmoji === 'que calor 🔥' && undone.startsWith('que calor') && !undone.includes('🔥') && mentioned === 'ei @Duarte ' && unmentioned.startsWith('ei @dua') && unmentioned !== mentioned,
    ':nome: vira emoji, e o Ctrl+Z desfaz o emoji e a menção sem perder o resto',
    JSON.stringify([withEmoji, undone, mentioned, unmentioned]),
  )

  // Colar: endereço por cima de um texto vira link com nome; texto do Word (que vem com uma foto dele) cola como texto.
  await fieldA.fill('veja o vídeo novo')
  await fieldA.evaluate((el) => el.setSelectionRange(5, 12))
  const linkPasted = await paste(fieldA, { 'text/plain': 'https://resenha-teste.invalid/v' })
  const named = await fieldA.inputValue()
  await fieldA.fill('')
  const wordTaken = await paste(fieldA, { 'text/plain': 'Tabela', 'text/html': '<b>Tabela</b>' }, 'image.png')
  const wordUploads = await a.page.locator('.composer .upload').count()
  const dropTaken = await fieldA.evaluate((el) => {
    const transfer = new DataTransfer()
    transfer.setData('text/plain', 'arrastado')
    const event = new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true })
    el.dispatchEvent(event)
    return event.defaultPrevented
  })
  check(
    linkPasted && named === 'veja [o vídeo](https://resenha-teste.invalid/v) novo' && !wordTaken && wordUploads === 0 && !dropTaken,
    'colar um endereço em cima do texto faz o link; texto do Word e texto arrastado entram como texto',
    `${named} · ${wordTaken}/${wordUploads}/${dropTaken}`,
  )

  // Sair da conversa e voltar: o texto e o anexo continuam na caixa.
  await fieldA.fill('rascunho')
  await a.page.locator('.composer input[type=file]').setInputFiles({ name: 'fica.txt', mimeType: 'text/plain', buffer: Buffer.from('x') })
  await a.page.getByRole('button', { name: 'Início', exact: true }).click({ force: true })
  await fieldA.waitFor({ state: 'detached', timeout: 5000 })
  await a.page.getByRole('button', { name: 'Turma', exact: true }).click({ force: true })
  await fieldA.waitFor({ timeout: 5000 })
  const kept = await a.page.locator('.composer .upload', { hasText: /fica\.txt\s*1 B/ }).waitFor({ timeout: 5000 }).then(() => true, () => false)
  const draft = await fieldA.inputValue()
  if (kept) await a.page.locator('.composer .upload .remove').click({ force: true })
  await fieldA.fill('')
  check(kept && draft === 'rascunho', 'sair da conversa e voltar guarda o texto e o anexo que ainda não foi enviado', `${kept}/${draft}`)

  // Nome escrito inteiro, sem escolher na lista, menciona do mesmo jeito.
  await fieldA.fill('@duarte, chega aí')
  await fieldA.press('Enter')
  const typed = await b.page.locator('article.mentioned', { hasText: 'chega aí' }).waitFor({ timeout: 5000 }).then(() => true, () => false)
  check(typed, '"@duarte" escrito inteiro menciona, mesmo sem escolher na lista')

  // Dois anexos e Enter na hora: a mensagem sai quando eles terminam, na ordem em que foram anexados.
  const [big, small] = [await noise(a.page, 1400), await noise(a.page, 16)]
  await a.page.locator('.composer input[type=file]').setInputFiles([
    { name: 'primeira.png', mimeType: 'image/png', buffer: Buffer.from(big, 'base64') },
    { name: 'segunda.png', mimeType: 'image/png', buffer: Buffer.from(small, 'base64') },
  ])
  const pending = await a.page.locator('.composer .upload .veil').count()
  await fieldA.press('Enter')
  const sent = b.page.locator('article', { has: b.page.locator('img[alt^="segunda"]') })
  const arrived = await sent.waitFor({ timeout: 20_000 }).then(() => true, () => false)
  const order = arrived ? await sent.locator('.image img').evaluateAll((list) => list.map((el) => el.alt.split('.')[0])) : []
  check(pending > 0 && order.join(' ') === 'primeira segunda', 'Enter com a imagem ainda subindo envia quando ela termina, na ordem anexada', `${pending} subindo · ${order.join(' ')}`)

  // O foco: digitar depois de clicar numa mensagem, e depois de sair da edição.
  await a.page.locator('.scroller article .md').first().click({ force: true })
  const lost = await fieldA.evaluate((el) => document.activeElement !== el)
  await a.page.keyboard.type('voltei')
  const typedAnywhere = await fieldA.inputValue()
  await fieldA.fill('')
  await fieldA.press('ArrowUp')
  const editing = a.page.locator('textarea.edit')
  await editing.waitFor({ timeout: 3000 })
  await editing.press('Escape')
  const back = await fieldA.evaluate((el) => document.activeElement === el)
  check(lost && typedAnywhere === 'voltei' && back, 'digitar com o foco solto cai na caixa de texto, e sair da edição devolve o foco', `${lost}/${typedAnywhere}/${back}`)

  // Editar apagando tudo é apagar a mensagem (com a pergunta de sempre).
  await fieldA.press('ArrowUp')
  await editing.fill('')
  await editing.press('Enter')
  const ask = a.page.getByRole('dialog', { name: 'Apagar mensagem?' })
  const asked = await ask.waitFor({ timeout: 3000 }).then(() => true, () => false)
  if (asked) await ask.getByRole('button', { name: 'Apagar', exact: true }).click()
  const erased = await b.page.locator('article', { hasText: 'chega aí' }).waitFor({ state: 'detached', timeout: 5000 }).then(() => true, () => false)
  check(asked && erased, 'editar e apagar o texto todo pergunta se é pra apagar a mensagem', `${asked}/${erased}`)

  // Bloco de código aberto: o Enter pula linha; fechado, envia. E o limite de anexos avisa em vez de sumir com o resto.
  await fieldA.click()
  await fieldA.pressSequentially('```js')
  await fieldA.press('Enter')
  await fieldA.pressSequentially('let x')
  const open = await fieldA.inputValue()
  await fieldA.fill('')
  await a.page.locator('.composer input[type=file]').setInputFiles(
    Array.from({ length: 12 }, (_, i) => ({ name: `n${i}.txt`, mimeType: 'text/plain', buffer: Buffer.from('x') })),
  )
  const attached = await a.page.locator('.composer .upload').count()
  const warned = await a.page.getByText('Até 10 arquivos por mensagem.').count()
  for (let i = 0; i < attached; i++) await a.page.locator('.composer .upload .remove').first().click({ force: true })
  check(open === '```js\nlet x' && attached === 10 && warned === 1, 'Enter dentro de um ``` aberto pula linha, e passar de 10 anexos avisa', `${JSON.stringify(open)} · ${attached}/${warned}`)
}
