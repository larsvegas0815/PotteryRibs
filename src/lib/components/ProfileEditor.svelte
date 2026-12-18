<script lang="ts">
  // 2D side view of the vessel. The right half is a cross-section with handles to shape it,
  // the left half the mirrored silhouette. Lengths in mm, fired size.
  import { onMount } from 'svelte';
  import {
    crossSection,
    FILL_GAP_DEFAULT,
    maxFillGap,
    filledContour,
    handleBand,
    handleInnerSize,
    handleCenterline,
    handleNodes,
    splitHandle,
    nearestOnWall,
    normalizeProfile,
    outerContour,
    resizeProfile,
    splitWall,
    stackOffset,
    wallNodes,
    wallPolyline,
    withHandles,
    type Node,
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
    /** an earlier state drawn over the vessel for comparison, e.g. an exported rib version */
    ghost?: { profile: Profile; label: string; part?: 'vessel' | 'handle' } | null;
  }
  let { profile, readonly = false, onchange, oncommit, ghost = null }: Props = $props();

  type Target =
    | { kind: 'rim' }
    | { kind: 'wall'; i: number }
    | { kind: 'junction' }
    | { kind: 'fill' }
    | { kind: 'attach'; which: 'top' | 'bottom' }
    | { kind: 'hpoint'; i: number }
    | { kind: 'htangent'; k: number; side: 'in' | 'out' }
    | { kind: 'handle'; k: number; side: 'in' | 'out' };

  let svg: SVGSVGElement;
  let container: HTMLDivElement;
  let box = $state({ w: 800, h: 600 });
  let drag = $state<{ target: Target; start: Profile } | null>(null);
  /** selected on-curve point, index into wallNodes (0 = foot junction, last = rim): its handles are shown */
  let selected = $state<number | null>(null);
  /** selected point of the handle, index into handleNodes (0 = upper attachment, last = lower) */
  let hSelected = $state<number | null>(null);
  let showStack = $state(false);
  type DimField = 'height' | 'diameter' | 'footDiameter' | 'footHeight';
  let editing = $state<{ what: DimField; value: string; x: number; y: number } | null>(null);

  // ---- view box: fitted to the vessel, frozen while dragging so the view does not jump ----

  function fit(p: Profile) {
    const pts = outerContour(p, 12);
    if (p.handle?.enabled) pts.push(...handleBand(p, p.handle));
    if (ghost) pts.push(...outerContour(ghost.profile, 12));
    if (ghostHandle) pts.push(...ghostHandle);
    const maxR = Math.max(...pts.map((q) => q.r), 20);
    const h = Math.max(p.rim.y, ghost?.profile.rim.y ?? 0, 20);
    // room to drag the vessel bigger, and for the dimension lines
    const halfW = maxR * 1.25 + 28;
    // with the stacking view, part of the copies above and below
    const extra = showStack ? Math.min(stackOffset(p), h) * 0.6 : 0;
    const top = h * 1.15 + 24 + extra;
    // the handle's inside width is dimensioned in a second row below the foot
    const bottom = (p.handle?.enabled ? 32 : 22) + extra;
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
  const ghostSection = $derived(ghost && ghost.part !== 'handle' ? crossSection(ghost.profile, 24) : null);
  /** an earlier handle: its band in the side view */
  const ghostHandle = $derived(
    ghost?.part === 'handle' && ghost.profile.handle ? handleBand(ghost.profile, ghost.profile.handle) : null,
  );
  const ghostHandleLabel = $derived.by(() => {
    if (!ghostHandle?.length) return null;
    return ghostHandle.reduce((m, q) => (q.r > m.r ? q : m), ghostHandle[0]);
  });
  const wall = $derived(wallPolyline(profile, 24));
  const silhouette = $derived([
    { r: 0, y: 0 },
    { r: profile.foot.junction.r, y: 0 },
    ...wall,
    { r: 0, y: profile.rim.y },
  ]);
  const maxR = $derived(Math.max(...wall.map((q) => q.r), profile.foot.junction.r));
  const nodes = $derived(wallNodes(profile));
  const stackDy = $derived(showStack ? stackOffset(profile) : 0);
  const handle = $derived(profile.handle?.enabled ? profile.handle : null);
  const handleShape = $derived(handle ? handleBand(profile, handle) : null);
  /** clear inside of the handle, dimensioned below (width) and on the right (height) */
  const inner = $derived(handle ? handleInnerSize(profile, handle) : null);
  const innerDimY = 18;
  const innerDimX = $derived(handleShape ? Math.max(...handleShape.map((q) => q.r)) + 8 : 0);
  const handleLine = $derived(handle ? handleCenterline(profile, handle) : null);
  const attachments = $derived(handle ? handleNodes(profile, handle) : null);

  // fill line: the level the capacity is computed to, a fill gap below the rim. Pale and wavy
  // because the figure is an estimate; it can be dragged up and down.
  const fillGap = $derived(profile.fillGap ?? FILL_GAP_DEFAULT);
  const fillLine = $derived.by(() => {
    const c = filledContour(profile);
    if (c.length < 2) return null;
    const { r, y } = c[c.length - 1];
    if (r < 4 * mmPerPx) return null;
    const amp = 1.6 * mmPerPx, wave = 16 * mmPerPx;
    const n = Math.max(8, Math.ceil(r / mmPerPx));
    const pts: string[] = [];
    for (let k = 0; k <= n; k++) {
      const x = (r * k) / n;
      const dy = amp * Math.sin((2 * Math.PI * x) / wave);
      pts.push(`${k ? 'L' : 'M'}${x.toFixed(2)} ${(-(y + dy)).toFixed(2)}`);
    }
    return { d: pts.join(' '), r, y };
  });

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

  /**
   * Last press on a point: a second press on the same one soon after is a double-click. (The
   * browser's dblclick goes to the svg, which captures the pointer, not to the point.)
   */
  let lastPress: { key: string; time: number } | null = null;

  function doubleClick(target: Target) {
    if (target.kind === 'wall') removePoint(target.i);
    else if (target.kind === 'hpoint') removeHandlePoint(target.i);
    else if (target.kind === 'handle') smoothNode(target.k, target.side);
    else if (target.kind === 'htangent') smoothHandlePoint(target.k, target.side);
  }

  function startDrag(e: PointerEvent, target: Target) {
    if (readonly) return;
    e.stopPropagation();
    e.preventDefault();
    const key = JSON.stringify(target), now = performance.now();
    if (lastPress && lastPress.key === key && now - lastPress.time < 450) {
      lastPress = null;
      doubleClick(target);
      return;
    }
    lastPress = { key, time: now };
    svg.setPointerCapture(e.pointerId);
    frozenView = view;
    drag = { target, start: structuredClone($state.snapshot(profile)) as Profile };
    if (target.kind === 'attach' || target.kind === 'hpoint' || target.kind === 'htangent') {
      selected = null;
      if (target.kind === 'attach') hSelected = target.which === 'top' ? 0 : (profile.handle?.points.length ?? 0) + 1;
      else if (target.kind === 'hpoint') hSelected = target.i + 1;
      return;
    }
    hSelected = null;
    if (target.kind === 'wall') selected = target.i + 1;
    else if (target.kind === 'junction') selected = 0;
    else if (target.kind === 'rim') selected = profile.wall.length + 1;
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
          p.rim = { ...p.rim, r: Math.max(5, r), y: Math.max(lastWallY + 1, y) };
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
        p.wall[i] = { ...p.wall[i], r: Math.max(1, r), y: Math.min(above - 0.5, Math.max(below + 0.5, y)) };
        break;
      }
      case 'handle': {
        const { k, side } = drag.target;
        const n = wallNodes(p)[k];
        const h = { r: pos.r - n.r, y: pos.y - n.y };
        const key = side === 'in' ? 'hin' : 'hout';
        const other = side === 'in' ? 'hout' : 'hin';
        n[key] = h;
        if (e.altKey) n.corner = true;
        else if (!n.corner) alignOpposite(n, key, other);
        break;
      }
      case 'fill': {
        p.fillGap = Math.min(maxFillGap(p), Math.max(0, snap(p.rim.y - pos.y)));
        break;
      }
      case 'attach': {
        // the attachments slide along the wall: only the height changes
        if (p.handle) p.handle[drag.target.which] = snap(pos.y);
        break;
      }
      case 'hpoint': {
        if (p.handle) p.handle.points[drag.target.i] = { ...p.handle.points[drag.target.i], r: snap(pos.r), y: snap(pos.y) };
        break;
      }
      case 'htangent': {
        const h = p.handle;
        if (!h) break;
        const { k, side } = drag.target;
        const n = handleNodes(p, h)[k];
        const v = { r: pos.r - n.r, y: pos.y - n.y };
        if (k === 0) h.topOut = v;
        else if (k === h.points.length + 1) h.bottomIn = v;
        else {
          const q = h.points[k - 1];
          const key = side === 'in' ? 'hin' : 'hout';
          q[key] = v;
          if (e.altKey) q.corner = true;
          else if (!q.corner) alignOpposite(q, key, side === 'in' ? 'hout' : 'hin');
        }
        break;
      }
      case 'junction': {
        // foot diameter and height
        const firstY = p.wall.length ? p.wall[0].y : p.rim.y;
        f.junction = { ...f.junction, r: Math.max(3, r), y: Math.min(firstY - 0.5, y) };
        break;
      }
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

  /** Turns the other handle so both stay in line (smooth point); it keeps its length. */
  function alignOpposite(n: Node, key: 'hin' | 'hout', other: 'hin' | 'hout') {
    const h = n[key], o = n[other];
    const len = h && Math.hypot(h.r, h.y);
    if (!h || !o || !len) return;
    const ol = Math.hypot(o.r, o.y);
    n[other] = { r: (-h.r / len) * ol, y: (-h.y / len) * ol };
  }

  /** Double-click on a handle: the point becomes smooth again. */
  function smoothNode(k: number, side: 'in' | 'out') {
    if (readonly) return;
    const p = structuredClone($state.snapshot(profile)) as Profile;
    const n = wallNodes(p)[k];
    delete n.corner;
    alignOpposite(n, side === 'in' ? 'hin' : 'hout', side === 'in' ? 'hout' : 'hin');
    onchange(normalizeProfile(p));
    oncommit();
  }

  /** Click on the wall: new point there, on the curve, without changing the shape. */
  function addPoint(e: MouseEvent) {
    if (readonly) return;
    const pos = toMm(e);
    const p = withHandles(structuredClone($state.snapshot(profile)) as Profile);
    const near = nearestOnWall(p, pos);
    if (near.t < 0.02 || near.t > 0.98) return; // on an existing point
    const { profile: n, index } = splitWall(p, near.seg, near.t);
    selected = index + 1;
    onchange(n);
    oncommit();
  }

  /** Click on the handle: new point on its centre line, without changing the curve. */
  function addHandlePoint(e: MouseEvent) {
    if (readonly || !profile.handle) return;
    const p = structuredClone($state.snapshot(profile)) as Profile;
    const s = splitHandle(p, p.handle!, toMm(e));
    if (!s) return;
    p.handle = s.handle;
    selected = null;
    hSelected = s.index + 1;
    onchange(normalizeProfile(p));
    oncommit();
  }

  /** Double-click on a handle point removes it; at least one stays. */
  function removeHandlePoint(i: number) {
    if (readonly || !profile.handle || profile.handle.points.length < 2) return;
    const p = structuredClone($state.snapshot(profile)) as Profile;
    p.handle!.points.splice(i, 1);
    hSelected = null;
    onchange(normalizeProfile(p));
    oncommit();
  }

  /** Double-click on a tangent end of a handle point: the point becomes smooth again. */
  function smoothHandlePoint(k: number, side: 'in' | 'out') {
    const h0 = profile.handle;
    if (readonly || !h0 || k < 1 || k > h0.points.length) return;
    const p = structuredClone($state.snapshot(profile)) as Profile;
    const q = p.handle!.points[k - 1];
    delete q.corner;
    alignOpposite(q, side === 'in' ? 'hin' : 'hout', side === 'in' ? 'hout' : 'hin');
    onchange(normalizeProfile(p));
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
    if (editing) return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') return;
    if (hSelected !== null && profile.handle) {
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault();
        if (hSelected > 0 && hSelected <= profile.handle.points.length) removeHandlePoint(hSelected - 1);
      } else if (e.key === 'Escape') hSelected = null;
      return;
    }
    if (selected === null) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      // only wall points can go, not the foot or the rim
      if (selected > 0 && selected <= profile.wall.length) removePoint(selected - 1);
    } else if (e.key === 'Escape') {
      selected = null;
    }
  }

  // ---- dimensions: click the label to type an exact value ----

  function currentValue(what: DimField): number {
    switch (what) {
      case 'height':
        return profile.rim.y;
      case 'diameter':
        return profile.rim.r * 2;
      case 'footDiameter':
        return profile.foot.junction.r * 2;
      case 'footHeight':
        return profile.foot.junction.y;
    }
  }

  function startEdit(what: DimField, at: Pt) {
    if (readonly) return;
    const m = svg.getScreenCTM();
    const c = container.getBoundingClientRect();
    if (!m) return;
    const s = new DOMPoint(at.r, -at.y).matrixTransform(m);
    editing = { what, value: fmtNum(currentValue(what), 1), x: s.x - c.left, y: s.y - c.top };
  }

  /** Edit field over the clicked label (for labels whose position is only known on screen). */
  function startEditAt(what: DimField, e: Event) {
    if (readonly) return;
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const c = container.getBoundingClientRect();
    editing = { what, value: fmtNum(currentValue(what), 1), x: r.left + r.width / 2 - c.left, y: r.top + r.height / 2 - c.top };
  }

  function finishEdit(apply: boolean) {
    if (!editing) return;
    const v = parseFloat(editing.value.replace(',', '.'));
    const what = editing.what;
    editing = null;
    // a foot height of 0 is allowed (flat base), every other value must be positive
    if (!apply || !Number.isFinite(v) || v < 0 || (v === 0 && what !== 'footHeight')) return;
    if (v === currentValue(what)) return;
    const p = structuredClone($state.snapshot(profile)) as Profile;
    if (what === 'height') onchange(resizeProfile(p, p.rim.r, v));
    else if (what === 'diameter') onchange(resizeProfile(p, v / 2, p.rim.y));
    else {
      // the same limits as dragging the foot point: below the first wall point
      const firstY = p.wall.length ? p.wall[0].y : p.rim.y;
      const j = p.foot.junction;
      p.foot.junction =
        what === 'footDiameter' ? { ...j, r: Math.max(3, v / 2) } : { ...j, y: Math.min(firstY - 0.5, v) };
      onchange(normalizeProfile(p));
    }
    oncommit();
  }

  const focus = (el: HTMLInputElement) => {
    el.focus();
    el.select();
  };

  // dimension line positions
  const dimX = $derived(-maxR - 14);
  const dimY = $derived(profile.rim.y + 12);
  const footDimY = $derived(6);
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
    onpointerdown={() => ((selected = null), (hSelected = null))}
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

    {#if showStack && stackDy > 0}
      <!-- stacking: the same piece above and below, pale and dashed -->
      {#each [stackDy, -stackDy] as dy (dy)}
        <g transform="translate(0 {-dy})" class="stack-copy" stroke-width={1.2 * mmPerPx} stroke-dasharray="{4 * mmPerPx} {3 * mmPerPx}">
          <path d={pathOf(section, true)} />
          <path d={pathOf(section)} />
        </g>
      {/each}
    {/if}

    <!-- left: silhouette, right: cross-section -->
    <path d={pathOf(silhouette, true)} fill="var(--clay-side)" stroke="var(--clay-line)" stroke-width={1.5 * mmPerPx} />
    {#if handleShape}
      <!-- the handle is cut in the same plane; the wall drawn over it hides its ends -->
      <path d={pathOf(handleShape)} fill="var(--clay-cut)" stroke="var(--clay-line)" stroke-width={1.5 * mmPerPx} />
    {/if}
    <path d={pathOf(section)} fill="var(--clay-cut)" stroke="var(--clay-line)" stroke-width={1.5 * mmPerPx} />

    {#if ghost && ghostSection}
      <!-- the earlier state: outline only, over the vessel so that every difference shows -->
      <g class="ghost">
        <path d={pathOf(ghostSection)} stroke-width={1.6 * mmPerPx} stroke-dasharray="{5 * mmPerPx} {3 * mmPerPx}" />
        <text x={ghost.profile.rim.r + 3 * mmPerPx} y={-ghost.profile.rim.y - 3 * mmPerPx} font-size={fontSize}>{ghost.label}</text>
      </g>
    {/if}
    {#if ghost && ghostHandle && ghostHandleLabel}
      <g class="ghost">
        <path d={pathOf(ghostHandle)} stroke-width={1.6 * mmPerPx} stroke-dasharray="{5 * mmPerPx} {3 * mmPerPx}" />
        <text x={ghostHandleLabel.r + 3 * mmPerPx} y={-ghostHandleLabel.y} font-size={fontSize}>{ghost.label}</text>
      </g>
    {/if}

    {#if fillLine}
      <path d={fillLine.d} class="fill-line" stroke-width={1.5 * mmPerPx} />
      {#if drag?.target.kind === 'fill'}
        <text class="fill-label" x={3 * mmPerPx} y={-fillLine.y - 5 * mmPerPx} font-size={fontSize * 0.9}
          >{$t('editor.fillGap', { d: fmtNum(fillGap, 1) })}</text
        >
      {/if}
    {/if}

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

    {#if handleLine && !readonly}
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <path
        d={pathOf(handleLine, false, false)}
        fill="none"
        stroke="transparent"
        stroke-width={Math.max(handleR * 2, handle?.thickness ?? 0)}
        class="wall-hit"
        onclick={addHandlePoint}
        onpointerdown={(e) => e.stopPropagation()}
        role="button"
        tabindex="-1"
        aria-label={$t('editor.addHandlePoint')}
      ><title>{$t('editor.addHandlePoint')}</title></path>
    {/if}

    {#if fillLine && !readonly}
      <line
        x1={0}
        x2={fillLine.r}
        y1={-fillLine.y}
        y2={-fillLine.y}
        class="fill-hit"
        stroke="transparent"
        stroke-width={handleR * 1.6}
        onpointerdown={(e) => startDrag(e, { kind: 'fill' })}
        role="slider"
        tabindex="-1"
        aria-valuemin={0}
        aria-valuemax={maxFillGap(profile)}
        aria-valuenow={fillGap}
        aria-label={$t('editor.fillLine')}
      ><title>{$t('editor.fillLine')}</title></line>
    {/if}

    <!-- dimensions -->
    <g class="dim" stroke="var(--dim)" stroke-width={mmPerPx} fill="var(--dim)">
      <line x1={dimX} x2={dimX} y1="0" y2={-profile.rim.y} />
      <line x1={dimX - 3} x2={dimX + 3} y1="0" y2="0" />
      <line x1={dimX - 3} x2={dimX + 3} y1={-profile.rim.y} y2={-profile.rim.y} />
      <line x1={-profile.rim.r} x2={profile.rim.r} y1={-dimY} y2={-dimY} />
      <!-- foot -->
        <line x1={-profile.foot.junction.r} x2={profile.foot.junction.r} y1={footDimY} y2={footDimY} />
        <line x1={-profile.foot.junction.r} x2={-profile.foot.junction.r} y1={footDimY - 3} y2={footDimY + 3} />
        <line x1={profile.foot.junction.r} x2={profile.foot.junction.r} y1={footDimY - 3} y2={footDimY + 3} />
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
    <!-- foot: diameter and height can each be clicked and typed -->
    <text class="dim-label" x="0" y={footDimY + fontSize * 1.2} font-size={fontSize * 0.9} text-anchor="middle">
      <tspan
        class:editable={!readonly}
        onclick={(e) => startEditAt('footDiameter', e)}
        onkeydown={(e) => e.key === 'Enter' && startEditAt('footDiameter', e)}
        role="button"
        tabindex="0"
        >{$t(profile.foot.junction.y > 0 ? 'editor.footDiameter' : 'editor.baseDiameter', {
          d: fmtNum(profile.foot.junction.r * 2, 1),
        })}</tspan
      ><tspan>{', '}</tspan><tspan
        class:editable={!readonly}
        onclick={(e) => startEditAt('footHeight', e)}
        onkeydown={(e) => e.key === 'Enter' && startEditAt('footHeight', e)}
        role="button"
        tabindex="0">{$t('editor.footHeight', { h: fmtNum(profile.foot.junction.y, 1) })}</tspan
      >
    </text>
    {#if inner}
      <!-- inside of the handle: shown, not editable -->
      {@const w = inner.widthAt}
      <g class="dim" stroke="var(--dim)" stroke-width={mmPerPx}>
        <line x1={w.wall.r} x2={w.inner.r} y1={innerDimY} y2={innerDimY} />
        <line x1={w.wall.r} x2={w.wall.r} y1={innerDimY - 3} y2={innerDimY + 3} />
        <line x1={w.inner.r} x2={w.inner.r} y1={innerDimY - 3} y2={innerDimY + 3} />
        <line x1={innerDimX} x2={innerDimX} y1={-inner.bottom.y} y2={-inner.top.y} />
        <line x1={innerDimX - 3} x2={innerDimX + 3} y1={-inner.top.y} y2={-inner.top.y} />
        <line x1={innerDimX - 3} x2={innerDimX + 3} y1={-inner.bottom.y} y2={-inner.bottom.y} />
      </g>
      <text class="dim-label" x={(w.wall.r + w.inner.r) / 2} y={innerDimY + fontSize * 1.2} font-size={fontSize * 0.9} text-anchor="middle"
        >{$t('editor.handleInner', { d: fmtNum(inner.width, 1) })}</text
      >
      <text
        class="dim-label"
        x={innerDimX + fontSize * 1.1}
        y={-(inner.top.y + inner.bottom.y) / 2}
        font-size={fontSize * 0.9}
        text-anchor="middle"
        transform="rotate(-90 {innerDimX + fontSize * 1.1} {-(inner.top.y + inner.bottom.y) / 2})"
        >{$t('editor.handleInner', { d: fmtNum(inner.height, 1) })}</text
      >
    {/if}
    {#if showStack && stackDy > 0}
      <text class="dim-label" x={profile.rim.r + 4} y={-profile.rim.y - stackDy / 2} font-size={fontSize * 0.9}>
        {$t('editor.stackHeight', { h: fmtNum(stackDy, 1) })}
      </text>
    {/if}

    {#if !readonly}
      <g class="handles">
        {#if selected !== null && nodes[selected]}
          {@const n = nodes[selected]}
          {#each [['in', n.hin], ['out', n.hout]] as const as [side, h] (side)}
            {#if h}
              <line class="tangent" x1={n.r} y1={-n.y} x2={n.r + h.r} y2={-n.y - h.y} />
              <circle
                cx={n.r + h.r}
                cy={-n.y - h.y}
                r={handleR * 0.6}
                class="handle tangent-end"
                class:corner={n.corner}
                onpointerdown={(e) => startDrag(e, { kind: 'handle', k: selected!, side })}
                role="button"
                tabindex="-1"
                aria-label={$t('editor.tangent')}
              ><title>{$t('editor.tangentHint')}</title></circle>
            {/if}
          {/each}
        {/if}
        {#if handle && attachments && hSelected !== null && attachments[hSelected]}
          {@const n = attachments[hSelected]}
          {#each [['in', n.hin], ['out', n.hout]] as const as [side, h] (side)}
            {#if h}
              <line class="tangent" x1={n.r} y1={-n.y} x2={n.r + h.r} y2={-n.y - h.y} />
              <circle
                cx={n.r + h.r}
                cy={-n.y - h.y}
                r={handleR * 0.6}
                class="handle tangent-end"
                class:corner={n.corner}
                onpointerdown={(e) => startDrag(e, { kind: 'htangent', k: hSelected!, side })}
                role="button"
                tabindex="-1"
                aria-label={$t('editor.tangent')}
              ><title>{$t(hSelected === 0 || hSelected === attachments.length - 1 ? 'editor.handleAngleHint' : 'editor.tangentHint')}</title></circle>
            {/if}
          {/each}
        {/if}
        {#if handle && attachments}
          {#each ['top', 'bottom'] as const as which, k (which)}
            {@const a = attachments[k === 0 ? 0 : attachments.length - 1]}
            <rect
              x={a.r - handleR * 0.75}
              y={-a.y - handleR * 0.75}
              width={handleR * 1.5}
              height={handleR * 1.5}
              transform="rotate(45 {a.r} {-a.y})"
              class="handle attach"
              class:selected={hSelected === (k === 0 ? 0 : attachments.length - 1)}
              onpointerdown={(e) => startDrag(e, { kind: 'attach', which })}
              role="button"
              tabindex="-1"
              aria-label={$t('editor.handleAttach')}
            ><title>{$t('editor.handleAttachHint')}</title></rect>
          {/each}
          {#each handle.points as q, i (i)}
            <circle
              cx={q.r}
              cy={-q.y}
              r={handleR * 0.85}
              class="handle hpoint"
              class:selected={hSelected === i + 1}
              onpointerdown={(e) => startDrag(e, { kind: 'hpoint', i })}
              role="button"
              tabindex="-1"
              aria-label={$t('editor.handlePoint')}
            ><title>{$t('editor.handlePointHint')}</title></circle>
          {/each}
        {/if}
        <rect
          x={profile.foot.junction.r - handleR * 0.85}
          y={-profile.foot.junction.y - handleR * 0.85}
          width={handleR * 1.7}
          height={handleR * 1.7}
          class="handle junction"
          class:selected={selected === 0}
          onpointerdown={(e) => startDrag(e, { kind: 'junction' })}
          role="button"
          tabindex="-1"
          aria-label={$t('editor.foot')}
        ><title>{$t('editor.footHint')}</title></rect>
        {#each profile.wall as w, i (i)}
          <circle
            cx={w.r}
            cy={-w.y}
            r={handleR}
            class="handle point"
            class:selected={selected === i + 1}
            onpointerdown={(e) => startDrag(e, { kind: 'wall', i })}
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
          class:selected={selected === profile.wall.length + 1}
          onpointerdown={(e) => startDrag(e, { kind: 'rim' })}
          role="button"
          tabindex="-1"
          aria-label={$t('editor.rim')}
        ><title>{$t('editor.rimHint')}</title></circle>
      </g>
    {/if}
  </svg>

  <label class="stack-toggle">
    <input type="checkbox" bind:checked={showStack} />
    {$t('editor.stack')}
  </label>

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
    --fill-line: #4f8fbf;
    --ghost: #8a3fb5;
    --clay-line: #7d5a3c;
    --dim: #6f6458;
    --handle: #ffffff;
    --handle-line: #2f6f8f;
  }
  svg {
    width: 100%;
    height: 100%;
    display: block;
    outline: none;
    touch-action: none;
    user-select: none;
  }
  /* clicked shapes get keyboard focus; the browser's focus ring would frame them */
  svg :global(*:focus) {
    outline: none;
  }
  .ghost path {
    fill: none;
    stroke: var(--ghost);
  }
  .ghost text {
    fill: var(--ghost);
    font-weight: 600;
  }
  .stack-copy {
    fill: none;
    stroke: var(--clay-line);
    opacity: 0.35;
  }
  .tangent {
    stroke: var(--handle-line);
    stroke-width: 1px;
    vector-effect: non-scaling-stroke;
  }
  .tangent-end.corner {
    fill: var(--handle-line);
  }
  .stack-toggle {
    position: absolute;
    top: 0.6rem;
    left: 0.8rem;
    display: flex;
    align-items: center;
    gap: 0.35rem;
    font-size: 0.85rem;
    color: var(--dim);
    background: rgb(255 255 255 / 0.7);
    padding: 0.2rem 0.5rem;
    border-radius: 6px;
  }
  .fill-line {
    fill: none;
    stroke: var(--fill-line);
    stroke-opacity: 0.32;
    stroke-linecap: round;
  }
  .fill-hit {
    cursor: ns-resize;
  }
  .fill-label {
    fill: var(--fill-line);
    pointer-events: none;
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
  .handle.attach {
    fill: #f3e3c3;
    cursor: ns-resize;
  }
  .handle.hpoint {
    fill: #f3e3c3;
  }
  .handle.attach.selected,
  .handle.hpoint.selected {
    fill: var(--handle-line);
  }
  .handle.junction {
    fill: #f3e3c3;
    cursor: move;
  }
  .dragging .handle {
    cursor: grabbing;
  }
  .dim-label {
    fill: var(--dim);
    font-family: inherit;
  }
  .dim-label.editable,
  .dim-label tspan.editable {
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
