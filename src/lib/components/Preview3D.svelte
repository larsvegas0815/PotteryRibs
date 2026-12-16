<script lang="ts">
  // 3D preview of the finished, glazed piece. Renders on demand (no animation loop).
  import { onMount } from 'svelte';
  import * as THREE from 'three';
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
  import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
  import { innerContour, roundRim, undersidePolyline, wallPolyline, type Glaze, type Profile, type Pt } from '$lib/geometry';

  interface Props {
    profile: Profile;
    glaze: Glaze;
  }
  let { profile, glaze }: Props = $props();

  let host: HTMLDivElement;
  let renderer: THREE.WebGLRenderer | null = null;
  let scene: THREE.Scene;
  let camera: THREE.PerspectiveCamera;
  let controls: OrbitControls;
  let vessel = new THREE.Group();
  let frame = 0;
  let lastSize = { r: 0, h: 0 };

  const SEGMENTS = 128;
  const ROUGHNESS = { matte: 0.85, satin: 0.42, gloss: 0.08 } as const;
  const CLEARCOAT = { matte: 0, satin: 0.25, gloss: 1 } as const;

  const clayMaterial = new THREE.MeshStandardMaterial({ color: 0xc9a27e, roughness: 0.95, side: THREE.DoubleSide });
  const glazeMaterial = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide });

  function requestRender() {
    if (frame || !renderer) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderer?.render(scene, camera);
    });
  }

  function lathe(points: Pt[], material: THREE.Material) {
    const geo = new THREE.LatheGeometry(
      points.map((p) => new THREE.Vector2(Math.max(0, p.r), p.y)),
      SEGMENTS,
    );
    const mesh = new THREE.Mesh(geo, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  function rebuild(p: Profile, g: Glaze) {
    for (const child of vessel.children) (child as THREE.Mesh).geometry.dispose();
    vessel.clear();

    const underside = undersidePolyline(p);
    const wall = wallPolyline(p, 32);
    const rounded = roundRim(wall, innerContour(p, 32));
    const inner = rounded.inner.slice().reverse(); // rim → floor → axis
    // the foot stays unglazed (it is waxed), the glaze starts at the foot junction
    vessel.add(lathe(underside, clayMaterial));
    vessel.add(lathe([...rounded.outer, ...rounded.arc, inner[0]], glazeMaterial));
    vessel.add(lathe(inner, g.inside ? glazeMaterial : clayMaterial));

    glazeMaterial.color.set(g.color);
    glazeMaterial.roughness = ROUGHNESS[g.finish];
    glazeMaterial.clearcoat = CLEARCOAT[g.finish];
    glazeMaterial.clearcoatRoughness = g.finish === 'gloss' ? 0.05 : 0.4;
    glazeMaterial.needsUpdate = true;

    // reframe the camera only when the size changed noticeably
    const r = Math.max(...wall.map((q) => q.r));
    const h = p.rim.y;
    if (Math.abs(r - lastSize.r) > lastSize.r * 0.25 || Math.abs(h - lastSize.h) > lastSize.h * 0.25) {
      lastSize = { r, h };
      const size = Math.max(r * 2, h);
      camera.position.set(0, h * 0.9 + size * 0.5, size * 2.4);
      controls.target.set(0, h * 0.45, 0);
      controls.update();
    }
    requestRender();
  }

  onMount(() => {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    host.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    const pmrem = new THREE.PMREMGenerator(renderer);
    scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    camera = new THREE.PerspectiveCamera(30, 1, 1, 10000);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI * 0.55;
    controls.addEventListener('change', requestRender);

    const light = new THREE.DirectionalLight(0xffffff, 1.6);
    light.position.set(300, 600, 400);
    light.castShadow = true;
    light.shadow.mapSize.set(2048, 2048);
    Object.assign(light.shadow.camera, { left: -400, right: 400, top: 400, bottom: -400, near: 10, far: 2000 });
    light.shadow.radius = 6;
    scene.add(light);

    const ground = new THREE.Mesh(new THREE.PlaneGeometry(4000, 4000), new THREE.ShadowMaterial({ opacity: 0.18 }));
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);
    scene.add(vessel);

    const ro = new ResizeObserver(() => {
      const { width, height } = host.getBoundingClientRect();
      if (!renderer || width === 0 || height === 0) return;
      renderer.setSize(width, height);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      requestRender();
    });
    ro.observe(host);
    rebuild($state.snapshot(profile) as Profile, $state.snapshot(glaze) as Glaze);

    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      controls.dispose();
      for (const child of vessel.children) (child as THREE.Mesh).geometry.dispose();
      renderer?.dispose();
      renderer?.domElement.remove();
      renderer = null;
    };
  });

  $effect(() => {
    const p = $state.snapshot(profile) as Profile;
    const g = $state.snapshot(glaze) as Glaze;
    if (renderer) rebuild(p, g);
  });
</script>

<div class="preview" bind:this={host}></div>

<style>
  .preview {
    width: 100%;
    height: 100%;
    min-height: 200px;
    background: radial-gradient(circle at 50% 40%, #fbf9f6, #ece6de);
    border-radius: 10px;
    overflow: hidden;
  }
  .preview :global(canvas) {
    display: block;
  }
</style>
