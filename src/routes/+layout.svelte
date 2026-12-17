<script lang="ts">
  import { onMount } from 'svelte';
  import { api } from '$lib/api';
  import { locale, type Locale } from '$lib/i18n';
  import UpdateDialog from '$lib/components/UpdateDialog.svelte';

  let { children } = $props();

  // no browser context menu (Reload, Inspect Element) except where text can be copied and pasted
  function onContextMenu(e: MouseEvent) {
    const el = e.target as HTMLElement;
    if (el.closest('input, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
  }

  onMount(async () => {
    try {
      const saved = await api.getSetting('locale');
      if (saved === 'en' || saved === 'de') locale.set(saved as Locale);
    } catch {
      // not in the app (e.g. tests): keep the system language
    }
  });
</script>

<svelte:window oncontextmenu={onContextMenu} />

{@render children()}

<UpdateDialog />

<style>
  :global(:root) {
    --bg: #f6f3ef;
    --panel: #fbfaf8;
    --line: #e2dcd4;
    --text: #2b2b2b;
    --muted: #8a8178;
    --accent: #2f6f8f;
    --error: #b3261e;
    color-scheme: light;
  }
  :global(body) {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    font-size: 15px;
    color: var(--text);
    background: var(--bg);
  }
  :global(button),
  :global(select),
  :global(input) {
    font: inherit;
  }
  :global(button) {
    padding: 0.35rem 0.8rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: white;
    color: var(--text);
    cursor: pointer;
  }
  :global(button:disabled) {
    opacity: 0.4;
    cursor: default;
  }
  :global(button.primary) {
    background: var(--accent);
    border-color: var(--accent);
    color: white;
  }
  :global(input:not([type='checkbox'])),
  :global(select) {
    padding: 0.3rem 0.45rem;
    border: 1px solid var(--line);
    border-radius: 6px;
    background: white;
  }
  :global(.muted) {
    color: var(--muted);
  }
  :global(.error) {
    color: var(--error);
    padding: 0 1rem;
  }
</style>
