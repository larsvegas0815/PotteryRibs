<script lang="ts">
  // Collections and their forms. On the desktop forms are selected like files in the Finder:
  // click, Shift/Cmd-click, a frame dragged over the grid; the selection can be moved, copied or
  // linked into another collection (menu or drag onto the sidebar) and deleted.
  import { onMount } from 'svelte';
  import { listen } from '@tauri-apps/api/event';
  import { goto } from '$app/navigation';
  import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { revealItemInDir } from '@tauri-apps/plugin-opener';
  import { api, STATUSES, type FormStatus, type AssignMode, type Collection, type Database, type StoredForm, type TransferMode } from '$lib/api';
  import { locale, t, type Locale } from '$lib/i18n';
  import { fmtNum } from '$lib/format';
  import { parseProfile, parseRib, defaultGlaze } from '$lib/formdoc';
  import { ribVersionState } from '$lib/geometry';
  import { confirmDestructive } from '$lib/dialogs';
  import { defaultProfile, defaultRibSettings } from '$lib/geometry';
  import Thumbnail from '$lib/components/Thumbnail.svelte';
  import Logo from '$lib/components/Logo.svelte';

  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.userAgent);
  const DRAG_TYPE = 'application/x-potteryribs-forms';
  const COLLECTION_DRAG_TYPE = 'application/x-potteryribs-collection';

  // all open database files, each with its collections; one of them is active (its collection is shown)
  let databases = $state<Database[]>([]);
  let dbCollections = $state<Record<number, Collection[]>>({});
  /** the database whose collection is shown; -1: none open */
  let currentDb = $state(-1);
  let collapsed = $state<Set<string>>(new Set(JSON.parse(localStorage.getItem('collapsed') ?? '[]')));
  const collections = $derived(dbCollections[currentDb] ?? []);
  const currentDatabase = $derived(databases.find((d) => d.id === currentDb) ?? null);
  let selectedId = $state<number | null>(null);
  let forms = $state<StoredForm[]>([]);
  let filter = $state('');
  let error = $state<string | null>(null);
  let message = $state<string | null>(null);
  let newCollection = $state<{ db: number; name: string } | null>(null);
  let renaming = $state<{ db: number; id: number; name: string } | null>(null);
  let dropDb = $state<number | null>(null);

  // selection of forms (ids) in the current collection
  let selection = $state<Set<number>>(new Set());
  let anchor: number | null = null;
  let menu = $state<{ mode: AssignMode | 'db' | 'status'; newName: string | null } | null>(null);
  let dropTarget = $state<string | null>(null);
  let band = $state<{ x0: number; y0: number; x1: number; y1: number; base: Set<number> } | null>(null);
  let gridEl = $state<HTMLDivElement>();
  const cardEls = new Map<number, HTMLElement>();
  let lastPointer = 'mouse';

  const selected = $derived(collections.find((c) => c.id === selectedId) ?? null);
  const shown = $derived(
    forms
      .filter((f) => f.name.toLowerCase().includes(filter.trim().toLowerCase()))
      .map((f) => {
        const profile = parseProfile(f.profile);
        const exports = parseRib(f.rib).exports ?? [];
        return { form: f, profile, version: exports.length ? ribVersionState(profile, exports) : null };
      }),
  );
  const others = $derived(collections.filter((c) => c.id !== selectedId));

  onMount(() => {
    let last: { db: number; id: number } | null = null;
    try {
      last = JSON.parse(sessionStorage.getItem('collection') ?? 'null');
    } catch {
      last = null;
    }
    wanted = last;
    // databases are opened in the background (a NAS can be slow); show them as they come
    const unlisten = listen('databases-changed', () => {
      const w = wanted;
      if (w && databases.some((d) => d.id === w.db && d.available)) loadDatabases(w.db, w.id);
      else loadDatabases();
    });
    loadDatabases(last?.db ?? 0, last?.id ?? null);
    return () => {
      unlisten.then((f) => f());
    };
  });

  /** the collection to show once its database is open (remembered across the editor) */
  let wanted: { db: number; id: number } | null = null;

  /** Reloads the list of open databases and all their collections, then shows a collection. */
  async function loadDatabases(db = currentDb, select: number | null = selectedId) {
    await run(async () => {
      databases = await api.listDatabases();
      const all: Record<number, Collection[]> = {};
      for (const d of databases) if (d.available) all[d.id] = await api.listCollections(d.id);
      dbCollections = all;
      const usable = databases.filter((d) => d.available);
      if (wanted && usable.some((d) => d.id === wanted!.db)) wanted = null;
      if (!usable.some((d) => d.id === db)) {
        db = usable[0]?.id ?? -1;
        select = null;
      }
      const same = db === currentDb;
      currentDb = db;
      const id = all[db]?.some((c) => c.id === select) ? select : (all[db]?.[0]?.id ?? null);
      await selectCollection(id, same && id === selectedId);
    });
  }

  function toggleCollapsed(d: Database) {
    const s = new Set(collapsed);
    if (s.has(d.path)) s.delete(d.path);
    else s.add(d.path);
    collapsed = s;
    localStorage.setItem('collapsed', JSON.stringify([...s]));
  }

  const formUrl = (id: number) => `/form/${id}?db=${currentDb}`;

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

  /** Reloads the collections of the active database (after changes there). */
  async function loadCollections(select: number | null = selectedId) {
    await loadDatabases(currentDb, select);
  }

  async function selectCollection(id: number | null, keepState = false, db = currentDb) {
    if (!keepState || db !== currentDb) {
      filter = '';
      selection = new Set();
    }
    currentDb = db;
    selectedId = id;
    if (id !== null) sessionStorage.setItem('collection', JSON.stringify({ db, id }));
    forms = id === null ? [] : ((await run(() => api.listForms(db, id))) ?? []);
    // forget selected forms that are gone
    const ids = new Set(forms.map((f) => f.id));
    if ([...selection].some((s) => !ids.has(s))) selection = new Set([...selection].filter((s) => ids.has(s)));
  }

  async function createCollection() {
    const n = newCollection;
    newCollection = null;
    if (!n || !n.name.trim()) return;
    const id = await run(() => api.createCollection(n.db, n.name.trim()));
    if (id !== undefined) await loadDatabases(n.db, id);
  }

  async function renameCollection() {
    const r = renaming;
    renaming = null;
    if (!r || !r.name.trim()) return;
    await run(() => api.renameCollection(r.db, r.id, r.name));
    await loadDatabases();
  }

  async function deleteCollection(c: Collection) {
    // forms in this collection only are deleted with it
    const all = c.id === selectedId ? forms : ((await run(() => api.listForms(currentDb, c.id))) ?? []);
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
    await run(() => api.deleteCollection(currentDb, c.id));
    await loadCollections(null);
  }

  async function newForm() {
    if (selectedId === null) return;
    const id = await run(() =>
      api.createForm(
        currentDb,
        {
          name: $t('forms.untitled'),
          profile: JSON.stringify(defaultProfile()),
          rib: JSON.stringify(defaultRibSettings()),
          glaze: JSON.stringify(defaultGlaze()),
        },
        [selectedId!],
      ),
    );
    if (id !== undefined) await goto(formUrl(id));
  }

  // ---- selection ----------------------------------------------------------------

  function clickCard(e: MouseEvent, id: number) {
    // on a touch screen a tap opens the form, as on the iPad
    if (lastPointer === 'touch' && selection.size === 0) {
      goto(formUrl(id));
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
      goto(formUrl([...selection][0]));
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
    await run(() => api.deleteForms(currentDb, victims.map((f) => f.id)));
    selection = new Set();
    await loadCollections();
  }

  /** All selected forms side by side in 3D, in the order they are shown here. */
  function showTogether() {
    const ids = shown.map((s) => s.form.id).filter((id) => selection.has(id));
    if (ids.length) goto(`/together?db=${currentDb}&ids=${ids.join(',')}`);
  }

  /** Sets the status of all selected forms; the selection stays. */
  async function setStatusSelected(status: FormStatus) {
    menu = null;
    const ids = forms.filter((f) => selection.has(f.id) && f.status !== status).map((f) => f.id);
    if (ids.length === 0) return;
    await run(async () => {
      for (const id of ids) await api.updateForm(currentDb, id, { status });
    });
    await loadCollections();
  }

  // ---- move / copy / link ---------------------------------------------------------

  async function assign(mode: AssignMode, target: number, ids = [...selection]) {
    menu = null;
    if (ids.length === 0) return;
    const name = collections.find((c) => c.id === target)?.name ?? '';
    const done = await run(() => api.assignForms(currentDb, ids, target, mode, selectedId));
    if (done === undefined) return;
    if (mode === 'move') selection = new Set();
    await loadCollections();
    flash($t(mode === 'move' ? 'select.moved' : mode === 'copy' ? 'select.copied' : 'select.linked', { n: ids.length, name }));
  }

  async function assignToNew(mode: AssignMode, name: string) {
    if (!name.trim()) return;
    const id = await run(() => api.createCollection(currentDb, name.trim()));
    if (id === undefined) return;
    dbCollections[currentDb] = (await run(() => api.listCollections(currentDb))) ?? collections;
    await assign(mode, id);
  }

  /** Forms into a collection of another database: always copies there; move takes them out here. */
  async function transfer(mode: TransferMode, db: number, target: number, ids = [...selection]) {
    menu = null;
    if (ids.length === 0 || db === currentDb) return;
    const name = dbCollections[db]?.find((c) => c.id === target)?.name ?? '';
    const done = await run(() => api.transferForms(currentDb, ids, selectedId, db, target, mode));
    if (done === undefined) return;
    if (mode === 'move') selection = new Set();
    await loadCollections();
    flash($t(mode === 'move' ? 'select.moved' : 'select.copied', { n: ids.length, name }));
  }

  /** A whole collection into another database (drag onto the database). */
  async function transferCollection(mode: TransferMode, from: number, collectionId: number, to: number) {
    if (from === to) return;
    const name = dbCollections[from]?.find((c) => c.id === collectionId)?.name ?? '';
    const target = databases.find((d) => d.id === to)?.name ?? '';
    const newId = await run(() => api.transferCollection(from, collectionId, to, mode));
    if (newId === undefined) return;
    const stay = !(mode === 'move' && from === currentDb && collectionId === selectedId);
    await loadDatabases(stay ? currentDb : to, stay ? selectedId : newId);
    flash($t(mode === 'move' ? 'db.collectionMoved' : 'db.collectionCopied', { name, db: target }));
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

  /** Between databases there is no link: the forms are copied (Alt) or moved. */
  const transferMode = (e: DragEvent): TransferMode => (e.altKey || (!isMac && e.ctrlKey) ? 'copy' : 'move');

  function onDragOver(e: DragEvent, db: number, c: Collection) {
    if ((db === currentDb && c.id === selectedId) || !e.dataTransfer?.types.includes(DRAG_TYPE)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = db === currentDb ? dragMode(e) : transferMode(e);
    dropTarget = `${db}:${c.id}`;
  }

  function onDrop(e: DragEvent, db: number, c: Collection) {
    dropTarget = null;
    const data = e.dataTransfer?.getData(DRAG_TYPE);
    if (!data || (db === currentDb && c.id === selectedId)) return;
    e.preventDefault();
    e.stopPropagation();
    if (db === currentDb) assign(dragMode(e), c.id, JSON.parse(data));
    else transfer(transferMode(e), db, c.id, JSON.parse(data));
  }

  // a collection dragged onto another database
  function onCollectionDragStart(e: DragEvent, db: number, c: Collection) {
    e.dataTransfer!.setData(COLLECTION_DRAG_TYPE, JSON.stringify({ db, id: c.id }));
    e.dataTransfer!.effectAllowed = 'copyMove';
  }

  function onDbDragOver(e: DragEvent, d: Database) {
    if (!d.available || !e.dataTransfer?.types.includes(COLLECTION_DRAG_TYPE)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = transferMode(e);
    dropDb = d.id;
  }

  function onDbDrop(e: DragEvent, d: Database) {
    dropDb = null;
    const data = e.dataTransfer?.getData(COLLECTION_DRAG_TYPE);
    if (!data) return;
    e.preventDefault();
    const src = JSON.parse(data) as { db: number; id: number };
    if (src.db !== d.id) transferCollection(transferMode(e), src.db, src.id, d.id);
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
      await api.backupTo(currentDb, path);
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
    const before = await run(() => api.restoreFrom(currentDb, path));
    if (before === undefined) return;
    selection = new Set();
    await loadCollections(null);
    flash($t('backup.restored'));
  }

  async function showBackups() {
    menu = null;
    const dir = await run(() => api.backupFolder(currentDb));
    if (dir) await run(() => revealItemInDir(dir));
  }

  const DB_EXTENSIONS = ['sqlite3', 'sqlite', 'db', 'potteryribs'];

  async function newDatabase() {
    menu = null;
    const path = await saveDialog({
      defaultPath: 'PotteryRibs.sqlite3',
      filters: [{ name: $t('backup.fileType'), extensions: ['sqlite3'] }],
    });
    if (!path) return;
    const id = await run(() => api.openDatabase(path, true));
    if (id !== undefined) await loadDatabases(id, null);
  }

  async function openDatabase() {
    menu = null;
    const path = await openDialog({
      multiple: false,
      directory: false,
      filters: [{ name: $t('backup.fileType'), extensions: DB_EXTENSIONS }],
    });
    if (!path) return;
    const id = await run(() => api.openDatabase(path));
    if (id === undefined) return;
    const s = new Set(collapsed);
    const d = (await api.listDatabases()).find((x) => x.id === id);
    if (d) s.delete(d.path);
    collapsed = s;
    await loadDatabases(id, null);
  }

  async function closeDatabase(d: Database) {
    menu = null;
    if (!(await confirmDestructive($t('db.confirmClose', { name: d.name }), $t('db.closeAction')))) return;
    await run(() => api.closeDatabase(d.id));
    if (currentDb === d.id) await loadDatabases(-1, null);
    else await loadDatabases();
  }

  async function reconnect(d: Database) {
    await run(() => api.reconnectDatabase(d.id));
    await loadDatabases();
  }

  async function revealDatabase(d: Database) {
    await run(() => revealItemInDir(d.path));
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

  function toggleMenu(mode: AssignMode | 'db' | 'status') {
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
    {#if mode !== 'link'}
      {#each databases.filter((d) => d.id !== currentDb && d.available) as d (d.id)}
        <p class="menu-heading">{d.name}</p>
        {#each dbCollections[d.id] ?? [] as c (c.id)}
          <button role="menuitem" onclick={() => transfer(mode, d.id, c.id)}>{c.name}</button>
        {:else}
          <p class="muted small">{$t('select.noTargets')}</p>
        {/each}
      {/each}
    {/if}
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
    {#each databases as d (d.id)}
      {@const open = !collapsed.has(d.path)}
      <section
        class="db-section"
        class:drop={dropDb === d.id}
        ondragover={(e) => onDbDragOver(e, d)}
        ondragleave={(e) => {
          if (!(e.currentTarget as HTMLElement).contains(e.relatedTarget as Node)) dropDb = null;
        }}
        ondrop={(e) => onDbDrop(e, d)}
        aria-label={d.name}
      >
        <div class="db-head" class:current={d.id === currentDb} class:unavailable={!d.available}>
          {#if d.available}
            <button class="db-toggle" onclick={() => toggleCollapsed(d)} aria-expanded={open} title={d.path}>
              <svg class="arrow" class:open viewBox="0 0 10 10" width="11" height="11" aria-hidden="true">
                <path d="M3 1.5 7.5 5 3 8.5z" fill="currentColor" />
              </svg>
              <span class="db-name">{d.name}</span>
            </button>
          {:else if d.connecting}
            <div class="db-toggle" title={d.path}>
              <span class="reconnect spinning" aria-hidden="true">↻</span>
              <span class="db-name">{d.name}</span>
              <span class="offline">{$t('db.connecting')}</span>
            </div>
          {:else}
            <button class="db-toggle" onclick={() => reconnect(d)} title={`${d.path}\n${$t('db.unavailableHint')}`}>
              <span class="reconnect" aria-hidden="true">↻</span>
              <span class="db-name">{d.name}</span>
              <span class="offline">{$t('db.unavailable')}</span>
            </button>
          {/if}
          <button class="icon close" onclick={() => closeDatabase(d)} title={$t('db.close')} aria-label={$t('db.close')}>✕</button>
          <button class="icon" onclick={() => revealDatabase(d)} title={$t('db.reveal')} aria-label={$t('db.reveal')}>
            <svg viewBox="0 0 20 16" width="16" height="13" aria-hidden="true">
              <path
                d="M1 3.2C1 2 2 1 3.2 1h4.3l2 2.2h7.3C18 3.2 19 4.2 19 5.4v7.4c0 1.2-1 2.2-2.2 2.2H3.2C2 15 1 14 1 12.8z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linejoin="round"
              />
            </svg>
          </button>
        </div>
        {#if open && d.available}
          <ul>
            {#each dbCollections[d.id] ?? [] as c (c.id)}
              <li
                class:active={d.id === currentDb && c.id === selectedId}
                class:drop={dropTarget === `${d.id}:${c.id}`}
                ondragover={(e) => onDragOver(e, d.id, c)}
                ondragleave={() => dropTarget === `${d.id}:${c.id}` && (dropTarget = null)}
                ondrop={(e) => onDrop(e, d.id, c)}
              >
                {#if renaming?.db === d.id && renaming.id === c.id}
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
                  <button
                    class="link"
                    draggable="true"
                    ondragstart={(e) => onCollectionDragStart(e, d.id, c)}
                    onclick={() => selectCollection(c.id, false, d.id)}
                    ondblclick={() => (renaming = { db: d.id, id: c.id, name: c.name })}
                  >
                    <span>{c.name}</span>
                    <span class="count">{c.formCount}</span>
                  </button>
                {/if}
              </li>
            {/each}
          </ul>
          {#if newCollection?.db === d.id}
            <input
              bind:value={newCollection.name}
              placeholder={$t('collections.namePlaceholder')}
              use:focus
              onkeydown={(e) => {
                if (e.key === 'Enter') createCollection();
                if (e.key === 'Escape') newCollection = null;
              }}
              onblur={createCollection}
            />
          {:else}
            <button class="add" onclick={() => (newCollection = { db: d.id, name: '' })}>+ {$t('collections.new')}</button>
          {/if}
        {/if}
      </section>
    {/each}

    <div class="bottom">
      <div class="menu-wrap up">
        <button class="db" onclick={() => toggleMenu('db')}>{$t('backup.menu')} ▴</button>
        {#if menu?.mode === 'db'}
          <div class="menu" role="menu">
            <button role="menuitem" onclick={newDatabase}>{$t('db.new')}</button>
            <button role="menuitem" onclick={openDatabase}>{$t('db.open')}</button>
            <hr />
            {#if currentDatabase}
              <p class="menu-heading">{currentDatabase.name}</p>
              <button role="menuitem" onclick={saveBackup}>{$t('backup.save')}</button>
              <button role="menuitem" onclick={restoreBackup}>{$t('backup.restore')}</button>
              <button role="menuitem" onclick={showBackups}>{$t('backup.folder')}</button>
            {/if}
            {#if currentDatabase}
              <button role="menuitem" onclick={() => currentDatabase && closeDatabase(currentDatabase)}>{$t('db.close')}</button>
            {/if}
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
          <span class="kicker">{$t('collections.label')}{databases.length > 1 ? ` · ${currentDatabase?.name ?? ''}` : ''}</span>
          <h2>{selected.name}</h2>
          <span class="muted small">{$t('collections.forms', { n: forms.length })}</span>
        </div>
        <div class="spacer"></div>
        <button onclick={() => (renaming = { db: currentDb, id: selected.id, name: selected.name })}>{$t('collections.rename')}</button>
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
          <div class="menu-wrap">
            <button onclick={() => toggleMenu('status')}>{$t('select.status')} ▾</button>
            {#if menu?.mode === 'status'}
              <div class="menu" role="menu">
                {#each STATUSES as s (s)}
                  <button role="menuitem" onclick={() => setStatusSelected(s)}>
                    <span class="status {s}">{$t(`status.${s}`)}</span>
                  </button>
                {/each}
              </div>
            {/if}
          </div>
          <button onclick={showTogether}>{$t('select.together')}</button>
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
        {#each shown as { form, profile, version } (form.id)}
          <div
            class="card"
            class:selected={selection.has(form.id)}
            use:card={form.id}
            draggable="true"
            ondragstart={(e) => onDragStart(e, form.id)}
            ondragend={() => (dropTarget = null)}
            onclick={(e) => clickCard(e, form.id)}
            ondblclick={() => goto(formUrl(form.id))}
            onkeydown={(e) => e.key === 'Enter' && goto(formUrl(form.id))}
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
              {#if version?.last}
                <span
                  class="rib-version"
                  class:changed={version.changed}
                  title={version.changed
                    ? $t('version.changedShort', { last: version.last.version })
                    : $t('version.exported', { v: version.last.version })}
                  >v{version.last.version}{#if version.changed}&nbsp;●{/if}</span
                >
              {/if}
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
    {:else if currentDb === -1}
      <div class="no-db">
        <p>
          {$t(
            databases.some((d) => d.connecting)
              ? 'db.connectingAll'
              : databases.length > 0
                ? 'db.noneReachable'
                : 'db.none',
          )}
        </p>
        <div class="no-db-actions">
          <button class="primary" onclick={openDatabase}>{$t('db.open')}</button>
          <button onclick={newDatabase}>{$t('db.new')}</button>
        </div>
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
  ul {
    list-style: none;
    padding: 0;
    margin: 0 0 0.5rem;
  }
  li {
    border-radius: 6px;
  }
  .db-section {
    margin-bottom: 0.9rem;
    border-radius: 8px;
  }
  .db-section.drop {
    outline: 2px dashed var(--accent);
    outline-offset: 2px;
    background: #e3edf3;
  }
  .db-head {
    display: flex;
    align-items: center;
    gap: 0.15rem;
    margin-bottom: 0.25rem;
  }
  .db-toggle {
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    border: none;
    background: transparent;
    padding: 0.2rem 0.3rem;
    font-size: 0.75rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    text-align: left;
  }
  .db-head.current .db-toggle {
    color: var(--text);
  }
  .db-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .arrow {
    flex: none;
    transition: transform 0.12s;
  }
  .arrow.open {
    transform: rotate(90deg);
  }
  .icon {
    border: none;
    background: transparent;
    color: var(--muted);
    padding: 0.15rem 0.3rem;
    display: flex;
    align-items: center;
    border-radius: 4px;
  }
  .icon:hover {
    color: var(--accent);
    background: #ece6de;
  }
  .db-head.unavailable .db-toggle {
    color: var(--muted);
    opacity: 0.75;
  }
  .reconnect {
    font-size: 0.9rem;
    line-height: 1;
  }
  .reconnect.spinning {
    animation: spin 1.2s linear infinite;
  }
  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }
  .offline {
    margin-left: auto;
    text-transform: none;
    letter-spacing: 0;
    font-size: 0.7rem;
    white-space: nowrap;
  }
  .no-db {
    margin: 4rem auto;
    text-align: center;
    color: var(--muted);
  }
  .no-db-actions {
    display: flex;
    gap: 0.6rem;
    justify-content: center;
    margin-top: 1rem;
  }
  .icon.close {
    font-size: 0.75rem;
    opacity: 0.45;
  }
  .db-head:hover .icon.close {
    opacity: 1;
  }
  .menu-heading {
    font-size: 0.7rem;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--muted);
    margin: 0.4rem 0.6rem 0.15rem !important;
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
  .rib-version {
    margin-left: auto;
    font-size: 0.75rem;
  }
  .rib-version.changed {
    color: #b06f00;
    font-weight: 600;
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
