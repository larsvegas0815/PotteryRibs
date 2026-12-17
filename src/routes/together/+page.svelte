<script lang="ts">
  // Several forms side by side in 3D, to see how they look together. Drag a piece to move it
  // on the table, drag the background to turn the view, scroll to zoom, double-click to open.
  import { onMount } from 'svelte';
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import * as THREE from 'three';
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
  import { api } from '$lib/api';
  import { docFromStored } from '$lib/formdoc';
  import { t } from '$lib/i18n';
  import { buildVessel, clayMaterial, createStage, disposeGroup, glazeMaterial } from '$lib/vessel3d';

  /** gap between neighbours when they are lined up, mm */
  const GAP = 25;

  interface Piece {
    id: number;
    name: string;
    group: THREE.Group;
    /** largest radius: pieces may not come closer than the sum of their radii */
    r: number;
    h: number;
  }

  const dbId = Number(page.url.searchParams.get('db') ?? 0);
  const ids = (page.url.searchParams.get('ids') ?? '')
    .split(',')
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);

  let host: HTMLDivElement;
  let pieces = $state<Piece[]>([]);
  let error = $state<string | null>(null);
  let hovered = $state<{ name: string; x: number; y: number } | null>(null);
  let dragging = $state(false);

  let renderer: THREE.WebGLRenderer | null = null;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let controls: OrbitControls;
  let light: THREE.DirectionalLight;
  let frame = 0;
  const clay = clayMaterial();
  const raycaster = new THREE.Raycaster();
  const table = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  function requestRender() {
    if (frame || !renderer) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderer?.render(scene, camera);
    });
  }

  /**
   * Lines the pieces up in selection order, in rows about as wide as the group is deep (a long
   * single row would make every piece tiny), centred on the origin; later rows stand behind.
   */
  function lineUp() {
    const widths = pieces.map((p) => 2 * p.r + GAP);
    const area = widths.reduce((s, w) => s + w * w, 0);
    const maxRow = Math.max(...widths, Math.sqrt(area) * 1.7);
    const rows: Piece[][] = [[]];
    let used = 0;
    pieces.forEach((p, i) => {
      if (used + widths[i] > maxRow && rows[rows.length - 1].length) {
        rows.push([]);
        used = 0;
      }
      rows[rows.length - 1].push(p);
      used += widths[i];
    });
    let z = 0;
    const placed: { p: Piece; x: number; z: number }[] = [];
    rows.forEach((row, k) => {
      const depth = Math.max(...row.map((p) => p.r));
      if (k > 0) z -= depth;
      const total = row.reduce((s, p) => s + 2 * p.r, 0) + GAP * (row.length - 1);
      let x = -total / 2;
      for (const p of row) {
        placed.push({ p, x: x + p.r, z });
        x += 2 * p.r + GAP;
      }
      z -= depth + GAP;
    });
    const mid = (Math.min(...placed.map((q) => q.z)) + Math.max(...placed.map((q) => q.z))) / 2;
    for (const q of placed) q.p.group.position.set(q.x, 0, q.z - mid);
    frameAll();
  }

  /** Points the camera at all pieces and makes the shadow cover them. */
  function frameAll() {
    if (pieces.length === 0) return;
    const box = new THREE.Box3();
    for (const p of pieces) box.expandByObject(p.group);
    const size = box.getSize(new THREE.Vector3());
    const centre = box.getCenter(new THREE.Vector3());
    // seen from the front and a little above; far enough that the group fills about 80 % of
    // the width or the height, whichever is tighter
    const vfov = THREE.MathUtils.degToRad(camera.fov) / 2;
    const hfov = Math.atan(Math.tan(vfov) * camera.aspect);
    const wide = Math.max(size.x, 80) / 2 / Math.tan(hfov);
    const high = Math.max(size.y + size.z * 0.5, 60) / 2 / Math.tan(vfov);
    const dist = Math.max(wide, high) / 0.8 + size.z / 2;
    const tilt = THREE.MathUtils.degToRad(28);
    controls.target.set(centre.x, size.y * 0.35, centre.z);
    camera.position.set(centre.x, size.y * 0.35 + dist * Math.sin(tilt), centre.z + dist * Math.cos(tilt));
    const span = Math.max(size.x, size.z);
    controls.update();
    const half = span / 2 + 300;
    Object.assign(light.shadow.camera, { left: -half, right: half, top: half, bottom: -half });
    light.shadow.camera.updateProjectionMatrix();
    requestRender();
  }

  // ---- picking and dragging ----

  function ndc(e: PointerEvent | MouseEvent) {
    const rect = renderer!.domElement.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
  }

  function pick(e: PointerEvent | MouseEvent): Piece | null {
    raycaster.setFromCamera(ndc(e), camera);
    const hit = raycaster.intersectObjects(pieces.map((p) => p.group), true)[0];
    if (!hit) return null;
    return pieces.find((p) => p.group === hit.object.parent) ?? null;
  }

  function onTable(e: PointerEvent): THREE.Vector3 | null {
    raycaster.setFromCamera(ndc(e), camera);
    return raycaster.ray.intersectPlane(table, new THREE.Vector3());
  }

  let drag: { piece: Piece; offset: THREE.Vector3; pointerId: number } | null = null;

  function onPointerDown(e: PointerEvent) {
    if (e.button !== 0 || !renderer) return;
    const piece = pick(e);
    if (!piece) return;
    const at = onTable(e);
    if (!at) return;
    // the piece takes the gesture, not the camera
    e.stopPropagation();
    drag = { piece, offset: piece.group.position.clone().sub(at), pointerId: e.pointerId };
    dragging = true;
    host.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e: PointerEvent) {
    if (!renderer) return;
    if (drag) {
      const at = onTable(e);
      if (!at) return;
      const target = at.add(drag.offset);
      target.y = 0;
      drag.piece.group.position.copy(keepApart(drag.piece, target));
      showName(drag.piece);
      requestRender();
      return;
    }
    const piece = pick(e);
    host.style.cursor = piece ? 'grab' : '';
    if (piece) showName(piece);
    else hovered = null;
  }

  function onPointerUp(e: PointerEvent) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    host.releasePointerCapture(e.pointerId);
    drag = null;
    dragging = false;
  }

  /** Pushes a position out of the other pieces, so they touch but do not overlap. */
  function keepApart(moving: Piece, pos: THREE.Vector3): THREE.Vector3 {
    const p = pos.clone();
    for (let round = 0; round < 4; round++) {
      let moved = false;
      for (const other of pieces) {
        if (other === moving) continue;
        const d = new THREE.Vector3().subVectors(p, other.group.position).setY(0);
        const min = moving.r + other.r + 1;
        const len = d.length();
        if (len >= min) continue;
        if (len < 1e-6) d.set(1, 0, 0);
        else d.divideScalar(len);
        p.copy(other.group.position).addScaledVector(d, min).setY(0);
        moved = true;
      }
      if (!moved) break;
    }
    return p;
  }

  /** Name label above the piece, in page coordinates. */
  function showName(piece: Piece) {
    const top = piece.group.position.clone().setY(piece.h + 8).project(camera);
    const rect = renderer!.domElement.getBoundingClientRect();
    hovered = { name: piece.name, x: ((top.x + 1) / 2) * rect.width, y: ((1 - top.y) / 2) * rect.height };
  }

  function onDblClick(e: MouseEvent) {
    const piece = pick(e);
    if (piece) goto(`/form/${piece.id}?db=${dbId}`);
  }

  onMount(() => {
    const stage = createStage(host);
    renderer = stage.renderer;
    scene = stage.scene;
    light = stage.light;
    camera = new THREE.PerspectiveCamera(30, 1, 1, 20000);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.addEventListener('change', () => {
      hovered = null;
      requestRender();
    });

    const ro = new ResizeObserver(() => {
      const { width, height } = host.getBoundingClientRect();
      if (!renderer || width === 0 || height === 0) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      requestRender();
    });
    ro.observe(host);

    (async () => {
      try {
        const loaded: Piece[] = [];
        for (const id of ids) {
          const f = await api.getForm(dbId, id);
          const doc = docFromStored(f);
          const group = new THREE.Group();
          const r = buildVessel(group, doc.profile, doc.glaze, clay, glazeMaterial(doc.glaze));
          scene.add(group);
          loaded.push({ id, name: f.name, group, r, h: doc.profile.rim.y });
        }
        pieces = loaded;
        lineUp();
      } catch (e) {
        error = String(e);
      }
    })();

    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      controls.dispose();
      for (const p of pieces) {
        p.group.traverse((o) => {
          if (o instanceof THREE.Mesh && o.material !== clay) (o.material as THREE.Material).dispose();
        });
        disposeGroup(p.group);
      }
      clay.dispose();
      renderer?.dispose();
      renderer?.domElement.remove();
      renderer = null;
    };
  });

  function onKey(e: KeyboardEvent) {
    if (e.key === 'Escape') goto('/');
  }
</script>

<svelte:window onkeydown={onKey} />

<div class="page">
  <header>
    <a class="back" href="/">← {$t('collections.title')}</a>
    <h1>{$t('together.title', { n: pieces.length || ids.length })}</h1>
    <div class="spacer"></div>
    <span class="muted small">{$t('together.hint')}</span>
    <button onclick={lineUp} disabled={pieces.length === 0}>{$t('together.lineUp')}</button>
  </header>
  {#if error}<p class="error">{$t('common.error', { message: error })}</p>{/if}
  <div
    class="stage"
    class:dragging
    bind:this={host}
    onpointerdowncapture={onPointerDown}
    onpointermove={onPointerMove}
    onpointerup={onPointerUp}
    onpointercancel={onPointerUp}
    onpointerleave={() => !drag && (hovered = null)}
    ondblclick={onDblClick}
    role="application"
    aria-label={$t('together.title', { n: pieces.length })}
  >
    {#if hovered}
      <span class="label" style:left="{hovered.x}px" style:top="{hovered.y}px">{hovered.name}</span>
    {/if}
  </div>
</div>

<style>
  .page {
    display: flex;
    flex-direction: column;
    height: 100vh;
  }
  header {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    padding: 0.6rem 1rem;
    border-bottom: 1px solid var(--line);
    background: var(--panel);
  }
  h1 {
    font-size: 1.15rem;
    margin: 0;
  }
  .back {
    color: var(--muted);
    text-decoration: none;
    margin-right: 0.5rem;
  }
  .spacer {
    flex: 1;
  }
  .stage {
    position: relative;
    flex: 1;
    min-height: 0;
    background: radial-gradient(circle at 50% 40%, #fbf9f6, #ece6de);
    overflow: hidden;
    touch-action: none;
  }
  .stage.dragging {
    cursor: grabbing !important;
  }
  .stage :global(canvas) {
    display: block;
  }
  .label {
    position: absolute;
    transform: translate(-50%, -100%);
    padding: 0.15rem 0.5rem;
    border-radius: 6px;
    background: rgba(255, 255, 255, 0.85);
    font-size: 0.85rem;
    pointer-events: none;
    white-space: nowrap;
  }
  .error {
    margin: 0.5rem 1rem;
  }
</style>
