// First-person viewmodel: the real reference weapon model attached to a
// dedicated view camera, rendered in a second pass with cleared depth so it
// never clips into walls. Procedural sway, bob, recoil, reload and draw rise.
import * as THREE from 'three';
import { loadSourceModel, type SourceModelStats } from '../modelLoader';
import { PLAYER_FLAG_ALIVE, type Event, type PlayerState, type Team } from '../net/protocol';
import {
  applyPoseFrame,
  clipDuration,
  pickInspectClip,
  sampleClipPose,
  type ModelAnimations,
  type ModelClip,
  type PoseBone,
} from './anim';
import {
  cancelInspect as endInspect,
  freshInspectState,
  INSPECT_NEUTRAL,
  inspectClass,
  inspectDuration,
  inspectStateOffset,
  startInspect as beginInspect,
  stepInspect,
  type InspectOffset,
} from './inspect';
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
// client.dll "Desktop" viewmodel preset (IDA sub_1038E820): viewmodel_fov 60, offsets 1/1/-1.
const VIEW_FOV = 60;
// CS:GO viewmodel_fov is horizontal; Three.js takes vertical FOV.
const VIEW_HFOV = THREE.MathUtils.degToRad(VIEW_FOV);
function verticalFov(aspect: number): number {
  return THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(VIEW_HFOV / 2) / Math.max(aspect, 0.001)));
}
export const GLOVE_MODEL_URL = '/assets/local/models/weapons/v_glove_hardknuckle_black';
// Shrink the reference viewmodels to the CS:GO on-screen framing.
const VIEWMODEL_SCALE = 0.85;

const DEFAULT_POSE: ViewModelPose = { x: 8.4, y: -7.2, z: -15.5, rx: 0.04, ry: Math.PI + 0.12, rz: -0.06, scale: 1 };
const P = Math.PI;
const GUN_YAW = P; // gun models render barrel along +Z after the Z-up fix; a half-turn faces it down -Z

// Tuned per weapon id; positions are in camera space (x right, y up, -z forward).
// Gun models turn with GUN_YAW; the knife's blade starts vertical and needs a pitch.
const KNIFE_POSE: ViewModelPose = { x: 7.8, y: -7.4, z: -16, rx: -1.22, ry: 0.3, rz: 0.32, scale: 1 };
// Knives whose MDL binds the blade along +Y (already pointing forward) need a small
// forward pitch and sit lower/closer instead of the vertical knives' -1.22 rad tilt.
const KNIFE_FORWARD: ViewModelPose = { x: 6.2, y: -3.6, z: -15.5, rx: 0.35, ry: 0.55, rz: 0.32, scale: 1 };
export const VIEWMODEL_POSE: Record<string, ViewModelPose> = {
  blade: KNIFE_POSE,
  blade_butterfly: { ...KNIFE_POSE },
  blade_karambit: { ...KNIFE_POSE },
  blade_m9: { ...KNIFE_POSE },
  blade_flip: { ...KNIFE_FORWARD },
  blade_huntsman: { ...KNIFE_POSE },
  blade_falchion: { ...KNIFE_FORWARD },
  blade_bowie: { ...KNIFE_POSE },
  blade_stiletto: { ...KNIFE_FORWARD },
  blade_talon: { ...KNIFE_POSE },
  blade_ursus: { ...KNIFE_POSE },
  blade_navaja: { ...KNIFE_FORWARD },
  blade_gut: { ...KNIFE_POSE },
  sparrow: { x: 7.4, y: -6.6, z: -15.5, rx: 0.04, ry: GUN_YAW + 0.15, rz: -0.08, scale: 1 },
  hush: { x: 7.4, y: -6.6, z: -15.5, rx: 0.04, ry: GUN_YAW + 0.15, rz: -0.08, scale: 1 },
  rook: { x: 7.5, y: -6.7, z: -16, rx: 0.04, ry: GUN_YAW + 0.15, rz: -0.08, scale: 1 },
  hammer: { x: 7.9, y: -6.9, z: -16.5, rx: 0.04, ry: GUN_YAW + 0.14, rz: -0.08, scale: 1 },
  wasp: { x: 8.4, y: -7.2, z: -15.5, rx: 0.05, ry: GUN_YAW + 0.12, rz: -0.06, scale: 1 },
  veil: { x: 8.6, y: -7.3, z: -15.5, rx: 0.05, ry: GUN_YAW + 0.12, rz: -0.06, scale: 1 },
  jackal: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  lynx: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  marauder: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  sentinel: { x: 9.05, y: -13.25, z: -2.25, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  wraith: { x: 8.8, y: -7.6, z: -15, rx: 0.04, ry: GUN_YAW + 0.1, rz: -0.05, scale: 1 },
  kestrel: { x: 9.2, y: -8.0, z: -14, rx: 0.03, ry: GUN_YAW + 0.08, rz: -0.04, scale: 1 },
  titan: { x: 9.2, y: -8.0, z: -14, rx: 0.03, ry: GUN_YAW + 0.08, rz: -0.04, scale: 1 },
};

export function viewmodelPose(id: string | null): ViewModelPose {
  return (id && VIEWMODEL_POSE[id]) || DEFAULT_POSE;
}

// Arm/sleeve offset in Source viewmodel space (x right, y forward, z up) so the hands grip the
// weapon; the reference arm bones' rest pose sits below/behind each gun's mesh.
const KNIFE_ARMS_OFFSET: readonly [number, number, number] = [-5, 8, 9];
const HORIZONTAL_KNIFE_IDS = new Set(['blade_flip', 'blade_falchion', 'blade_stiletto', 'blade_navaja']);
// Those knives reuse the default blade's grip skeleton, nudged right/down so the gloved
// hand sits under the horizontal handle while the sleeve stays in the lower-right corner.
const HORIZONTAL_ARMS_OFFSET: readonly [number, number, number] = [-4, 8, 8.5];
const DEFAULT_ARMS_OFFSET: readonly [number, number, number] = [0, 0, 0];
export const VIEWMODEL_ARMS_OFFSET: Record<string, readonly [number, number, number]> = {
  blade: KNIFE_ARMS_OFFSET,
  blade_butterfly: KNIFE_ARMS_OFFSET,
  blade_karambit: KNIFE_ARMS_OFFSET,
  blade_m9: KNIFE_ARMS_OFFSET,
  blade_flip: HORIZONTAL_ARMS_OFFSET,
  blade_huntsman: KNIFE_ARMS_OFFSET,
  blade_falchion: HORIZONTAL_ARMS_OFFSET,
  blade_bowie: KNIFE_ARMS_OFFSET,
  blade_stiletto: HORIZONTAL_ARMS_OFFSET,
  blade_talon: KNIFE_ARMS_OFFSET,
  blade_ursus: KNIFE_ARMS_OFFSET,
  blade_navaja: HORIZONTAL_ARMS_OFFSET,
  blade_gut: KNIFE_ARMS_OFFSET,
};

export function armsOffset(id: string | null): readonly [number, number, number] {
  return (id && VIEWMODEL_ARMS_OFFSET[id]) || DEFAULT_ARMS_OFFSET;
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

/** Composes the fixed pose with procedural offsets (and an optional inspect offset). Pure; unit-tested. */
export function viewmodelTransform(
  pose: ViewModelPose,
  anim: ViewModelAnim,
  speed: number,
  onGround: boolean,
  inspect: InspectOffset = INSPECT_NEUTRAL,
): ViewModelTransform {
  const bobAmp = onGround ? Math.min(1, Math.max(0, speed) / 260) : 0;
  const bobX = Math.sin(anim.bobPhase) * 0.35 * bobAmp;
  const bobY = -Math.abs(Math.cos(anim.bobPhase)) * 0.3 * bobAmp;
  const reload = anim.reloadActive ? Math.sin(Math.PI * clamp(anim.reloadT, 0, 1)) : 0;
  return {
    x: pose.x + bobX + anim.swayY * 0.15 + inspect.x,
    y: pose.y + bobY - anim.swayX * 0.15 - reload * 4 - anim.rise * 6 + anim.kick * 0.5 + inspect.y,
    z: pose.z + anim.kick * 1.8 + anim.rise * 1.5 + inspect.z,
    rx: pose.rx + anim.swayX * 0.02 - anim.kick * 0.08 - reload * 0.55 - anim.rise * 0.35 + inspect.rx,
    ry: pose.ry + anim.swayY * 0.02 + reload * 0.25 + inspect.ry,
    rz: pose.rz + reload * 0.45 + anim.swayY * 0.015 + inspect.rz,
    scale: pose.scale * VIEWMODEL_SCALE,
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

/** Source Z-up -> Three.js Y-up, cheap Lambert materials, and no frustum culling for viewmodels. */
export function prepareSourceGroup(group: THREE.Group): void {
  group.rotation.x = -Math.PI / 2; // Source Z-up -> Three.js Y-up
  // The reference loader builds textured Phong materials; a Lambert swap
  // renders the same baked textures far cheaper on software WebGL.
  const swapped = new Map<THREE.Material, THREE.Material>();
  group.traverse((obj) => {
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
}

function countTriangles(root: THREE.Object3D): number {
  let triangles = 0;
  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const geometry = mesh.geometry;
    if (geometry.index) triangles += Math.floor(geometry.index.count / 3);
    else if (geometry.attributes.position) triangles += Math.floor(geometry.attributes.position.count / 3);
  });
  return triangles;
}

/** Object's local-to-ancestor matrix, or null when `ancestor` is not on its parent chain. */
function matrixRelativeTo(object: THREE.Object3D, ancestor: THREE.Object3D): THREE.Matrix4 | null {
  const m = new THREE.Matrix4();
  let cur: THREE.Object3D | null = object;
  while (cur && cur !== ancestor) {
    m.premultiply(cur.matrix);
    cur = cur.parent;
  }
  return cur === ancestor ? m : null;
}

/**
 * CS:GO keeps first-person arms in separate MDLs and merges them onto a weapon by bone name.
 * Copies each arm bone's transform from the same-named weapon bone (in weapon-group space);
 * arm bones the weapon lacks keep their rest offset under their arm parent. Returns matched bones.
 */
export function applyArmPose(
  weaponGroup: THREE.Group,
  armBones: THREE.Bone[],
  armRest: Map<THREE.Bone, THREE.Matrix4>,
): number {
  weaponGroup.updateMatrixWorld(true);
  const weaponBones = new Map<string, THREE.Matrix4>();
  weaponGroup.traverse((obj) => {
    const bone = obj as THREE.Bone;
    if (!bone.isBone || !bone.name) return;
    const m = matrixRelativeTo(bone, weaponGroup);
    if (m) weaponBones.set(bone.name, m);
  });
  const posed = new Map<THREE.Object3D, THREE.Matrix4>();
  const identity = new THREE.Matrix4();
  let matched = 0;
  for (const bone of armBones) {
    const parentM = (bone.parent && posed.get(bone.parent)) || identity;
    const match = weaponBones.get(bone.name);
    const eff = match ? match.clone() : parentM.clone().multiply(armRest.get(bone) ?? bone.matrix);
    if (match) matched += 1;
    const local = parentM.clone().invert().multiply(eff);
    local.decompose(bone.position, bone.quaternion, bone.scale);
    bone.updateMatrix();
    posed.set(bone, eff);
  }
  return matched;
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
  private readonly models = new Map<
    string,
    { group: THREE.Group; stats: SourceModelStats; bones: THREE.Bone[]; animations?: ModelAnimations }
  >();
  private readonly loading = new Map<string, Promise<void>>();
  private readonly failed = new Set<string>();
  private readonly armModels = new Map<
    Team,
    {
      parts: { group: THREE.Group; bones: THREE.Bone[]; rest: Map<THREE.Bone, THREE.Matrix4>; triangles: number }[];
      triangles: number;
    }
  >();
  private readonly armLoading = new Map<Team, Promise<void>>();
  private readonly armFailed = new Set<Team>();
  private armTeam: Team | null = null;
  private currentArms: { group: THREE.Group; bones: THREE.Bone[]; rest: Map<THREE.Bone, THREE.Matrix4> }[] = [];
  private armPoseGroup: THREE.Group | null = null;
  /** True while a horizontal knife waits for the default blade skeleton to pose its arms. */
  private armsPending = false;
  private idleTime = 0;
  private shotClip: { clip: ModelClip; elapsed: number; loop: boolean } | null = null;
  private drawClip: { clip: ModelClip; elapsed: number; loop: boolean } | null = null;
  private reloadClip: { clip: ModelClip; elapsed: number; loop: boolean } | null = null;
  private shotCount = 0;
  private attackCount = 0;
  private readonly anim = freshViewModelAnim();
  private readonly inspectState = freshInspectState();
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
    this.viewCamera = new THREE.PerspectiveCamera(verticalFov(16 / 9), 16 / 9, 1, 160);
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

  /** True once the requested weapon/knife model (and any pending canonical arm pose) is ready. */
  get modelReady(): boolean {
    return (
      this._currentId !== null &&
      this.currentModel !== null &&
      this.models.get(this._currentId)?.group === this.currentModel &&
      !this.armsPending
    );
  }

  get inspectActive(): boolean {
    return this.inspectState.active;
  }

  get inspectElapsed(): number {
    return this.inspectState.elapsed;
  }

  /** Plays the inspect once for the held weapon; retrigger restarts it. */
  startInspect(): void {
    if (this._currentId) beginInspect(this.inspectState, this._currentId);
  }

  cancelInspect(): void {
    endInspect(this.inspectState);
  }

  private viewUrl(id: string): string {
    // Weapons (including selected knife models) first; grenades only have
    // world models (w_eq_*), which the importer does not extract as
    // viewmodels; return '' so selecting a grenade detaches cleanly instead
    // of requesting missing assets.
    const knife = this.weapons.knives?.find((k) => k.id === id);
    const view =
      this.weapons.weapons?.[id]?.model?.view ??
      knife?.model?.view ??
      '';
    return typeof view === 'string' ? view : '';
  }

  private animUrl(id: string): string {
    const knife = this.weapons.knives?.find((k) => k.id === id);
    const weapon = this.weapons.weapons?.[id];
    const anim = weapon?.model?.anim ?? knife?.model?.anim;
    return typeof anim === 'string' ? anim : '';
  }

  private weaponDef(): WeaponData | undefined {
    return this._currentId ? this.weapons.weapons?.[this._currentId] : undefined;
  }

  private entry(id: string | null = this._currentId) {
    return id ? this.models.get(id) : undefined;
  }

  private currentAnimations(): ModelAnimations | undefined {
    return this.entry()?.animations;
  }

  private preferredAttacks(a: ModelAnimations): ModelClip[] {
    const wanted = ['light_miss1', 'light_hit1', 'light_miss2', 'light_hit2'];
    const picked = wanted
      .map((n) => a.attack.find((c) => c.name.toLowerCase().endsWith(n)))
      .filter((c): c is ModelClip => Boolean(c));
    return picked.length > 0 ? picked : a.attack;
  }

  private applyCurrentClip(entry: NonNullable<ReturnType<ViewModel['entry']>>, frame: PoseBone[]): void {
    applyPoseFrame(entry.bones, frame);
    const poseGroup = this.armPoseGroup ?? entry.group;
    for (const part of this.currentArms) applyArmPose(poseGroup, part.bones, part.rest);
  }

  private startDrawClip(): void {
    const a = this.currentAnimations();
    this.drawClip = a?.draw ? { clip: a.draw, elapsed: 0, loop: false } : null;
  }

  private armUrl(team: Team): string {
    const arms = (this.weapons as GameData & { arms?: Partial<Record<Team, string>> }).arms;
    return arms?.[team] ?? '';
  }

  /** Loads the team's arm/sleeve MDL once; it is bone-merged onto every weapon viewmodel. */
  private loadArms(team: Team): Promise<void> {
    const existing = this.armLoading.get(team);
    if (existing) return existing;
    const url = this.armUrl(team);
    if (!url || this.armModels.has(team) || this.armFailed.has(team)) return Promise.resolve();
    const task = Promise.all([loadSourceModel(url), loadSourceModel(GLOVE_MODEL_URL).catch(() => null)])
      .then(([loaded, glove]) => {
        this.armLoading.delete(team);
        if (this.disposed) {
          disposeObject(loaded.group);
          if (glove) disposeObject(glove.group);
          return;
        }
        const sources = glove ? [loaded, glove] : [loaded];
        const parts: { group: THREE.Group; bones: THREE.Bone[]; rest: Map<THREE.Bone, THREE.Matrix4>; triangles: number }[] = [];
        let triangles = 0;
        for (const source of sources) {
          prepareSourceGroup(source.group);
          source.group.updateMatrixWorld(true);
          const rest = new Map<THREE.Bone, THREE.Matrix4>();
          for (const bone of source.bones) rest.set(bone, bone.matrix.clone());
          parts.push({ group: source.group, bones: source.bones, rest, triangles: countTriangles(source.group) });
          triangles += countTriangles(source.group);
        }
        this.armModels.set(team, { parts, triangles });
        if (this.armTeam === team && this.currentModel) this.syncArms(this.currentModel);
      })
      .catch(() => {
        this.armLoading.delete(team);
        this.armFailed.add(team);
      });
    this.armLoading.set(team, task);
    return task;
  }

  /** Detaches the previous arms and attaches the current team's arms posed onto the weapon skeleton. */
  private syncArms(weaponGroup: THREE.Group): void {
    for (const part of this.currentArms) part.group.removeFromParent();
    this.currentArms = [];
    this.armPoseGroup = null;
    const team = this.armTeam;
    if (!team) return;
    const entry = this._currentId ? this.models.get(this._currentId) : undefined;
    this.currentTriangles = entry?.stats.triangles ?? 0;
    const arms = this.armModels.get(team);
    if (!arms) {
      void this.loadArms(team);
      return;
    }
    // The +Y-bind knives (flip/falchion/stiletto/navaja) carry a T-pose arm skeleton whose
    // hand bones are not mirrored (both on +X, unlike the sleeve model's R hand at -X), so
    // copying those bones folds the right sleeve across the whole camera. With real clips
    // each knife is animated on its own skeleton; only the no-clip fallback borrows blade.
    const horizontal = !entry?.animations && HORIZONTAL_KNIFE_IDS.has(this._currentId ?? '');
    let poseGroup = weaponGroup;
    if (horizontal) {
      const blade = this.models.get('blade');
      if (!blade) {
        this.armsPending = !this.failed.has('blade');
        if (this.armsPending) {
          void this.load('blade').then(() => {
            if (this.currentModel && HORIZONTAL_KNIFE_IDS.has(this._currentId ?? '')) this.syncArms(this.currentModel);
          });
        }
        return;
      }
      poseGroup = blade.group;
    }
    this.armsPending = false;
    this.armPoseGroup = poseGroup;
    const [ax, ay, az] = entry?.animations ? [0, 0, 0] : armsOffset(this._currentId);
    for (const part of arms.parts) {
      applyArmPose(poseGroup, part.bones, part.rest);
      part.group.rotation.x = -Math.PI / 2;
      part.group.position.set(ax, az, -ay); // Source (x,y,z) -> root-local Three (x, z, -y)
      this.root.add(part.group);
      this.currentArms.push({ group: part.group, bones: part.bones, rest: part.rest });
    }
    this.currentTriangles += arms.triangles;
  }

  async setWeapon(id: string | null): Promise<void> {
    if (this.disposed) return;
    const next = id && this.viewUrl(id) ? id : null;
    if (next === this._currentId && (next === null || this.models.has(next) || this.loading.has(next) || this.failed.has(next))) {
      return;
    }
    if (next !== this._currentId) endInspect(this.inspectState);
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
    const task = loadSourceModel(url, { animations: true, animSourceUrl: this.animUrl(id) || undefined })
      .then((loaded) => {
        this.loading.delete(id);
        if (this.disposed) {
          disposeObject(loaded.group);
          return;
        }
        loaded.group.removeFromParent();
        // Reference v_ weapon MDLs contain only the weapon mesh: CS:GO renders arms/hands
        // from a separate team model that syncArms() bone-merges onto this skeleton.
        prepareSourceGroup(loaded.group);
        this.models.set(id, {
          group: loaded.group,
          stats: loaded.stats,
          bones: loaded.bones,
          animations: loaded.animations,
        });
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
    this.reloadClip = null;
    this.shotClip = null;
    this.idleTime = 0;
    if (entry.animations) {
      const idle = entry.animations.idle;
      if (idle) this.applyCurrentClip(entry, sampleClipPose(idle, 0, true));
      this.startDrawClip();
    }
    this.syncArms(entry.group);
    this.clearError();
  }

  private detach(): void {
    if (this.currentModel) this.currentModel.removeFromParent();
    for (const part of this.currentArms) part.group.removeFromParent();
    this.currentModel = null;
    this.currentArms = [];
    this.armPoseGroup = null;
    this.currentTriangles = 0;
    this.armsPending = false;
    this.shotClip = null;
    this.drawClip = null;
    this.reloadClip = null;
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
    const a = this.currentAnimations();
    switch (e.type) {
      case 'shot':
        endInspect(this.inspectState);
        if (!this._currentId || e.weapon === this._currentId) {
          this.anim.kick = 1;
          this.flashTimer = MUZZLE_FLASH_S;
          if (a) {
            const attacks = this.preferredAttacks(a);
            if (a.fire.length > 0) {
              this.shotClip = { clip: a.fire[this.shotCount++ % a.fire.length]!, elapsed: 0, loop: false };
            } else if (attacks.length > 0) {
              this.shotClip = { clip: attacks[this.attackCount++ % attacks.length]!, elapsed: 0, loop: false };
            }
          }
        }
        break;
      case 'reload-start': {
        endInspect(this.inspectState);
        const dur = this.weaponDef()?.reloadTime || 1.5;
        this.reloadDuration = dur > 0 ? dur : 1.5;
        this.reloadRemaining = this.reloadDuration;
        this.reloadClip = a?.reload ? { clip: a.reload, elapsed: 0, loop: false } : null;
        break;
      }
      case 'reload-end':
        this.reloadRemaining = 0;
        this.reloadClip = null;
        break;
      case 'switch':
        endInspect(this.inspectState);
        this.reloadRemaining = 0;
        this.reloadClip = null;
        this.anim.rise = 1;
        this.startDrawClip();
        break;
      case 'buy':
      case 'sell':
        endInspect(this.inspectState);
        break;
      default:
        break;
    }
  }

  update(dtSeconds: number, self: PlayerState, lookDelta: LookDelta, speed: number, onGround: boolean): void {
    if (this.disposed) return;
    this.selfId = self.id;
    if (self.team !== this.armTeam) {
      this.armTeam = self.team;
      if (this.currentModel) this.syncArms(this.currentModel);
      else void this.loadArms(self.team);
    }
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

    const alive = (self.flags & PLAYER_FLAG_ALIVE) !== 0;
    stepInspect(this.inspectState, dt, this._currentId, alive && self.zoomLevel <= 0);
    const cls = inspectClass(this._currentId, this._currentId ? this.weapons.weapons?.[this._currentId]?.category : undefined);
    const entry = this.entry();
    const animations = entry?.animations;
    const isKnife = cls === 'knife';
    let muzzleOverride: THREE.Vector3 | null = null;

    if (entry && animations) {
      // Raw CS:GO viewmodel animations live in viewmodel camera space: Source +X forward,
      // +Y left, +Z up. prepareSourceGroup rotates Z-up to Y-up; a +90 degree yaw on the
      // root then maps Source +X to camera forward (-Z).
      const bobAmp = onGround ? Math.min(1, Math.max(0, speed) / 260) : 0;
      const bobX = Math.sin(this.anim.bobPhase) * 0.35 * bobAmp;
      const bobY = -Math.abs(Math.cos(this.anim.bobPhase)) * 0.3 * bobAmp;
      this.root.position.set(bobX + this.anim.swayY * 0.12, bobY - this.anim.swayX * 0.12, 0);
      this.root.rotation.set(this.anim.swayX * 0.012, Math.PI / 2 + this.anim.swayY * 0.012, 0);
      this.root.scale.setScalar(1);
      if (this.currentModel) {
        this.currentModel.position.set(0, 0, 0);
        this.currentModel.rotation.set(-Math.PI / 2, 0, 0);
      }

      this.idleTime += dt;
      if (this.shotClip) {
        this.shotClip.elapsed += dt;
        if (this.shotClip.elapsed > clipDuration(this.shotClip.clip) + 0.02) this.shotClip = null;
      }
      if (this.drawClip) {
        this.drawClip.elapsed += dt;
        if (this.drawClip.elapsed > clipDuration(this.drawClip.clip) + 0.02) this.drawClip = null;
      }
      if (this.reloadClip) this.reloadClip.elapsed += dt;

      let clip: ModelClip | null = null;
      let time = 0;
      let loop = false;
      const inspectClip = pickInspectClip(animations);
      if (this.inspectState.active && inspectClip) {
        const total = Math.max(0.05, inspectDuration(this._currentId, cls));
        clip = inspectClip;
        time = clamp(this.inspectState.elapsed / total, 0, 1) * clipDuration(inspectClip);
      } else if (this.reloadRemaining > 0 && this.reloadClip) {
        clip = this.reloadClip.clip;
        time = this.reloadClip.elapsed;
      } else if (this.shotClip) {
        clip = this.shotClip.clip;
        time = this.shotClip.elapsed;
      } else if (this.drawClip) {
        clip = this.drawClip.clip;
        time = this.drawClip.elapsed;
      } else if (animations.idle) {
        clip = animations.idle;
        time = this.idleTime;
        loop = true;
      }
      if (clip) this.applyCurrentClip(entry, sampleClipPose(clip, time, loop));

      const flashBone = entry.bones.find((b) => /flash/i.test(b.name));
      if (flashBone) {
        this.root.updateMatrixWorld(true);
        muzzleOverride = new THREE.Vector3();
        flashBone.getWorldPosition(muzzleOverride);
      }
    } else {
      const inspectOffset = inspectStateOffset(this.inspectState, cls);
      // A knife spin pivots the blade around the grip (knife group) while the arms only
      // take a gentle share of the motion, so the sleeve never sweeps across the camera.
      const bodyInspect: InspectOffset = isKnife
        ? {
            x: inspectOffset.x * 0.3,
            y: inspectOffset.y * 0.3,
            z: inspectOffset.z * 0.3,
            rx: clamp(inspectOffset.rx * 0.2, -0.28, 0.28),
            ry: clamp(inspectOffset.ry * 0.2, -0.3, 0.3),
            rz: 0,
          }
        : inspectOffset;
      const pose = viewmodelPose(this._currentId);
      const t = viewmodelTransform(pose, this.anim, speed, onGround, bodyInspect);
      this.root.position.set(t.x, t.y, t.z);
      this.root.rotation.set(t.rx, t.ry, t.rz);
      this.root.scale.setScalar(t.scale);
      if (this.currentModel) {
        if (isKnife) {
          this.currentModel.position.set(inspectOffset.x * 0.7, inspectOffset.y * 0.7, inspectOffset.z * 0.7);
          this.currentModel.rotation.set(-Math.PI / 2 + inspectOffset.rx, inspectOffset.ry, inspectOffset.rz);
        } else {
          this.currentModel.position.set(0, 0, 0);
          this.currentModel.rotation.set(-Math.PI / 2, 0, 0);
        }
      }
    }

    this.root.visible = alive && self.zoomLevel <= 0;

    this.flashTimer = Math.max(0, this.flashTimer - dt);
    this.muzzle.visible = this.flashTimer > 0 && this.root.visible;
    if (muzzleOverride) this.muzzle.position.copy(muzzleOverride);
    else this.muzzle.position.set(1.6, -2.6, -20);
  }

  /** Second render pass: depth cleared so the weapon draws over the world. */
  render(aspect: number): void {
    if (this.disposed || !this.debugVisible) return;
    if (!this.currentModel || !this.root.visible) return;
    if (Math.abs(this.viewCamera.aspect - aspect) > 1e-4) {
      this.viewCamera.aspect = aspect;
      this.viewCamera.fov = verticalFov(aspect);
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
    for (const entry of this.armModels.values()) for (const part of entry.parts) disposeObject(part.group);
    this.models.clear();
    this.loading.clear();
    this.armModels.clear();
    this.armLoading.clear();
    this.currentArms = [];
    this.root.removeFromParent();
    this.muzzle.removeFromParent();
    (this.muzzle.material as THREE.SpriteMaterial).dispose();
    this.flashTexture.dispose();
    this.viewScene.clear();
    this.clearError();
  }
}
