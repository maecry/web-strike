import * as THREE from 'three';
import { loadSourceModel, type SourceModelStats } from '../modelLoader';

declare global {
  interface Window {
    __modelReady?: boolean;
    __modelError?: string;
    __modelStats?: SourceModelStats;
  }
}

const BACKGROUND = 0x4a505c;
const WEAPON_IDS = new Set(['marauder']);
const OPERATOR_TEAMS = new Set(['raiders', 'wardens']);

interface WeaponsResponse {
  weapons: Record<string, { model: { view: string } }>;
}

interface ManifestResponse {
  operators: { raiders: string; wardens: string };
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed with ${res.status}`);
  return (await res.json()) as T;
}

/** Maps `?debugModel=` ids to model base URLs served by the local API. */
async function resolveModelUrl(debugId: string): Promise<string> {
  if (WEAPON_IDS.has(debugId)) {
    const weapons = await fetchJson<WeaponsResponse>('/api/weapons');
    const url = weapons.weapons[debugId]?.model.view;
    if (!url) throw new Error(`weapons.json has no model.view for "${debugId}"`);
    return url;
  }
  const match = /^operator_(raiders|wardens)$/.exec(debugId);
  if (match) {
    const team = match[1] as 'raiders' | 'wardens';
    if (!OPERATOR_TEAMS.has(team)) throw new Error(`Unknown operator team "${team}"`);
    const manifest = await fetchJson<ManifestResponse>('/api/manifest');
    const url = manifest.operators?.[team];
    if (!url) throw new Error(`manifest.operators.${team} is empty`);
    return url;
  }
  throw new Error(`Unknown debug model "${debugId}"`);
}

function rotateBoneWorld(bone: THREE.Bone, axis: THREE.Vector3, angle: number): void {
  const parent = bone.parent;
  if (!parent) return;
  parent.updateWorldMatrix(true, false);
  const parentQuat = new THREE.Quaternion();
  parent.getWorldQuaternion(parentQuat);
  const delta = new THREE.Quaternion().setFromAxisAngle(axis, angle);
  const localDelta = parentQuat.clone().invert().multiply(delta).multiply(parentQuat);
  bone.quaternion.premultiply(localDelta);
  bone.updateMatrixWorld(true);
}

/**
 * Lowers the reference T-pose arms into a relaxed standing pose. Source player models face +Y with
 * arms spread along +/-X and up +Z, so the upper arms rotate about Y and the forearms bend about X.
 */
function poseOperator(bones: THREE.Bone[]): void {
  const byName = new Map(bones.map((bone) => [bone.name, bone]));
  const xAxis = new THREE.Vector3(1, 0, 0);
  const yAxis = new THREE.Vector3(0, 1, 0);
  for (const side of ['L', 'R'] as const) {
    const upper = byName.get(`ValveBiped.Bip01_${side}_UpperArm`);
    const forearm = byName.get(`ValveBiped.Bip01_${side}_Forearm`);
    const sign = side === 'L' ? 1 : -1;
    if (upper) rotateBoneWorld(upper, yAxis, sign * THREE.MathUtils.degToRad(40));
    if (forearm) rotateBoneWorld(forearm, xAxis, THREE.MathUtils.degToRad(15));
  }
  for (const bone of bones) {
    if (bone.parent && !(bone.parent as THREE.Bone).isBone) bone.updateMatrixWorld(true);
  }
}

/** Renders a reference model on a neutral backdrop with a fixed, bbox-normalized camera. */
export async function startModelViewer(debugId: string, container: HTMLElement): Promise<void> {
  window.__modelError = undefined;
  window.__modelReady = false;
  window.__modelStats = undefined;
  try {
    const modelUrl = await resolveModelUrl(debugId);
    const model = await loadSourceModel(modelUrl);
    const isOperator = debugId.startsWith('operator_');

    if (isOperator) poseOperator(model.bones);

    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setClearColor(BACKGROUND, 1);
    renderer.domElement.style.display = 'block';
    container.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(BACKGROUND);
    scene.add(new THREE.AmbientLight(0xffffff, 2.0));
    const key = new THREE.DirectionalLight(0xffffff, 3.0);
    key.position.set(3, 4, 5);
    scene.add(key);
    const fill = new THREE.DirectionalLight(0xdbe6ff, 1.1);
    fill.position.set(-4, 2, 3);
    scene.add(fill);

    // Source models are Z-up; rotate into Three.js Y-up for display.
    const root = new THREE.Group();
    root.add(model.group);
    root.rotation.x = -Math.PI / 2;
    scene.add(root);
    root.updateMatrixWorld(true);

    // Fit the camera to sampled mesh vertices (not AABB corners) so diagonal models fill the frame.
    root.updateMatrixWorld(true);
    const points: THREE.Vector3[] = [];
    const sample = new THREE.Vector3();
    root.traverse((object: THREE.Object3D) => {
      const mesh = object as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      const position = mesh.geometry.attributes.position;
      if (!position) return;
      const stride = Math.max(1, Math.floor(position.count / 4000));
      for (let i = 0; i < position.count; i += stride) {
        if (mesh.isSkinnedMesh) mesh.getVertexPosition(i, sample);
        else sample.fromBufferAttribute(position, i);
        sample.applyMatrix4(mesh.matrixWorld);
        points.push(sample.clone());
      }
    });
    if (points.length === 0) points.push(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    const box = new THREE.Box3().setFromPoints(points);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    root.position.sub(center);
    root.updateMatrixWorld(true);
    for (const p of points) p.sub(center);

    const radius = Math.max(size.length() / 2, 0.001);
    const fov = isOperator ? 30 : 28;
    const camera = new THREE.PerspectiveCamera(fov, window.innerWidth / window.innerHeight, Math.max(radius / 100, 0.01), radius * 30);
    // Operators face Source -Y, which the Z-up to Y-up rotation maps to Three.js +Z.
    // Viewmodels run along Source Y (-Z in Three.js), so the camera sits broadside along Three.js X.
    const dir = (isOperator ? new THREE.Vector3(0.4, 0.12, 1) : new THREE.Vector3(1, 0.22, 0.18)).normalize();
    let dist = (radius / Math.sin(THREE.MathUtils.degToRad(fov / 2))) * 2;
    const corner = new THREE.Vector3();
    for (let pass = 0; pass < 2; pass++) {
      camera.position.copy(dir).multiplyScalar(dist);
      camera.lookAt(0, 0, 0);
      camera.updateMatrixWorld(true);
      let maxNdc = 0;
      for (const p of points) {
        corner.copy(p).project(camera);
        maxNdc = Math.max(maxNdc, Math.abs(corner.x), Math.abs(corner.y));
      }
      if (maxNdc > 0) dist *= maxNdc / 0.92;
    }
    camera.position.copy(dir).multiplyScalar(dist);
    camera.lookAt(0, 0, 0);

    renderer.render(scene, camera);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    renderer.render(scene, camera);

    window.__modelStats = model.stats;
    window.__modelReady = true;
  } catch (err) {
    window.__modelError = err instanceof Error ? err.message : String(err);
  }
}
