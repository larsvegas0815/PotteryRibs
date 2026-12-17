<script lang="ts">
  import { onMount } from 'svelte';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { api, STATUSES, type Collection, type FormStatus, type Slicer, type StoredForm } from '$lib/api';
  import { t } from '$lib/i18n';
  import { fmtNum } from '$lib/format';
  import { docFromStored, GLAZE_COLORS, History, type FormDoc } from '$lib/formdoc';
  import { fileBase, saveFile } from '$lib/files';
  import {
    capacityMl,
    clayEstimate,
    DEFAULT_CLAY,
    defaultHandle,
    diePlate,
    dieTriangles,
    DIE_SHAPES,
    formerTriangles,
    HANDLE_SECTIONS,
    handleLength,
    sectionArea,
    sectionSvg,
    wetProfile,
    type Handle,
    normalizeProfile,
    ribLaserSvg,
    ribShape,
    ribTriangles,
    toBinaryStl,
    wallPolyline,
    wetFactor,
    type GlazeFinish,
    type Profile,
    type RibBevel,
  } from '$lib/geometry';
  import ProfileEditor from '$lib/components/ProfileEditor.svelte';
  import Preview3D from '$lib/components/Preview3D.svelte';
  import HandleSection from '$lib/components/HandleSection.svelte';

  const id = $derived(Number(page.params.id));
  /** database the form is in (query ?db=, 0 = the app's own) */
  const dbId = $derived(Number(page.url.searchParams.get('db') ?? 0));
  /** database of the loaded form: saving goes there even while the route changes */
  let formDb = 0;

  let form = $state<StoredForm | null>(null);
  let doc = $state<FormDoc | null>(null);
  let collections = $state<Collection[]>([]);
  let saveState = $state<'saved' | 'pending' | 'error'>('saved');
  let error = $state<string | null>(null);
  let message = $state<string | null>(null);
  let slicers = $state<Slicer[] | null>(null);
  /** which STL's slicer menu is open */
  type StlKind = 'rib' | 'former' | 'die';
  let slicerMenu = $state<StlKind | null>(null);
  /** where the last export message is shown */
  let messageAt = $state<'rib' | 'handle'>('rib');
  let history = $state.raw<History<FormDoc> | null>(null);
  let historyTick = $state(0); // makes canUndo/canRedo reactive
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const readonly = $derived(form?.status === 'production');

  // (re)load when the route changes, e.g. after duplicating
  $effect(() => {
    void id;
    void dbId;
    load();
  });

  onMount(() => {
    api.installedSlicers().then(
      (s) => (slicers = s),
      () => (slicers = []),
    );
    return () => {
      if (saveTimer) {
        clearTimeout(saveTimer);
        void save();
      }
    };
  });

  async function load() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      await save();
    }
    form = null;
    doc = null;
    try {
      const db = dbId;
      const [f, cs] = await Promise.all([api.getForm(db, id), api.listCollections(db)]);
      formDb = db;
      form = f;
      collections = cs;
      doc = docFromStored(f);
      history = new History($state.snapshot(doc) as FormDoc);
    } catch (e) {
      error = String(e);
    }
  }

  // ---- editing, undo, saving ----

  function setProfile(p: Profile) {
    if (doc) doc.profile = p;
  }

  /** End of an edit: undo step and (debounced) save. */
  function commit() {
    if (!doc || !history) return;
    history.push($state.snapshot(doc) as FormDoc);
    historyTick++;
    scheduleSave();
  }

  function scheduleSave() {
    saveState = 'pending';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  }

  async function save() {
    saveTimer = undefined;
    if (!doc || !form) return;
    try {
      await api.updateForm(formDb, form.id, {
        name: form.name,
        status: form.status,
        profile: JSON.stringify(doc.profile),
        rib: JSON.stringify(doc.rib),
        glaze: JSON.stringify(doc.glaze),
      });
      saveState = 'saved';
    } catch (e) {
      saveState = 'error';
      error = String(e);
    }
  }

  function undo() {
    const s = history?.undo();
    if (s && doc) {
      Object.assign(doc, s);
      historyTick++;
      scheduleSave();
    }
  }

  function redo() {
    const s = history?.redo();
    if (s && doc) {
      Object.assign(doc, s);
      historyTick++;
      scheduleSave();
    }
  }

  function onKey(e: KeyboardEvent) {
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
      e.preventDefault();
      if (e.shiftKey) redo();
      else undo();
    }
  }

  /** Changes made in the side panel: apply, normalize, commit. */
  function edit(f: (d: FormDoc) => void) {
    if (!doc) return;
    f(doc);
    doc.profile = normalizeProfile(doc.profile);
    commit();
  }

  async function setCollections(cid: number, on: boolean) {
    if (!form) return;
    const ids = on ? [...form.collectionIds, cid] : form.collectionIds.filter((c) => c !== cid);
    if (ids.length === 0) return; // a form stays in at least one collection
    await api.setFormCollections(formDb, form.id, ids);
    form.collectionIds = ids;
  }

  // ---- derived figures ----

  const figures = $derived.by(() => {
    if (!doc) return null;
    const p = doc.profile;
    const wf = wetFactor(p);
    const maxR = Math.max(...wallPolyline(p, 24).map((q) => q.r));
    return {
      capacity: capacityMl(p),
      clay: clayEstimate(p).weightG,
      diameter: p.rim.r * 2,
      height: p.rim.y,
      maxDiameter: maxR * 2,
      wetDiameter: p.rim.r * 2 * wf,
      wetHeight: p.rim.y * wf,
    };
  });

  const rib = $derived(doc ? ribShape(doc.profile, doc.rib) : null);

  // ---- handle ----

  const handleFigures = $derived.by(() => {
    const p = doc?.profile;
    if (!p?.handle?.enabled) return null;
    const wet = wetProfile(p);
    const length = handleLength(wet, wet.handle!);
    const volumeCm3 = (sectionArea(wet.handle!) * length) / 1000;
    return {
      length,
      clay: volumeCm3 * DEFAULT_CLAY.density * (1 + DEFAULT_CLAY.allowance),
      die: diePlate(p),
      wetWidth: wet.handle!.width,
      wetThickness: wet.handle!.thickness,
    };
  });

  function setHandleEnabled(on: boolean) {
    edit((d) => {
      if (d.profile.handle) d.profile.handle.enabled = on;
      else if (on) d.profile.handle = defaultHandle(d.profile);
    });
  }

  /** Live changes from the section editor (normalized when the gesture ends). */
  function setHandle(h: Handle) {
    if (doc) doc.profile.handle = h;
  }

  async function exportHandleSvg() {
    if (!doc || !form || !figures) return;
    const svg = sectionSvg(doc.profile);
    const name = `${fileBase(form.name, figures.diameter, figures.height)}-${$t('handle.fileSuffix.section')}.svg`;
    if (svg && (await saveFile(name, svg, { name: 'SVG', ext: 'svg' }))) flash($t('export.saved'), 'handle');
  }

  const labels = $derived.by(() => {
    if (!form || !figures) return [];
    const collection = collections.find((c) => form!.collectionIds.includes(c.id));
    return [
      collection?.name ?? '',
      form.name,
      `Ø ${fmtNum(figures.diameter, 1)} × ${fmtNum(figures.height, 1)} mm`,
      `${fmtNum(Math.round(figures.clay / 10) * 10)} g`,
    ];
  });

  const ribPreview = $derived(
    rib ? ribLaserSvg(rib, { labels }).replace(/width="[\d.]+mm" height="[\d.]+mm"/, 'width="100%"') : '',
  );

  // ---- export ----

  async function exportStl(kind: StlKind) {
    const stl = stlData(kind);
    if (!stl) return;
    if (await saveFile(stl.name, stl.data, { name: 'STL', ext: 'stl' })) flash($t('export.saved'), where(kind));
  }

  const where = (kind: StlKind) => (kind === 'rib' ? 'rib' : 'handle');

  /** The STL of the rib, the handle former or the die plate, with its file name. */
  function stlData(kind: StlKind) {
    if (!doc || !rib || !form || !figures) return null;
    const base = fileBase(form.name, figures.diameter, figures.height);
    const header = `PotteryRibs ${form.name}`;
    if (kind === 'rib') {
      return {
        name: `${base}-${$t('export.fileSuffix')}.stl`,
        data: toBinaryStl(ribTriangles(rib, doc.rib.thickness, doc.rib.bevel), header),
      };
    }
    const tri = kind === 'former' ? formerTriangles(doc.profile) : dieTriangles(doc.profile);
    if (!tri) {
      flash($t('handle.noFormer'), 'handle');
      return null;
    }
    return { name: `${base}-${$t(`handle.fileSuffix.${kind}`)}.stl`, data: toBinaryStl(tri, header) };
  }

  async function sendToSlicer(kind: StlKind, s: Slicer) {
    slicerMenu = null;
    const stl = stlData(kind);
    if (!stl) return;
    try {
      await api.openInSlicer(s.id, stl.name, stl.data);
      flash($t('export.opened', { name: s.name }), where(kind));
    } catch (e) {
      flash($t('common.error', { message: String(e) }), where(kind));
    }
  }

  async function exportSvg() {
    if (!rib || !form || !figures) return;
    const svg = ribLaserSvg(rib, { labels });
    if (await saveFile(`${fileBase(form.name, figures.diameter, figures.height)}-${$t('export.fileSuffix')}.svg`, svg, { name: 'SVG', ext: 'svg' }))
      flash($t('export.saved'));
  }

  function flash(text: string, at: 'rib' | 'handle' = 'rib') {
    message = text;
    messageAt = at;
    setTimeout(() => (message = null), 2500);
  }

  async function duplicate() {
    if (!form) return;
    const copy = await api.duplicateForm(formDb, form.id, $t('forms.copyName', { name: form.name }));
    await goto(`/form/${copy}?db=${formDb}`);
  }

  const statuses = STATUSES;
  const finishes: GlazeFinish[] = ['matte', 'satin', 'gloss'];
  const bevels: RibBevel[] = ['none', 'right', 'left'];
</script>

<svelte:window
  onkeydown={onKey}
  onpointerdown={(e) => slicerMenu && !(e.target as HTMLElement).closest(".split") && (slicerMenu = null)}
/>

{#if error}
  <p class="error">{$t('common.error', { message: error })}</p>
{/if}

{#if form && doc && figures && rib}
  <div class="page">
    <header>
      <a class="back" href="/">← {$t('collections.title')}</a>
      <input
        class="name"
        bind:value={form.name}
        onchange={() => scheduleSave()}
        aria-label={$t('forms.name')}
      />
      <label class="status-label">
        {$t('forms.status')}
        <select bind:value={form.status} onchange={() => scheduleSave()}>
          {#each statuses as s (s)}
            <option value={s}>{$t(`status.${s}`)}</option>
          {/each}
        </select>
      </label>
      <div class="spacer"></div>
      {#key historyTick}
        <button onclick={undo} disabled={!history?.canUndo} title={$t('editor.undo')}>↶</button>
        <button onclick={redo} disabled={!history?.canRedo} title={$t('editor.redo')}>↷</button>
      {/key}
      <button onclick={duplicate}>{$t('forms.duplicate')}</button>
      <span class="save-state {saveState}">{$t(`save.${saveState}`)}</span>
    </header>

    {#if readonly}
      <p class="banner">{$t('editor.locked')}</p>
    {/if}

    <div class="main">
      <section class="canvas">
        <ProfileEditor profile={doc.profile} {readonly} onchange={setProfile} oncommit={commit} />
      </section>

      <aside>
        <div class="preview">
          <Preview3D profile={doc.profile} glaze={doc.glaze} />
        </div>

        <dl class="figures">
          <dt>{$t('info.capacity')}</dt>
          <dd>{fmtNum(Math.round(figures.capacity / 5) * 5)} ml</dd>
          <dt>{$t('info.clay')}</dt>
          <dd>≈ {fmtNum(Math.round(figures.clay / 10) * 10)} g</dd>
          <dt>{$t('info.wetSize')}</dt>
          <dd>Ø {fmtNum(figures.wetDiameter, 0)} × {fmtNum(figures.wetHeight, 0)} mm</dd>
          {#if figures.maxDiameter > figures.diameter + 1}
            <dt>{$t('info.maxDiameter')}</dt>
            <dd>Ø {fmtNum(figures.maxDiameter, 0)} mm</dd>
          {/if}
        </dl>

        <details open>
          <summary>{$t('glaze.title')}</summary>
          <div class="segmented">
            {#each finishes as f (f)}
              <button class:active={doc.glaze.finish === f} onclick={() => edit((d) => (d.glaze.finish = f))}>
                {$t(`glaze.${f}`)}
              </button>
            {/each}
          </div>
          <div class="swatches">
            {#each GLAZE_COLORS as c (c.key)}
              <button
                class="swatch"
                class:active={doc.glaze.color === c.value}
                style="background: {c.value}"
                title={$t(`glaze.color.${c.key}`)}
                aria-label={$t(`glaze.color.${c.key}`)}
                onclick={() => edit((d) => (d.glaze.color = c.value))}
              ></button>
            {/each}
          </div>
          <label class="check">
            <input
              type="checkbox"
              checked={doc.glaze.inside}
              onchange={(e) => edit((d) => (d.glaze.inside = e.currentTarget.checked))}
            />
            {$t('glaze.inside')}
          </label>
        </details>

        <details open>
          <summary>{$t('handle.title')}</summary>
          <label class="check">
            <input
              type="checkbox"
              checked={!!doc.profile.handle?.enabled}
              disabled={readonly}
              onchange={(e) => setHandleEnabled(e.currentTarget.checked)}
            />
            {$t('handle.enabled')}
          </label>
          {#if doc.profile.handle?.enabled && handleFigures}
            {@const h = doc.profile.handle}
            <div class="segmented">
              {#each HANDLE_SECTIONS as k (k)}
                <button class:active={h.section === k} disabled={readonly} onclick={() => edit((d) => (d.profile.handle!.section = k))}>
                  {$t(`handle.section.${k}`)}
                </button>
              {/each}
            </div>
            <HandleSection handle={h} {readonly} onchange={setHandle} oncommit={commit} />
            {@render numberRow($t('handle.width'), h.width, 3, 80, 0.5, (v) => (doc!.profile.handle!.width = v))}
            {@render numberRow($t('handle.thickness'), h.thickness, 2, 40, 0.5, (v) => (doc!.profile.handle!.thickness = v))}
            {#if h.section === 'rounded'}
              {@render numberRow($t('handle.corner'), h.corner, 0, 100, 5, (v) => (doc!.profile.handle!.corner = v), '%')}
            {/if}
            {#if h.section === 'curved'}
              <label class="row">
                {$t('handle.curve')}
                <input
                  class="slider"
                  type="range"
                  min="-1"
                  max="1"
                  step="0.05"
                  value={h.curve}
                  disabled={readonly}
                  oninput={(e) => setHandle({ ...h, curve: parseFloat(e.currentTarget.value) })}
                  onchange={() => commit()}
                  ondblclick={() => edit((d) => (d.profile.handle!.curve = 0))}
                  title={$t('handle.curveHint')}
                />
              </label>
            {/if}
            <p class="muted small">
              {$t('handle.wet', {
                w: fmtNum(handleFigures.wetWidth, 1),
                t: fmtNum(handleFigures.wetThickness, 1),
                l: fmtNum(Math.round(handleFigures.length)),
                g: fmtNum(Math.round(handleFigures.clay / 5) * 5),
              })}
            </p>
            <p class="subhead">{$t('handle.die')}</p>
            <div class="segmented">
              {#each DIE_SHAPES as k (k)}
                <button class:active={h.die.shape === k} disabled={readonly} onclick={() => edit((d) => (d.profile.handle!.die.shape = k))}>
                  {$t(`handle.die.${k}`)}
                </button>
              {/each}
            </div>
            {@render numberRow($t(h.die.shape === 'round' ? 'handle.die.diameter' : 'handle.die.width'), h.die.size, 20, 300, 1, (v) => (doc!.profile.handle!.die.size = v))}
            {#if h.die.shape === 'square'}
              {@render numberRow($t('handle.die.height'), h.die.height, 20, 300, 1, (v) => (doc!.profile.handle!.die.height = v))}
            {/if}
            {@render numberRow($t('handle.die.thickness'), h.die.thickness, 1, 30, 0.5, (v) => (doc!.profile.handle!.die.thickness = v))}
            {#if handleFigures.die && !handleFigures.die.fits}
              <p class="warning">{$t('handle.die.tooSmall')}</p>
            {/if}
            <div class="buttons">
              {@render stlButton('former', $t('handle.export.former'))}
              {@render stlButton('die', $t('handle.export.die'))}
            </div>
            <div class="buttons">
              <button onclick={exportHandleSvg}>{$t('handle.export.section')}</button>
            </div>
            {#if message && messageAt === 'handle'}<p class="flash">{message}</p>{/if}
          {/if}
        </details>

        <details open>
          <summary>{$t('rib.title')}</summary>
          <div class="rib-preview">{@html ribPreview}</div>
          {#if rib.warnings.includes('batTooSmall')}
            <p class="warning">{$t('rib.batTooSmall')}</p>
          {/if}
          <label class="row">
            {$t('rib.bevel')}
            <select value={doc.rib.bevel} onchange={(e) => edit((d) => (d.rib.bevel = e.currentTarget.value as RibBevel))}>
              {#each bevels as b (b)}
                <option value={b}>{$t(`rib.bevel.${b}`)}</option>
              {/each}
            </select>
          </label>
          <label class="check">
            <input
              type="checkbox"
              checked={doc.rib.batLocator.enabled}
              onchange={(e) => edit((d) => (d.rib.batLocator.enabled = e.currentTarget.checked))}
            />
            {$t('rib.batLocator')}
          </label>
          <label class="check">
            <input type="checkbox" checked={doc.rib.hole} onchange={(e) => edit((d) => (d.rib.hole = e.currentTarget.checked))} />
            {$t('rib.hole')}
          </label>
          {#if doc.rib.batLocator.enabled}
            {@render numberRow($t('rib.batDiameter'), doc.rib.batLocator.batDiameter, 50, 600, 5, (v) => (doc!.rib.batLocator.batDiameter = v))}
          {/if}
          {@render numberRow($t('rib.thickness'), doc.rib.thickness, 1, 12, 0.5, (v) => (doc!.rib.thickness = v))}
          <p class="muted small">{$t('rib.size', { w: fmtNum(rib.width), h: fmtNum(rib.height, 0) })}</p>
          <div class="buttons">
            {@render stlButton('rib', $t('export.stl'))}
            <button class="primary" onclick={exportSvg}>{$t('export.svg')}</button>
          </div>
          {#if message && messageAt === 'rib'}<p class="flash">{message}</p>{/if}
        </details>

        <details>
          <summary>{$t('advanced.title')}</summary>
          {@render numberRow($t('advanced.shrinkage'), doc.profile.shrinkage, 0, 30, 0.5, (v) => (doc!.profile.shrinkage = v), '%')}
          {@render numberRow($t('advanced.wallThickness'), doc.profile.wallThickness, 2, 20, 0.5, (v) => (doc!.profile.wallThickness = v))}
        </details>

        <details>
          <summary>{$t('collections.title')}</summary>
          {#each collections as c (c.id)}
            <label class="check">
              <input
                type="checkbox"
                checked={form.collectionIds.includes(c.id)}
                disabled={form.collectionIds.length === 1 && form.collectionIds[0] === c.id}
                onchange={(e) => setCollections(c.id, e.currentTarget.checked)}
              />
              {c.name}
            </label>
          {/each}
        </details>
      </aside>
    </div>
  </div>
{/if}

{#snippet stlButton(kind: StlKind, label: string)}
  <div class="split">
    <button class="primary" onclick={() => exportStl(kind)}>{label}</button>
    <button
      class="primary arrow"
      onclick={() => (slicerMenu = slicerMenu === kind ? null : kind)}
      title={$t('export.slicers')}
      aria-label={$t('export.slicers')}
      aria-expanded={slicerMenu === kind}>▾</button
    >
    {#if slicerMenu === kind}
      <div class="menu" role="menu">
        {#each slicers ?? [] as s (s.id)}
          <button role="menuitem" onclick={() => sendToSlicer(kind, s)}>{$t('export.openIn', { name: s.name })}</button>
        {:else}
          <p class="muted small">{$t('export.noSlicer')}</p>
        {/each}
      </div>
    {/if}
  </div>
{/snippet}

{#snippet numberRow(label: string, value: number, min: number, max: number, step: number, set: (v: number) => void, unit = 'mm')}
  <label class="row">
    {label}
    <span>
      <input
        type="number"
        {value}
        {min}
        {max}
        {step}
        onchange={(e) => {
          const v = Math.min(max, Math.max(min, parseFloat(e.currentTarget.value)));
          if (Number.isFinite(v)) edit(() => set(v));
        }}
      />
      {unit}
    </span>
  </label>
{/snippet}

<style>
  .status-label {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.85rem;
    color: var(--muted);
  }
  .page {
    display: flex;
    flex-direction: column;
    height: 100vh;
  }
  header {
    display: flex;
    align-items: center;
    gap: 0.5rem;
    padding: 0.6rem 1rem;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  .back {
    color: var(--muted);
    text-decoration: none;
    margin-right: 0.5rem;
  }
  .name {
    font-size: 1.15rem;
    font-weight: 600;
    border: 1px solid transparent;
    background: transparent;
    padding: 0.2rem 0.4rem;
    border-radius: 6px;
    min-width: 12rem;
  }
  .name:hover,
  .name:focus {
    border-color: var(--line);
    background: white;
  }
  .spacer {
    flex: 1;
  }
  .save-state {
    font-size: 0.8rem;
    color: var(--muted);
    min-width: 6rem;
    text-align: right;
  }
  .save-state.error {
    color: var(--error);
  }
  .banner {
    margin: 0;
    padding: 0.4rem 1rem;
    background: #f6ecd2;
    color: #6d5418;
    font-size: 0.9rem;
  }
  .main {
    flex: 1;
    display: flex;
    min-height: 0;
  }
  .canvas {
    flex: 1;
    min-width: 0;
    padding: 0.5rem;
  }
  aside {
    width: 360px;
    flex-shrink: 0;
    overflow-y: auto;
    border-left: 1px solid var(--line);
    background: var(--panel);
    padding: 0.75rem 1rem 2rem;
  }
  /* the 3D preview stays at the top while the panel scrolls */
  .preview {
    height: 260px;
    position: sticky;
    top: 0;
    z-index: 5;
    margin: -0.75rem -1rem 0;
    padding: 0.75rem 1rem 0.5rem;
    background: var(--panel);
    border-bottom: 1px solid var(--line);
    box-sizing: content-box;
  }
  .slider {
    flex: 1;
    max-width: 11rem;
  }
  .figures {
    display: grid;
    grid-template-columns: auto 1fr;
    gap: 0.25rem 1rem;
    margin: 0.75rem 0;
    font-size: 0.92rem;
  }
  .figures dt {
    color: var(--muted);
  }
  .figures dd {
    margin: 0;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }
  details {
    border-top: 1px solid var(--line);
    padding: 0.6rem 0;
  }
  summary {
    font-weight: 600;
    cursor: pointer;
    margin-bottom: 0.4rem;
  }
  .segmented {
    display: flex;
    gap: 0;
    margin: 0.4rem 0;
  }
  .segmented button {
    flex: 1;
    border-radius: 0;
  }
  .segmented button:first-child {
    border-radius: 6px 0 0 6px;
  }
  .segmented button:last-child {
    border-radius: 0 6px 6px 0;
  }
  .segmented button.active {
    background: var(--accent);
    color: white;
    border-color: var(--accent);
  }
  .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin: 0.5rem 0;
  }
  .swatch {
    width: 28px;
    height: 28px;
    border-radius: 50%;
    padding: 0;
    border: 2px solid white;
    box-shadow: 0 0 0 1px var(--line);
  }
  .swatch.active {
    box-shadow: 0 0 0 2px var(--accent);
  }
  .check {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    margin: 0.35rem 0;
  }
  .row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    margin: 0.35rem 0;
  }
  .row input[type='number'] {
    width: 5rem;
    text-align: right;
  }
  .rib-preview {
    background: white;
    border: 1px solid var(--line);
    border-radius: 8px;
    padding: 0.4rem;
    max-height: 220px;
    display: flex;
    justify-content: center;
  }
  .rib-preview :global(svg) {
    max-height: 200px;
    width: auto;
    max-width: 100%;
  }
  .buttons {
    display: flex;
    gap: 0.5rem;
    margin-top: 0.5rem;
  }
  .buttons > button,
  .split {
    flex: 1;
  }
  .split {
    position: relative;
    display: flex;
  }
  .split > button:first-child {
    flex: 1;
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
  }
  .split .arrow {
    padding: 0 0.55rem;
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
    border-left: 1px solid rgb(255 255 255 / 0.35);
  }
  .split .menu {
    position: absolute;
    bottom: calc(100% + 4px);
    left: 0;
    z-index: 20;
    min-width: 100%;
    background: white;
    border: 1px solid var(--line);
    border-radius: 8px;
    box-shadow: 0 6px 24px rgb(0 0 0 / 0.12);
    padding: 0.3rem;
    display: flex;
    flex-direction: column;
  }
  .split .menu button {
    border: none;
    background: transparent;
    color: var(--text);
    text-align: left;
    padding: 0.4rem 0.6rem;
    border-radius: 5px;
    white-space: nowrap;
  }
  .split .menu button:hover {
    background: #e3edf3;
  }
  .split .menu p {
    margin: 0.4rem 0.6rem;
  }
  .warning {
    color: #8a5a00;
    font-size: 0.85rem;
  }
  .flash {
    color: #2e7d32;
    font-size: 0.85rem;
  }
  .small {
    font-size: 0.82rem;
  }
  .subhead {
    margin: 0.8rem 0 0.2rem;
    font-size: 0.88rem;
    font-weight: 600;
  }
</style>
