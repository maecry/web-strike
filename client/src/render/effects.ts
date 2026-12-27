// Pooled world effects: tracers, impacts, projectiles, smokes, fires, bomb and
// explosions. Units are Source/Hammer units; caps: 32 tracers, 32 transient
// sprites, 64 smoke/fire billboards combined, 32 decals, 2 dynamic lights.
//
// Event flag convention (must match internal/game/combat.go and sim.go):
//   all events flags: bit0 = headshot, bit1 = silenced, bit2 = underhand
//   EvImpact flags bits 0-1 = surface class: 0 concrete/other, 1 metal, 2 wood, 3 flesh
import * as THREE from 'three';
import type { Event, FireState, ProjectileState, Snapshot, SmokeState } from '../net/protocol';
import type { Manifest } from './mapMesh';
import type { GameData } from './scene';
import { smokeBlocksSegment, type SmokeSphere } from './utilityMath';

const TICK_RATE = 64;
const MAX_TRACERS = 32;
const MAX_SPRITES = 32;
const MAX_BILLBOARDS = 64;
const MAX_DECALS = 32;
const MAX_LIGHTS = 2;
const MAX_FIRE_DISCS = 4;
const SMOKE_BILLBOARDS = 12;
const FIRE_FLAMES = 8;
const TRACER_LIFE = 0.08;
const SHAKE_TIME = 0.4;
const FIRE_FADE = 0.2;

const KIND_COLORS: Record<string, number> = {
  frag: 0x2e4d28,
  flashbang: 0xb9bdc4,
  smoke: 0x2fa9a0,
  firebomb: 0xff7a1f,
  incendiary: 0xff7a1f,
};

const SURFACE_COLORS = [0xffe2b0, 0xfff4c8, 0xffb265, 0xff4a3a];

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const Y_AXIS = new THREE.Vector3(0, 1, 0);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();
const smokeScratch: SmokeSphere[] = [];

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Deterministic 32-bit PRNG seeded from a smoke/fire ID. */
function mulberry32(seed: number): () => number {
  let a = (seed >>> 0) || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TracerSlot {
  group: THREE.Group;
  mat: THREE.MeshBasicMaterial;
  meshes: THREE.Mesh[];
  active: boolean;
  age: number;
}

interface SpriteSlot {
  sprite: THREE.Sprite;
  mat: THREE.SpriteMaterial;
  active: boolean;
  age: number;
  life: number;
  s0: number;
  s1: number;
  o0: number;
  o1: number;
  additive: boolean;
  map: THREE.Texture | null;
}

interface DecalSlot {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  active: boolean;
  age: number;
  life: number;
}

interface BillboardSlot {
  sprite: THREE.Sprite;
  smokeMat: THREE.SpriteMaterial;
  fireMat: THREE.SpriteMaterial;
  kind: 'none' | 'smoke' | 'fire';
  // per-claim deterministic placement parameters
  off: THREE.Vector3;
  scale: number;
  rot: number;
  phase: number;
}

interface SmokeFx {
  id: number;
  pos: THREE.Vector3;
  radius: number;
  startTick: number;
  endTick: number;
  slots: BillboardSlot[];
}

interface FireFx {
  id: number;
  pos: THREE.Vector3;
  radius: number;
  startTick: number;
  endTick: number;
  slots: BillboardSlot[];
  disc: THREE.Mesh | null;
  discMat: THREE.MeshBasicMaterial | null;
  fading: boolean;
  fadeLeft: number;
}

interface ProjectileFx {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  glow: THREE.Mesh;
  glowMat: THREE.MeshBasicMaterial;
}

export class Effects {
  private readonly loader = new THREE.TextureLoader();
  private readonly textures = new Map<string, THREE.Texture>();

  private readonly tracers: TracerSlot[] = [];
  private readonly sprites: SpriteSlot[] = [];
  private readonly decals: DecalSlot[] = [];
  private readonly billboards: BillboardSlot[] = [];
  private readonly lights: THREE.PointLight[] = [];
  private readonly fireDiscs: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; free: boolean }[] = [];

  private readonly smokes = new Map<number, SmokeFx>();
  private readonly fires = new Map<number, FireFx>();
  private readonly projectiles = new Map<number, ProjectileFx>();
  private readonly seenSmokes = new Set<number>();
  private readonly seenFires = new Set<number>();
  private readonly seenProjectiles = new Set<number>();

  private readonly bombGroup: THREE.Group;
  private readonly bombBox: THREE.Mesh;
  private readonly bombGlow: THREE.Sprite;
  private readonly bombGlowMat: THREE.SpriteMaterial;

  private readonly fogEl: HTMLDivElement | null;
  private readonly tracerGeo: THREE.PlaneGeometry;
  private readonly decalGeo: THREE.CircleGeometry;
  private readonly discGeo: THREE.CircleGeometry;
  private readonly projGeo: THREE.SphereGeometry;

  private time = 0;
  private muzzleLightTime = 0;
  private readonly muzzleLightPos = new THREE.Vector3();
  private shakeAmp = 0;
  private shakeLeft = 0;
  private shakeSeed = 1;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly manifest: Manifest,
    private readonly weaponData: GameData,
  ) {
    void this.weaponData;
    this.tracerGeo = new THREE.PlaneGeometry(1, 1);
    this.decalGeo = new THREE.CircleGeometry(1, 8);
    this.discGeo = new THREE.CircleGeometry(1, 20);
    this.projGeo = new THREE.SphereGeometry(1, 10, 8);

    // Tracers: 2 crossed additive quads per segment, 2 segments per shot.
    for (let i = 0; i < MAX_TRACERS; i++) {
      const group = new THREE.Group();
      group.visible = false;
      group.frustumCulled = false;
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffe2a0,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false,
      });
      const meshes: THREE.Mesh[] = [];
      for (let m = 0; m < 4; m++) {
        const mesh = new THREE.Mesh(this.tracerGeo, mat);
        mesh.frustumCulled = false;
        mesh.renderOrder = 20;
        mesh.visible = false;
        group.add(mesh);
        meshes.push(mesh);
      }
      this.scene.add(group);
      this.tracers.push({ group, mat, meshes, active: false, age: 0 });
    }

    // Transient sprites (sparks, blood, muzzle flash, explosion, flash, smoke puff).
    for (let i = 0; i < MAX_SPRITES; i++) {
      const mat = new THREE.SpriteMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        fog: false,
      });
      const sprite = new THREE.Sprite(mat);
      sprite.visible = false;
      sprite.renderOrder = 15;
      this.scene.add(sprite);
      this.sprites.push({
        sprite,
        mat,
        active: false,
        age: 0,
        life: 0,
        s0: 0,
        s1: 0,
        o0: 0,
        o1: 0,
        additive: true,
        map: null,
      });
    }

    // Bullet decal dots.
    for (let i = 0; i < MAX_DECALS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0x14100c,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(this.decalGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 5;
      this.scene.add(mesh);
      this.decals.push({ mesh, mat, active: false, age: 0, life: 0 });
    }

    // Shared smoke + fire billboard pool (combined cap 64).
    const smokeTex = this.tex('smoke');
    const fireTex = this.tex('fire');
    for (let i = 0; i < MAX_BILLBOARDS; i++) {
      const smokeMat = new THREE.SpriteMaterial({
        map: smokeTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.NormalBlending,
        fog: false,
      });
      const fireMat = new THREE.SpriteMaterial({
        map: fireTex,
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.NormalBlending,
        fog: false,
      });
      const sprite = new THREE.Sprite(smokeMat);
      sprite.visible = false;
      sprite.renderOrder = 8;
      this.scene.add(sprite);
      this.billboards.push({
        sprite,
        smokeMat,
        fireMat,
        kind: 'none',
        off: new THREE.Vector3(),
        scale: 1,
        rot: 0,
        phase: 0,
      });
    }

    for (let i = 0; i < MAX_FIRE_DISCS; i++) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xff6a1a,
        map: fireTex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(this.discGeo, mat);
      mesh.rotation.x = -Math.PI / 2;
      mesh.visible = false;
      mesh.renderOrder = 6;
      this.scene.add(mesh);
      this.fireDiscs.push({ mesh, mat, free: true });
    }

    for (let i = 0; i < MAX_LIGHTS; i++) {
      const light = new THREE.PointLight(0xffa050, 0, 900, 1.6);
      light.visible = false;
      this.scene.add(light);
      this.lights.push(light);
    }

    // Charge model + blinking red sprite (planted state).
    this.bombGroup = new THREE.Group();
    this.bombGroup.visible = false;
    this.bombBox = new THREE.Mesh(
      new THREE.BoxGeometry(16, 10, 8),
      new THREE.MeshLambertMaterial({ color: 0x3b3528 }),
    );
    this.bombBox.position.y = 5;
    this.bombGroup.add(this.bombBox);
    this.bombGlowMat = new THREE.SpriteMaterial({
      map: this.tex('spark'),
      color: 0xff2a20,
      transparent: true,
      opacity: 0.2,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.bombGlow = new THREE.Sprite(this.bombGlowMat);
    this.bombGlow.position.y = 14;
    this.bombGlow.scale.set(26, 26, 1);
    this.bombGroup.add(this.bombGlow);
    this.scene.add(this.bombGroup);

    // Local smoke fog overlay lives outside the canvas so it reads at all FOVs.
    let fog: HTMLDivElement | null = null;
    if (typeof document !== 'undefined') {
      fog = document.createElement('div');
      fog.id = 'smoke-fog';
      fog.className = 'smoke-fog';
      fog.hidden = true;
      (document.querySelector('#match-placeholder') ?? document.body).appendChild(fog);
    }
    this.fogEl = fog;
  }

  private tex(key: string): THREE.Texture | null {
    const url = this.manifest.particles?.[key];
    if (!url) return null;
    let t = this.textures.get(key);
    if (!t) {
      t = this.loader.load(url);
      t.colorSpace = THREE.SRGBColorSpace;
      this.textures.set(key, t);
    }
    return t;
  }

  /** World-space smoke spheres from the given snapshot (for visibility checks). */
  static smokeSpheres(snapshot: Snapshot | null): SmokeSphere[] {
    if (!snapshot) return [];
    return snapshot.smokes.map((s: SmokeState) => ({ pos: s.pos, radius: s.radius }));
  }

  /** True when smoke blocks the segment from local eye to an enemy chest. */
  static smokeBlocksEnemy(snapshot: Snapshot | null, eye: { x: number; y: number; z: number }, enemyPos: { x: number; y: number; z: number }): boolean {
    if (!snapshot || snapshot.smokes.length === 0) return false;
    smokeScratch.length = snapshot.smokes.length;
    for (let i = 0; i < snapshot.smokes.length; i++) {
      const s = snapshot.smokes[i]!;
      const e = smokeScratch[i];
      if (e) {
        e.pos = s.pos;
        e.radius = s.radius;
      } else {
        smokeScratch[i] = { pos: s.pos, radius: s.radius };
      }
    }
    return smokeBlocksSegment(
      smokeScratch,
      eye,
      { x: enemyPos.x, y: enemyPos.y + 48, z: enemyPos.z },
    );
  }

  onEvent(e: Event, snapshot: Snapshot, localId: number): void {
    if (this.disposed) return;
    switch (e.type) {
      case 'shot': {
        const dir = new THREE.Vector3(e.dir.x, e.dir.y, e.dir.z);
        if (dir.lengthSq() < 1e-6) dir.set(0, 0, -1);
        dir.normalize();
        const eye = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
        const b = new THREE.Vector3(e.pos2.x, e.pos2.y, e.pos2.z);
        if (b.distanceToSquared(eye) < 1) b.copy(eye).addScaledVector(dir, 600);
        // Muzzle sits at the viewmodel barrel (right/down of the eye) so the
        // tracer reads as a streak instead of a dot on the crosshair.
        const right = new THREE.Vector3().crossVectors(dir, Y_AXIS);
        if (right.lengthSq() < 1e-4) right.set(1, 0, 0);
        right.normalize();
        const up = new THREE.Vector3().crossVectors(right, dir).normalize();
        const muzzle = eye.clone().addScaledVector(dir, 18).addScaledVector(right, 10).addScaledVector(up, -7);
        this.spawnTracer(muzzle, b);
        if (e.actor === localId) {
          this.spawnSprite('muzzle', muzzle, 8, 13, 0.06, 0.95, 0, 0xfff0c0, true);
          this.muzzleLightTime = 0.055;
          this.muzzleLightPos.copy(muzzle);
        }
        break;
      }
      case 'impact': {
        const surface = e.flags & 3;
        const p = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
        const n = new THREE.Vector3(e.pos2.x, e.pos2.y, e.pos2.z);
        if (n.lengthSq() < 1e-6) n.set(0, 1, 0);
        n.normalize();
        this.spawnSprite('spark', p, 16, 40, 0.16, 1, 0, SURFACE_COLORS[surface] ?? SURFACE_COLORS[0], true);
        this.spawnDecal(p, n);
        break;
      }
      case 'hit-confirm': {
        if (e.target !== 0) {
          const p = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
          this.spawnSprite('spark', p, 20, 46, 0.22, 0.9, 0, 0xc02018, true);
        }
        break;
      }
      case 'explosion': {
        const p = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
        const r = e.radius > 0 ? e.radius : 420;
        this.spawnSprite('explosion', p, r * 0.5, r * 2.3, 0.5, 1, 0, 0xffe8c0, true);
        const local = snapshot.players.find((pl) => pl.id === localId);
        if (local) {
          const eye = tmpA.set(local.pos.x, local.pos.y + 64, local.pos.z);
          const dist = eye.distanceTo(p);
          const amp = clamp01(1 - dist / 1500);
          if (amp > 0.02) {
            this.shakeAmp = Math.max(this.shakeAmp, amp * 18);
            this.shakeLeft = SHAKE_TIME;
            this.shakeSeed = (e.pos.x * 13 + e.pos.z * 7) | 0;
          }
        }
        break;
      }
      case 'flash': {
        if (e.target === localId) {
          const p = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
          this.spawnSprite('flash', p, 140, 260, 0.3, 1, 0, 0xffffff, true);
        }
        break;
      }
      case 'smoke-bloom': {
        const p = new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z);
        const r = e.radius > 0 ? e.radius : 144;
        this.spawnSprite('smoke', p, r * 0.4, r * 1.5, 0.85, 0.55, 0.45, 0xc8c8c4, false);
        break;
      }
      default:
        break;
    }
  }

  sync(snapshot: Snapshot, localId: number, dt: number, camera: THREE.PerspectiveCamera): void {
    if (this.disposed) return;
    const step = Math.max(0, Math.min(dt, 0.25));
    this.time += step;
    const tick = snapshot.tick;

    for (const l of this.lights) {
      l.intensity = 0;
      l.visible = false;
    }
    this.syncSmokes(snapshot.smokes, tick);
    this.syncFires(snapshot.fires, tick, step);
    this.syncProjectiles(snapshot.projectiles);
    this.syncBomb(snapshot);
    this.updateTracers(step);
    this.updateSprites(step);
    this.updateDecals(step);
    this.updateShake(step);
    this.assignLights(tick);

    // Local player inside any smoke sphere -> DOM fog overlay.
    if (this.fogEl) {
      const eye = camera.position;
      let inside = false;
      for (const s of this.smokes.values()) {
        if (eye.distanceToSquared(s.pos) <= s.radius * s.radius) {
          inside = true;
          break;
        }
      }
      if (inside !== !this.fogEl.hidden) {
        this.fogEl.hidden = !inside;
        this.fogEl.classList.toggle('is-on', inside);
      }
    }
    void localId;
  }

  /** Camera shake offset for this frame, or null when not shaking. */
  shakeOffset(): { x: number; y: number; z: number } | null {
    if (this.shakeLeft <= 0 || this.shakeAmp <= 0.01) return null;
    const t = this.time * 47 + this.shakeSeed;
    const k = this.shakeLeft / SHAKE_TIME;
    return {
      x: Math.sin(t * 1.3) * this.shakeAmp * k,
      y: Math.sin(t * 1.7 + 1.1) * this.shakeAmp * k,
      z: Math.cos(t * 1.1 + 0.4) * this.shakeAmp * k,
    };
  }

  smokeCount(): number {
    return this.smokes.size;
  }

  smokePositions(): { x: number; y: number; z: number; radius: number }[] {
    return Array.from(this.smokes.values(), (s) => ({ x: s.pos.x, y: s.pos.y, z: s.pos.z, radius: s.radius }));
  }

  fireCount(): number {
    let n = 0;
    for (const f of this.fires.values()) if (!f.fading) n++;
    return n;
  }

  billboardCount(): number {
    let n = 0;
    for (const b of this.billboards) if (b.kind !== 'none') n++;
    return n;
  }

  /** Active transient sprites (sparks, blood, muzzle flash, explosion, smoke puff); cap 32. */
  transientSpriteCount(): number {
    let n = 0;
    for (const s of this.sprites) if (s.active) n++;
    return n;
  }

  private acquireBillboard(kind: 'smoke' | 'fire'): BillboardSlot | null {
    for (const b of this.billboards) {
      if (b.kind !== 'none') continue;
      b.kind = kind;
      b.sprite.material = kind === 'smoke' ? b.smokeMat : b.fireMat;
      b.sprite.visible = true;
      return b;
    }
    return null;
  }

  private releaseBillboard(b: BillboardSlot): void {
    b.kind = 'none';
    b.sprite.visible = false;
    b.smokeMat.opacity = 0;
    b.fireMat.opacity = 0;
  }

  private freeBillboards(): number {
    let n = 0;
    for (const b of this.billboards) if (b.kind === 'none') n++;
    return n;
  }

  private syncSmokes(smokes: SmokeState[], tick: number): void {
    const seen = this.seenSmokes;
    seen.clear();
    for (const sm of smokes) {
      seen.add(sm.id);
      let fx = this.smokes.get(sm.id);
      if (!fx) {
        fx = {
          id: sm.id,
          pos: new THREE.Vector3(sm.pos.x, sm.pos.y, sm.pos.z),
          radius: sm.radius || 144,
          startTick: sm.startTick,
          endTick: sm.endTick,
          slots: [],
        };
        this.smokes.set(sm.id, fx);
      } else {
        fx.pos.set(sm.pos.x, sm.pos.y, sm.pos.z);
        fx.radius = sm.radius || 144;
        fx.endTick = sm.endTick;
      }
      // Pool exhausted: keep the smoke record for fog logic and retry when slots free up.
      if (fx.slots.length === 0) this.claimSmokeSlots(sm, fx);
      if (fx.slots.length === 0) continue;
      const age = Math.max(0, (tick - fx.startTick) / TICK_RATE);
      const expand = clamp01(age / 1.0);
      const grow = 0.28 + 0.72 * expand;
      const remain = Math.max(0, (fx.endTick - tick) / TICK_RATE);
      const fade = clamp01(remain / 2);
      const baseOpacity = fade * (0.66 + 0.16 * expand);
      const baseScale = fx.radius * 1.15 * grow;
      for (let i = 0; i < fx.slots.length; i++) {
        const b = fx.slots[i];
        const drift = Math.sin(this.time * 0.5 + b.phase) * 2.5;
        b.sprite.position.set(
          fx.pos.x + b.off.x * fx.radius * (0.35 + 0.65 * expand) + drift,
          fx.pos.y + b.off.y * fx.radius * (0.35 + 0.65 * expand),
          fx.pos.z + b.off.z * fx.radius * (0.35 + 0.65 * expand) + drift * 0.5,
        );
        const sc = baseScale * b.scale;
        b.sprite.scale.set(sc, sc, 1);
        b.smokeMat.opacity = clamp01(baseOpacity * (0.88 + 0.12 * Math.sin(this.time * 0.9 + b.phase)));
        b.smokeMat.rotation = b.rot + this.time * 0.05 * (i % 2 === 0 ? 1 : -1);
      }
    }
    for (const [id, fx] of this.smokes) {
      if (seen.has(id)) continue;
      for (const b of fx.slots) this.releaseBillboard(b);
      this.smokes.delete(id);
    }
  }

  private claimSmokeSlots(sm: SmokeState, fx: SmokeFx): void {
    if (this.freeBillboards() < SMOKE_BILLBOARDS) return;
    const rng = mulberry32(sm.id * 2654435761 + 17);
    for (let i = 0; i < SMOKE_BILLBOARDS; i++) {
      const b = this.acquireBillboard('smoke');
      if (!b) break;
      // Point in a flattened sphere; deterministic from smoke ID.
      const u = rng() * 2 - 1;
      const th = rng() * Math.PI * 2;
      const rr = Math.sqrt(1 - u * u) * (0.35 + 0.35 * rng());
      b.off.set(Math.cos(th) * rr, u * 0.28, Math.sin(th) * rr);
      b.scale = 0.95 + rng() * 0.45;
      b.rot = rng() * Math.PI * 2;
      b.phase = rng() * Math.PI * 2;
      b.smokeMat.color.setHex(0xd0d0cc);
      fx.slots.push(b);
    }
  }

  private acquireFireDisc(): { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; free: boolean } | null {
    for (const d of this.fireDiscs) {
      if (!d.free) continue;
      d.free = false;
      d.mesh.visible = true;
      return d;
    }
    return null;
  }

  private syncFires(fires: FireState[], tick: number, dt: number): void {
    const seen = this.seenFires;
    seen.clear();
    for (const f of fires) {
      seen.add(f.id);
      let fx = this.fires.get(f.id);
      if (!fx) {
        const slots: BillboardSlot[] = [];
        for (let i = 0; i < FIRE_FLAMES; i++) {
          const b = this.acquireBillboard('fire');
          if (!b) break;
          const rng = mulberry32((f.id + 1) * 1103515245 + i * 97);
          const th = (i / FIRE_FLAMES) * Math.PI * 2 + rng() * 0.6;
          const rr = 0.35 + 0.4 * rng();
          b.off.set(Math.cos(th) * rr, 0, Math.sin(th) * rr);
          b.scale = 0.48 + rng() * 0.32;
          b.rot = 0;
          b.phase = rng() * Math.PI * 2;
          b.fireMat.color.setHex(0xffffff);
          slots.push(b);
        }
        const disc = this.acquireFireDisc();
        fx = {
          id: f.id,
          pos: new THREE.Vector3(f.pos.x, f.pos.y, f.pos.z),
          radius: f.radius || 150,
          startTick: f.startTick,
          endTick: f.endTick,
          slots,
          disc: disc?.mesh ?? null,
          discMat: disc?.mat ?? null,
          fading: false,
          fadeLeft: 0,
        };
        this.fires.set(f.id, fx);
      } else {
        fx.pos.set(f.pos.x, f.pos.y, f.pos.z);
        fx.radius = f.radius || 150;
        fx.endTick = f.endTick;
      }
      if (fx.fading) continue;
      const remain = Math.max(0, (fx.endTick - tick) / TICK_RATE);
      const fade = clamp01(remain / FIRE_FADE);
      this.updateFireVisual(fx, fade);
    }
    for (const fx of this.fires.values()) {
      if (seen.has(fx.id) || fx.fading) continue;
      fx.fading = true;
      fx.fadeLeft = FIRE_FADE;
    }
    for (const [id, fx] of this.fires) {
      if (!fx.fading) continue;
      fx.fadeLeft -= dt;
      if (fx.fadeLeft <= 0) {
        for (const b of fx.slots) this.releaseBillboard(b);
        if (fx.disc) fx.disc.visible = false;
        const disc = this.fireDiscs.find((d) => d.mesh === fx.disc);
        if (disc) disc.free = true;
        this.fires.delete(id);
        continue;
      }
      this.updateFireVisual(fx, clamp01(fx.fadeLeft / FIRE_FADE));
    }
  }

  private updateFireVisual(fx: FireFx, fade: number): void {
    const r = fx.radius;
    const t = this.time;
    for (let i = 0; i < fx.slots.length; i++) {
      const b = fx.slots[i];
      const flick = 0.78 + 0.22 * Math.sin(t * 11 + b.phase + (i % 3) * 1.7);
      const sway = Math.sin(t * 6 + b.phase) * 0.04;
      const sc = r * b.scale * flick * (0.85 + 0.15 * fade);
      b.sprite.position.set(
        fx.pos.x + (b.off.x + sway) * r,
        fx.pos.y + sc * 0.57,
        fx.pos.z + b.off.z * r,
      );
      b.sprite.scale.set(sc, sc * 1.3, 1);
      b.fireMat.opacity = 0.92 * fade * flick;
    }
    if (fx.disc && fx.discMat) {
      fx.disc.position.set(fx.pos.x, fx.pos.y + 1.5, fx.pos.z);
      const pulse = 1 + 0.04 * Math.sin(t * 7.5);
      fx.disc.scale.set(r * pulse, r * pulse, 1);
      fx.disc.rotation.z = t * 0.25;
      fx.discMat.opacity = 0.22 * fade * (0.85 + 0.15 * Math.sin(t * 9));
    }
  }

  private syncProjectiles(list: ProjectileState[]): void {
    const seen = this.seenProjectiles;
    seen.clear();
    for (const p of list) {
      seen.add(p.id);
      let fx = this.projectiles.get(p.id);
      const color = KIND_COLORS[p.kind] ?? 0xd0c090;
      if (!fx) {
        const mat = new THREE.MeshBasicMaterial({ color });
        const mesh = new THREE.Mesh(this.projGeo, mat);
        const r = p.radius > 0 ? p.radius : 4;
        mesh.scale.setScalar(r);
        const glowMat = new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.32,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          fog: false,
        });
        const glow = new THREE.Mesh(this.projGeo, glowMat);
        glow.scale.setScalar(1.8);
        mesh.add(glow);
        this.scene.add(mesh);
        fx = { mesh, mat, glow, glowMat };
        this.projectiles.set(p.id, fx);
      } else {
        fx.mat.color.setHex(color);
        fx.glowMat.color.setHex(color);
      }
      fx.mesh.position.set(p.pos.x, p.pos.y, p.pos.z);
      const r = p.radius > 0 ? p.radius : 4;
      const pulse = 1 + 0.1 * Math.sin(this.time * 9 + p.id);
      fx.mesh.scale.setScalar(r * pulse);
      const glowScale = 1.7 + 0.35 * Math.sin(this.time * 9 + p.id);
      fx.glow.scale.setScalar(glowScale);
      fx.glowMat.opacity = 0.26 + 0.14 * Math.sin(this.time * 9 + p.id);
    }
    for (const [id, fx] of this.projectiles) {
      if (seen.has(id)) continue;
      this.scene.remove(fx.mesh);
      fx.mat.dispose();
      fx.glowMat.dispose();
      this.projectiles.delete(id);
    }
  }

  private syncBomb(snapshot: Snapshot): void {
    const bomb = snapshot.bomb;
    const planted = bomb.planted;
    this.bombGroup.visible = planted;
    if (!planted) return;
    this.bombGroup.position.set(bomb.pos.x, bomb.pos.y, bomb.pos.z);
    const blink = Math.sin(this.time * Math.PI * 2 * 1.6) > 0.2 ? 1 : 0.12;
    this.bombGlowMat.opacity = 0.25 + 0.75 * blink;
    const sc = 22 + 8 * blink;
    this.bombGlow.scale.set(sc, sc, 1);
  }

  private assignLights(tick: number): void {
    let slot = 0;
    for (const fx of this.fires.values()) {
      if (slot >= MAX_LIGHTS) break;
      if (fx.fading && fx.fadeLeft <= 0) continue;
      const light = this.lights[slot++];
      const flick = 0.8 + 0.2 * Math.sin(this.time * 11 + fx.id);
      const fade = fx.fading ? clamp01(fx.fadeLeft / FIRE_FADE) : 1;
      light.position.set(fx.pos.x, fx.pos.y + 42, fx.pos.z);
      light.color.setHex(0xff7a2a);
      light.intensity = 1.8 * flick * fade;
      light.distance = fx.radius * 4;
      light.visible = true;
    }
    if (slot < MAX_LIGHTS && this.muzzleLightTime > 0) {
      const light = this.lights[slot++];
      light.position.copy(this.muzzleLightPos);
      light.color.setHex(0xffc878);
      light.intensity = 2.2;
      light.distance = 420;
      light.visible = true;
    }
    if (slot < MAX_LIGHTS && this.bombGroup.visible) {
      const light = this.lights[slot++];
      const blink = Math.sin(this.time * Math.PI * 2 * 1.6) > 0.2 ? 1 : 0.15;
      light.position.set(this.bombGroup.position.x, this.bombGroup.position.y + 18, this.bombGroup.position.z);
      light.color.setHex(0xff2a20);
      light.intensity = 1.8 * blink;
      light.distance = 260;
      light.visible = true;
    }
    void tick;
  }

  private spawnTracer(from: THREE.Vector3, to: THREE.Vector3): void {
    let slot: TracerSlot | null = null;
    for (const t of this.tracers) {
      if (!t.active) {
        slot = t;
        break;
      }
    }
    if (!slot) return; // drop extras
    const dir = tmpA.copy(to).sub(from);
    if (dir.lengthSq() < 1) return;
    const mid = tmpB.copy(from).addScaledVector(dir, 0.62);
    slot.mat.opacity = 0.95;
    this.orientQuad(slot.meshes[0], from, mid, 2.2, 0);
    this.orientQuad(slot.meshes[1], from, mid, 2.2, Math.PI / 2);
    this.orientQuad(slot.meshes[2], mid, to, 1.6, 0);
    this.orientQuad(slot.meshes[3], mid, to, 1.6, Math.PI / 2);
    for (const m of slot.meshes) m.visible = true;
    slot.group.visible = true;
    slot.active = true;
    slot.age = 0;
  }

  private orientQuad(mesh: THREE.Mesh, a: THREE.Vector3, b: THREE.Vector3, width: number, roll: number): void {
    tmpC.copy(b).sub(a);
    const len = tmpC.length();
    if (len < 1e-4) return;
    tmpC.multiplyScalar(1 / len);
    mesh.position.copy(a).add(b).multiplyScalar(0.5);
    mesh.scale.set(width, len, 1);
    mesh.quaternion.setFromUnitVectors(Y_AXIS, tmpC);
    mesh.rotateY(roll);
  }

  private updateTracers(dt: number): void {
    for (const t of this.tracers) {
      if (!t.active) continue;
      t.age += dt;
      const k = 1 - t.age / TRACER_LIFE;
      if (k <= 0) {
        t.active = false;
        t.group.visible = false;
        for (const m of t.meshes) m.visible = false;
        continue;
      }
      t.mat.opacity = 0.95 * k;
    }
  }

  private spawnSprite(
    key: string,
    pos: THREE.Vector3,
    s0: number,
    s1: number,
    life: number,
    o0: number,
    o1: number,
    color: number,
    additive: boolean,
  ): void {
    let slot: SpriteSlot | null = null;
    for (const s of this.sprites) {
      if (!s.active) {
        slot = s;
        break;
      }
    }
    if (!slot) return; // drop extras
    const map = this.tex(key);
    const changed = slot.map !== map || slot.additive !== additive;
    slot.map = map;
    slot.mat.map = map;
    if (changed) {
      slot.mat.blending = additive ? THREE.AdditiveBlending : THREE.NormalBlending;
      slot.mat.needsUpdate = true;
    }
    slot.mat.color.setHex(color);
    slot.mat.opacity = o0;
    slot.mat.rotation = 0;
    slot.additive = additive;
    slot.sprite.position.copy(pos);
    slot.sprite.scale.set(s0, s0, 1);
    slot.sprite.visible = true;
    slot.active = true;
    slot.age = 0;
    slot.life = life;
    slot.s0 = s0;
    slot.s1 = s1;
    slot.o0 = o0;
    slot.o1 = o1;
    slot.sprite.renderOrder = additive ? 16 : 9;
  }

  private updateSprites(dt: number): void {
    for (const s of this.sprites) {
      if (!s.active) continue;
      s.age += dt;
      const k = s.age / s.life;
      if (k >= 1) {
        s.active = false;
        s.sprite.visible = false;
        continue;
      }
      const sc = s.s0 + (s.s1 - s.s0) * k;
      s.sprite.scale.set(sc, sc, 1);
      s.mat.opacity = s.o0 + (s.o1 - s.o0) * k;
    }
    if (this.muzzleLightTime > 0) this.muzzleLightTime = Math.max(0, this.muzzleLightTime - dt);
  }

  private spawnDecal(pos: THREE.Vector3, normal: THREE.Vector3): void {
    let slot: DecalSlot | null = null;
    for (const d of this.decals) {
      if (!d.active) {
        slot = d;
        break;
      }
    }
    if (!slot) return;
    slot.mesh.position.copy(pos).addScaledVector(normal, 0.6);
    // Circle lies in XY facing +Z; align +Z to surface normal.
    slot.mesh.quaternion.setFromUnitVectors(Z_AXIS, normal);
    slot.mesh.scale.setScalar(4.5);
    slot.mesh.visible = true;
    slot.mat.opacity = 0.7;
    slot.active = true;
    slot.age = 0;
    slot.life = 5;
  }

  private updateDecals(dt: number): void {
    for (const d of this.decals) {
      if (!d.active) continue;
      d.age += dt;
      const k = d.age / d.life;
      if (k >= 1) {
        d.active = false;
        d.mesh.visible = false;
        continue;
      }
      d.mat.opacity = 0.7 * (1 - k);
    }
  }

  private updateShake(dt: number): void {
    if (this.shakeLeft > 0) {
      this.shakeLeft = Math.max(0, this.shakeLeft - dt);
      if (this.shakeLeft === 0) this.shakeAmp = 0;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.tracers) {
      this.scene.remove(t.group);
      t.mat.dispose();
    }
    this.tracerGeo.dispose();
    for (const s of this.sprites) {
      this.scene.remove(s.sprite);
      s.mat.dispose();
    }
    for (const d of this.decals) {
      this.scene.remove(d.mesh);
      d.mat.dispose();
    }
    this.decalGeo.dispose();
    for (const b of this.billboards) {
      this.scene.remove(b.sprite);
      b.smokeMat.dispose();
      b.fireMat.dispose();
    }
    for (const d of this.fireDiscs) {
      this.scene.remove(d.mesh);
      d.mat.dispose();
    }
    this.discGeo.dispose();
    for (const fx of this.projectiles.values()) {
      this.scene.remove(fx.mesh);
      fx.mat.dispose();
      fx.glowMat.dispose();
    }
    this.projectiles.clear();
    this.projGeo.dispose();
    for (const l of this.lights) this.scene.remove(l);
    this.scene.remove(this.bombGroup);
    this.bombBox.geometry.dispose();
    (this.bombBox.material as THREE.Material).dispose();
    this.bombGlowMat.dispose();
    for (const t of this.textures.values()) t.dispose();
    this.textures.clear();
    this.fogEl?.remove();
    this.smokes.clear();
    this.fires.clear();
  }
}
