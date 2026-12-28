// Immutable collision view of a validated siesta MapData. Mirrors
// internal/game/world.go, collision.go and Math.go's Rect.
import { BrushWorld } from './brushWorld';
import { STEP_HEIGHT } from './constants';
import { add, dot, len, mul, normalize, type Vec3 } from './vec3';

export interface Solid {
  id: string;
  kind: string;
  min: Vec3;
  max: Vec3;
  axis: string;
  ymin: number;
  ymax: number;
  material: string;
  penetrable: boolean;
  thickness: number;
  name: string;
}

export interface Spawn {
  pos: Vec3;
  yaw: number;
}

export interface MapRect {
  minx: number;
  maxx: number;
  minz: number;
  maxz: number;
}

export interface MapCallout {
  name: string;
  rect: MapRect;
}

export interface BrushRenderGroup {
  tex: string;
  tex2?: string;
  blend?: string;
  pos: number[];
  nor: number[];
  uv: number[];
  alpha?: number[];
  cutout?: boolean;
}

export interface BrushData {
  tris: number[];
  mats: string[];
  render?: BrushRenderGroup[];
}

export interface MapData {
  name?: string;
  solids: Solid[];
  spawns?: Record<string, Spawn[]>;
  buyzones?: Record<string, MapRect>;
  bombsites?: Record<string, MapRect>;
  callouts?: MapCallout[];
  brush?: BrushData;
}

export interface RayHit {
  t: number;
  point: Vec3;
  normal: Vec3;
  solidId: string;
  penetrable: boolean;
  thickness: number;
  material: string;
}

const RAMP_BASE = -128;
const RAY_EPS = 1e-9;
const INSIDE_EP = 1e-6;

function rampHeight(s: Solid, x: number, z: number): number {
  let c: number, lo: number, hi: number;
  if (s.axis === 'x') {
    c = x;
    lo = s.min.x;
    hi = s.max.x;
  } else {
    c = z;
    lo = s.min.z;
    hi = s.max.z;
  }
  return s.ymin + ((c - lo) / (hi - lo)) * (s.ymax - s.ymin);
}

// Highest ramp surface height inside the footprint sub-rectangle (ramps are
// monotonic along their axis).
function rampTopInRect(s: Solid, x0: number, x1: number, z0: number, z1: number): number {
  if (s.axis === 'x') return Math.max(rampHeight(s, x0, z0), rampHeight(s, x1, z0));
  return Math.max(rampHeight(s, x0, z0), rampHeight(s, x0, z1));
}

function axisVal(v: Vec3, axis: number): number {
  return axis === 0 ? v.x : axis === 1 ? v.y : v.z;
}

function setAxis(v: Vec3, axis: number, val: number): void {
  if (axis === 0) v.x = val;
  else if (axis === 1) v.y = val;
  else v.z = val;
}

function rayBox(o: Vec3, d: Vec3, s: Solid, maxT: number): { t: number; n: Vec3; ok: boolean } {
  let tNear = -Infinity;
  let tFar = Infinity;
  let nearAxis = -1;
  let nearSign = 0;
  for (let axis = 0; axis < 3; axis++) {
    const oo = axisVal(o, axis);
    const dd = axisVal(d, axis);
    const lo = axisVal(s.min, axis);
    const hi = axisVal(s.max, axis);
    if (Math.abs(dd) < 1e-12) {
      if (oo < lo || oo > hi) return { t: 0, n: { x: 0, y: 0, z: 0 }, ok: false };
      continue;
    }
    let t1 = (lo - oo) / dd;
    let t2 = (hi - oo) / dd;
    let sign = -1;
    if (t1 > t2) {
      const tmp = t1;
      t1 = t2;
      t2 = tmp;
      sign = 1;
    }
    if (t1 > tNear) {
      tNear = t1;
      nearAxis = axis;
      nearSign = sign;
    }
    if (t2 < tFar) tFar = t2;
    if (tNear > tFar) return { t: 0, n: { x: 0, y: 0, z: 0 }, ok: false };
  }
  if (tFar < 0) return { t: 0, n: { x: 0, y: 0, z: 0 }, ok: false };
  if (tNear < 0) {
    // Origin is inside the box: report T = 0.
    return { t: 0, n: { x: 0, y: 0, z: 0 }, ok: true };
  }
  if (tNear > maxT) return { t: 0, n: { x: 0, y: 0, z: 0 }, ok: false };
  const n = { x: 0, y: 0, z: 0 };
  if (nearAxis >= 0) setAxis(n, nearAxis, nearSign);
  return { t: tNear, n, ok: true };
}

function rayRamp(o: Vec3, d: Vec3, s: Solid, maxT: number): { t: number; n: Vec3; ok: boolean } {
  const miss = { t: 0, n: { x: 0, y: 0, z: 0 }, ok: false };
  // Origin inside the ramp volume returns T = 0.
  if (
    o.x >= s.min.x && o.x <= s.max.x && o.z >= s.min.z && o.z <= s.max.z &&
    o.y <= rampHeight(s, o.x, o.z) && o.y >= RAMP_BASE
  ) {
    return { t: 0, n: { x: 0, y: 0, z: 0 }, ok: true };
  }
  let k: number;
  let baseB: number;
  let a: number;
  let n: Vec3;
  if (s.axis === 'z') {
    k = (s.ymax - s.ymin) / (s.max.z - s.min.z);
    baseB = o.y - s.ymin - k * (o.z - s.min.z);
    a = d.y - k * d.z;
    n = normalize({ x: 0, y: 1, z: -k });
  } else {
    k = (s.ymax - s.ymin) / (s.max.x - s.min.x);
    baseB = o.y - s.ymin - k * (o.x - s.min.x);
    a = d.y - k * d.x;
    n = normalize({ x: -k, y: 1, z: 0 });
  }
  if (Math.abs(a) < 1e-12) return miss;
  const t = -baseB / a;
  if (t <= 0 || t > maxT) return miss;
  const p = add(o, mul(d, t));
  if (p.x < s.min.x - RAY_EPS || p.x > s.max.x + RAY_EPS || p.z < s.min.z - RAY_EPS || p.z > s.max.z + RAY_EPS) {
    return miss;
  }
  if (p.y < Math.min(s.ymin, s.ymax) - RAY_EPS || p.y > Math.max(s.ymin, s.ymax) + RAY_EPS) return miss;
  if (dot(n, d) > 0) n = mul(n, -1);
  return { t, n, ok: true };
}

export class ClientWorld {
  private readonly solids: Solid[];
  private readonly brush: BrushWorld | null;

  constructor(map: MapData) {
    this.solids = map.solids ?? [];
    this.brush = map.brush && (map.brush.tris?.length ?? 0) >= 27 ? new BrushWorld(map.brush) : null;
  }

  // Nearest positive hit along a normalized ray, or null. Brute force over the
  // map's solids mirrors Go's broadphase traversal result (the broadphase is
  // only an acceleration structure).
  raycast(origin: Vec3, dir: Vec3, maxDist: number): RayHit | null {
    if (maxDist <= 0 || len(dir) === 0) return null;
    if (this.brush) return this.brush.raycast(origin, dir, maxDist);
    const d = normalize(dir);
    let bestT = Infinity;
    let best: RayHit | null = null;
    for (const s of this.solids) {
      const r = s.kind === 'ramp' ? rayRamp(origin, d, s, maxDist) : rayBox(origin, d, s, maxDist);
      if (!r.ok || r.t >= bestT) continue;
      bestT = r.t;
      best = {
        t: r.t,
        point: add(origin, mul(d, r.t)),
        normal: r.n,
        solidId: s.id,
        penetrable: s.penetrable,
        thickness: s.thickness,
        material: s.material,
      };
    }
    return best;
  }

  // Reports whether a hull (feet center, square half width, height) intersects
  // any solid. Obstacles rising <= 18 u above the feet are climbable and do
  // not count; ramps are terrain, not walls.
  overlapHull(pos: Vec3, halfWidth: number, height: number): boolean {
    if (halfWidth <= 0 || height <= 0) return false;
    if (this.brush) return this.brush.hullBlocked(pos, halfWidth, height, STEP_HEIGHT);
    const minX = pos.x - halfWidth;
    const maxX = pos.x + halfWidth;
    const minZ = pos.z - halfWidth;
    const maxZ = pos.z + halfWidth;
    for (const s of this.solids) {
      if (
        maxX <= s.min.x + INSIDE_EP || minX >= s.max.x - INSIDE_EP ||
        maxZ <= s.min.z + INSIDE_EP || minZ >= s.max.z - INSIDE_EP
      ) {
        continue;
      }
      if (s.kind === 'ramp') {
        if (pos.y + height <= RAMP_BASE) continue;
        const top = rampTopInRect(s, Math.max(minX, s.min.x), Math.min(maxX, s.max.x), Math.max(minZ, s.min.z), Math.min(maxZ, s.max.z));
        if (top > pos.y + STEP_HEIGHT + INSIDE_EP) return true;
        continue;
      }
      if (s.max.y > pos.y + STEP_HEIGHT + INSIDE_EP && s.min.y < pos.y + height - INSIDE_EP) return true;
    }
    return false;
  }

  // Moves a hull that overlaps geometry (e.g. after landing from a jump into a
  // low wall) out to the nearest unblocked spot at the same feet height.
  depenetrate(pos: Vec3, hw: number, h: number, step: number): Vec3 {
    if (!this.hullBlockedAt(pos, hw, h, step)) return pos;
    for (const r of [1, 2, 3, 4, 6, 8, 12, 16, 24, 32]) {
      for (let k = 0; k < 16; k++) {
        const a = (k * Math.PI) / 8;
        const cand = { x: pos.x + Math.cos(a) * r, y: pos.y, z: pos.z + Math.sin(a) * r };
        if (!this.hullBlockedAt(cand, hw, h, step)) return cand;
      }
    }
    return pos;
  }

  // Whether the hull collides with a solid that is not climbable. Boxes whose
  // top is at most pos.y + step do not block; ramps always use STEP_HEIGHT.
  hullBlockedAt(pos: Vec3, hw: number, h: number, step: number): boolean {
    if (this.brush) return this.brush.hullBlocked(pos, hw, h, step);
    const minX = pos.x - hw;
    const maxX = pos.x + hw;
    const minZ = pos.z - hw;
    const maxZ = pos.z + hw;
    for (const s of this.solids) {
      if (
        maxX <= s.min.x + INSIDE_EP || minX >= s.max.x - INSIDE_EP ||
        maxZ <= s.min.z + INSIDE_EP || minZ >= s.max.z - INSIDE_EP
      ) {
        continue;
      }
      if (s.kind === 'ramp') {
        if (pos.y + h <= RAMP_BASE) continue;
        const top = rampTopInRect(s, Math.max(minX, s.min.x), Math.min(maxX, s.max.x), Math.max(minZ, s.min.z), Math.min(maxZ, s.max.z));
        if (top > pos.y + STEP_HEIGHT + INSIDE_EP) return true;
        continue;
      }
      if (s.max.y > pos.y + step + INSIDE_EP && s.min.y < pos.y + h - INSIDE_EP) return true;
    }
    return false;
  }

  // Highest support surface at or below maxY under the hull footprint, or null.
  groundHeight(pos: Vec3, maxY: number, hw: number): number | null {
    if (this.brush) return this.brush.groundHeight(pos, maxY, hw);
    const minX = pos.x - hw;
    const maxX = pos.x + hw;
    const minZ = pos.z - hw;
    const maxZ = pos.z + hw;
    let best = -Infinity;
    let found = false;
    for (const s of this.solids) {
      const x0 = Math.max(minX, s.min.x);
      const x1 = Math.min(maxX, s.max.x);
      const z0 = Math.max(minZ, s.min.z);
      const z1 = Math.min(maxZ, s.max.z);
      if (x1 <= x0 + INSIDE_EP || z1 <= z0 + INSIDE_EP) continue;
      const top = s.kind === 'ramp' ? rampTopInRect(s, x0, x1, z0, z1) : s.max.y;
      if (top <= maxY + INSIDE_EP && (!found || top > best)) {
        best = top;
        found = true;
      }
    }
    return found ? best : null;
  }

  // Lowest box underside strictly above minY over the hull footprint, or null.
  // Ramps are terrain, never ceilings.
  ceilingHeight(pos: Vec3, hw: number, minY: number): number | null {
    if (this.brush) return this.brush.ceilingHeight(pos, hw, minY);
    const minX = pos.x - hw;
    const maxX = pos.x + hw;
    const minZ = pos.z - hw;
    const maxZ = pos.z + hw;
    let best = Infinity;
    let found = false;
    for (const s of this.solids) {
      if (s.kind !== 'box') continue;
      if (
        maxX <= s.min.x + INSIDE_EP || minX >= s.max.x - INSIDE_EP ||
        maxZ <= s.min.z + INSIDE_EP || minZ >= s.max.z - INSIDE_EP
      ) {
        continue;
      }
      if (s.min.y > minY + INSIDE_EP && (!found || s.min.y < best)) {
        best = s.min.y;
        found = true;
      }
    }
    return found ? best : null;
  }

  // Sweeps the hull along one axis in substeps no larger than 8 u; when blocked
  // binary-searches the last free position.
  moveAxis(pos: Vec3, axis: number, delta: number, hw: number, h: number, step: number): { pos: Vec3; blocked: boolean } {
    if (delta === 0) return { pos, blocked: false };
    const MAX_SUB = 8;
    let n = Math.ceil(Math.abs(delta) / MAX_SUB);
    if (n < 1) n = 1;
    const sub = delta / n;
    const out = { ...pos };
    for (let i = 0; i < n; i++) {
      const cur = axisVal(out, axis);
      const cand = { ...out };
      setAxis(cand, axis, cur + sub);
      if (!this.hullBlockedAt(cand, hw, h, step)) {
        setAxis(out, axis, cur + sub);
        continue;
      }
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 12; k++) {
        const mid = (lo + hi) / 2;
        const c = { ...out };
        setAxis(c, axis, cur + sub * mid);
        if (this.hullBlockedAt(c, hw, h, step)) hi = mid;
        else lo = mid;
      }
      setAxis(out, axis, cur + sub * lo);
      return { pos: out, blocked: true };
    }
    return { pos: out, blocked: false };
  }

  // Slides the hull by (dx, dz), resolving X then Z independently (wall sliding).
  moveHorizontal(
    pos: Vec3,
    dx: number,
    dz: number,
    hw: number,
    h: number,
    step: number,
  ): { pos: Vec3; blockedX: boolean; blockedZ: boolean } {
    const rx = this.moveAxis(pos, 0, dx, hw, h, step);
    const rz = this.moveAxis(rx.pos, 2, dz, hw, h, step);
    return { pos: rz.pos, blockedX: rx.blocked, blockedZ: rz.blocked };
  }
}
