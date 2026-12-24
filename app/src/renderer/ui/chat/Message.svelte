<script lang="ts">
  import { MAX_MESSAGE_LENGTH, type Attachment, type Embed, type Message } from '../../../../../shared/protocol'
  import { client } from '../../lib/client.svelte'
  import { formatFull, formatSize, formatStamp, formatTime } from '../../lib/format'
  import { m } from '../../lib/i18n.svelte'
  import { copyText, plainText } from '../../lib/markdown'
  import { badgeOf, nameStyle } from '../../lib/profile'
  import { confirmAction, openProfile, ui } from '../../lib/ui.svelte'
  import { memberMenu } from '../guild/memberMenu'
  import { Avatar, Button, UserBadge, Icon, IconButton, Kbd, Menu, tooltip, type MenuItem } from '../kit'
  import EmojiPicker from './EmojiPicker.svelte'
  import Markdown from './Markdown.svelte'
  import PollCard from './PollCard.svelte'
  import VoicePlayer from './VoicePlayer.svelte'
  import { toEditable, toRaw } from './mentions'
  import type { ChatTarget } from './target.svelte'

  let {
    message,
    target,
    grouped,
    highlighted = false,
    today,
    onreply,
    onjump,
    onedited,
  }: {
    message: Message
    target: ChatTarget
    grouped: boolean
    /** Acabou de pular pra ela (busca, fixadas, resposta). */
    highlighted?: boolean
    /** O dia de hoje (`toDateString`), pro "Ontem" do horário. */
    today: string
    onreply: (message: Message) => void
    onjump: (messageId: string) => void
    /** Salvou ou cancelou a edição: o foco volta pra caixa de texto. */
    onedited: () => void
  } = $props()

  const meId = $derived(client.me?.id ?? '')
  const mine = $derived(message.authorId === meId)
  const name = $derived(target.displayName(message.authorId))
  const color = $derived(target.color(message.authorId))
  const author = $derived(target.profile(message.authorId))
  const authorName = $derived(nameStyle(author))
  /** Mouse em cima: a foto animada e a moldura se mexem (paradas no resto do tempo). */
  let hovered = $state(false)
  const mentioned = $derived(!mine && target.mentionsMe(message))
  const canDelete = $derived(mine || target.canManage)
  /** A pergunta de uma enquete não se edita (quem votou, votou naquela). */
  const canEdit = $derived(mine && !!message.content && !message.poll)
  const t = $derived(m.chat.message)
  /** Celular: o Enter do teclado pula linha também ao editar, e salvar/cancelar viram botões. */
  const mobile = $derived(!!client.platform?.mobile)

  const IMAGE = /^image\/(png|jpe?g|gif|webp|avif|bmp)$/
  const VIDEO = /^video\/(mp4|webm|ogg)$/
  const AUDIO = /^audio\//

  /** Imagens que não abriram (arquivo estragado, link vencido): viram cartão de arquivo, ou somem na prévia de link. */
  let broken = $state<Record<string, boolean>>({})

  // ---------- Editar ----------

  let editing = $state(false)
  let draft = $state('')
  let draftTokens = new Map<string, string>()

  export function startEdit() {
    const editable = toEditable(message.content, target.names)
    draft = editable.text
    draftTokens = editable.tokens
    editing = true
  }

  function saveEdit() {
    const content = toRaw(draft.trim(), draftTokens, (sigil, name) => target.resolve(sigil, name))
    if (content.length > MAX_MESSAGE_LENGTH) return client.toast(m.chat.composer.tooLong(MAX_MESSAGE_LENGTH))
    // Sem conexão, a edição continua aberta: fechar perdia o que foi escrito.
    if (content !== message.content && (content || message.attachments.length) && !target.edit(message.id, content)) return
    stopEdit()
    // Apagou o texto todo: é apagar a mensagem (pergunta antes).
    if (!content && !message.attachments.length) remove()
  }

  function stopEdit() {
    editing = false
    onedited()
  }

  function editKey(event: KeyboardEvent) {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !mobile) {
      event.preventDefault()
      saveEdit()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      stopEdit()
    }
  }

  function autofocus(node: HTMLTextAreaElement) {
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
    node.style.height = `${Math.min(node.scrollHeight, 320)}px`
  }

  // ---------- Ações ----------

  /** Shift + clique apaga direto, sem perguntar. */
  function remove(event?: MouseEvent) {
    const run = () => target.remove(message.id)
    if (event?.shiftKey) return run()
    confirmAction({ title: t.deleteTitle, description: t.deleteDescription, confirm: t.deleteConfirm, onconfirm: run })
  }

  function toggleReaction(emoji: string) {
    const on = !message.reactions.find((r) => r.emoji === emoji)?.userIds.includes(meId)
    target.react(message.id, emoji, on)
  }

  let pickerAnchor = $state<HTMLElement | { x: number; y: number } | null>(null)
  let menu = $state<{ items: MenuItem[]; anchor: HTMLElement | { x: number; y: number } } | null>(null)

  /** `anchor`: onde o menu abriu (o "Reagir" abre o seletor ali; o menu já fechou quando o item roda). */
  function moreItems(anchor: HTMLElement | { x: number; y: number }): MenuItem[] {
    const items: MenuItem[] = []
    if (target.canReact) items.push({ label: t.react, icon: 'emoji-plus', onselect: () => (pickerAnchor = anchor) })
    if (target.canSend) items.push({ label: t.reply, icon: 'reply', onselect: () => onreply(message) })
    if (canEdit) items.push({ label: m.common.edit, icon: 'pencil', onselect: startEdit })
    if (target.canPin) {
      items.push({ label: message.pinned ? t.unpin : t.pin, icon: message.pinned ? 'pin-off' : 'pin', onselect: () => target.pin(message.id, !message.pinned) })
    }
    if (message.content) {
      items.push({
        label: t.copyText,
        icon: 'copy',
        onselect: () => navigator.clipboard.writeText(copyText(message.content, mentionNames())),
      })
    }
    if (canDelete) {
      items.push({ kind: 'separator' })
      items.push({ label: t.delete, icon: 'trash', danger: true, onselect: () => remove() })
    }
    return items
  }

  function openAuthor(anchor: HTMLElement) {
    openProfile(message.authorId, target.guild?.id ?? null, anchor)
  }

  function authorMenu(event: MouseEvent) {
    if (!target.guild) return
    event.preventDefault()
    // O menu da mensagem (no <article>) não pode abrir por cima do da pessoa.
    event.stopPropagation()
    menu = { items: memberMenu(target.guild, message.authorId, { x: event.clientX, y: event.clientY }), anchor: { x: event.clientX, y: event.clientY } }
  }

  /** `image`: clicou em cima dela (copiar e baixar vêm antes do resto). */
  function messageMenu(event: MouseEvent, image?: Attachment) {
    // Texto selecionado ou link: deixa o menu do sistema (copiar, abrir).
    if (window.getSelection()?.toString() || (event.target as HTMLElement).closest('a, textarea')) return
    event.preventDefault()
    event.stopPropagation()
    const anchor = { x: event.clientX, y: event.clientY }
    const items: MenuItem[] = image
      ? [
          // No celular não dá pra copiar imagem pelo navegador.
          ...(mobile ? [] : [{ label: t.copyImage, icon: 'copy', onselect: () => void copyImage(image) } as const]),
          { label: t.download, icon: 'download', onselect: () => void window.resenha.download(url(image.url)) },
          { kind: 'separator' },
        ]
      : []
    menu = { items: [...items, ...moreItems(anchor)], anchor }
  }

  /** Vai como PNG, o único formato de imagem que a área de transferência aceita. */
  async function copyImage(image: Attachment) {
    try {
      const bitmap = await createImageBitmap(await (await fetch(url(image.url))).blob())
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      canvas.getContext('2d')!.drawImage(bitmap, 0, 0)
      bitmap.close()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': await canvas.convertToBlob() })])
    } catch (err) {
      console.error('[chat] não copiou a imagem', err)
      client.toast(t.copyImageFailed)
    }
  }

  const url = (path: string) => client.api?.url(path) ?? path

  /** Nomes das menções: a que não tem nome vira "cargo" ou "canal". */
  function mentionNames() {
    return {
      user: target.names.user,
      role: (id: string) => target.names.role(id)?.name ?? m.chat.mention.role,
      channel: (id: string) => target.names.channel(id)?.name ?? m.chat.mention.channel,
    }
  }

  /** Texto puro (resumo da resposta). */
  function plain(content: string): string {
    return plainText(content, mentionNames())
  }

  /** Com o tamanho conhecido, o espaço fica reservado antes de a imagem chegar. */
  function ratio(a: Attachment): string | null {
    return a.width && a.height ? `${a.width} / ${a.height}` : null
  }

  function fitWidth(a: Attachment, maxWidth: number, maxHeight: number): string | null {
    if (!a.width || !a.height) return null
    const scale = Math.min(1, maxWidth / a.width, maxHeight / a.height)
    return `${Math.max(1, Math.round(a.width * scale))}px`
  }

  function openImage(a: Attachment) {
    ui.lightbox = { url: url(a.url), name: a.name }
  }

  function embedImage(embed: Embed): string | null {
    return embed.image ? url(embed.image) : null
  }

  /** Nome de quem escreveu a mensagem respondida (ou "alguém" se ela foi apagada). */
  const replyName = $derived(message.replyTo?.authorId ? target.displayName(message.replyTo.authorId) : null)
</script>

<article
  class:grouped
  class:editing
  class:mentioned
  class:highlighted
  class:has-reply={!!message.replyTo}
  data-message-id={message.id}
  oncontextmenu={messageMenu}
  onpointerenter={() => (hovered = true)}
  onpointerleave={() => (hovered = false)}
>
  {#if message.replyTo}
    {@const ref = message.replyTo}
    <button class="reply" onclick={() => ref.authorId && onjump(ref.id)} disabled={!ref.authorId}>
      <span class="spine" aria-hidden="true"></span>
      {#if ref.authorId}
        <Avatar id={ref.authorId} name={replyName ?? '?'} size={16} src={target.avatar(ref.authorId)} />
        <span class="reply-name" style:color={target.color(ref.authorId)}>{replyName}</span>
        <span class="reply-text">
          {ref.content ? plain(ref.content) : t.replyAttachment}
        </span>
      {:else}
        <span class="reply-text gone">{t.replyDeleted}</span>
      {/if}
    </button>
  {/if}

  <div class="line">
    <div class="gutter">
      {#if grouped}
        <time class="time-hover tabular" use:tooltip={formatFull(message.createdAt)}>{formatTime(message.createdAt)}</time>
      {:else}
        <button class="avatar-button" aria-label={t.profileOf(name)} onclick={(e) => openAuthor(e.currentTarget)} oncontextmenu={authorMenu}>
          <Avatar
            id={message.authorId}
            {name}
            size={36}
            src={target.avatar(message.authorId)}
            animated={target.animatedAvatar(message.authorId)}
            decoration={author?.deleted ? null : author?.style?.decoration}
            play={hovered}
            cutout="var(--bg-panel)"
          />
        </button>
      {/if}
    </div>

    <div class="body">
      {#if !grouped}
        <div class="head">
          <button class="author" style:color onclick={(e) => openAuthor(e.currentTarget)} oncontextmenu={authorMenu}
            ><span class={authorName.class} style={authorName.style}>{name}</span></button
          >
          <UserBadge badge={badgeOf(author)} size={15} />
          <time class="stamp" use:tooltip={formatFull(message.createdAt)}>{formatStamp(message.createdAt, new Date(today))}</time>
          {#if message.pinned}<span class="pin" use:tooltip={t.pinned}><Icon name="pin" size={12} /></span>{/if}
        </div>
      {/if}

      {#if editing}
        <textarea class="edit" bind:value={draft} onkeydown={editKey} use:autofocus rows="1" aria-label={t.editLabel} data-own-escape
          oninput={(e) => {
            e.currentTarget.style.height = 'auto'
            e.currentTarget.style.height = `${Math.min(e.currentTarget.scrollHeight, 320)}px`
          }}
        ></textarea>
        {#if mobile}
          <div class="edit-actions">
            <Button size="sm" variant="ghost" onclick={stopEdit}>{m.common.cancel}</Button>
            <Button size="sm" variant="primary" onclick={saveEdit}>{m.common.save}</Button>
          </div>
        {:else}
          <div class="edit-hint">
            <span><Kbd keys="Enter" /> {t.editSave}</span>
            <span><Kbd keys="Esc" /> {t.editCancel}</span>
          </div>
        {/if}
      {:else if message.poll}
        <svelte:boundary onerror={(err) => console.error('[chat] a enquete não desenhou', message.id, err)}>
          <PollCard {message} {target} />
          {#snippet failed()}<div class="content"><span class="plain selectable">{message.content}</span></div>{/snippet}
        </svelte:boundary>
      {:else if message.content}
        <div class="content">
          <!-- Se o desenho de uma mensagem falhar, ela aparece como texto puro e o resto do canal continua de pé. -->
          <svelte:boundary onerror={(err) => console.error('[chat] a mensagem não desenhou', message.id, err)}>
            <Markdown content={message.content} names={{ ...target.names, openUser: (id, anchor) => openProfile(id, target.guild?.id ?? null, anchor) }} />
            {#snippet failed()}<span class="plain selectable">{message.content}</span>{/snippet}
          </svelte:boundary>
          {#if message.editedAt}<span class="edited" use:tooltip={formatFull(message.editedAt)}>{t.edited}</span>{/if}
          {#if grouped && message.pinned}<span class="pin inline" use:tooltip={t.pinned}><Icon name="pin" size={12} /></span>{/if}
        </div>
      {/if}

      {#each message.attachments as a (a.id)}
        {#if IMAGE.test(a.type) && !broken[a.id]}
          <button class="image" aria-label={t.openImage(a.name)} onclick={() => openImage(a)} oncontextmenu={(e) => messageMenu(e, a)} style:aspect-ratio={ratio(a)} style:width={fitWidth(a, 420, 320)}>
            <img src={url(a.url)} alt={a.name} loading="lazy" draggable="false" onerror={() => (broken[a.id] = true)} />
          </button>
        {:else if AUDIO.test(a.type)}
          <VoicePlayer id={a.id} name={a.name} size={a.size} src={url(a.url)} />
        {:else if VIDEO.test(a.type)}
          <!-- svelte-ignore a11y_media_has_caption -->
          <video class="video" src={url(a.url)} controls preload="metadata" style:aspect-ratio={ratio(a)} style:width={fitWidth(a, 480, 320)}></video>
        {:else}
          <div class="file">
            <span class="file-icon"><Icon name="file" size={20} /></span>
            <div class="file-info">
              <span class="file-name" title={a.name}>{a.name}</span>
              <span class="file-size">{formatSize(a.size)}</span>
            </div>
            <IconButton icon="download" label={t.download} onclick={() => window.resenha.download(url(a.url))} />
          </div>
        {/if}
      {/each}

      <!-- Pela posição: duas prévias podem ter o mesmo endereço (o link escrito de dois jeitos). -->
      {#each message.embeds as embed, i (i)}
        {@const image = broken[embed.url] ? null : embedImage(embed)}
        {#if image || embed.title || embed.description}
          <div class="embed" class:only-image={!embed.title && !embed.description}>
            {#if embed.title || embed.description}
              <span class="site">{embed.siteName}</span>
              {#if embed.title}<a class="embed-title" href={embed.url} target="_blank" rel="noreferrer noopener">{embed.title}</a>{/if}
              {#if embed.description}<p>{embed.description}</p>{/if}
            {/if}
            {#if image}
              <a class="embed-image" href={embed.url} target="_blank" rel="noreferrer noopener" aria-label={embed.title || embed.siteName}>
                <img src={image} alt="" loading="lazy" draggable="false" onerror={() => (broken[embed.url] = true)} />
              </a>
            {/if}
          </div>
        {/if}
      {/each}

      {#if message.reactions.length}
        <div class="reactions">
          {#each message.reactions as reaction (reaction.emoji)}
            {@const me = reaction.userIds.includes(meId)}
            <button
              class="reaction"
              class:me
              aria-pressed={me}
              aria-label="{reaction.emoji} {reaction.userIds.length}"
              use:tooltip={t.reactors(
                reaction.userIds
                  .slice(0, 8)
                  .map((id) => target.displayName(id))
                  .join(', '),
                Math.max(0, reaction.userIds.length - 8),
              )}
              disabled={!me && !target.canReact && !target.canSend}
              onclick={() => toggleReaction(reaction.emoji)}
            >
              <span class="emoji">{reaction.emoji}</span>
              <span class="count">{reaction.userIds.length}</span>
            </button>
          {/each}
          {#if target.canReact}
            <button class="reaction add" aria-label={t.react} onclick={(e) => (pickerAnchor = e.currentTarget)}><Icon name="emoji-plus" size={16} /></button>
          {/if}
        </div>
      {/if}
    </div>
  </div>

  {#if !editing}
    <div class="actions" class:open={!!pickerAnchor || !!menu}>
      {#if target.canReact}
        <IconButton icon="emoji-plus" label={t.react} size="sm" onclick={(e) => (pickerAnchor = e.currentTarget)} />
      {/if}
      {#if target.canSend}
        <IconButton icon="reply" label={t.reply} size="sm" onclick={() => onreply(message)} />
      {/if}
      {#if canEdit}
        <IconButton icon="pencil" label={m.common.edit} size="sm" onclick={startEdit} />
      {:else if target.canPin}
        <IconButton icon={message.pinned ? 'pin-off' : 'pin'} label={message.pinned ? t.unpin : t.pin} size="sm" onclick={() => target.pin(message.id, !message.pinned)} />
      {/if}
      <IconButton
        icon="ellipsis"
        label={m.common.more}
        size="sm"
        onclick={(e) => {
          const anchor = e.currentTarget as HTMLElement
          menu = { items: moreItems(anchor), anchor }
        }}
      />
    </div>
  {/if}
</article>

{#if pickerAnchor}
  <EmojiPicker
    anchor={pickerAnchor}
    placement="left-start"
    onpick={(emoji) => {
      pickerAnchor = null
      if (!message.reactions.find((r) => r.emoji === emoji)?.userIds.includes(meId)) target.react(message.id, emoji, true)
    }}
    onclose={() => (pickerAnchor = null)}
  />
{/if}

{#if menu}
  <Menu items={menu.items} anchor={menu.anchor} placement="bottom-end" width={220} onclose={() => (menu = null)} />
{/if}

<style>
  /* Mensagem que não deu pra desenhar: o texto como foi escrito. */
  .plain {
    color: #e4e4e8;
    font-size: var(--text-lg);
    line-height: 1.5;
    overflow-wrap: anywhere;
    white-space: pre-wrap;
  }

  /* Recuada 8 px dos dois lados, com cantos: o hover vira um cartão, não uma faixa de ponta a ponta. */
  article {
    position: relative;
    margin: 14px 8px 0;
    padding: 4px 12px;
    border-radius: 12px;
    transition: background-color var(--t-fast) var(--ease);
  }

  article.grouped {
    margin-top: 0;
    padding-top: 1px;
    padding-bottom: 1px;
  }

  article:hover,
  article.editing {
    background: rgb(var(--tint-rgb) / 0.028);
  }

  /* Me mencionaram: a linha ganha a cor do acento e uma barra na borda. */
  /* Fundo neutro e uma barra reta azul na borda (com o canto arredondado, a sombra entortava). */
  article.mentioned {
    background: rgb(var(--tint-rgb) / 0.035);
  }

  article.mentioned:hover {
    background: rgb(var(--tint-rgb) / 0.055);
  }

  article.mentioned::before {
    content: '';
    position: absolute;
    top: 6px;
    bottom: 6px;
    left: 0;
    width: 3px;
    border-radius: 0 3px 3px 0;
    background: var(--accent);
  }

  /* Pulou pra ela: pisca o fundo uma vez. */
  article.highlighted {
    animation: flash 1.6s var(--ease);
  }

  @keyframes flash {
    0%,
    40% {
      background: var(--yellow-soft);
    }
    100% {
      background: transparent;
    }
  }

  .reply {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    height: 20px;
    max-width: calc(100% - 50px);
    margin: 0 0 2px 50px;
    color: var(--fg-3);
    font-size: var(--text-sm);
    text-align: left;
  }

  .reply:not(:disabled):hover .reply-text {
    color: var(--fg-2);
  }

  .spine {
    position: absolute;
    left: -32px;
    top: 9px;
    width: 26px;
    height: 12px;
    border-top: 2px solid var(--line-strong);
    border-left: 2px solid var(--line-strong);
    border-top-left-radius: 8px;
  }

  .reply-name {
    color: var(--fg-2);
    font-weight: 600;
    white-space: nowrap;
  }

  .reply-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    transition: color var(--t-fast) var(--ease);
  }

  .reply-text.gone {
    font-style: italic;
  }

  .line {
    display: flex;
    gap: 14px;
  }

  .gutter {
    display: flex;
    justify-content: center;
    flex: none;
    width: 36px;
    padding-top: 2px;
  }

  .avatar-button {
    display: flex;
    height: fit-content;
    border-radius: 50%;
  }

  .avatar-button:active {
    transform: translateY(1px);
  }

  /* Sempre numa linha: "9:58 PM" (inglês) não cabe nos 36 px da coluna e quebrava em duas,
     esticando a mensagem; passa um pouco pros lados, centrado. */
  .time-hover {
    visibility: hidden;
    color: var(--fg-3);
    font-size: 10px;
    line-height: 22px;
    white-space: nowrap;
  }

  article:hover .time-hover {
    visibility: visible;
  }

  .body {
    flex: 1;
    min-width: 0;
  }

  .head {
    display: flex;
    align-items: baseline;
    gap: 8px;
    margin-bottom: 1px;
  }

  .author {
    color: var(--fg);
    font-size: var(--text-md);
    font-weight: 600;
  }

  .author:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .stamp {
    color: var(--fg-3);
    font-size: var(--text-xs);
    font-variant-numeric: tabular-nums;
  }

  .pin {
    display: inline-flex;
    align-self: center;
    color: var(--fg-3);
  }

  .pin.inline {
    margin-left: 6px;
    vertical-align: middle;
  }

  .content {
    position: relative;
  }

  .content :global(.md) {
    display: inline;
  }

  .content :global(.md > p:last-child) {
    display: inline;
  }

  .edited {
    margin-left: 6px;
    color: var(--fg-3);
    font-size: var(--text-xs);
  }

  .edit {
    width: 100%;
    margin-top: 2px;
    padding: 10px 12px;
    border: 0;
    border-radius: var(--r-lg);
    background: var(--bg-input);
    box-shadow: inset 0 0 0 1px var(--accent-line);
    color: var(--fg);
    font-size: var(--text-lg);
    line-height: 1.5;
    resize: none;
    outline: none;
    user-select: text;
  }

  .edit-hint {
    display: flex;
    align-items: center;
    gap: 16px;
    margin-top: 6px;
    color: var(--fg-3);
    font-size: var(--text-xs);
  }

  .edit-actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 8px;
  }

  .edit-hint span {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }

  .image {
    display: block;
    margin-top: 6px;
    max-width: min(420px, 100%);
    border-radius: var(--r-lg);
    overflow: hidden;
    box-shadow: 0 0 0 1px var(--line);
    transition: box-shadow var(--t-fast) var(--ease);
  }

  .image:hover {
    box-shadow: 0 0 0 1px var(--line-strong);
  }

  .image img {
    display: block;
    width: 100%;
    height: 100%;
    max-height: 320px;
    object-fit: contain;
    background: var(--bg-input);
  }

  .video {
    display: block;
    margin-top: 6px;
    max-width: min(480px, 100%);
    max-height: 320px;
    border-radius: var(--r-lg);
    background: #000;
  }

  .file {
    display: flex;
    align-items: center;
    gap: 12px;
    max-width: 400px;
    margin-top: 6px;
    padding: 10px 8px 10px 10px;
    border-radius: var(--r-lg);
    background: var(--bg-raised);
    box-shadow: 0 0 0 1px var(--line);
  }

  .file-icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 40px;
    height: 40px;
    border-radius: var(--r-lg);
    background: var(--accent-soft);
    color: var(--accent-fg);
  }

  .file-info {
    flex: 1;
    min-width: 0;
    display: flex;
    flex-direction: column;
  }

  .file-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--fg);
    font-weight: 500;
  }

  .file-size {
    color: var(--fg-3);
    font-size: var(--text-xs);
  }

  .embed {
    display: flex;
    flex-direction: column;
    gap: 4px;
    max-width: 432px;
    margin-top: 8px;
    padding: 12px 14px 14px;
    border-radius: var(--r-lg);
    background: var(--bg-raised);
    box-shadow:
      inset 3px 0 0 var(--line-strong),
      0 0 0 1px var(--line);
  }

  .embed.only-image {
    padding: 0;
    background: none;
    box-shadow: none;
  }

  .site {
    color: var(--fg-3);
    font-size: var(--text-xs);
  }

  .embed-title {
    color: var(--accent-fg);
    font-weight: 600;
  }

  .embed-title:hover {
    text-decoration: underline;
    text-underline-offset: 2px;
  }

  .embed p {
    display: -webkit-box;
    -webkit-line-clamp: 4;
    line-clamp: 4;
    -webkit-box-orient: vertical;
    overflow: hidden;
    color: var(--fg-2);
    font-size: var(--text-sm);
  }

  .embed-image {
    display: block;
    margin-top: 8px;
    border-radius: var(--r-md);
    overflow: hidden;
  }

  .embed.only-image .embed-image {
    margin-top: 0;
    border-radius: var(--r-lg);
    box-shadow: 0 0 0 1px var(--line);
  }

  .embed-image img {
    display: block;
    width: 100%;
    max-height: 280px;
    object-fit: cover;
    background: var(--bg-input);
  }

  .reactions {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    margin-top: 6px;
  }

  .reaction {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 26px;
    padding: 0 8px;
    border-radius: var(--r-full);
    background: var(--hover);
    box-shadow: inset 0 0 0 1px var(--line);
    color: var(--fg-2);
    font-size: var(--text-sm);
    font-weight: 600;
    transition: background-color var(--t-fast) var(--ease);
  }

  .reaction:hover:not(:disabled) {
    background: var(--selected);
  }

  .reaction.me {
    background: var(--accent-soft);
    box-shadow: inset 0 0 0 1px var(--accent-line);
    color: var(--accent-fg);
  }

  .emoji {
    font-size: 15px;
    line-height: 1;
  }

  .count {
    font-variant-numeric: tabular-nums;
  }

  .reaction.add {
    padding: 0 6px;
    color: var(--fg-3);
    opacity: 0;
    transition: opacity var(--t-fast) var(--ease);
  }

  article:hover .reaction.add,
  .reaction.add:focus-visible {
    opacity: 1;
  }

  .actions {
    position: absolute;
    top: -14px;
    right: 16px;
    z-index: 2;
    display: none;
    gap: 2px;
    padding: 2px;
    border-radius: var(--r-lg);
    background: var(--bg-raised);
    box-shadow:
      0 0 0 1px var(--line-strong),
      var(--shadow-md);
  }

  article:hover .actions,
  .actions:focus-within,
  .actions.open {
    display: flex;
  }
</style>
