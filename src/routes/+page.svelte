<script lang="ts">
  // Collections and their forms.
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { api, type Collection, type StoredForm } from '$lib/api';
  import { locale, t, type Locale } from '$lib/i18n';
  import { fmtNum } from '$lib/format';
  import { parseProfile } from '$lib/formdoc';
  import { defaultProfile, defaultRibSettings } from '$lib/geometry';
  import { defaultGlaze } from '$lib/formdoc';
  import Thumbnail from '$lib/components/Thumbnail.svelte';

  let collections = $state<Collection[]>([]);
  let selectedId = $state<number | null>(null);
  let forms = $state<StoredForm[]>([]);
  let filter = $state('');
  let error = $state<string | null>(null);
  let newCollection = $state<string | null>(null);
  let renaming = $state<{ id: number; name: string } | null>(null);

  const selected = $derived(collections.find((c) => c.id === selectedId) ?? null);
  const shown = $derived(
    forms
      .filter((f) => f.name.toLowerCase().includes(filter.trim().toLowerCase()))
      .map((f) => ({ form: f, profile: parseProfile(f.profile) })),
  );

  onMount(async () => {
    const last = Number(sessionStorage.getItem('collection'));
    await loadCollections(Number.isFinite(last) && last > 0 ? last : null);
  });

  async function run<T>(f: () => Promise<T>): Promise<T | undefined> {
    try {
      error = null;
      return await f();
    } catch (e) {
      error = String(e);
    }
  }

  async function loadCollections(select: number | null = selectedId) {
    await run(async () => {
      collections = await api.listCollections();
      const id = collections.some((c) => c.id === select) ? select : (collections[0]?.id ?? null);
      await selectCollection(id);
    });
  }

  async function selectCollection(id: number | null) {
    selectedId = id;
    filter = '';
    if (id !== null) sessionStorage.setItem('collection', String(id));
    forms = id === null ? [] : ((await run(() => api.listForms(id))) ?? []);
  }

  async function createCollection() {
    const name = newCollection?.trim();
    newCollection = null;
    if (!name) return;
    const id = await run(() => api.createCollection(name));
    if (id !== undefined) await loadCollections(id);
  }

  async function renameCollection() {
    const r = renaming;
    renaming = null;
    if (!r || !r.name.trim()) return;
    await run(() => api.renameCollection(r.id, r.name));
    await loadCollections();
  }

  async function deleteCollection(c: Collection) {
    if (!confirm($t('collections.confirmDelete', { name: c.name }))) return;
    await run(() => api.deleteCollection(c.id));
    await loadCollections(null);
  }

  async function newForm() {
    if (selectedId === null) return;
    const id = await run(() =>
      api.createForm(
        {
          name: $t('forms.untitled'),
          profile: JSON.stringify(defaultProfile()),
          rib: JSON.stringify(defaultRibSettings()),
          glaze: JSON.stringify(defaultGlaze()),
        },
        [selectedId!],
      ),
    );
    if (id !== undefined) await goto(`/form/${id}`);
  }

  async function deleteForm(f: StoredForm) {
    const others = f.collectionIds.length - 1;
    const text = others > 0 ? $t('forms.confirmDeleteShared', { name: f.name, n: others }) : $t('forms.confirmDelete', { name: f.name });
    if (!confirm(text)) return;
    await run(() => api.deleteForm(f.id));
    await loadCollections();
  }

  async function setLocale(l: Locale) {
    locale.set(l);
    await run(() => api.setSetting('locale', l));
  }

  const focus = (el: HTMLInputElement) => {
    el.focus();
    el.select();
  };
</script>

<div class="layout">
  <nav>
    <h1>PotteryRibs</h1>
    <h2>{$t('collections.title')}</h2>
    <ul>
      {#each collections as c (c.id)}
        <li class:active={c.id === selectedId}>
          {#if renaming?.id === c.id}
            <input
              bind:value={renaming.name}
              use:focus
              onkeydown={(e) => {
                if (e.key === 'Enter') renameCollection();
                if (e.key === 'Escape') renaming = null;
              }}
              onblur={renameCollection}
            />
          {:else}
            <button class="link" onclick={() => selectCollection(c.id)} ondblclick={() => (renaming = { id: c.id, name: c.name })}>
              <span>{c.name}</span>
              <span class="count">{c.formCount}</span>
            </button>
          {/if}
        </li>
      {/each}
    </ul>
    {#if newCollection !== null}
      <input
        bind:value={newCollection}
        placeholder={$t('collections.namePlaceholder')}
        use:focus
        onkeydown={(e) => {
          if (e.key === 'Enter') createCollection();
          if (e.key === 'Escape') newCollection = null;
        }}
        onblur={createCollection}
      />
    {:else}
      <button class="add" onclick={() => (newCollection = '')}>+ {$t('collections.new')}</button>
    {/if}

    <div class="lang">
      <button class:active={$locale === 'de'} onclick={() => setLocale('de')}>DE</button>
      <button class:active={$locale === 'en'} onclick={() => setLocale('en')}>EN</button>
    </div>
  </nav>

  <main>
    {#if error}<p class="error">{$t('common.error', { message: error })}</p>{/if}

    {#if selected}
      <header>
        <h2>{selected.name}</h2>
        <input class="filter" type="search" bind:value={filter} placeholder={$t('forms.filter')} />
        <div class="spacer"></div>
        <button onclick={() => (renaming = { id: selected.id, name: selected.name })}>{$t('collections.rename')}</button>
        <button onclick={() => deleteCollection(selected)}>{$t('collections.delete')}</button>
        <button class="primary" onclick={newForm}>+ {$t('forms.new')}</button>
      </header>

      {#if shown.length === 0}
        <p class="muted empty">{$t('forms.empty')}</p>
      {/if}
      <div class="grid">
        {#each shown as { form, profile } (form.id)}
          <div class="card">
            <a href="/form/{form.id}" class="thumb"><Thumbnail {profile} /></a>
            <div class="meta">
              <a href="/form/{form.id}" class="title">{form.name}</a>
              <span class="status {form.status}">{$t(`status.${form.status}`)}</span>
            </div>
            <div class="meta muted">
              <span>Ø {fmtNum(profile.rim.r * 2)} × {fmtNum(profile.rim.y)} mm</span>
              <button class="link small" onclick={() => deleteForm(form)} title={$t('forms.delete')}>✕</button>
            </div>
          </div>
        {/each}
      </div>
    {:else}
      <p class="muted empty">{$t('collections.empty')}</p>
    {/if}
  </main>
</div>

<style>
  .layout {
    display: flex;
    height: 100vh;
  }
  nav {
    width: 250px;
    flex-shrink: 0;
    background: var(--panel);
    border-right: 1px solid var(--line);
    padding: 1rem 0.75rem;
    display: flex;
    flex-direction: column;
    overflow-y: auto;
  }
  h1 {
    font-size: 1.2rem;
    margin: 0 0.4rem 1rem;
  }
  nav h2 {
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 0 0.4rem 0.4rem;
  }
  ul {
    list-style: none;
    padding: 0;
    margin: 0 0 0.5rem;
  }
  li.active .link {
    background: #ece6de;
    font-weight: 600;
  }
  .link {
    display: flex;
    justify-content: space-between;
    width: 100%;
    border: none;
    background: transparent;
    text-align: left;
    padding: 0.35rem 0.5rem;
  }
  .count {
    color: var(--muted);
    font-size: 0.85rem;
  }
  .add {
    border: none;
    background: transparent;
    color: var(--accent);
    text-align: left;
  }
  .lang {
    margin-top: auto;
    display: flex;
    gap: 0.25rem;
    padding-top: 1rem;
  }
  .lang button {
    padding: 0.2rem 0.5rem;
    font-size: 0.8rem;
  }
  .lang button.active {
    background: var(--accent);
    color: white;
    border-color: var(--accent);
  }
  main {
    flex: 1;
    overflow-y: auto;
    padding: 1rem 1.5rem 2rem;
  }
  header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 1rem;
  }
  header h2 {
    margin: 0 0.75rem 0 0;
  }
  .filter {
    width: 14rem;
  }
  .spacer {
    flex: 1;
  }
  .empty {
    margin-top: 2rem;
  }
  .grid {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 1rem;
  }
  .card {
    background: white;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 0.6rem;
  }
  .thumb {
    display: block;
    height: 140px;
  }
  .meta {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.4rem;
    font-size: 0.85rem;
  }
  .title {
    color: var(--text);
    text-decoration: none;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .status {
    font-size: 0.72rem;
    padding: 0.05rem 0.4rem;
    border-radius: 999px;
    background: #eee8df;
    white-space: nowrap;
  }
  .status.testing {
    background: #f6ecd2;
  }
  .status.production {
    background: #d7eadb;
  }
  .small {
    width: auto;
    padding: 0 0.3rem;
    color: var(--muted);
  }
</style>
