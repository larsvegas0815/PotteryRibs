<script lang="ts">
  // Collections and their forms. On the desktop forms are selected like files in the Finder:
  // click, Shift/Cmd-click, a frame dragged over the grid; the selection can be moved, copied or
  // linked into another collection (menu or drag onto the sidebar) and deleted.
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { revealItemInDir } from '@tauri-apps/plugin-opener';
  import { api, type AssignMode, type Collection, type StoredForm } from '$lib/api';
  import { locale, t, type Locale } from '$lib/i18n';
  import { fmtNum } from '$lib/format';
  import { parseProfile, defaultGlaze } from '$lib/formdoc';
  import { confirmDestructive } from '$lib/dialogs';
  import { defaultProfile, defaultRibSettings } from '$lib/geometry';
  import Thumbnail from '$lib/components/Thumbnail.svelte';
  import Logo from '$lib/components/Logo.svelte';

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const DRAG_TYPE = 'application/x-potteryribs-forms';

  let collections = $state<Collection[]>([]);
  let selectedId = $state<number | null>(null);
  let forms = $state<StoredForm[]>([]);
  let filter = $state('');
  let error = $state<string | null>(null);
  let message = $state<string | null>(null);
  let newCollection = $state<string | null>(null);
  let renaming = $state<{ id: number; name: string } | null>(null);

  // selection of forms (ids) in the current collection
  let selection = $state<Set<number>>(new Set());
  let anchor: number | null = null;
  let menu = $state<{ mode: AssignMode | 'db'; newName: string | null } | null>(null);
  let dropTarget = $state<number | null>(null);
  let band = $state<{ x0: number; y0: number; x1: number; y1: number; base: Set<number> } | null>(null);
  let gridEl = $state<HTMLDivElement>();
  const cardEls = new Map<number, HTMLElement>();
  let lastPointer = 'mouse';

  const selected = $derived(collections.find((c) => c.id === selectedId) ?? null);
  const shown = $derived(
    forms
      .filter((f) => f.name.toLowerCase().includes(filter.trim().toLowerCase()))
      .map((f) => ({ form: f, profile: parseProfile(f.profile) })),
  );
  const others = $derived(collections.filter((c) => c.id !== selectedId));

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

  let messageTimer: ReturnType<typeof setTimeout> | undefined;
  function flash(text: string) {
    message = text;
    clearTimeout(messageTimer);
    messageTimer = setTimeout(() => (message = null), 4000);
  }

  async function loadCollections(select: number | null = selectedId) {
    await run(async () => {
      collections = await api.listCollections();
      const id = collections.some((c) => c.id === select) ? select : (collections[0]?.id ?? null);
      await selectCollection(id, id === selectedId);
    });
  }

  async function selectCollection(id: number | null, keepState = false) {
    if (!keepState) {
      filter = '';
      selection = new Set();
    }
    selectedId = id;
    if (id !== null) sessionStorage.setItem('collection', String(id));
    forms = id === null ? [] : ((await run(() => api.listForms(id))) ?? []);
    // forget selected forms that are gone
    const ids = new Set(forms.map((f) => f.id));
    if ([...selection].some((s) => !ids.has(s))) selection = new Set([...selection].filter((s) => ids.has(s)));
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
    // forms in this collection only are deleted with it
    const all = c.id === selectedId ? forms : ((await run(() => api.listForms(c.id))) ?? []);
    const lost = all.filter((f) => f.collectionIds.length === 1).length;
    const kept = all.length - lost;
    const text = [
      $t('collections.confirmDelete', { name: c.name }),
      lost > 0 ? $t('collections.confirmDeleteForms', { n: lost }) : '',
      kept > 0 ? $t('collections.confirmDeleteKeep') : '',
      lost > 0 ? $t('common.cannotUndo') : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!(await confirmDestructive(text, $t('common.delete')))) return;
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

  // ---- selection ----------------------------------------------------------------

  function clickCard(e: MouseEvent, id: number) {
    // on a touch screen a tap opens the form, as on the iPad
    if (lastPointer === 'touch' && selection.size === 0) {
      goto(`/form/${id}`);
      return;
    }
    const order = shown.map((s) => s.form.id);
    if (e.shiftKey && anchor !== null && order.includes(anchor)) {
      const [a, b] = [order.indexOf(anchor), order.indexOf(id)].sort((x, y) => x - y);
      const range = order.slice(a, b + 1);
      selection = new Set(e.metaKey || e.ctrlKey ? [...selection, ...range] : range);
      return;
    }
    if (e.metaKey || e.ctrlKey) {
      const s = new Set(selection);
      if (s.has(id)) s.delete(id);
      else s.add(id);
      selection = s;
    } else {
      selection = new Set([id]);
    }
    anchor = id;
  }

  function onGridPointerDown(e: PointerEvent) {
    lastPointer = e.pointerType;
    if (e.button !== 0 || e.pointerType === 'touch' || (e.target as HTMLElement).closest('.card')) return;
    const r = gridEl!.getBoundingClientRect();
    const x = e.clientX - r.left;
    const y = e.clientY - r.top;
    const add = e.shiftKey || e.metaKey || e.ctrlKey;
    band = { x0: x, y0: y, x1: x, y1: y, base: add ? new Set(selection) : new Set() };
    if (!add) selection = new Set();
    gridEl!.setPointerCapture(e.pointerId);
  }

  function onGridPointerMove(e: PointerEvent) {
    if (!band) return;
    const r = gridEl!.getBoundingClientRect();
    band.x1 = e.clientX - r.left;
    band.y1 = e.clientY - r.top;
    const left = Math.min(band.x0, band.x1) + r.left;
    const right = Math.max(band.x0, band.x1) + r.left;
    const top = Math.min(band.y0, band.y1) + r.top;
    const bottom = Math.max(band.y0, band.y1) + r.top;
    const s = new Set(band.base);
    for (const [id, el] of cardEls) {
      const c = el.getBoundingClientRect();
      if (c.right > left && c.left < right && c.bottom > top && c.top < bottom) s.add(id);
    }
    selection = s;
  }

  function onGridPointerUp() {
    band = null;
  }

  function card(el: HTMLElement, id: number) {
    cardEls.set(id, el);
    return {
      destroy: () => cardEls.delete(id),
    };
  }

  function onKey(e: KeyboardEvent) {
    const target = e.target as HTMLElement;
    if (target.closest('input, textarea, select')) return;
    if (e.key === 'Escape') {
      if (menu) menu = null;
      else selection = new Set();
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selection.size > 0) {
      e.preventDefault();
      deleteSelected();
    } else if (e.key === 'a' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      selection = new Set(shown.map((s) => s.form.id));
    } else if (e.key === 'Enter' && selection.size === 1) {
      goto(`/form/${[...selection][0]}`);
    }
  }

  async function deleteSelected() {
    const victims = forms.filter((f) => selection.has(f.id));
    if (victims.length === 0) return;
    const shared = victims.filter((f) => f.collectionIds.length > 1).length;
    const text = [
      victims.length === 1
        ? $t('forms.confirmDelete', { name: victims[0].name })
        : $t('forms.confirmDeleteMany', { n: victims.length }),
      shared === 0
        ? ''
        : victims.length === 1
          ? $t('forms.confirmDeleteSharedOne')
          : $t('forms.confirmDeleteShared', { n: shared }),
      $t('common.cannotUndo'),
    ]
      .filter(Boolean)
      .join('\n\n');
    if (!(await confirmDestructive(text, $t('common.delete')))) return;
    await run(() => api.deleteForms(victims.map((f) => f.id)));
    selection = new Set();
    await loadCollections();
  }

  // ---- move / copy / link ---------------------------------------------------------

  async function assign(mode: AssignMode, target: number, ids = [...selection]) {
    menu = null;
    if (ids.length === 0) return;
    const name = collections.find((c) => c.id === target)?.name ?? '';
    const done = await run(() => api.assignForms(ids, target, mode, selectedId));
    if (done === undefined) return;
    if (mode === 'move') selection = new Set();
    await loadCollections();
    flash($t(mode === 'move' ? 'select.moved' : mode === 'copy' ? 'select.copied' : 'select.linked', { n: ids.length, name }));
  }

  async function assignToNew(mode: AssignMode, name: string) {
    if (!name.trim()) return;
    const id = await run(() => api.createCollection(name.trim()));
    if (id === undefined) return;
    collections = (await run(() => api.listCollections())) ?? collections;
    await assign(mode, id);
  }

  /** Finder (Mac) and Explorer (Windows) conventions for the modifier keys while dragging. */
  function dragMode(e: DragEvent): AssignMode {
    if (isMac) return e.altKey && e.metaKey ? 'link' : e.altKey ? 'copy' : 'move';
    return e.altKey ? 'link' : e.ctrlKey ? 'copy' : 'move';
  }

  function onDragStart(e: DragEvent, id: number) {
    if (!selection.has(id)) {
      selection = new Set([id]);
      anchor = id;
    }
    e.dataTransfer!.setData(DRAG_TYPE, JSON.stringify([...selection]));
    e.dataTransfer!.effectAllowed = 'all';
  }

  function onDragOver(e: DragEvent, c: Collection) {
    if (c.id === selectedId || !e.dataTransfer?.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = dragMode(e);
    dropTarget = c.id;
  }

  function onDrop(e: DragEvent, c: Collection) {
    dropTarget = null;
    const data = e.dataTransfer?.getData(DRAG_TYPE);
    if (!data || c.id === selectedId) return;
    e.preventDefault();
    assign(dragMode(e), c.id, JSON.parse(data));
  }

  // ---- database ------------------------------------------------------------------

  async function saveBackup() {
    menu = null;
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}`;
    const path = await saveDialog({
      defaultPath: `PotteryRibs_${stamp}.sqlite3`,
      filters: [{ name: $t('backup.fileType'), extensions: ['sqlite3'] }],
    });
    if (!path) return;
    try {
      error = null;
      await api.backupTo(path);
      flash($t('backup.saved'));
    } catch (e) {
      error = String(e);
    }
  }

  async function restoreBackup() {
    menu = null;
    const path = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: $t('backup.fileType'), extensions: ['sqlite3', 'db', 'sqlite'] }],
    });
    if (!path) return;
    const file = path.split(/[\\/]/).pop() ?? path;
    if (!(await confirmDestructive($t('backup.confirmRestore', { file }), $t('backup.restoreAction')))) return;
    const before = await run(() => api.restoreFrom(path));
    if (before === undefined) return;
    selection = new Set();
    await loadCollections(null);
    flash($t('backup.restored'));
  }

  async function showBackups() {
    menu = null;
    const dir = await run(() => api.backupFolder());
    if (dir) await run(() => revealItemInDir(dir));
  }

  async function setLocale(l: Locale) {
    locale.set(l);
    await run(() => api.setSetting('locale', l));
  }

  const focus = (el: HTMLInputElement) => {
    el.focus();
    el.select();
  };

  function closeMenuOutside(e: PointerEvent) {
    if (menu && !(e.target as HTMLElement).closest('.menu-wrap')) menu = null;
  }

  function toggleMenu(mode: AssignMode | 'db') {
    menu = menu?.mode === mode ? null : { mode, newName: null };
  }
</script>

<svelte:window onkeydown={onKey} onpointerdown={closeMenuOutside} />

{#snippet targetMenu(mode: AssignMode)}
  <div class="menu" role="menu">
    {#each others as c (c.id)}
      <button role="menuitem" onclick={() => assign(mode, c.id)}>{c.name}</button>
    {:else}
      <p class="muted small">{$t('select.noTargets')}</p>
    {/each}
    <hr />
    {#if menu && menu.newName !== null}
      <input
        bind:value={menu.newName}
        placeholder={$t('collections.namePlaceholder')}
        use:focus
        onkeydown={(e) => {
          if (e.key === 'Enter') assignToNew(mode, menu?.newName ?? '');
          if (e.key === 'Escape') menu = null;
        }}
      />
    {:else}
      <button role="menuitem" onclick={() => menu && (menu.newName = '')}>{$t('select.newCollection')}</button>
    {/if}
  </div>
{/snippet}

<div class="layout">
  <nav>
    <!-- the name is in the window title -->
    <h1 class="logo" aria-label="PotteryRibs"><Logo size={84} /></h1>
    <h2>{$t('collections.title')}</h2>
    <ul>
      {#each collections as c (c.id)}
        <li
          class:active={c.id === selectedId}
          class:drop={dropTarget === c.id}
          ondragover={(e) => onDragOver(e, c)}
          ondragleave={() => dropTarget === c.id && (dropTarget = null)}
          ondrop={(e) => onDrop(e, c)}
        >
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

    <div class="bottom">
      <div class="menu-wrap up">
        <button class="db" onclick={() => toggleMenu('db')}>{$t('backup.menu')} ▴</button>
        {#if menu?.mode === 'db'}
          <div class="menu" role="menu">
            <button role="menuitem" onclick={saveBackup}>{$t('backup.save')}</button>
            <button role="menuitem" onclick={restoreBackup}>{$t('backup.restore')}</button>
            <hr />
            <button role="menuitem" onclick={showBackups}>{$t('backup.folder')}</button>
          </div>
        {/if}
      </div>
      <div class="lang">
        <button class:active={$locale === 'de'} onclick={() => setLocale('de')}>DE</button>
        <button class:active={$locale === 'en'} onclick={() => setLocale('en')}>EN</button>
      </div>
    </div>
  </nav>

  <main>
    {#if error}<p class="error">{$t('common.error', { message: error })}</p>{/if}

    {#if selected}
      <!-- the collection itself, apart from the forms below it -->
      <section class="banner">
        <div class="banner-title">
          <span class="kicker">{$t('collections.label')}</span>
          <h2>{selected.name}</h2>
          <span class="muted small">{$t('collections.forms', { n: forms.length })}</span>
        </div>
        <div class="spacer"></div>
        <button onclick={() => (renaming = { id: selected.id, name: selected.name })}>{$t('collections.rename')}</button>
        <button class="danger" onclick={() => deleteCollection(selected)}>{$t('collections.delete')}</button>
      </section>

      <header>
        <input class="filter" type="search" bind:value={filter} placeholder={$t('forms.filter')} />
        <div class="spacer"></div>
        <button class="primary" onclick={newForm}>+ {$t('forms.new')}</button>
      </header>

      <div class="selbar" class:visible={selection.size > 0}>
        {#if selection.size > 0}
          <strong>{$t('select.count', { n: selection.size })}</strong>
          {#each ['move', 'copy', 'link'] as const as mode (mode)}
            <div class="menu-wrap">
              <button onclick={() => toggleMenu(mode)}>{$t(`select.${mode}`)} ▾</button>
              {#if menu?.mode === mode}{@render targetMenu(mode)}{/if}
            </div>
          {/each}
          <button class="danger" onclick={deleteSelected}>{$t('common.delete')}</button>
          <div class="spacer"></div>
          <button class="link-btn" onclick={() => (selection = new Set())}>{$t('select.clear')}</button>
        {:else}
          <span class="muted small">{isMac ? $t('select.hintMac') : $t('select.hintWin')}</span>
        {/if}
      </div>

      {#if shown.length === 0}
        <p class="muted empty">{$t('forms.empty')}</p>
      {/if}
      <div
        class="grid"
        bind:this={gridEl}
        onpointerdown={onGridPointerDown}
        onpointermove={onGridPointerMove}
        onpointerup={onGridPointerUp}
        onpointercancel={onGridPointerUp}
        role="listbox"
        aria-multiselectable="true"
        tabindex="-1"
      >
        {#each shown as { form, profile } (form.id)}
          <div
            class="card"
            class:selected={selection.has(form.id)}
            use:card={form.id}
            draggable="true"
            ondragstart={(e) => onDragStart(e, form.id)}
            ondragend={() => (dropTarget = null)}
            onclick={(e) => clickCard(e, form.id)}
            ondblclick={() => goto(`/form/${form.id}`)}
            onkeydown={(e) => e.key === 'Enter' && goto(`/form/${form.id}`)}
            role="option"
            aria-selected={selection.has(form.id)}
            tabindex="0"
          >
            <div class="thumb"><Thumbnail {profile} /></div>
            <div class="meta">
              <span class="title">{form.name}</span>
              <span class="status {form.status}">{$t(`status.${form.status}`)}</span>
            </div>
            <div class="meta muted">
              <span>Ø {fmtNum(profile.rim.r * 2)} × {fmtNum(profile.rim.y)} mm</span>
              {#if form.collectionIds.length > 1}<span title={$t('select.link')}>⧉ {form.collectionIds.length}</span>{/if}
            </div>
          </div>
        {/each}
        {#if band}
          <div
            class="band"
            style:left="{Math.min(band.x0, band.x1)}px"
            style:top="{Math.min(band.y0, band.y1)}px"
            style:width="{Math.abs(band.x1 - band.x0)}px"
            style:height="{Math.abs(band.y1 - band.y0)}px"
          ></div>
        {/if}
      </div>
    {:else}
      <p class="muted empty">{$t('collections.empty')}</p>
    {/if}

    {#if message}<div class="toast">{message}</div>{/if}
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
  h1.logo {
    display: flex;
    justify-content: center;
    margin: 0.4rem 0 1.4rem;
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
  li {
    border-radius: 6px;
  }
  li.active .link {
    background: #ece6de;
    font-weight: 600;
  }
  li.drop {
    outline: 2px solid var(--accent);
    background: #e3edf3;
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
  .bottom {
    margin-top: auto;
    padding-top: 1rem;
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 0.5rem;
  }
  .db {
    font-size: 0.8rem;
    padding: 0.2rem 0.5rem;
  }
  .lang {
    display: flex;
    gap: 0.25rem;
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
    position: relative;
    display: flex;
    flex-direction: column;
  }
  header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    margin-bottom: 0.6rem;
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    background: var(--panel);
    border: 1px solid var(--line);
    border-radius: 12px;
    padding: 0.9rem 1.1rem;
    margin-bottom: 1.6rem;
  }
  .banner-title {
    display: flex;
    flex-direction: column;
    gap: 0.1rem;
  }
  .banner h2 {
    margin: 0;
    font-size: 1.35rem;
  }
  .kicker {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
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
  .selbar {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    min-height: 2.3rem;
    margin-bottom: 0.6rem;
    padding: 0 0.6rem;
    border-radius: 8px;
  }
  .selbar.visible {
    background: #e3edf3;
  }
  .selbar button {
    font-size: 0.85rem;
    padding: 0.2rem 0.6rem;
  }
  .danger {
    color: #a3322a;
  }
  .link-btn {
    border: none;
    background: transparent;
    color: var(--accent);
  }
  .menu-wrap {
    position: relative;
  }
  .menu {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 20;
    min-width: 14rem;
    max-height: 60vh;
    overflow-y: auto;
    background: white;
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.12);
    padding: 0.3rem;
    display: flex;
    flex-direction: column;
  }
  .up .menu {
    top: auto;
    bottom: calc(100% + 4px);
  }
  .menu button {
    border: none;
    background: transparent;
    text-align: left;
    padding: 0.35rem 0.6rem;
    border-radius: 5px;
    white-space: nowrap;
  }
  .menu button:hover {
    background: #e3edf3;
  }
  .menu hr {
    border: none;
    border-top: 1px solid var(--line);
    margin: 0.25rem 0;
  }
  .menu input {
    margin: 0.2rem;
  }
  .menu p {
    margin: 0.35rem 0.6rem;
  }
  .grid {
    position: relative;
    flex: 1;
    align-content: start;
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(170px, 1fr));
    gap: 1rem;
    user-select: none;
    -webkit-user-select: none;
    outline: none;
  }
  .card {
    background: white;
    border: 1px solid var(--line);
    border-radius: 10px;
    padding: 0.6rem;
    cursor: default;
  }
  .card.selected {
    border-color: var(--accent);
    box-shadow: 0 0 0 2px var(--accent);
    background: #f3f8fb;
  }
  .card:focus-visible {
    outline: 2px solid var(--accent);
  }
  .thumb {
    height: 140px;
    pointer-events: none;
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
    font-size: 0.8rem;
  }
  .band {
    position: absolute;
    border: 1px solid var(--accent);
    background: rgb(47 111 143 / 0.12);
    pointer-events: none;
  }
  .toast {
    position: fixed;
    bottom: 1.2rem;
    left: 50%;
    transform: translateX(-50%);
    background: #2b2b2b;
    color: white;
    padding: 0.5rem 1rem;
    border-radius: 8px;
    font-size: 0.9rem;
    box-shadow: 0 4px 16px rgb(0 0 0 / 0.2);
  }
</style>
