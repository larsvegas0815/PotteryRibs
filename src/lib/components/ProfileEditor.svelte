<script lang="ts">
  // 2D side view of the vessel. The right half is a cross-section with handles to shape it,
  // the left half the mirrored silhouette. Lengths in mm, fired size.
  import { onMount } from 'svelte';
  import {
    crossSection,
    normalizeProfile,
    outerContour,
    resizeProfile,
    wallPolyline,
    type Profile,
    type Pt,
  } from '$lib/geometry';
  import { t } from '$lib/i18n';
  import { fmtNum } from '$lib/format';

  interface Props {
    profile: Profile;
    readonly?: boolean;
    /** live updates while dragging */
    onchange: (p: Profile) => void;
    /** end of a gesture: record undo step and save */
    oncommit: () => void;
  }
  let { profile, readonly = false, onchange, oncommit }: Props = $props();

  type Target =
    | { kind: 'rim' }
    | { kind: 'wall'; i: number }
    | { kind: 'junction' }
    | { kind: 'ringOuter' }
    | { kind: 'ringInner' }
    | { kind: 'innerRingOuter' }
    | { kind: 'innerRingInner' }
    | { kind: 'recess' };

  let svg: SVGSVGElement;
  let container: HTMLDivElement;
  let box = $state({ w: 800, h: 600 });
  let drag = $state<{ target: Target; start: Profile } | null>(null);
  let selected = $state<number | null>(null);
  let editing = $state<{ what: 'height' | 'diameter'; value: string; x: number; y: number } | null>(null);

  // ---- view box: fitted to the vessel, frozen while dragging so the view does not jump ----

  function fit(p: Profile) {
    const pts = outerContour(p, 12);
    const maxR = Math.max(...pts.map((q) => q.r), 20);
    const h = Math.max(p.rim.y, 20);
    // room to drag the vessel bigger, and for the dimension lines
    const halfW = maxR * 1.25 + 28;
    const top = h * 1.15 + 24;
    const bottom = 14;
    return { x: -halfW, y: -top, w: 2 * halfW, h: top + bottom };
  }
  let frozenView = $state<ReturnType<typeof fit> | null>(null);
  const view = $derived(frozenView ?? fit(profile));
  // the svg keeps its aspect ratio: the pixel width that maps to view.w is limited by the height
  const pxWidth = $derived(Math.min(box.w, (box.h * view.w) / view.h) || 800);
  const mmPerPx = $derived(view.w / pxWidth);
  const handleR = $derived(7 * mmPerPx);
  const fontSize = $derived(12 * mmPerPx);

  onMount(() => {
    const ro = new ResizeObserver(() => {
      const rect = svg.getBoundingClientRect();
      box = { w: rect.width, h: rect.height };
    });
    ro.observe(svg);
    return () => ro.disconnect();
  });

  // ---- geometry for drawing ----

  const section = $derived(crossSection(profile, 24));
  const wall = $derived(wallPolyline(profile, 24));
  const silhouette = $derived([
    { r: 0, y: 0 },
    { r: profile.foot.recess > 0 ? profile.foot.ring.outerRadius : profile.foot.junction.r, y: 0 },
    ...wall,
    { r: 0, y: profile.rim.y },
  ]);
  const maxR = $derived(Math.max(...wall.map((q) => q.r), profile.foot.junction.r));

  const pathOf = (pts: Pt[], mirror = false, close = true) =>
    pts.map((q, i) => `${i ? 'L' : 'M'}${(mirror ? -q.r : q.r).toFixed(2)} ${(-q.y).toFixed(2)}`).join(' ') +
    (close ? ' Z' : '');

  // ---- pointer handling ----

  function toMm(e: PointerEvent | MouseEvent): Pt {
    const m = svg.getScreenCTM();
    if (!m) return { r: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { r: p.x, y: -p.y };
  }

  const snap = (v: number) => Math.round(v * 2) / 2;

  function startDrag(e: PointerEvent, target: Target) {
    if (readonly) return;
    e.stopPropagation();
    e.preventDefault();
    svg.setPointerCapture(e.pointerId);
    frozenView = view;
    drag = { target, start: structuredClone($state.snapshot(profile)) as Profile };
    if (target.kind === 'wall') selected = target.i;
    else selected = null;
  }

  function onMove(e: PointerEvent) {
    if (!drag) return;
    const pos = toMm(e);
    const r = snap(Math.max(0, pos.r));
    const y = snap(Math.max(0, pos.y));
    const p = structuredClone($state.snapshot(profile)) as Profile;
    const f = p.foot;
    switch (drag.target.kind) {
      case 'rim': {
        if (e.altKey) {
          // only the rim point; the rest of the wall stays
          const lastWallY = p.wall.length ? p.wall[p.wall.length - 1].y : f.junction.y;
          p.rim = { r: Math.max(5, r), y: Math.max(lastWallY + 1, y) };
          onchange(normalizeProfile(p));
        } else {
          onchange(resizeProfile(drag.start, Math.max(5, r), Math.max(10, y)));
        }
        return;
      }
      case 'wall': {
        const i = drag.target.i;
        const below = i > 0 ? p.wall[i - 1].y : f.junction.y;
        const above = i < p.wall.length - 1 ? p.wall[i + 1].y : p.rim.y;
        p.wall[i] = { r: Math.max(1, r), y: Math.min(above - 0.5, Math.max(below + 0.5, y)) };
        break;
      }
      case 'junction': {
        const firstY = p.wall.length ? p.wall[0].y : p.rim.y;
        f.junction = { r: Math.max(5, r), y: Math.min(firstY - 0.5, Math.max(f.recess, y)) };
        break;
      }
      case 'ringOuter':
        f.ring.outerRadius = Math.min(f.junction.r, Math.max(f.ring.innerRadius + 2, r));
        break;
      case 'ringInner':
        f.ring.innerRadius = Math.min(f.ring.outerRadius - 2, Math.max((f.innerRing?.outerRadius ?? 0) + 2, r));
        break;
      case 'innerRingOuter':
        if (f.innerRing) f.innerRing.outerRadius = Math.min(f.ring.innerRadius - 2, Math.max(f.innerRing.innerRadius + 2, r));
        break;
      case 'innerRingInner':
        if (f.innerRing) f.innerRing.innerRadius = Math.min(f.innerRing.outerRadius - 2, Math.max(0, r));
        break;
      case 'recess':
        f.recess = Math.min(f.junction.y, y);
        break;
    }
    onchange(normalizeProfile(p));
  }

  function endDrag(e: PointerEvent) {
    if (!drag) return;
    svg.releasePointerCapture(e.pointerId);
    drag = null;
    frozenView = null;
    oncommit();
  }

  /** Click on the wall: new point there. */
  function addPoint(e: MouseEvent) {
    if (readonly) return;
    const pos = toMm(e);
    let best = wall[0], bd = Infinity;
    for (const q of wall) {
      const d = Math.hypot(q.r - pos.r, q.y - pos.y);
      if (d < bd) [best, bd] = [q, d];
    }
    const p = structuredClone($state.snapshot(profile)) as Profile;
    const np = { r: snap(best.r), y: snap(best.y) };
    if (np.y <= p.foot.junction.y + 0.5 || np.y >= p.rim.y - 0.5) return;
    if (p.wall.some((w) => Math.abs(w.y - np.y) < 1)) return;
    p.wall.push(np);
    const n = normalizeProfile(p);
    selected = n.wall.findIndex((w) => w.y === np.y);
    onchange(n);
    oncommit();
  }

  function removePoint(i: number) {
    if (readonly) return;
    const p = structuredClone($state.snapshot(profile)) as Profile;
    p.wall.splice(i, 1);
    selected = null;
    onchange(normalizeProfile(p));
    oncommit();
  }

  function onKey(e: KeyboardEvent) {
    if (editing || selected === null) return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removePoint(selected);
    } else if (e.key === 'Escape') {
      selected = null;
    }
  }

  // ---- dimensions: click the label to type an exact value ----

  function startEdit(what: 'height' | 'diameter', at: Pt) {
    if (readonly) return;
    const m = svg.getScreenCTM();
    const c = container.getBoundingClientRect();
    if (!m) return;
    const s = new DOMPoint(at.r, -at.y).matrixTransform(m);
    const value = what === 'height' ? profile.rim.y : profile.rim.r * 2;
    editing = { what, value: fmtNum(value, 1), x: s.x - c.left, y: s.y - c.top };
  }

  function finishEdit(apply: boolean) {
    if (!editing) return;
    const v = parseFloat(editing.value.replace(',', '.'));
    const what = editing.what;
    editing = null;
    if (!apply || !Number.isFinite(v) || v <= 0) return;
    const p = $state.snapshot(profile) as Profile;
    onchange(what === 'height' ? resizeProfile(p, p.rim.r, v) : resizeProfile(p, v / 2, p.rim.y));
    oncommit();
  }

  const focus = (el: HTMLInputElement) => {
    el.focus();
    el.select();
  };

  // dimension line positions
  const dimX = $derived(-maxR - 14);
  const dimY = $derived(profile.rim.y + 12);
</script>

<svelte:window onkeydown={onKey} />

<div class="editor" bind:this={container}>
  <svg
    bind:this={svg}
    viewBox="{view.x} {view.y} {view.w} {view.h}"
    preserveAspectRatio="xMidYMid meet"
    onpointermove={onMove}
    onpointerup={endDrag}
    onpointercancel={endDrag}
    onpointerdown={() => (selected = null)}
    class:dragging={drag !== null}
    role="application"
    aria-label={$t('editor.canvas')}
  >
    <defs>
      <pattern id="grid" width="10" height="10" patternUnits="userSpaceOnUse">
        <path d="M 10 0 L 0 0 0 10" fill="none" stroke="var(--grid)" stroke-width={mmPerPx} />
      </pattern>
    </defs>
    <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="url(#grid)" />

    <!-- table -->
    <line x1={view.x} x2={view.x + view.w} y1="0" y2="0" stroke="var(--table)" stroke-width={2 * mmPerPx} />
    <!-- axis -->
    <line
      x1="0"
      x2="0"
      y1={4}
      y2={-profile.rim.y - 6}
      stroke="var(--axis)"
      stroke-width={mmPerPx}
      stroke-dasharray="{6 * mmPerPx} {4 * mmPerPx}"
    />

    <!-- left: silhouette, right: cross-section -->
    <path d={pathOf(silhouette, true)} fill="var(--clay-side)" stroke="var(--clay-line)" stroke-width={1.5 * mmPerPx} />
    <path d={pathOf(section)} fill="var(--clay-cut)" stroke="var(--clay-line)" stroke-width={1.5 * mmPerPx} />

    {#if !readonly}
      <!-- wide invisible stroke: click on the wall to add a point (pointer only, values can be typed elsewhere) -->
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <path
        d={pathOf(wall, false, false)}
        fill="none"
        stroke="transparent"
        stroke-width={handleR * 2}
        class="wall-hit"
        onclick={addPoint}
        onpointerdown={(e) => e.stopPropagation()}
        role="button"
        tabindex="-1"
        aria-label={$t('editor.addPoint')}
      />
    {/if}

    <!-- dimensions -->
    <g class="dim" stroke="var(--dim)" stroke-width={mmPerPx} fill="var(--dim)">
      <line x1={dimX} x2={dimX} y1="0" y2={-profile.rim.y} />
      <line x1={dimX - 3} x2={dimX + 3} y1="0" y2="0" />
      <line x1={dimX - 3} x2={dimX + 3} y1={-profile.rim.y} y2={-profile.rim.y} />
      <line x1={-profile.rim.r} x2={profile.rim.r} y1={-dimY} y2={-dimY} />
      <line x1={-profile.rim.r} x2={-profile.rim.r} y1={-dimY - 3} y2={-dimY + 3} />
      <line x1={profile.rim.r} x2={profile.rim.r} y1={-dimY - 3} y2={-dimY + 3} />
      <line x1={-profile.rim.r} x2={-profile.rim.r} y1={-dimY + 3} y2={-profile.rim.y} stroke-dasharray="{2 * mmPerPx}" />
      <line x1={profile.rim.r} x2={profile.rim.r} y1={-dimY + 3} y2={-profile.rim.y} stroke-dasharray="{2 * mmPerPx}" />
    </g>
    <text
      class="dim-label"
      class:editable={!readonly}
      x={dimX - 4}
      y={-profile.rim.y / 2}
      font-size={fontSize}
      text-anchor="middle"
      transform="rotate(-90 {dimX - 4} {-profile.rim.y / 2})"
      onclick={() => startEdit('height', { r: dimX - 4, y: profile.rim.y / 2 })}
      role="button"
      tabindex="0"
      onkeydown={(e) => e.key === 'Enter' && startEdit('height', { r: dimX - 4, y: profile.rim.y / 2 })}
    >{fmtNum(profile.rim.y, 1)} mm</text>
    <text
      class="dim-label"
      class:editable={!readonly}
      x="0"
      y={-dimY - 3}
      font-size={fontSize}
      text-anchor="middle"
      onclick={() => startEdit('diameter', { r: 0, y: dimY + 3 })}
      role="button"
      tabindex="0"
      onkeydown={(e) => e.key === 'Enter' && startEdit('diameter', { r: 0, y: dimY + 3 })}
    >Ø {fmtNum(profile.rim.r * 2, 1)} mm</text>

    {#if !readonly}
      <!-- foot handles -->
      <g class="handles foot">
        {#if profile.foot.recess > 0}
          {#if profile.foot.innerRing}
            {@render diamond({ r: profile.foot.innerRing.innerRadius, y: 0 }, { kind: 'innerRingInner' }, $t('editor.innerRingInner'))}
            {@render diamond({ r: profile.foot.innerRing.outerRadius, y: 0 }, { kind: 'innerRingOuter' }, $t('editor.innerRingOuter'))}
          {/if}
          {@render diamond({ r: profile.foot.ring.innerRadius, y: 0 }, { kind: 'ringInner' }, $t('editor.ringInner'))}
          {@render diamond({ r: profile.foot.ring.outerRadius, y: 0 }, { kind: 'ringOuter' }, $t('editor.ringOuter'))}
        {/if}
        {@render diamond({ r: 0, y: profile.foot.recess }, { kind: 'recess' }, $t('editor.recess'))}
      </g>

      <!-- wall -->
      <g class="handles">
        <rect
          x={profile.foot.junction.r - handleR * 0.85}
          y={-profile.foot.junction.y - handleR * 0.85}
          width={handleR * 1.7}
          height={handleR * 1.7}
          class="handle junction"
          onpointerdown={(e) => startDrag(e, { kind: 'junction' })}
          role="button"
          tabindex="-1"
          aria-label={$t('editor.junction')}
        ><title>{$t('editor.junction')}</title></rect>
        {#each profile.wall as w, i (i)}
          <circle
            cx={w.r}
            cy={-w.y}
            r={handleR}
            class="handle point"
            class:selected={selected === i}
            onpointerdown={(e) => startDrag(e, { kind: 'wall', i })}
            ondblclick={() => removePoint(i)}
            role="button"
            tabindex="-1"
            aria-label={$t('editor.point')}
          ><title>{$t('editor.pointHint')}</title></circle>
        {/each}
        <circle
          cx={profile.rim.r}
          cy={-profile.rim.y}
          r={handleR * 1.25}
          class="handle rim"
          onpointerdown={(e) => startDrag(e, { kind: 'rim' })}
          role="button"
          tabindex="-1"
          aria-label={$t('editor.rim')}
        ><title>{$t('editor.rimHint')}</title></circle>
      </g>
    {/if}
  </svg>

  {#if editing}
    <input
      class="dim-input"
      style="left: {editing.x}px; top: {editing.y}px"
      bind:value={editing.value}
      use:focus
      onkeydown={(e) => {
        if (e.key === 'Enter') finishEdit(true);
        if (e.key === 'Escape') finishEdit(false);
      }}
      onblur={() => finishEdit(true)}
      inputmode="decimal"
    />
  {/if}

  {#if !readonly}
    <p class="hint">{$t('editor.hint')}</p>
  {/if}
</div>

{#snippet diamond(at: Pt, target: Target, label: string)}
  <rect
    x={at.r - handleR * 0.7}
    y={-at.y - handleR * 0.7}
    width={handleR * 1.4}
    height={handleR * 1.4}
    transform="rotate(45 {at.r} {-at.y})"
    class="handle foot-handle"
    onpointerdown={(e) => startDrag(e, target)}
    role="button"
    tabindex="-1"
    aria-label={label}
  ><title>{label}</title></rect>
{/snippet}

<style>
  .editor {
    position: relative;
    width: 100%;
    height: 100%;
    --grid: #e7e1d8;
    --table: #b9ab98;
    --axis: #b9ab98;
    --clay-side: #e9dccb;
    --clay-cut: #c99f78;
    --clay-line: #7d5a3c;
    --dim: #6f6458;
    --handle: #ffffff;
    --handle-line: #2f6f8f;
  }
  svg {
    width: 100%;
    height: 100%;
    display: block;
    touch-action: none;
    user-select: none;
  }
  .wall-hit {
    cursor: copy;
  }
  .handle {
    fill: var(--handle);
    stroke: var(--handle-line);
    stroke-width: 2px;
    vector-effect: non-scaling-stroke;
    cursor: grab;
  }
  .handle.selected {
    fill: var(--handle-line);
  }
  .handle.rim {
    fill: var(--handle-line);
    cursor: nwse-resize;
  }
  .handle.junction {
    fill: #f3e3c3;
  }
  .foot-handle {
    fill: #f3e3c3;
    cursor: ew-resize;
  }
  .dragging .handle {
    cursor: grabbing;
  }
  .dim-label {
    fill: var(--dim);
    font-family: inherit;
  }
  .dim-label.editable {
    cursor: text;
    text-decoration: underline dotted;
  }
  .dim-input {
    position: absolute;
    transform: translate(-50%, -50%);
    width: 5.5em;
    font: inherit;
    text-align: center;
    padding: 2px 4px;
  }
  .hint {
    position: absolute;
    left: 0;
    right: 0;
    bottom: 0.25rem;
    margin: 0;
    text-align: center;
    font-size: 0.8rem;
    color: #8a8178;
    pointer-events: none;
  }
</style>
