// First-person viewmodel: the real reference weapon model attached to a
// dedicated view camera, rendered in a second pass with cleared depth so it
// never clips into walls. Procedural sway, bob, recoil, reload and draw rise.
import * as THREE from 'three';
import { loadSourceModel, type SourceModelStats } from '../modelLoader';
import { PLAYER_FLAG_ALIVE, type Event, type PlayerState } from '../net/protocol';
import type { GameData, WeaponData } from './scene';

export interface ViewModelPose {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  scale: number;
}

export interface ViewModelAnim {
  kick: number;
  rise: number;
  reloadActive: boolean;
  reloadT: number;
  swayX: number;
  swayY: number;
  bobPhase: number;
}

export interface ViewModelTransform {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
  scale: number;
}

export interface LookDelta {
  dx: number;
  dy: number;
}

export const RECOIL_RECOVER_S = 0.15;
export const DRAW_RISE_S = 0.45;
const MAX_DELTA_S = 0.1;
const MUZZLE_FLASH_S = 0.05;
const VIEW_FOV = 54;

const DEFAULT_POSE: ViewModelPose = { x: 8.4, y: -7.2, z: -15.5, rx: 0.04, ry: Math.PI + 0.12, rz: -0.06, scale: 1 };
const P = Math.PI;
const GUN_YAW = P; // gun models render barrel along +Z after the Z-up fix; a half-turn faces it down -Z

// Tuned per weapon id; positions are in camera space (x right, y up, -z forward).
// Gun models turn with GUN_YAW; the knife's blade starts vertical and needs a pitch.
export const VIEWMODEL_POSE: Record<string, ViewModelPose> = {
  blade: { x: 7.8, y: -7.4, z: -16, rx: -1.22, ry: 0.3, rz: 0.32, scale: 1 },
  sparrow: { x: 7.4, y: -6.6, z: -15.5, rx: 0.04, ry: GUN_YAW + 0.15, rz: -0.08, scale: 1 },
  hush: { x: 7.4, y: -6.6, z: -15.5, rx: 0.04, ry: GUN_YAW + 0.15, rz: -0.08, scale: 1 },
  rook: { x: 7.5, y: -6.7, z: -16, rx: 0.04, ry: GUN_YAW + 0.15, rz: -0.08, scale: 1 },
  hammer: { x: 7.9, y: -6.9, z: -16.5, rx: 0.04, ry: GUN_YAW + 0.14, rz: -0.08, scale: 1 },
  wasp: { x: 8.4, y: -7.2, z: -15.5, rx: 0.05, ry: GUN_YAW + 0.12, rz: -0.06, scale: 1 },
  veil: { x: 8.6, y: -7.3, z: -15.5, rx: 0.05, ry: GUN_YAW + 0.12, rz: -0.06, scale: 1 },
  jackal: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  lynx: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  marauder: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  sentinel: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  wraith: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  kestrel: { x: 9.2, y: -8.0, z: -14, rx: 0.03, ry: GUN_YAW + 0.08, rz: -0.04, scale: 1 },
  titan: { x: 9.2, y: -8.0, z: -14, rx: 0.03, ry: GUN_YAW + 0.08, rz: -0.04, scale: 1 },
};

export function viewmodelPose(id: string | null): ViewModelPose {
  return (id && VIEWMODEL_POSE[id]) || DEFAULT_POSE;
}

export function freshViewModelAnim(): ViewModelAnim {
  return { kick: 0, rise: 0, reloadActive: false, reloadT: 0, swayX: 0, swayY: 0, bobPhase: 0 };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Advances recoil/sweep timers, look sway and walk bob. Pure; unit-tested. */
export function stepViewModelAnim(
  anim: ViewModelAnim,
  dtSeconds: number,
  speed: number,
  onGround: boolean,
  lookDelta: LookDelta,
): void {
  const dt = clamp(dtSeconds, 0, MAX_DELTA_S);
  anim.kick = Math.max(0, anim.kick - dt / RECOIL_RECOVER_S);
  anim.rise = Math.max(0, anim.rise - dt / DRAW_RISE_S);
  anim.swayX = clamp(anim.swayX + lookDelta.dy * 0.25, -5, 5);
  anim.swayY = clamp(anim.swayY - lookDelta.dx * 0.25, -5, 5);
  const damp = Math.max(0, 1 - dt * 10);
  anim.swayX *= damp;
  anim.swayY *= damp;
  if (onGround && speed > 5) {
    anim.bobPhase += dt * (5 + Math.min(speed, 320) * 0.035);
  } else {
    anim.bobPhase += dt * 0.8;
  }
}

/** Composes the fixed pose with procedural offsets. Pure; unit-tested. */
export function viewmodelTransform(
  pose: ViewModelPose,
  anim: ViewModelAnim,
  speed: number,
  onGround: boolean,
): ViewModelTransform {
  const bobAmp = onGround ? Math.min(1, Math.max(0, speed) / 260) : 0;
  const bobX = Math.sin(anim.bobPhase) * 0.35 * bobAmp;
  const bobY = -Math.abs(Math.cos(anim.bobPhase)) * 0.3 * bobAmp;
  const reload = anim.reloadActive ? Math.sin(Math.PI * clamp(anim.reloadT, 0, 1)) : 0;
  return {
    x: pose.x + bobX + anim.swayY * 0.15,
    y: pose.y + bobY - anim.swayX * 0.15 - reload * 4 - anim.rise * 6 + anim.kick * 0.5,
    z: pose.z + anim.kick * 1.8 + anim.rise * 1.5,
    rx: pose.rx + anim.swayX * 0.02 - anim.kick * 0.08 - reload * 0.55 - anim.rise * 0.35,
    ry: pose.ry + anim.swayY * 0.02 + reload * 0.25,
    rz: pose.rz + reload * 0.45 + anim.swayY * 0.015,
    scale: pose.scale,
  };
}

function makeFlashTexture(): THREE.Texture {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 64;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,235,1)');
    grad.addColorStop(0.35, 'rgba(255,200,90,0.85)');
    grad.addColorStop(1, 'rgba(255,140,30,0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function disposeObject(root: THREE.Object3D): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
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
  root.removeFromParent();
}

export class ViewModel {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly weapons: GameData;
  private readonly viewScene = new THREE.Scene();
  private readonly viewCamera: THREE.PerspectiveCamera;
  private readonly root = new THREE.Group();
  private readonly models = new Map<string, { group: THREE.Group; stats: SourceModelStats }>();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly failed = new Set<string>();
  private readonly anim = freshViewModelAnim();
  private readonly muzzle: THREE.Sprite;
  private readonly flashTexture: THREE.Texture;
  private currentModel: THREE.Group | null = null;
  private _currentId: string | null = null;
  private currentTriangles = 0;
  private token = 0;
  private selfId = 0;
  private reloadRemaining = 0;
  private reloadDuration = 0;
  private flashTimer = 0;
  private errorEl: HTMLDivElement | null = null;
  private disposed = false;
  /** Test hook: when false the viewmodel pass is skipped (pixel-diff checks). */
  debugVisible = true;

  constructor(camera: THREE.PerspectiveCamera, weapons: GameData, renderer: THREE.WebGLRenderer) {
    void camera;
    this.weapons = weapons;
    this.renderer = renderer;
    this.viewCamera = new THREE.PerspectiveCamera(VIEW_FOV, 16 / 9, 1, 160);
    this.viewScene.add(new THREE.AmbientLight(0xffffff, 1.7));
    const key = new THREE.DirectionalLight(0xffffff, 1.9);
    key.position.set(2, 3, 1);
    this.viewScene.add(key);

    this.viewScene.add(this.root);
    this.flashTexture = makeFlashTexture();
    this.muzzle = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.flashTexture,
        color: 0xffd27a,
        transparent: true,
        depthTest: false,
        blending: THREE.AdditiveBlending,
      }),
    );
    this.muzzle.scale.set(7, 7, 1);
    this.muzzle.visible = false;
    this.muzzle.material.depthTest = false;
    this.viewScene.add(this.muzzle);
  }

  get currentId(): string | null {
    return this._currentId;
  }

  get triangles(): number {
    return this.currentTriangles;
  }

  private viewUrl(id: string): string {
    const view = this.weapons.weapons?.[id]?.model?.view ?? this.weapons.grenades?.[id]?.model ?? '';
    return typeof view === 'string' ? view : '';
  }

  private weaponDef(): WeaponData | undefined {
    return this._currentId ? this.weapons.weapons?.[this._currentId] : undefined;
  }

  async setWeapon(id: string | null): Promise<void> {
    if (this.disposed) return;
    const next = id && this.viewUrl(id) ? id : null;
    if (next === this._currentId && (next === null || this.models.has(next) || this.loading.has(next) || this.failed.has(next))) {
      return;
    }
    this._currentId = next;
    this.token += 1;
    const myToken = this.token;
    this.reloadRemaining = 0;
    if (next === null) {
      this.detach();
      this.clearError();
      return;
    }
    if (this.models.has(next)) {
      this.attach(next);
      this.anim.rise = 1;
      return;
    }
    await this.load(next);
    if (this.disposed || myToken !== this.token) return;
    if (this.models.has(next)) {
      this.attach(next);
      this.anim.rise = 1;
    }
  }

  private load(id: string): Promise<void> {
    const existing = this.loading.get(id);
    if (existing) return existing;
    const url = this.viewUrl(id);
    const task = loadSourceModel(url)
      .then((loaded) => {
        this.loading.delete(id);
        if (this.disposed) {
          disposeObject(loaded.group);
          return;
        }
        // Reference v_ weapon MDLs contain only the weapon mesh: CS:GO renders arms/hands
        // from a separate model that the local importer does not extract.
        loaded.group.rotation.x = -Math.PI / 2; // Source Z-up -> Three.js Y-up
        // The reference loader builds textured Phong materials; a Lambert swap
        // renders the same baked textures far cheaper on software WebGL.
        const swapped = new Map<THREE.Material, THREE.Material>();
        loaded.group.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          mesh.frustumCulled = false;
          const srcMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          const nextMats = srcMats.map((src) => {
            if (!src) return src;
            let mat = swapped.get(src);
            if (!mat) {
              const phong = src as THREE.MeshPhongMaterial;
              mat = new THREE.MeshLambertMaterial({
                map: phong.map ?? null,
                color: phong.color ? phong.color.clone() : new THREE.Color(0xffffff),
                transparent: phong.transparent,
                opacity: phong.opacity,
                alphaTest: phong.alphaTest,
                side: phong.side,
                depthWrite: phong.depthWrite,
              });
              swapped.set(src, mat);
              src.dispose();
            }
            return mat;
          });
          mesh.material = Array.isArray(mesh.material) ? nextMats : nextMats[0];
        });
        loaded.group.removeFromParent();
        this.models.set(id, { group: loaded.group, stats: loaded.stats });
        if (this._currentId === id) {
          this.attach(id);
          this.anim.rise = 1;
        }
      })
      .catch((err: unknown) => {
        this.loading.delete(id);
        this.failed.add(id);
        if (this._currentId === id) {
          this.detach();
          this.showError(id, err instanceof Error ? err.message : String(err));
        }
      });
    this.loading.set(id, task);
    return task;
  }

  private attach(id: string): void {
    const entry = this.models.get(id);
    if (!entry) return;
    if (this.currentModel && this.currentModel !== entry.group) this.currentModel.removeFromParent();
    this.currentModel = entry.group;
    this.root.add(entry.group);
    this.currentTriangles = entry.stats.triangles;
    this.clearError();
  }

  private detach(): void {
    if (this.currentModel) this.currentModel.removeFromParent();
    this.currentModel = null;
    this.currentTriangles = 0;
  }

  private showError(id: string, message: string): void {
    const parent = this.renderer.domElement.parentElement ?? document.body;
    if (!this.errorEl) {
      this.errorEl = document.createElement('div');
      this.errorEl.id = 'viewmodel-error';
      this.errorEl.className = 'viewmodel-error';
      parent.appendChild(this.errorEl);
    }
    this.errorEl.textContent = `Viewmodel failed to load (${id}): ${message}`;
  }

  private clearError(): void {
    if (!this.errorEl) return;
    this.errorEl.remove();
    this.errorEl = null;
  }

  onEvent(e: Event): void {
    if (this.selfId === 0 || e.actor !== this.selfId) return;
    switch (e.type) {
      case 'shot':
        if (!this._currentId || e.weapon === this._currentId) {
          this.anim.kick = 1;
          this.flashTimer = MUZZLE_FLASH_S;
        }
        break;
      case 'reload-start': {
        const dur = this.weaponDef()?.reloadTime || 1.5;
        this.reloadDuration = dur > 0 ? dur : 1.5;
        this.reloadRemaining = this.reloadDuration;
        break;
      }
      case 'reload-end':
        this.reloadRemaining = 0;
        break;
      case 'switch':
        this.reloadRemaining = 0;
        this.anim.rise = 1;
        break;
      default:
        break;
    }
  }

  update(dtSeconds: number, self: PlayerState, lookDelta: LookDelta, speed: number, onGround: boolean): void {
    if (this.disposed) return;
    this.selfId = self.id;
    const dt = clamp(dtSeconds, 0, MAX_DELTA_S);
    stepViewModelAnim(this.anim, dt, speed, onGround, lookDelta);

    if (this.reloadRemaining > 0) {
      this.reloadRemaining = Math.max(0, this.reloadRemaining - dt);
      this.anim.reloadActive = true;
      this.anim.reloadT = 1 - this.reloadRemaining / this.reloadDuration;
    } else {
      this.anim.reloadActive = false;
      this.anim.reloadT = 0;
    }

    const pose = viewmodelPose(this._currentId);
    const t = viewmodelTransform(pose, this.anim, speed, onGround);
    this.root.position.set(t.x, t.y, t.z);
    this.root.rotation.set(t.rx, t.ry, t.rz);
    this.root.scale.setScalar(t.scale);

    const alive = (self.flags & PLAYER_FLAG_ALIVE) !== 0;
    this.root.visible = alive && self.zoomLevel <= 0;

    this.flashTimer = Math.max(0, this.flashTimer - dt);
    this.muzzle.visible = this.flashTimer > 0 && this.root.visible;
    this.muzzle.position.set(pose.x * 0.5 + 0.5, pose.y * 0.4 + 1.2, pose.z - 13);
  }

  /** Second render pass: depth cleared so the weapon draws over the world. */
  render(aspect: number): void {
    if (this.disposed || !this.debugVisible) return;
    if (!this.currentModel || !this.root.visible) return;
    if (Math.abs(this.viewCamera.aspect - aspect) > 1e-4) {
      this.viewCamera.aspect = aspect;
      this.viewCamera.updateProjectionMatrix();
    }
    this.renderer.clearDepth();
    this.renderer.render(this.viewScene, this.viewCamera);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detach();
    for (const entry of this.models.values()) disposeObject(entry.group);
    this.models.clear();
    this.loading.clear();
    this.root.removeFromParent();
    this.muzzle.removeFromParent();
    (this.muzzle.material as THREE.SpriteMaterial).dispose();
    this.flashTexture.dispose();
    this.viewScene.clear();
    this.clearError();
  }
}
