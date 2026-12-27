// Shared mesh-building helpers for the siesta renderer: per-material vertex
// buffers, UV modes and baked vertex-colour shading (zone tint, wall-base
// gradient, covered-cooling and small per-object luminance jitter).
import type { Solid } from '../sim/world';

export type RGB = [number, number, number];

export interface P3 {
  x: number;
  y: number;
  z: number;
}

export interface Bucket {
  pos: number[];
  nor: number[];
  uv: number[];
  col: number[];
}

export type ColorFn = (p: P3, n: P3) => RGB;
export type UVFn = (p: P3, n: P3) => [number, number];

export const MAP_TILE_UNITS = 128;

// World tile size per manifest material key (object materials use local 0..1 UVs).
export const MATERIAL_TILES: Record<string, number> = {
  sand_wall: 256,
  plaster_wall: 256,
  stone_wall: 256,
  sand_floor: 256,
  cobble_floor: 256,
  dark_stone: 256,
  terracotta: 128,
  shutter: 160,
  metal: 128,
  wood_crate: 64,
  awning: 192,
  wood_door: 96,
};

// Materials that read as objects (door leaf, shutter panel, awning cloth, crate).
export const LOCAL_UV = new Set(['wood_door', 'shutter', 'awning', 'wood_crate']);

// Client-only colours for parts with no manifest texture (palm leaves, lamp glow).
export const PALETTE: Record<string, number> = {
  palm_frond: 0x5a7f3c,
  palm_trunk: 0x8a6f4d,
  lamp_glow: 0xffdf9a,
};

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function smooth(t: number): number {
  const c = clamp01(t);
  return c * c * (3 - 2 * c);
}

// Per-zone tint multipliers (linear-ish) keyed by world position.
export function zoneTint(x: number, z: number): RGB {
  if (z < -1450 && x > 500) return [1.05, 0.97, 0.9]; // Ticket arcade: warm
  if (z < -1450) return [0.97, 0.99, 1.03]; // Warden Spawn: cool stone
  if (x < -450 && z < -1400) return [1.04, 1.01, 0.96]; // Market: bright plaster
  if (x < -780 && z < -560) return [0.93, 0.97, 1.04]; // B Site: cool courtyard
  if (x < -780 && z < 1010) return [1.05, 0.96, 0.88]; // Bazaar: warm terracotta
  if (z >= 1260) return [1.02, 0.99, 0.95]; // Raider Spawn terrace
  if (x >= 900 && z > -850 && z < 900) return [1.04, 0.99, 0.92]; // Rambla / Long / Pit: dusty
  if (x > 650 && z > -1600) return [1.06, 1.0, 0.91]; // A Site: sun-bleached
  if (x > -120 && x < 380 && z > -1410 && z < -1040) return [0.96, 0.98, 1.0]; // Window room
  if (Math.abs(x) <= 650 && z > -1050) return [1.0, 0.98, 0.94]; // Mid lane
  return [1.0, 1.0, 1.0];
}

export function hash01(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 1000) / 1000;
}

export function mulColor(c: RGB, k: number): RGB {
  return [c[0] * k, c[1] * k, c[2] * k];
}

export function mixColor(a: RGB, b: RGB, t: number): RGB {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function paletteColor(key: string): RGB {
  const hex = PALETTE[key] ?? 0xffffff;
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}

export interface Box3 {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  z0: number;
  z1: number;
}

// Solids that count as overhead cover for the baked "covered" cool/dark tint.
export function overheadBoxes(solids: Solid[]): Box3[] {
  const out: Box3[] = [];
  for (const s of solids) {
    if (s.kind !== 'box') continue;
    if (s.id.startsWith('ceiling_') || s.id.includes('lintel')) {
      out.push({ x0: s.min.x, x1: s.max.x, y0: s.min.y, y1: s.max.y, z0: s.min.z, z1: s.max.z });
    }
  }
  return out;
}

export function isCovered(p: P3, covers: Box3[]): boolean {
  for (const c of covers) {
    if (p.x < c.x0 || p.x > c.x1 || p.z < c.z0 || p.z > c.z1) continue;
    if (p.y < c.y0 - 20 && p.y > c.y0 - 520) return true;
  }
  return false;
}

export interface ShadeOpts {
  tint: RGB;
  refY: number;
  span: number;
  /** Flat surfaces (floor tops) skip the wall-base gradient. */
  flat?: boolean;
  covers: Box3[];
  baseK?: number;
}

export function shade(p: P3, n: P3, o: ShadeOpts): RGB {
  const z = zoneTint(p.x, p.z);
  let k = o.baseK ?? 1;
  if (!o.flat) k *= 0.68 + 0.32 * smooth((p.y - o.refY) / o.span);
  if (n.y < -0.5) k *= 0.88;
  if (isCovered(p, o.covers)) k *= 0.84;
  return [o.tint[0] * z[0] * k, o.tint[1] * z[1] * k, o.tint[2] * z[2] * k];
}

export function worldUV(tile: number): UVFn {
  return (p, n) => {
    const ax = Math.abs(n.x);
    const ay = Math.abs(n.y);
    const az = Math.abs(n.z);
    if (ay >= ax && ay >= az) return [p.x / tile, p.z / tile];
    if (ax >= az) return [p.z / tile, p.y / tile];
    return [p.x / tile, p.y / tile];
  };
}

export function localBoxUV(b: Box3): UVFn {
  const dx = Math.max(1e-6, b.x1 - b.x0);
  const dy = Math.max(1e-6, b.y1 - b.y0);
  const dz = Math.max(1e-6, b.z1 - b.z0);
  return (p, n) => {
    const ax = Math.abs(n.x);
    const ay = Math.abs(n.y);
    if (ay >= ax && ay >= Math.abs(n.z)) return [(p.x - b.x0) / dx, (p.z - b.z0) / dz];
    if (ax >= Math.abs(n.z)) return [(p.z - b.z0) / dz, (p.y - b.y0) / dy];
    return [(p.x - b.x0) / dx, (p.y - b.y0) / dy];
  };
}

export class MeshBuckets {
  readonly buckets = new Map<string, Bucket>();

  bucket(mat: string): Bucket {
    let b = this.buckets.get(mat);
    if (!b) {
      b = { pos: [], nor: [], uv: [], col: [] };
      this.buckets.set(mat, b);
    }
    return b;
  }

  tri(mat: string, p0: P3, p1: P3, p2: P3, n: P3, u0: [number, number], u1: [number, number], u2: [number, number], c0: RGB, c1: RGB, c2: RGB): void {
    const b = this.bucket(mat);
    for (const [p, u, c] of [
      [p0, u0, c0],
      [p1, u1, c1],
      [p2, u2, c2],
    ] as [P3, [number, number], RGB][]) {
      b.pos.push(p.x, p.y, p.z);
      b.nor.push(n.x, n.y, n.z);
      b.uv.push(u[0], u[1]);
      b.col.push(c[0], c[1], c[2]);
    }
  }

  /** Emits a quad with winding fixed so its face normal matches hint; optional double-sided inward copy. */
  quad(mat: string, a: P3, b: P3, c: P3, d: P3, hint: P3, uv: UVFn, color: ColorFn, opts: { doubleSided?: boolean; insideK?: number } = {}): void {
    let v1 = b;
    let v3 = d;
    let n = cross(v1, a, c);
    if (n.x * hint.x + n.y * hint.y + n.z * hint.z < 0) {
      v1 = d;
      v3 = b;
    }
    n = normalize(cross(v1, a, c));
    const ua = uv(a, n);
    const ub = uv(v1, n);
    const uc = uv(c, n);
    const ud = uv(v3, n);
    const ca = color(a, n);
    const cb = color(v1, n);
    const cc = color(c, n);
    const cd = color(v3, n);
    this.tri(mat, a, v1, c, n, ua, ub, uc, ca, cb, cc);
    this.tri(mat, a, c, v3, n, ua, uc, ud, ca, cc, cd);
    if (opts.doubleSided) {
      const k = opts.insideK ?? 0.8;
      const nb = { x: -n.x, y: -n.y, z: -n.z };
      const kb = (col: RGB): RGB => mulColor(col, k);
      this.tri(mat, a, c, v1, nb, ua, uc, ub, kb(ca), kb(cc), kb(cb));
      this.tri(mat, a, v3, c, nb, ua, ud, uc, kb(ca), kb(cd), kb(cc));
    }
  }

  /** Axis-aligned box: 6 quads with either world-tiled or local 0..1 UVs. */
  box(mat: string, b: Box3, tile: number, local: boolean, color: ColorFn): void {
    const uv = local ? localBoxUV(b) : worldUV(tile);
    const { x0, x1, y0, y1, z0, z1 } = b;
    const P = (x: number, y: number, z: number): P3 => ({ x, y, z });
    // -X, +X
    this.quad(mat, P(x0, y0, z0), P(x0, y0, z1), P(x0, y1, z1), P(x0, y1, z0), P(-1, 0, 0), uv, color);
    this.quad(mat, P(x1, y0, z1), P(x1, y0, z0), P(x1, y1, z0), P(x1, y1, z1), P(1, 0, 0), uv, color);
    // -Y, +Y
    this.quad(mat, P(x0, y0, z1), P(x1, y0, z1), P(x1, y0, z0), P(x0, y0, z0), P(0, -1, 0), uv, color);
    this.quad(mat, P(x0, y1, z0), P(x1, y1, z0), P(x1, y1, z1), P(x0, y1, z1), P(0, 1, 0), uv, color);
    // -Z, +Z
    this.quad(mat, P(x1, y0, z0), P(x0, y0, z0), P(x0, y1, z0), P(x1, y1, z0), P(0, 0, -1), uv, color);
    this.quad(mat, P(x0, y0, z1), P(x1, y0, z1), P(x1, y1, z1), P(x0, y1, z1), P(0, 0, 1), uv, color);
  }
}

export function cross(a: P3, o: P3, c: P3): P3 {
  const ux = a.x - o.x;
  const uy = a.y - o.y;
  const uz = a.z - o.z;
  const vx = c.x - o.x;
  const vy = c.y - o.y;
  const vz = c.z - o.z;
  return { x: uy * vz - uz * vy, y: uz * vx - ux * vz, z: ux * vy - uy * vx };
}

export function normalize(v: P3): P3 {
  const len = Math.hypot(v.x, v.y, v.z) || 1;
  return { x: v.x / len, y: v.y / len, z: v.z / len };
}
