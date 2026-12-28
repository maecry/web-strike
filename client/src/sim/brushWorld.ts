// Triangle-mesh collision view for BSP-derived maps; mirrors internal/game/brush.go
// (Möller–Trumbore raycasts, 13-axis AABB/triangle SAT, footprint floor/ceiling probes).
import { add, len, mul, normalize, type Vec3 } from './vec3';
import type { BrushData, RayHit } from './world';

const CELL = 256;
const INSIDE_EP = 1e-6;

interface TriData {
  tri: Float32Array; // 9 coords per triangle
  min: Float32Array;
  max: Float32Array;
  mats: string[];
  originX: number;
  originZ: number;
  cols: number;
  rows: number;
  cells: number[][];
}

function triBoxOverlap(d: TriData, idx: number, minX: number, maxX: number, minY: number, maxY: number, minZ: number, maxZ: number): boolean {
  const t = d.tri;
  const o = idx * 9;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;
  const hx = (maxX - minX) / 2;
  const hy = (maxY - minY) / 2;
  const hz = (maxZ - minZ) / 2;
  const v0x = t[o]! - cx, v0y = t[o + 1]! - cy, v0z = t[o + 2]! - cz;
  const v1x = t[o + 3]! - cx, v1y = t[o + 4]! - cy, v1z = t[o + 5]! - cz;
  const v2x = t[o + 6]! - cx, v2y = t[o + 7]! - cy, v2z = t[o + 8]! - cz;
  const e0x = v1x - v0x, e0y = v1y - v0y, e0z = v1z - v0z;
  const e1x = v2x - v1x, e1y = v2y - v1y, e1z = v2z - v1z;
  const e2x = v0x - v2x, e2y = v0y - v2y, e2z = v0z - v2z;
  const axes: number[][] = [
    [1, 0, 0], [0, 1, 0], [0, 0, 1],
    [e0y * e1z - e0z * e1y, e0z * e1x - e0x * e1z, e0x * e1y - e0y * e1x],
    [0, -e0z, e0y], [e0z, 0, -e0x], [-e0y, e0x, 0],
    [0, -e1z, e1y], [e1z, 0, -e1x], [-e1y, e1x, 0],
    [0, -e2z, e2y], [e2z, 0, -e2x], [-e2y, e2x, 0],
  ];
  for (const a of axes) {
    const ax = a[0]!, ay = a[1]!, az = a[2]!;
    if (ax * ax + ay * ay + az * az < 1e-18) continue;
    const p0 = v0x * ax + v0y * ay + v0z * az;
    const p1 = v1x * ax + v1y * ay + v1z * az;
    const p2 = v2x * ax + v2y * ay + v2z * az;
    const lo = Math.min(p0, p1, p2);
    const hi = Math.max(p0, p1, p2);
    const r = hx * Math.abs(ax) + hy * Math.abs(ay) + hz * Math.abs(az);
    if (lo > r + 1e-6 || hi < -r - 1e-6) return false;
  }
  return true;
}

export class BrushWorld {
  private readonly d: TriData;

  constructor(brush: BrushData) {
    const src = brush.tris ?? [];
    const n = Math.floor(src.length / 9);
    const tri = new Float32Array(n * 9);
    const min = new Float32Array(n * 3);
    const max = new Float32Array(n * 3);
    let minX = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      const o = i * 9;
      for (let k = 0; k < 9; k++) tri[o + k] = src[o + k]!;
      const x0 = tri[o]!, y0 = tri[o + 1]!, z0 = tri[o + 2]!;
      const x1 = tri[o + 3]!, y1 = tri[o + 4]!, z1 = tri[o + 5]!;
      const x2 = tri[o + 6]!, y2 = tri[o + 7]!, z2 = tri[o + 8]!;
      const tx0 = Math.min(x0, x1, x2), tx1 = Math.max(x0, x1, x2);
      const ty0 = Math.min(y0, y1, y2), ty1 = Math.max(y0, y1, y2);
      const tz0 = Math.min(z0, z1, z2), tz1 = Math.max(z0, z1, z2);
      min[i * 3] = tx0; min[i * 3 + 1] = ty0; min[i * 3 + 2] = tz0;
      max[i * 3] = tx1; max[i * 3 + 1] = ty1; max[i * 3 + 2] = tz1;
      if (tx0 < minX) minX = tx0;
      if (tx1 > maxX) maxX = tx1;
      if (tz0 < minZ) minZ = tz0;
      if (tz1 > maxZ) maxZ = tz1;
    }
    const originX = Math.floor(minX / CELL) * CELL;
    const originZ = Math.floor(minZ / CELL) * CELL;
    const cols = Math.ceil((maxX - originX) / CELL) + 1;
    const rows = Math.ceil((maxZ - originZ) / CELL) + 1;
    const cells: number[][] = Array.from({ length: cols * rows }, () => []);
    for (let i = 0; i < n; i++) {
      const ix0 = Math.max(0, Math.floor((min[i * 3]! - originX) / CELL));
      const ix1 = Math.min(cols - 1, Math.floor((max[i * 3]! - originX) / CELL));
      const iz0 = Math.max(0, Math.floor((min[i * 3 + 2]! - originZ) / CELL));
      const iz1 = Math.min(rows - 1, Math.floor((max[i * 3 + 2]! - originZ) / CELL));
      for (let iz = iz0; iz <= iz1; iz++) {
        for (let ix = ix0; ix <= ix1; ix++) cells[iz * cols + ix]!.push(i);
      }
    }
    this.d = { tri, min, max, mats: brush.mats ?? [], originX, originZ, cols, rows, cells };
  }

  raycast(origin: Vec3, dir: Vec3, maxDist: number): RayHit | null {
    if (maxDist <= 0 || len(dir) === 0) return null;
    const d = this.d;
    if (d.tri.length === 0) return null;
    const rd = normalize(dir);
    let bestT = Infinity;
    let best: RayHit | null = null;
    const seen = new Set<number>();
    const consider = (idx: number): void => {
      if (seen.has(idx)) return;
      seen.add(idx);
      const o = idx * 9;
      const t = d.tri;
      const ax = t[o]!, ay = t[o + 1]!, az = t[o + 2]!;
      const e1x = t[o + 3]! - ax, e1y = t[o + 4]! - ay, e1z = t[o + 5]! - az;
      const e2x = t[o + 6]! - ax, e2y = t[o + 7]! - ay, e2z = t[o + 8]! - az;
      const px = rd.y * e2z - rd.z * e2y;
      const py = rd.z * e2x - rd.x * e2z;
      const pz = rd.x * e2y - rd.y * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-10) return;
      const inv = 1 / det;
      const tx = origin.x - ax, ty = origin.y - ay, tz = origin.z - az;
      const u = (tx * px + ty * py + tz * pz) * inv;
      if (u < -1e-7 || u > 1 + 1e-7) return;
      const qx = ty * e1z - tz * e1y;
      const qy = tz * e1x - tx * e1z;
      const qz = tx * e1y - ty * e1x;
      const v = (rd.x * qx + rd.y * qy + rd.z * qz) * inv;
      if (v < -1e-7 || u + v > 1 + 1e-7) return;
      const tt = (e2x * qx + e2y * qy + e2z * qz) * inv;
      if (tt < 1e-6 || tt > maxDist || tt >= bestT) return;
      let nx = e1y * e2z - e1z * e2y;
      let ny = e1z * e2x - e1x * e2z;
      let nz = e1x * e2y - e1y * e2x;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nx /= nl; ny /= nl; nz /= nl;
      if (nx * rd.x + ny * rd.y + nz * rd.z > 0) {
        nx = -nx; ny = -ny; nz = -nz;
      }
      bestT = tt;
      best = {
        t: tt,
        point: add(origin, mul(rd, tt)),
        normal: { x: nx, y: ny, z: nz },
        solidId: `brush_${idx}`,
        penetrable: false,
        thickness: 0,
        material: d.mats[idx] ?? '',
      };
    };

    const dx = rd.x, dz = rd.z;
    if (Math.abs(dx) < 1e-12 && Math.abs(dz) < 1e-12) {
      const ix = Math.floor((origin.x - d.originX) / CELL);
      const iz = Math.floor((origin.z - d.originZ) / CELL);
      if (ix >= 0 && ix < d.cols && iz >= 0 && iz < d.rows) {
        for (const idx of d.cells[iz * d.cols + ix]!) consider(idx);
      }
      return best;
    }
    const gMinX = d.originX, gMaxX = d.originX + d.cols * CELL;
    const gMinZ = d.originZ, gMaxZ = d.originZ + d.rows * CELL;
    const slab = (o: number, dd: number, lo: number, hi: number): [number, number] | null => {
      if (Math.abs(dd) < 1e-12) return o < lo || o > hi ? null : [-Infinity, Infinity];
      let a = (lo - o) / dd, b = (hi - o) / dd;
      if (a > b) [a, b] = [b, a];
      return [a, b];
    };
    const sx = slab(origin.x, dx, gMinX, gMaxX);
    const sz = slab(origin.z, dz, gMinZ, gMaxZ);
    if (!sx || !sz) return null;
    const tEnter = Math.max(0, sx[0], sz[0]);
    const tExit = Math.min(maxDist, sx[1], sz[1]);
    if (tEnter > tExit) return null;
    const px = origin.x + dx * tEnter;
    const pz = origin.z + dz * tEnter;
    let ix = Math.max(0, Math.min(d.cols - 1, Math.floor((px - d.originX) / CELL)));
    let iz = Math.max(0, Math.min(d.rows - 1, Math.floor((pz - d.originZ) / CELL)));
    let stepX = 0, stepZ = 0;
    let tDeltaX = Infinity, tDeltaZ = Infinity;
    let tMaxX = Infinity, tMaxZ = Infinity;
    if (dx > 0) {
      stepX = 1; tDeltaX = CELL / dx; tMaxX = (d.originX + (ix + 1) * CELL - origin.x) / dx;
    } else if (dx < 0) {
      stepX = -1; tDeltaX = -CELL / dx; tMaxX = (d.originX + ix * CELL - origin.x) / dx;
    }
    if (dz > 0) {
      stepZ = 1; tDeltaZ = CELL / dz; tMaxZ = (d.originZ + (iz + 1) * CELL - origin.z) / dz;
    } else if (dz < 0) {
      stepZ = -1; tDeltaZ = -CELL / dz; tMaxZ = (d.originZ + iz * CELL - origin.z) / dz;
    }
    for (;;) {
      for (const idx of d.cells[iz * d.cols + ix]!) consider(idx);
      if (tMaxX < tMaxZ) {
        if (tMaxX > maxDist || tMaxX > bestT) break;
        ix += stepX; tMaxX += tDeltaX;
        if (ix < 0 || ix >= d.cols) break;
      } else {
        if (tMaxZ > maxDist || tMaxZ > bestT) break;
        iz += stepZ; tMaxZ += tDeltaZ;
        if (iz < 0 || iz >= d.rows) break;
      }
    }
    return best;
  }

  hullBlocked(pos: Vec3, hw: number, h: number, step: number): boolean {
    const d = this.d;
    if (hw <= 0 || h <= 0 || d.tri.length === 0) return false;
    const minX = pos.x - hw, maxX = pos.x + hw;
    const minY = pos.y + step + INSIDE_EP, maxY = pos.y + h - INSIDE_EP;
    if (maxY <= minY) return false;
    const minZ = pos.z - hw, maxZ = pos.z + hw;
    const ix0 = Math.max(0, Math.floor((minX - d.originX) / CELL));
    const ix1 = Math.min(d.cols - 1, Math.floor((maxX - d.originX) / CELL));
    const iz0 = Math.max(0, Math.floor((minZ - d.originZ) / CELL));
    const iz1 = Math.min(d.rows - 1, Math.floor((maxZ - d.originZ) / CELL));
    const seen = new Set<number>();
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        for (const idx of d.cells[iz * d.cols + ix]!) {
          if (seen.has(idx)) continue;
          seen.add(idx);
          const i3 = idx * 3;
          if (d.max[i3]! <= minX + INSIDE_EP || d.min[i3]! >= maxX - INSIDE_EP) continue;
          if (d.max[i3 + 1]! <= minY + INSIDE_EP || d.min[i3 + 1]! >= maxY - INSIDE_EP) continue;
          if (d.max[i3 + 2]! <= minZ + INSIDE_EP || d.min[i3 + 2]! >= maxZ - INSIDE_EP) continue;
          if (triBoxOverlap(d, idx, minX, maxX, minY, maxY, minZ, maxZ)) return true;
        }
      }
    }
    return false;
  }

  groundHeight(pos: Vec3, maxY: number, hw: number): number | null {
    if (hw <= 0 || this.d.tri.length === 0) return null;
    const pts: [number, number][] = [
      [pos.x, pos.z],
      [pos.x - hw, pos.z - hw], [pos.x + hw, pos.z - hw],
      [pos.x - hw, pos.z + hw], [pos.x + hw, pos.z + hw],
    ];
    let best = -Infinity;
    const originY = maxY + 0.01;
    for (const [x, z] of pts) {
      const hit = this.raycast({ x, y: originY, z }, { x: 0, y: -1, z: 0 }, 4096);
      if (!hit || hit.point.y > maxY + INSIDE_EP || hit.normal.y <= 0.2) continue;
      if (hit.point.y > best) best = hit.point.y;
    }
    return Number.isFinite(best) ? best : null;
  }

  ceilingHeight(pos: Vec3, hw: number, minY: number): number | null {
    if (hw <= 0 || this.d.tri.length === 0) return null;
    const pts: [number, number][] = [
      [pos.x, pos.z],
      [pos.x - hw, pos.z - hw], [pos.x + hw, pos.z - hw],
      [pos.x - hw, pos.z + hw], [pos.x + hw, pos.z + hw],
    ];
    let best = Infinity;
    const originY = minY + INSIDE_EP;
    for (const [x, z] of pts) {
      const hit = this.raycast({ x, y: originY, z }, { x: 0, y: 1, z: 0 }, 4096);
      if (!hit || hit.point.y <= minY + INSIDE_EP || hit.normal.y >= -0.2) continue;
      if (hit.point.y < best) best = hit.point.y;
    }
    return Number.isFinite(best) ? best : null;
  }
}
