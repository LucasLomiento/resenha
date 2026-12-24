<script lang="ts">
  import { onMount } from 'svelte'
  import type { Message } from '../../../../../shared/protocol'
  import { formatStamp } from '../../lib/format'
  import { m } from '../../lib/i18n.svelte'
  import { openProfile } from '../../lib/ui.svelte'
  import { Avatar, Button, EmptyState, IconButton, Popover, Spinner } from '../kit'
  import Markdown from './Markdown.svelte'
  import type { ChatTarget } from './target.svelte'
  import { attachmentLabel } from '../../lib/voice-note'

  let {
    target,
    anchor,
    onjump,
    onclose,
  }: { target: ChatTarget; anchor: HTMLElement; onjump: (messageId: string) => void; onclose: () => void } = $props()

  let pins = $state<Message[] | null>(null)
  let failed = $state(false)
  const t = $derived(m.chat.pins)

  onMount(async () => {
    try {
      pins = (await target.guild?.pins(target.id)) ?? []
    } catch {
      failed = true
    }
  })

  /** As fixadas mudam enquanto o painel está aberto (alguém desafixa): acompanha pelo chat. */
  const live = $derived(
    pins?.filter((p) => target.messages.find((msg) => msg.id === p.id)?.pinned !== false) ?? null,
  )

  /** Como na conversa (o link da fixada abre daqui, sem precisar ir até a mensagem). */
  const names = $derived({ ...target.names, openUser: (id: string, at: HTMLElement) => openProfile(id, target.guild?.id ?? null, at) })
</script>

<!-- Fixadas do canal: abre pelo alfinete do cabeçalho. -->
<Popover {anchor} placement="bottom-end" width={380} label={t.label} {onclose}>
  <div class="pins">
    <header>
      <span>{t.title}</span>
      {#if live}<span class="count">{live.length}</span>{/if}
    </header>
    <div class="list">
      {#if failed}
        <p class="note">{t.failed}</p>
      {:else if !live}
        <div class="note"><Spinner size={16} /></div>
      {:else if live.length === 0}
        <EmptyState icon="pin" title={t.emptyTitle} description={t.emptyDescription} />
      {:else}
        {#each live as message (message.id)}
          <div class="pin">
            <div class="pin-head">
              <Avatar id={message.authorId} name={target.displayName(message.authorId)} size={24} src={target.avatar(message.authorId)} cutout="var(--bg-raised)" />
              <span class="name" style:color={target.color(message.authorId)}>{target.displayName(message.authorId)}</span>
              <span class="time">{formatStamp(message.createdAt)}</span>
              <span class="pin-actions">
                <Button size="sm" variant="ghost" onclick={() => onjump(message.id)}>{t.jump}</Button>
                {#if target.canPin}
                  <IconButton
                    icon="pin-off"
                    label={t.unpin}
                    size="sm"
                    onclick={() => {
                      target.pin(message.id, false)
                      pins = pins?.filter((p) => p.id !== message.id) ?? null
                    }}
                  />
                {/if}
              </span>
            </div>
            {#if message.content}<div class="text"><Markdown content={message.content} {names} /></div>{/if}
            {#if message.attachments.length}<span class="attachment">{attachmentLabel(message.attachments[0]).replace(/^📎 /, '')}</span>{/if}
          </div>
        {/each}
      {/if}
    </div>
  </div>
</Popover>

<style>
  header {
    display: flex;
    align-items: center;
    gap: 8px;
    height: 48px;
    padding: 0 16px;
    border-bottom: 1px solid var(--line);
    font-weight: 600;
  }

  .count {
    min-width: 20px;
    height: 20px;
    padding: 0 6px;
    border-radius: var(--r-full);
    background: rgb(255 255 255 / 0.08);
    color: var(--fg-2);
    font-size: var(--text-2xs);
    line-height: 20px;
    text-align: center;
  }

  .list {
    display: flex;
    flex-direction: column;
    gap: 8px;
    max-height: 420px;
    padding: 10px;
    overflow-y: auto;
  }

  .note {
    display: grid;
    place-items: center;
    padding: 24px;
    color: var(--fg-3);
    font-size: var(--text-sm);
  }

  .pin {
    padding: 10px 10px 12px 12px;
    border-radius: var(--r-lg);
    background: rgb(255 255 255 / 0.03);
    box-shadow: inset 0 0 0 1px var(--line);
  }

  .pin-head {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .name {
    color: var(--fg);
    font-size: var(--text-sm);
    font-weight: 600;
  }

  .time {
    flex: 1;
    color: var(--fg-3);
    font-size: var(--text-xs);
  }

  .pin-actions {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .text {
    max-height: calc(4 * 1.5 * var(--text-sm));
    margin: 6px 0 0 32px;
    overflow: hidden;
  }

  .text :global(.md),
  .text :global(.heading) {
    margin: 0;
    color: var(--fg-2);
    font-size: var(--text-sm);
  }

  .attachment {
    display: inline-block;
    margin: 6px 0 0 32px;
    color: var(--accent-fg);
    font-size: var(--text-xs);
  }
</style>
