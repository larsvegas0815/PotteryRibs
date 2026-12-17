<script lang="ts">
  // 3D preview of the finished, glazed piece. Renders on demand (no animation loop).
  import { onMount } from 'svelte';
  import * as THREE from 'three';
  import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
  import { type Glaze, type Profile } from '$lib/geometry';
  import { buildVessel, clayMaterial as makeClay, createStage, disposeGroup, glazeMaterial as makeGlaze } from '$lib/vessel3d';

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

  const clayMaterial = makeClay();
  const glazeMaterial = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide });

  function requestRender() {
    if (frame || !renderer) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      renderer?.render(scene, camera);
    });
  }

  function rebuild(p: Profile, g: Glaze) {
    disposeGroup(vessel);
    makeGlaze(g, glazeMaterial);
    const r = buildVessel(vessel, p, g, clayMaterial, glazeMaterial);

    // reframe the camera only when the size changed noticeably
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
    const stage = createStage(host);
    renderer = stage.renderer;
    scene = stage.scene;

    camera = new THREE.PerspectiveCamera(30, 1, 1, 10000);
    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = false;
    controls.maxPolarAngle = Math.PI * 0.55;
    controls.addEventListener('change', requestRender);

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
      disposeGroup(vessel);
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
