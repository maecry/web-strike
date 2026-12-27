// Three.js match view: textured map, sky dome, sun/hemisphere light, camera and
// remote players. Units are Source/Hammer units (1 unit = 1 Three.js unit).
import * as THREE from 'three';
import type { Snapshot } from '../net/protocol';
import type { Vec3 } from '../sim/vec3';
import { buildMapMesh, type Manifest, type RenderMapData } from './mapMesh';
import { RemotePlayers } from './remotePlayers';
import { buildSkyDome, SKY_HORIZON } from './sky';

export interface WeaponZoom {
  fov: number;
  time?: number;
}

export interface WeaponData {
  id?: string;
  maxSpeed?: number;
  model?: { view?: string; world?: string; icon?: string };
  zoom?: WeaponZoom[];
}

export interface GameData {
  weapons: Record<string, WeaponData>;
}

const DEG = Math.PI / 180;
const HORIZONTAL_FOV_DEG = 106;

function verticalFovFor(aspect: number): number {
  const hHalf = (HORIZONTAL_FOV_DEG * DEG) / 2;
  return (2 * Math.atan(Math.tan(hHalf) / Math.max(aspect, 0.01))) / DEG;
}

export class SceneView {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly sky: THREE.Mesh;
  private readonly mapGroup: THREE.Group;
  private readonly labelsRoot: HTMLDivElement;
  private readonly remote: RemotePlayers;
  private readonly canvas: HTMLCanvasElement;
  private viewportW = 1;
  private viewportH = 1;
  private lastFov = 0;
  private disposed = false;

  constructor(
    canvas: HTMLCanvasElement,
    map: RenderMapData,
    manifest: Manifest,
    private readonly weapons: GameData,
  ) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = false;
    this.renderer.setClearColor(SKY_HORIZON, 1);

    this.scene = new THREE.Scene();
    this.scene.name = 'siesta';
    this.scene.fog = new THREE.Fog(SKY_HORIZON.getHex(), 3200, 10500);

    const loader = new THREE.TextureLoader();
    this.mapGroup = buildMapMesh(map, manifest, loader);
    const anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy());
    this.mapGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mat = mesh.material as THREE.MeshLambertMaterial;
      if (mat.map) mat.map.anisotropy = anisotropy;
    });
    this.scene.add(this.mapGroup);

    this.sky = buildSkyDome();
    this.scene.add(this.sky);

    const hemi = new THREE.HemisphereLight(0xbfd9ff, 0xb08a5a, 1.2);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff1d6, 1.8);
    sun.position.set(-3200, 5600, 3200); // south-west, ~51 degrees elevation
    this.scene.add(sun);

    this.camera = new THREE.PerspectiveCamera(73.7, 1, 4, 12000);
    this.camera.rotation.order = 'YXZ';

    this.labelsRoot = document.createElement('div');
    this.labelsRoot.className = 'match-labels';
    (canvas.parentElement ?? document.body).appendChild(this.labelsRoot);

    this.remote = new RemotePlayers(this.scene, manifest, this.labelsRoot);
    window.addEventListener('resize', this.onResize);
    this.resize();
  }

  private readonly onResize = (): void => {
    this.resize();
  };

  resize(): void {
    if (this.disposed) return;
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    this.viewportW = w;
    this.viewportH = h;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.lastFov = 0;
  }

  setPlayerNames(names: Map<number, string>): void {
    this.remote.setNames(names);
  }

  syncPlayers(snapshot: Snapshot, localId: number, nowMs: number): void {
    if (this.disposed) return;
    this.remote.sync(snapshot, localId, nowMs);
  }

  remotePlayerCount(): number {
    return this.remote.count();
  }

  viewmodelId(weaponId: string): string {
    return this.weapons.weapons?.[weaponId]?.model?.view ?? '';
  }

  /** Renders one frame; localPos is the camera eye position (feet + eyeHeight). */
  renderFrame(localPos: Vec3, yawDeg: number, pitchDeg: number, zoomFov: number | null): void {
    if (this.disposed || document.hidden) return;
    this.camera.position.set(localPos.x, localPos.y, localPos.z);
    this.camera.rotation.set(pitchDeg * DEG, yawDeg * DEG, 0);
    const fov = zoomFov !== null && zoomFov > 0 ? zoomFov : verticalFovFor(this.camera.aspect);
    if (fov !== this.lastFov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
      this.lastFov = fov;
    }
    this.sky.position.copy(this.camera.position);
    this.remote.update(this.camera, this.viewportW, this.viewportH);
    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('resize', this.onResize);
    this.remote.dispose();
    this.labelsRoot.remove();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    this.scene.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      if (mesh.geometry) geometries.add(mesh.geometry);
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of mats) {
        if (!mat) continue;
        materials.add(mat);
        const map = (mat as THREE.MeshBasicMaterial).map;
        if (map) textures.add(map);
      }
    });
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    for (const t of textures) t.dispose();
    this.scene.clear();
    this.renderer.dispose();
    this.canvas.width = 0;
    this.canvas.height = 0;
  }
}
