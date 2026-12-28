// Three.js match view: textured map, sky dome, sun/hemisphere light, camera and
// remote players. Units are Source/Hammer units (1 unit = 1 Three.js unit).
import * as THREE from 'three';
import { loadCrosshairSettings } from '../hud/crosshair';
import type { Event, PlayerState, Snapshot, Team } from '../net/protocol';
import type { Vec3 } from '../sim/vec3';
import { buildMapMesh, type Manifest, type RenderMapData } from './mapMesh';
import { RemotePlayers } from './remotePlayers';
import { buildSkyDome, SKY_HORIZON, SUN_DIRECTION } from './sky';
import { ViewModel, type LookDelta } from './viewmodel';

export interface WeaponZoom {
  fov: number;
  time?: number;
}

export interface KnifeData {
  id?: string;
  name?: string;
  kind?: string;
  model?: { view?: string; world?: string; icon?: string; anim?: string };
}

export interface WeaponData {
  id?: string;
  name?: string;
  category?: string;
  slot?: string;
  team?: string;
  price?: number;
  maxSpeed?: number;
  fireModes?: string[];
  magSize?: number;
  reserveMax?: number;
  reloadTime?: number;
  drawTime?: number;
  cycleTime?: number;
  model?: { view?: string; world?: string; icon?: string; anim?: string };
  zoom?: WeaponZoom[];
  silencer?: boolean;
  sounds?: Record<string, string>;
}

export interface ItemData {
  id?: string;
  name?: string;
  icon?: string;
  model?: string;
  team?: string;
  price?: number;
}

export interface GameData {
  weapons: Record<string, WeaponData>;
  knives?: KnifeData[];
  arms?: Partial<Record<Team, string>>;
  grenades?: Record<string, ItemData>;
  gear?: Record<string, ItemData>;
}

function pixelRatioForDisplay(): number {
  const scale = loadCrosshairSettings().resolutionScale;
  // Software WebGL (headless SwiftShader) renders at half resolution so frame
  // pacing and input/timer cadence stay responsive; real GPUs keep full DPR.
  const base = isSoftwareGl() ? 0.35 : Math.min(window.devicePixelRatio || 1, 1.5);
  return Math.min(2, Math.max(0.5, base * scale));
}

let softwareGl: boolean | null = null;

/** Software WebGL (headless SwiftShader) cannot afford MSAA at playable frame rates. */
function isSoftwareGl(): boolean {
  if (softwareGl !== null) return softwareGl;
  softwareGl = false;
  try {
    const probe = document.createElement('canvas');
    const gl = probe.getContext('webgl2') ?? probe.getContext('webgl');
    if (gl) {
      const ext = gl.getExtension('WEBGL_debug_renderer_info');
      const name = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
      softwareGl = /swiftshader|llvmpipe|software/i.test(name);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
  } catch {
    softwareGl = false;
  }
  return softwareGl;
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
  private readonly sky: THREE.Group;
  private readonly mapGroup: THREE.Group;
  private readonly labelsRoot: HTMLDivElement;
  private readonly remote: RemotePlayers;
  private readonly viewModel: ViewModel;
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
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: !isSoftwareGl(), preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(pixelRatioForDisplay());
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = false;
    this.renderer.setClearColor(SKY_HORIZON, 1);
    // Stats span the whole frame (world + viewmodel passes); renderFrame resets them.
    this.renderer.info.autoReset = false;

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

    // Warm sun + cool hemisphere fill; no shadow maps.
    const hemi = new THREE.HemisphereLight(0xa4c6ff, 0xbd9366, 1.0);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xffe2b8, 2.5);
    sun.position.copy(SUN_DIRECTION).multiplyScalar(6000);
    this.scene.add(sun);

    this.camera = new THREE.PerspectiveCamera(73.7, 1, 4, 12000);
    this.camera.rotation.order = 'YXZ';

    this.labelsRoot = document.createElement('div');
    this.labelsRoot.className = 'match-labels';
    (canvas.parentElement ?? document.body).appendChild(this.labelsRoot);

    this.remote = new RemotePlayers(this.scene, manifest, this.labelsRoot);
    this.viewModel = new ViewModel(this.camera, weapons, this.renderer);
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
    this.renderer.setPixelRatio(pixelRatioForDisplay());
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.lastFov = 0;
  }

  setPlayerNames(names: Map<number, string>): void {
    this.remote.setNames(names);
  }

  syncPlayers(
    snapshot: Snapshot,
    localId: number,
    nowMs: number,
    hidden?: (p: PlayerState) => boolean,
    spectatedId?: number | null,
  ): void {
    if (this.disposed) return;
    this.remote.sync(snapshot, localId, nowMs, hidden, spectatedId);
  }

  /** Underlying Three.js scene (Effects attaches pooled visuals to it). */
  get renderScene(): THREE.Scene {
    return this.scene;
  }

  /** Active render camera (Effects reads its position for smoke fog and banking). */
  get viewCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }

  remotePlayerCount(): number {
    return this.remote.count();
  }

  /** Interpolated teammate view for the spectator camera, or null if untracked. */
  spectateView(id: number): { x: number; y: number; z: number; yawDeg: number; pitchDeg: number } | null {
    return this.remote.viewOf(id);
  }

  viewmodelId(weaponId: string): string {
    return this.weapons.weapons?.[weaponId]?.model?.view ?? '';
  }

  setViewModelWeapon(weaponId: string | null): Promise<void> {
    return this.viewModel.setWeapon(weaponId);
  }

  viewmodelCurrentId(): string {
    return this.viewModel.currentId ?? '';
  }

  viewmodelTriangles(): number {
    return this.viewModel.triangles;
  }

  viewmodelReady(): boolean {
    return this.viewModel.modelReady;
  }

  setViewModelVisible(visible: boolean): void {
    this.viewModel.debugVisible = visible;
  }

  updateViewModel(dtSeconds: number, self: PlayerState, lookDelta: LookDelta, speed: number, onGround: boolean): void {
    this.viewModel.update(dtSeconds, self, lookDelta, speed, onGround);
  }

  onViewModelEvent(e: Event): void {
    this.viewModel.onEvent(e);
  }

  startInspect(): void {
    this.viewModel.startInspect();
  }

  cancelInspect(): void {
    this.viewModel.cancelInspect();
  }

  inspectActive(): boolean {
    return this.viewModel.inspectActive;
  }

  inspectTime(): number {
    return this.viewModel.inspectElapsed;
  }

  /** Renders one frame; localPos is the camera eye position (feet + eyeHeight). */
  renderFrame(
    localPos: Vec3,
    yawDeg: number,
    pitchDeg: number,
    zoomFov: number | null,
    viewOffset?: { x: number; y: number; z: number } | null,
  ): void {
    if (this.disposed || document.hidden) return;
    this.camera.position.set(
      localPos.x + (viewOffset?.x ?? 0),
      localPos.y + (viewOffset?.y ?? 0),
      localPos.z + (viewOffset?.z ?? 0),
    );
    this.camera.rotation.set(pitchDeg * DEG, yawDeg * DEG, 0);
    const fov = zoomFov !== null && zoomFov > 0 ? zoomFov : verticalFovFor(this.camera.aspect);
    if (fov !== this.lastFov) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
      this.lastFov = fov;
    }
    this.sky.position.copy(this.camera.position);
    this.remote.update(this.camera, this.viewportW, this.viewportH);
    this.renderer.info.reset();
    this.renderer.autoClear = false;
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.viewModel.render(this.camera.aspect);
    this.renderer.autoClear = true;
  }

  /** WebGL draw calls and triangles for the last rendered frame (world + viewmodel). */
  renderStats(): { drawCalls: number; triangles: number } {
    return { drawCalls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    window.removeEventListener('resize', this.onResize);
    this.viewModel.dispose();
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
