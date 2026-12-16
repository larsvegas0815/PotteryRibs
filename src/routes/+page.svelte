<script lang="ts">
  // Placeholder start page: lists and creates collections, to prove the Rust ↔ frontend wiring.
  // The real collection view and the 2D editor come next.
  import { onMount } from 'svelte';
  import { api, type Collection } from '$lib/api';
  import { t } from '$lib/i18n';

  let collections = $state<Collection[]>([]);
  let newName = $state('');
  let error = $state<string | null>(null);

  async function load() {
    try {
      collections = await api.listCollections();
    } catch (e) {
      error = String(e);
    }
  }

  async function create(event: SubmitEvent) {
    event.preventDefault();
    if (!newName.trim()) return;
    try {
      await api.createCollection(newName);
      newName = '';
      await load();
    } catch (e) {
      error = String(e);
    }
  }

  onMount(load);
</script>

<main>
  <h1>{$t('collections.title')}</h1>

  {#if error}
    <p class="error">{$t('common.error', { message: error })}</p>
  {/if}

  {#if collections.length === 0}
    <p class="muted">{$t('collections.empty')}</p>
  {:else}
    <ul>
      {#each collections as c (c.id)}
        <li>
          <span>{c.name}</span>
          <span class="muted">{$t('collections.forms', { n: c.formCount })}</span>
        </li>
      {/each}
    </ul>
  {/if}

  <form onsubmit={create}>
    <input bind:value={newName} placeholder={$t('collections.namePlaceholder')} />
    <button type="submit">{$t('common.create')}</button>
  </form>
</main>

<style>
  :global(body) {
    margin: 0;
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    color: #2b2b2b;
    background: #f6f3ef;
  }
  main {
    max-width: 640px;
    margin: 0 auto;
    padding: 2rem 1.5rem;
  }
  ul {
    list-style: none;
    padding: 0;
  }
  li {
    display: flex;
    justify-content: space-between;
    padding: 0.6rem 0;
    border-bottom: 1px solid #e2dcd4;
  }
  .muted {
    color: #8a8178;
  }
  .error {
    color: #b3261e;
  }
  form {
    display: flex;
    gap: 0.5rem;
    margin-top: 1.5rem;
  }
  input {
    flex: 1;
    padding: 0.5rem;
  }
</style>
