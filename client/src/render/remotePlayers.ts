// Remote player rendering: interpolated operator models (100 ms delay), team
// fallback markers while models stream, teammate name tags via DOM overlay.
import * as THREE from 'three';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadSourceModel } from '../modelLoader';
import { PLAYER_FLAG_ALIVE, type PlayerState, type Snapshot, type Team } from '../net/protocol';
import type { Manifest } from './mapMesh';

const MAX_SAMPLES = 12;
const INTERP_DELAY_MS = 100;
const MAX_EXTRAPOLATION_MS = 100;
const LABEL_HEIGHT = 78;

const TEAM_COLORS: Record<Team, number> = { raiders: 0xf0a83c, wardens: 0x5fb0f0 };

interface Sample {
  t: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

interface TeamModel {
  model: THREE.Group | null;
}

interface Tracked {
  id: number;
  team: Team;
  root: THREE.Group;
  marker: THREE.Mesh;
  model: THREE.Group | null;
  label: HTMLDivElement | null;
  nameEl: HTMLSpanElement | null;
  labelName: string;
  samples: Sample[];
  head: number;
  count: number;
  curYaw: number;
  curPitch: number;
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

/** Task 6 relaxed standing pose: lowers the Source T-pose arms (same as modelViewer). */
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

function shortestDelta(a: number, b: number): number {
  return ((b - a + 540) % 360) - 180;
}

function sampleAt(tr: Tracked, k: number): Sample {
  return tr.samples[(tr.head - tr.count + k + MAX_SAMPLES * 4) % MAX_SAMPLES];
}

export class RemotePlayers {
  private readonly tracked = new Map<number, Tracked>();
  private readonly models = new Map<Team, TeamModel>();
  private readonly names = new Map<number, string>();
  private readonly markerGeo: THREE.BufferGeometry;
  private readonly markerMats: Record<Team, THREE.MeshLambertMaterial>;
  private readonly templates: THREE.Group[] = [];
  private readonly tmp = new THREE.Vector3();
  private localTeam: Team | null = null;
  private disposed = false;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly manifest: Manifest,
    private readonly labelsRoot: HTMLElement,
  ) {
    this.markerGeo = new THREE.CapsuleGeometry(12, 48, 4, 8);
    this.markerGeo.translate(0, 36, 0);
    this.markerMats = {
      raiders: new THREE.MeshLambertMaterial({ color: TEAM_COLORS.raiders }),
      wardens: new THREE.MeshLambertMaterial({ color: TEAM_COLORS.wardens }),
    };
  }

  setNames(names: Map<number, string>): void {
    this.names.clear();
    for (const [id, name] of names) this.names.set(id, name);
    for (const tr of this.tracked.values()) this.applyLabelName(tr);
  }

  count(): number {
    return this.tracked.size;
  }

  /** Interpolated view of a tracked player for the spectator camera. */
  viewOf(id: number): { x: number; y: number; z: number; yawDeg: number; pitchDeg: number } | null {
    const tr = this.tracked.get(id);
    if (!tr || tr.count === 0) return null;
    return {
      x: tr.root.position.x,
      y: tr.root.position.y,
      z: tr.root.position.z,
      yawDeg: tr.curYaw,
      pitchDeg: tr.curPitch,
    };
  }

  sync(snapshot: Snapshot, localId: number, nowMs: number, hidden?: (p: PlayerState) => boolean, spectatedId?: number | null): void {
    const local = snapshot.players.find((p) => p.id === localId);
    if (local) this.localTeam = local.team;
    const localTeam = local?.team ?? this.localTeam;
    const seen = new Set<number>();
    for (const p of snapshot.players) {
      if (p.id === localId) continue;
      seen.add(p.id);
      let tr = this.tracked.get(p.id);
      if (!tr) tr = this.createTracked(p.id, p.team);
      if (tr.team !== p.team) this.changeTeam(tr, p.team);
      this.ensureLabel(tr);
      this.pushSample(tr, nowMs, p.pos.x, p.pos.y, p.pos.z, p.yaw, p.pitch);
      const alive = (p.flags & PLAYER_FLAG_ALIVE) !== 0;
      // Enemies hidden when the local eye -> enemy chest segment is blocked by smoke.
      const smokeHidden = hidden !== undefined && p.team !== localTeam && hidden(p);
      // The spectated teammate's body would sit inside the first-person camera.
      tr.root.visible = alive && !smokeHidden && p.id !== spectatedId;
    }
    for (const [id, tr] of this.tracked) {
      if (seen.has(id)) continue;
      this.destroyTracked(tr);
      this.tracked.delete(id);
    }
    for (const tr of this.tracked.values()) this.interpolate(tr, nowMs);
  }

  /** Updates teammate name-tag positions and visibility; call after camera update. */
  update(camera: THREE.Camera, width: number, height: number): void {
    for (const tr of this.tracked.values()) {
      const label = tr.label;
      if (!label) continue;
      if (!tr.root.visible) {
        if (label.style.display !== 'none') label.style.display = 'none';
        continue;
      }
      this.tmp.set(tr.root.position.x, tr.root.position.y + LABEL_HEIGHT, tr.root.position.z).project(camera);
      if (this.tmp.z < -1 || this.tmp.z > 1 || Math.abs(this.tmp.x) > 1.05 || Math.abs(this.tmp.y) > 1.05) {
        if (label.style.display !== 'none') label.style.display = 'none';
        continue;
      }
      const x = (this.tmp.x * 0.5 + 0.5) * width;
      const y = (-this.tmp.y * 0.5 + 0.5) * height;
      label.style.display = 'block';
      label.style.transform = `translate(-50%, -100%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)`;
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const tr of this.tracked.values()) this.destroyTracked(tr);
    this.tracked.clear();
    this.markerGeo.dispose();
    this.markerMats.raiders.dispose();
    this.markerMats.wardens.dispose();
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    for (const template of this.templates) {
      template.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        if (mesh.geometry) geometries.add(mesh.geometry);
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          materials.add(mat);
          const map = (mat as THREE.MeshBasicMaterial).map;
          if (map) map.dispose();
        }
      });
    }
    for (const g of geometries) g.dispose();
    for (const m of materials) m.dispose();
    this.templates.length = 0;
    this.models.clear();
  }

  private createTracked(id: number, team: Team): Tracked {
    const root = new THREE.Group();
    root.name = `remote-${id}`;
    const marker = new THREE.Mesh(this.markerGeo, this.markerMats[team]);
    root.add(marker);
    this.scene.add(root);
    const samples: Sample[] = [];
    for (let i = 0; i < MAX_SAMPLES; i++) samples.push({ t: -Infinity, x: 0, y: 0, z: 0, yaw: 0, pitch: 0 });
    const tr: Tracked = {
      id,
      team,
      root,
      marker,
      model: null,
      label: null,
      nameEl: null,
      labelName: '',
      samples,
      head: 0,
      count: 0,
      curYaw: 0,
      curPitch: 0,
    };
    this.tracked.set(id, tr);
    this.ensureModel(team);
    return tr;
  }

  private changeTeam(tr: Tracked, team: Team): void {
    tr.team = team;
    tr.marker.material = this.markerMats[team];
    if (tr.model) {
      tr.root.remove(tr.model);
      tr.model = null;
      tr.marker.visible = true;
    }
    if (tr.label) {
      tr.label.className = `teammate-label team-${team}`;
    }
    if (team === this.localTeam) {
      this.ensureLabel(tr);
      this.applyLabelName(tr);
    } else if (tr.label) {
      tr.label.remove();
      tr.label = null;
      tr.nameEl = null;
    }
    this.ensureModel(team);
    this.attachModel(tr);
  }

  private ensureLabel(tr: Tracked): void {
    if (this.localTeam === null || tr.team !== this.localTeam) {
      if (tr.label) {
        tr.label.remove();
        tr.label = null;
        tr.nameEl = null;
      }
      return;
    }
    if (tr.label) return;
    const el = document.createElement('div');
    el.className = `teammate-label team-${tr.team}`;
    el.style.display = 'none';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const name = document.createElement('span');
    name.className = 'teammate-name';
    el.append(dot, name);
    this.labelsRoot.appendChild(el);
    tr.label = el;
    tr.nameEl = name;
    this.applyLabelName(tr);
  }

  private applyLabelName(tr: Tracked): void {
    if (!tr.nameEl) return;
    const text = this.names.get(tr.id) ?? `Player ${tr.id}`;
    if (tr.labelName === text) return;
    tr.labelName = text;
    tr.nameEl.textContent = text; // wire data only ever written as text
  }

  private ensureModel(team: Team): void {
    if (this.models.has(team)) return;
    const state: TeamModel = { model: null };
    this.models.set(team, state);
    const url = this.manifest.operators?.[team];
    if (!url) {
      console.warn(`remotePlayers: manifest has no operator model for team "${team}"`);
      return;
    }
    loadSourceModel(url)
      .then((loaded) => {
        if (this.disposed) return;
        poseOperator(loaded.bones);
        loaded.group.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (mesh.isMesh) mesh.frustumCulled = false;
        });
        state.model = loaded.group;
        this.templates.push(loaded.group);
        for (const tr of this.tracked.values()) {
          if (tr.team === team) this.attachModel(tr);
        }
      })
      .catch((err: unknown) => {
        console.error(`remotePlayers: failed to load ${team} operator model`, err);
      });
  }

  private attachModel(tr: Tracked): void {
    if (tr.model) return;
    const state = this.models.get(tr.team);
    if (!state?.model) return;
    const wrapper = new THREE.Group();
    wrapper.rotation.x = -Math.PI / 2; // Source Z-up -> Three.js Y-up
    wrapper.add(cloneSkeleton(state.model));
    tr.root.add(wrapper);
    tr.model = wrapper;
    tr.marker.visible = false;
  }

  private pushSample(tr: Tracked, t: number, x: number, y: number, z: number, yaw: number, pitch: number): void {
    const slot = tr.samples[tr.head];
    slot.t = t;
    slot.x = x;
    slot.y = y;
    slot.z = z;
    slot.yaw = yaw;
    slot.pitch = pitch;
    tr.head = (tr.head + 1) % MAX_SAMPLES;
    if (tr.count < MAX_SAMPLES) tr.count++;
  }

  private interpolate(tr: Tracked, nowMs: number): void {
    if (tr.count === 0) return;
    const renderT = nowMs - INTERP_DELAY_MS;
    const newest = sampleAt(tr, tr.count - 1);
    const oldest = sampleAt(tr, 0);
    let x = newest.x;
    let y = newest.y;
    let z = newest.z;
    let yaw = newest.yaw;
    let pitch = newest.pitch;
    if (tr.count > 1 && renderT <= oldest.t) {
      x = oldest.x;
      y = oldest.y;
      z = oldest.z;
      yaw = oldest.yaw;
      pitch = oldest.pitch;
    } else if (tr.count > 1 && renderT >= newest.t) {
      // Extrapolate from the last two samples, clamped to 100 ms past the newest.
      const prev = sampleAt(tr, tr.count - 2);
      const span = newest.t - prev.t;
      if (span > 0) {
        const dt = Math.min(renderT - newest.t, MAX_EXTRAPOLATION_MS);
        const f = dt / span;
        x = newest.x + (newest.x - prev.x) * f;
        y = newest.y + (newest.y - prev.y) * f;
        z = newest.z + (newest.z - prev.z) * f;
        yaw = newest.yaw + shortestDelta(prev.yaw, newest.yaw) * f;
        pitch = newest.pitch + (newest.pitch - prev.pitch) * f;
      }
    } else if (tr.count > 1) {
      let a = oldest;
      let b = newest;
      for (let k = 0; k < tr.count - 1; k++) {
        const s0 = sampleAt(tr, k);
        const s1 = sampleAt(tr, k + 1);
        if (renderT >= s0.t && renderT <= s1.t) {
          a = s0;
          b = s1;
          break;
        }
      }
      const span = b.t - a.t;
      const alpha = span > 0 ? THREE.MathUtils.clamp((renderT - a.t) / span, 0, 1) : 1;
      x = a.x + (b.x - a.x) * alpha;
      y = a.y + (b.y - a.y) * alpha;
      z = a.z + (b.z - a.z) * alpha;
      yaw = a.yaw + shortestDelta(a.yaw, b.yaw) * alpha;
      pitch = a.pitch + (b.pitch - a.pitch) * alpha;
    }
    tr.root.position.set(x, y, z);
    tr.curYaw = yaw;
    tr.curPitch = pitch;
    // Models face Three.js +Z after the Z-up rotation; +PI makes yaw 0 face -Z.
    tr.root.rotation.y = THREE.MathUtils.degToRad(yaw) + Math.PI;
  }

  private destroyTracked(tr: Tracked): void {
    if (tr.label) tr.label.remove();
    tr.label = null;
    tr.nameEl = null;
    this.scene.remove(tr.root);
  }
}
