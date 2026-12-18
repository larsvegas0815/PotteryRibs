<script lang="ts">
  // Cross-section of the handle, fired size. Below is the side towards the vessel. The free section
  // is mirrored left/right: its points can be dragged on either side, a click on the outline adds
  // one, a double-click (or Delete on the selected point) removes it.
  import { closedCurve, freeLoop, normalizeFreeHalf, sampleCubics, sectionOutline, type Handle, type Pt } from '$lib/geometry';
  import { t } from '$lib/i18n';
  import { fmtNum } from '$lib/format';

  interface Props {
    handle: Handle;
    readonly?: boolean;
    onchange: (h: Handle) => void;
    oncommit: () => void;
    /** an earlier cross-section drawn over this one for comparison */
    ghost?: Handle | null;
  }
  let { handle, readonly = false, onchange, oncommit, ghost = null }: Props = $props();

  let svg: SVGSVGElement;
  /** dragged point: index into freeHalf, and whether the mirrored copy on the left is held */
  let drag = $state<{ i: number; mirror: boolean } | null>(null);
  let selected = $state<number | null>(null);
  const ASPECT = 0.55;

  const a = $derived(handle.width / 2);
  const b = $derived(handle.thickness / 2);
  const outline = $derived(sectionOutline(handle, 96));
  const ghostOutline = $derived(ghost ? sectionOutline(ghost, 96) : null);
  const extentY = $derived(Math.max(...outline.map((q) => Math.abs(q.y)), ...(ghostOutline ?? []).map((q) => Math.abs(q.y)), b));
  const extentX = $derived(Math.max(a, ...(ghostOutline ?? []).map((q) => Math.abs(q.x))));
  // wide view (about 2 : 1, as the box in the side panel), frozen while dragging so a point does not run away
  let frozen = $state<number | null>(null);
  const half = $derived(frozen ?? Math.max(extentX * 1.25 + 9, (extentY * 1.3 + 7) / ASPECT));
  const halfY = $derived(half * ASPECT);
  const px = $derived((2 * half) / 310);
  const d = $derived(outline.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(2)} ${(-q.y).toFixed(2)}`).join(' ') + ' Z');
  const isFree = $derived(handle.section === 'free' && !readonly);
  const points = $derived(handle.freeHalf.map((q) => ({ x: q.r * a, y: q.y * b })));

  function toMm(e: PointerEvent | MouseEvent) {
    const m = svg.getScreenCTM();
    if (!m) return { x: 0, y: 0 };
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return { x: p.x, y: -p.y };
  }

  function copy(): Handle {
    return structuredClone($state.snapshot(handle)) as Handle;
  }

  const isEnd = (i: number) => i === 0 || i === handle.freeHalf.length - 1;

  /** a second press on the same point soon after is a double-click (the svg captures the pointer) */
  let lastPress: { i: number; time: number } | null = null;

  function start(e: PointerEvent, i: number, mirror: boolean) {
    if (readonly) return;
    e.stopPropagation();
    const now = performance.now();
    if (lastPress && lastPress.i === i && now - lastPress.time < 450) {
      lastPress = null;
      removePoint(i);
      return;
    }
    lastPress = { i, time: now };
    svg.setPointerCapture(e.pointerId);
    frozen = half;
    drag = { i, mirror };
    selected = i;
  }

  function move(e: PointerEvent) {
    if (!drag) return;
    const q = toMm(e);
    const h = copy();
    // the end points stay on the centre line
    const r = isEnd(drag.i) ? 0 : Math.max(0, (drag.mirror ? -q.x : q.x) / a);
    h.freeHalf[drag.i] = { r, y: q.y / b };
    onchange(h);
  }

  /** End of a drag: the outline is scaled back to fill the width and thickness. */
  function end(e: PointerEvent) {
    if (!drag) return;
    svg.releasePointerCapture(e.pointerId);
    drag = null;
    frozen = null;
    const h = copy();
    h.freeHalf = normalizeFreeHalf(h.freeHalf);
    onchange(h);
    oncommit();
  }

  /** Click on the outline: new point there (on the right half; the left one is its mirror). */
  function addPoint(e: MouseEvent) {
    if (!isFree) return;
    const q = toMm(e);
    const p: Pt = { r: Math.abs(q.x) / a, y: q.y / b };
    const segs = closedCurve(freeLoop(handle.freeHalf)).slice(0, handle.freeHalf.length - 1);
    let best = { i: 0, d: Infinity };
    segs.forEach((c, i) => {
      for (const s of sampleCubics([c], 24)) {
        const dd = Math.hypot((s.r - p.r) * a, (s.y - p.y) * b);
        if (dd < best.d) best = { i, d: dd };
      }
    });
    const h = copy();
    h.freeHalf.splice(best.i + 1, 0, p);
    selected = best.i + 1;
    onchange(h);
    oncommit();
  }

  function removePoint(i: number) {
    if (!isFree || isEnd(i) || handle.freeHalf.length <= 3) return;
    const h = copy();
    h.freeHalf.splice(i, 1);
    h.freeHalf = normalizeFreeHalf(h.freeHalf);
    selected = null;
    onchange(h);
    oncommit();
  }

  function onKey(e: KeyboardEvent) {
    if (selected === null || !isFree) return;
    const el = e.target as HTMLElement;
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      removePoint(selected);
    } else if (e.key === 'Escape') selected = null;
  }
</script>

<svelte:window onkeydown={onKey} />

<svg
  bind:this={svg}
  viewBox="{-half} {-halfY} {2 * half} {2 * halfY}"
  onpointermove={move}
  onpointerup={end}
  onpointercancel={end}
  onpointerdown={() => (selected = null)}
  role="application"
  aria-label={$t('handle.section')}
>
  <!-- the side towards the vessel -->
  <line x1={-half} x2={half} y1={halfY - 2.2 * 10 * px} y2={halfY - 2.2 * 10 * px} class="vessel" stroke-width={2 * px} />
  <text x="0" y={halfY - 0.6 * 10 * px} font-size={11 * px} text-anchor="middle" class="note">{$t('handle.towardsVessel')}</text>

  <path {d} class="section" stroke-width={1.5 * px} />
  {#if ghostOutline}
    <path
      class="ghost"
      d={ghostOutline.map((q, i) => `${i ? 'L' : 'M'}${q.x.toFixed(2)} ${(-q.y).toFixed(2)}`).join(' ') + ' Z'}
      stroke-width={1.5 * px}
      stroke-dasharray="{5 * px} {3 * px}"
    />
  {/if}
  {#if isFree}
    <line x1="0" x2="0" y1={-extentY - 3 * px} y2={halfY - 2.2 * 10 * px} class="axis" stroke-width={px} />
    <!-- svelte-ignore a11y_click_events_have_key_events -->
    <path
      {d}
      class="hit"
      stroke-width={12 * px}
      onclick={addPoint}
      onpointerdown={(e) => e.stopPropagation()}
      role="button"
      tabindex="-1"
      aria-label={$t('editor.addPoint')}
    ><title>{$t('handle.addHint')}</title></path>
  {/if}
  <!-- dimensions -->
  <text x="0" y={-extentY - 6 * px} font-size={11 * px} text-anchor="middle" class="note">{fmtNum(handle.width, 1)} mm</text>
  <text x={a + 12 * px} y="0" font-size={11 * px} class="note" dominant-baseline="middle">{fmtNum(handle.thickness, 1)} mm</text>

  {#if isFree}
    {#each points as q, i (i)}
      {#each isEnd(i) ? [false] : [false, true] as mirror (mirror)}
        <circle
          cx={mirror ? -q.x : q.x}
          cy={-q.y}
          r={6 * px}
          class="point"
          class:mirror
          class:selected={selected === i}
          stroke-width={2 * px}
          onpointerdown={(e) => start(e, i, mirror)}
          role="button"
          tabindex="-1"
          aria-label={$t('editor.point')}
        ><title>{$t('handle.freeHint')}</title></circle>
      {/each}
    {/each}
  {/if}
</svg>
{#if isFree}
  <p class="hint">{$t('handle.freeHelp')}</p>
{/if}

<style>
  svg {
    width: 100%;
    aspect-ratio: 1 / 0.55;
    display: block;
    background: white;
    border: 1px solid var(--line);
    border-radius: 8px;
    touch-action: none;
    user-select: none;
  }
  .ghost {
    fill: none;
    stroke: #8a3fb5;
    pointer-events: none;
  }
  svg :global(*:focus) {
    outline: none;
  }
  .section {
    fill: #c99f78;
    stroke: #7d5a3c;
  }
  .hit {
    fill: none;
    stroke: transparent;
    cursor: copy;
  }
  .vessel {
    stroke: #b9ab98;
    stroke-dasharray: 1.5 1;
  }
  .axis {
    stroke: #b9ab98;
    stroke-dasharray: 1 1;
  }
  .note {
    fill: #6f6458;
  }
  .point {
    fill: white;
    stroke: #2f6f8f;
    cursor: grab;
  }
  .point.mirror {
    fill: #e8eef2;
  }
  .point.selected {
    fill: #2f6f8f;
  }
  .hint {
    margin: 0.3rem 0 0;
    font-size: 0.78rem;
    color: var(--muted);
  }
</style>
