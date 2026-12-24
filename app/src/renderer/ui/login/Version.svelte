<script lang="ts">
  import { client } from '../../lib/client.svelte'
  import { m } from '../../lib/i18n.svelte'

  /**
   * Pé da tela de entrada: a versão instalada e, se saiu outra, como atualizar. É o único lugar
   * que avisa antes do login (quem reinstala de um instalador antigo pode não conseguir entrar).
   */
  const update = $derived(client.update)
  const t = $derived(m.settings.app.updates)

  const text = $derived.by(() => {
    if (update.status === 'checking') return t.checking
    if (update.status === 'available') return t.available(update.version)
    if (update.status === 'downloading') return t.downloading(update.version, update.percent)
    if (update.status === 'ready') return t.ready(update.version)
    if (update.status === 'installing') return t.installing
    return null
  })
  const action = $derived.by(() => {
    if (update.status === 'available') return { label: t.download, run: () => window.resenha.update.download() }
    if (update.status === 'ready') return { label: t.install, run: () => client.installUpdate() }
    // Não achou o servidor das versões (sem internet na hora de abrir): dá pra tentar de novo.
    if (update.status === 'error') return { label: t.check, run: () => window.resenha.update.check() }
    return null
  })
</script>

{#if client.platform}
  <p class="version" class:news={text || action} role="status">
    <span>Resenha {client.platform.version}</span>
    {#if text}<span>{text}</span>{/if}
    {#if action}<button type="button" onclick={action.run}>{action.label}</button>{/if}
  </p>
{/if}

<style>
  /* Só a versão: no pé da janela, dentro da margem (o cartão de criar conta já ocupa a altura toda). */
  .version {
    position: absolute;
    bottom: 4px;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: center;
    gap: 4px 10px;
    max-width: 400px;
    color: var(--fg-3);
    font-size: var(--text-xs);
  }

  /* Tem versão nova: vem pra baixo do cartão, onde a pessoa está olhando. */
  .version.news {
    position: static;
    font-size: var(--text-sm);
  }

  button {
    color: var(--accent-fg);
    font-weight: 600;
  }

  button:hover {
    text-decoration: underline;
  }
</style>
