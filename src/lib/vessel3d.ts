// The glazed vessel as three.js meshes: shared by the single preview and the group view.
import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { handleSweep, innerContour, roundRim, undersidePolyline, wallPolyline, type Glaze, type Profile, type Pt } from '$lib/geometry';

const SEGMENTS = 128;
const ROUGHNESS = { matte: 0.85, satin: 0.42, gloss: 0.08 } as const;
const CLEARCOAT = { matte: 0, satin: 0.25, gloss: 1 } as const;

export function clayMaterial(): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: 0xc9a27e, roughness: 0.95, side: THREE.DoubleSide });
}

export function glazeMaterial(g: Glaze, m = new THREE.MeshPhysicalMaterial({ side: THREE.DoubleSide })) {
  m.color.set(g.color);
  m.roughness = ROUGHNESS[g.finish];
  m.clearcoat = CLEARCOAT[g.finish];
  m.clearcoatRoughness = g.finish === 'gloss' ? 0.05 : 0.4;
  m.needsUpdate = true;
  return m;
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

/**
 * Fills `group` with the vessel: unglazed foot (it is waxed), glazed outside from the foot
 * junction, inside glazed or bare. Returns the largest radius of the wall.
 */
export function buildVessel(group: THREE.Group, p: Profile, g: Glaze, clay: THREE.Material, glaze: THREE.Material): number {
  const wall = wallPolyline(p, 32);
  const rounded = roundRim(wall, innerContour(p, 32));
  const inner = rounded.inner.slice().reverse(); // rim → floor → axis
  group.add(lathe(undersidePolyline(p), clay));
  group.add(lathe([...rounded.outer, ...rounded.arc, inner[0]], glaze));
  group.add(lathe(inner, g.inside ? glaze : clay));
  let reach = Math.max(...wall.map((q) => q.r));
  if (p.handle?.enabled) {
    const mesh = handleMesh(p, glaze);
    group.add(mesh);
    mesh.geometry.computeBoundingBox();
    reach = Math.max(reach, mesh.geometry.boundingBox!.max.x);
  }
  return reach;
}

/** The handle: its cross-section swept along the centre line, smooth shading, open ends inside the wall. */
function handleMesh(p: Profile, material: THREE.Material) {
  const { positions, rings, n } = handleSweep(p, p.handle!, 32, 48);
  const index: number[] = [];
  for (let i = 0; i < rings - 1; i++) {
    for (let j = 0; j < n; j++) {
      const a = i * n + j, b = i * n + ((j + 1) % n), c = a + n, d = b + n;
      index.push(a, c, b, b, c, d);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  const mesh = new THREE.Mesh(geo, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function disposeGroup(group: THREE.Group) {
  group.traverse((o) => {
    if (o instanceof THREE.Mesh) o.geometry.dispose();
  });
  group.clear();
}

/** Renderer, scene, light and shadow floor as both 3D views use them. */
export function createStage(host: HTMLElement) {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  host.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();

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
  return { renderer, scene, light };
}
