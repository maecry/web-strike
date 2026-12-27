// Decorative prop mesh builders for the siesta renderer. Props never collide:
// collision lives in map solids; these meshes make doors, awnings, arches,
// roofs, balconies, crates, palms and lamps read as objects.
import {
  LOCAL_UV,
  MeshBuckets,
  cross,
  hash01,
  mulColor,
  normalize,
  paletteColor,
  shade,
  worldUV,
  type Box3,
  type ColorFn,
  type P3,
  type RGB,
  type UVFn,
} from './mapShading';

export interface PropDef {
  kind?: string;
  name?: string;
  min: [number, number, number];
  max: [number, number, number];
  material: string;
  facing?: string;
  floor?: number;
}

interface Ctx {
  buckets: MeshBuckets;
  tileFor: (mat: string) => number;
  covers: Box3[];
}

function boxOf(p: PropDef): Box3 {
  return { x0: p.min[0], x1: p.max[0], y0: p.min[1], y1: p.max[1], z0: p.min[2], z1: p.max[2] };
}

function triFace(buckets: MeshBuckets, mat: string, a: P3, b: P3, c: P3, hint: P3, uv: UVFn, color: ColorFn): void {
  let v1 = b;
  let v2 = c;
  let n = cross(v1, a, v2);
  if (n.x * hint.x + n.y * hint.y + n.z * hint.z < 0) {
    v1 = c;
    v2 = b;
  }
  n = normalize(cross(v1, a, v2));
  buckets.tri(mat, a, v1, v2, n, uv(a, n), uv(v1, n), uv(v2, n), color(a, n), color(v1, n), color(v2, n));
}

// Small helper to make a colour function from shade() options.
function shader(ctx: Ctx, tint: RGB, refY: number, span: number, flat = false): ColorFn {
  return (p, n) => shade(p, n, { tint, refY, span, flat, covers: ctx.covers });
}

function propTint(p: PropDef): RGB {
  const j = 0.97 + hash01(p.name ?? p.kind ?? 'prop') * 0.06;
  return [j, j, j];
}

function boxWith(ctx: Ctx, mat: string, b: Box3, color: ColorFn, localOverride?: boolean): void {
  const local = localOverride ?? LOCAL_UV.has(mat);
  ctx.buckets.box(mat, b, ctx.tileFor(mat), local, color);
}

function awning(ctx: Ctx, p: PropDef, b: Box3): void {
  const face = p.facing ?? 's';
  const floorY = p.floor ?? b.y0 - 100;
  const tint = propTint(p);
  const clothColor = shader(ctx, mulColor(tint, 1.04), floorY, 160);
  const clothDark = shader(ctx, mulColor(tint, 0.88), floorY, 160);
  const inside = { doubleSided: true, insideK: 0.86 };
  const alongX = face === 'n' || face === 's';
  const s0 = alongX ? b.x0 : b.z0;
  const s1 = alongX ? b.x1 : b.z1;
  const ds = Math.max(1, s1 - s0);
  const wallC = alongX ? (face === 's' ? b.z0 : b.z1) : face === 'e' ? b.x0 : b.x1;
  const outC = alongX ? (face === 's' ? b.z1 : b.z0) : face === 'e' ? b.x1 : b.x0;
  const dc = outC - wallC;
  const P = (s: number, c: number, y: number): P3 => (alongX ? { x: s, y, z: c } : { x: c, y, z: s });
  const clothUV: UVFn = (pt) => {
    const s = alongX ? pt.x : pt.z;
    const c = alongX ? pt.z : pt.x;
    return [(s - s0) / ds, (c - wallC) / dc];
  };
  const yHigh = b.y1;
  const yLow = b.y0;
  // Sloped cloth with a slight mid sag (two strips), double-sided for the underside.
  const sMid0 = s0 + ds * 0.33;
  const sMid1 = s0 + ds * 0.67;
  const cMid = wallC + dc * 0.5;
  const nx = face === 'n' ? -1 : face === 's' ? 1 : 0;
  const nz = face === 'e' ? 1 : face === 'w' ? -1 : 0;
  const hint: P3 = { x: nx * 0.15, y: 1, z: nz * 0.15 };
  const sag = 5;
  ctx.buckets.quad('awning', P(s0, wallC, yHigh), P(sMid0, wallC, yHigh), P(sMid0, cMid, (yHigh + yLow) / 2 - sag), P(s0, cMid, (yHigh + yLow) / 2 - sag), hint, clothUV, clothColor, inside);
  ctx.buckets.quad('awning', P(sMid0, wallC, yHigh), P(sMid1, wallC, yHigh), P(sMid1, cMid, (yHigh + yLow) / 2 - sag), P(sMid0, cMid, (yHigh + yLow) / 2 - sag), hint, clothUV, clothColor, inside);
  ctx.buckets.quad('awning', P(sMid1, wallC, yHigh), P(s1, wallC, yHigh), P(s1, cMid, (yHigh + yLow) / 2 - sag), P(sMid1, cMid, (yHigh + yLow) / 2 - sag), hint, clothUV, clothColor, inside);
  ctx.buckets.quad('awning', P(s0, cMid, (yHigh + yLow) / 2 - sag), P(sMid0, cMid, (yHigh + yLow) / 2 - sag), P(sMid0, outC, yLow), P(s0, outC, yLow), hint, clothUV, clothColor, inside);
  ctx.buckets.quad('awning', P(sMid0, cMid, (yHigh + yLow) / 2 - sag), P(sMid1, cMid, (yHigh + yLow) / 2 - sag), P(sMid1, outC, yLow), P(sMid0, outC, yLow), hint, clothUV, clothColor, inside);
  ctx.buckets.quad('awning', P(sMid1, cMid, (yHigh + yLow) / 2 - sag), P(s1, cMid, (yHigh + yLow) / 2 - sag), P(s1, outC, yLow), P(sMid1, outC, yLow), hint, clothUV, clothColor, inside);
  // Valance strip hanging from the outer (low) edge.
  const vh = 20;
  const valUV: UVFn = (pt) => {
    const s = alongX ? pt.x : pt.z;
    return [(s - s0) / ds, 0.78 + ((yLow - pt.y) / vh) * 0.22];
  };
  ctx.buckets.quad('awning', P(s0, outC, yLow), P(s1, outC, yLow), P(s1, outC, yLow - vh), P(s0, outC, yLow - vh), { x: nx, y: 0.2, z: nz }, valUV, clothDark, inside);
  // Two metal poles from the ground to the outer corners.
  const poleTint: RGB = mulColor(tint, 0.9);
  const poleColor = shader(ctx, poleTint, floorY, 120);
  for (const s of [s0 + 10, s1 - 10]) {
    const c = outC - Math.sign(dc) * 8;
    const pole: Box3 = alongX
      ? { x0: s - 4, x1: s + 4, y0: floorY, y1: yLow - 2, z0: c - 4, z1: c + 4 }
      : { x0: c - 4, x1: c + 4, y0: floorY, y1: yLow - 2, z0: s - 4, z1: s + 4 };
    if (pole.y1 > pole.y0 + 4) boxWith(ctx, 'metal', pole, poleColor, false);
  }
}

function roof(ctx: Ctx, p: PropDef, b: Box3): void {
  const tint = propTint(p);
  const mat = p.material || 'terracotta';
  const uv = worldUV(ctx.tileFor(mat));
  const colTop = shader(ctx, tint, b.y0, Math.max(20, b.y1 - b.y0));
  const colDark = shader(ctx, mulColor(tint, 0.55), b.y0, 60, true);
  const P = (x: number, y: number, z: number): P3 => ({ x, y, z });
  const cx = (b.x0 + b.x1) / 2;
  const cz = (b.z0 + b.z1) / 2;
  const dx = b.x1 - b.x0;
  const dz = b.z1 - b.z0;
  const hintUp: P3 = { x: 0, y: 1, z: 0 };
  if (dx >= dz) {
    const inset = Math.max(0, (dx - dz) / 2);
    const r0 = P(b.x0 + inset, b.y1, cz);
    const r1 = P(b.x1 - inset, b.y1, cz);
    const a = P(b.x0, b.y0, b.z0);
    const bq = P(b.x1, b.y0, b.z0);
    const c = P(b.x1, b.y0, b.z1);
    const d = P(b.x0, b.y0, b.z1);
    ctx.buckets.quad(mat, d, c, r1, r0, hintUp, uv, colTop);
    ctx.buckets.quad(mat, bq, a, r0, r1, hintUp, uv, colTop);
    triFace(ctx.buckets, mat, a, d, r0, hintUp, uv, colTop);
    triFace(ctx.buckets, mat, c, bq, r1, hintUp, uv, colTop);
    // Ridge cap.
    boxWith(ctx, mat, { x0: b.x0 + inset - 4, x1: b.x1 - inset + 4, y0: b.y1 - 4, y1: b.y1 + 10, z0: cz - 9, z1: cz + 9 }, shader(ctx, mulColor(tint, 0.82), b.y0, 80), false);
  } else {
    const inset = Math.max(0, (dz - dx) / 2);
    const r0 = P(cx, b.y1, b.z0 + inset);
    const r1 = P(cx, b.y1, b.z1 - inset);
    const a = P(b.x0, b.y0, b.z0);
    const bq = P(b.x1, b.y0, b.z0);
    const c = P(b.x1, b.y0, b.z1);
    const d = P(b.x0, b.y0, b.z1);
    ctx.buckets.quad(mat, bq, a, r0, r1, hintUp, uv, colTop);
    ctx.buckets.quad(mat, d, c, r1, r0, hintUp, uv, colTop);
    triFace(ctx.buckets, mat, a, d, r0, hintUp, uv, colTop);
    triFace(ctx.buckets, mat, c, bq, r1, hintUp, uv, colTop);
    boxWith(ctx, mat, { x0: cx - 9, x1: cx + 9, y0: b.y1 - 4, y1: b.y1 + 10, z0: b.z0 + inset - 4, z1: b.z1 - inset + 4 }, shader(ctx, mulColor(tint, 0.82), b.y0, 80), false);
  }
  // Eave soffit.
  ctx.buckets.quad(mat, P(b.x0, b.y0, b.z1), P(b.x1, b.y0, b.z1), P(b.x1, b.y0, b.z0), P(b.x0, b.y0, b.z0), { x: 0, y: 1, z: 0 }, uv, colDark);
}

function arch(ctx: Ctx, p: PropDef, b: Box3): void {
  const mat = p.material || 'terracotta';
  const tint = propTint(p);
  const uv = worldUV(ctx.tileFor(mat));
  const col = shader(ctx, tint, b.y0, 90);
  const colDark = shader(ctx, mulColor(tint, 0.86), b.y0, 90);
  const alongX = b.x1 - b.x0 >= b.z1 - b.z0;
  const s0 = alongX ? b.x0 : b.z0;
  const s1 = alongX ? b.x1 : b.z1;
  const t0 = alongX ? b.z0 : b.x0;
  const t1 = alongX ? b.z1 : b.x1;
  const sc = (s0 + s1) / 2;
  const hs = (s1 - s0) / 2;
  const span = s1 - s0;
  const rise = Math.min(0.42 * span, Math.max(44, b.y1 - b.y0 - 112));
  const spring = b.y1 - rise;
  const hsIn = Math.max(8, hs - 22);
  const riseIn = Math.max(10, rise - 18);
  const P = (s: number, t: number, y: number): P3 => (alongX ? { x: s, y, z: t } : { x: t, y, z: s });
  const SEG = 8;
  for (let i = 0; i < SEG; i++) {
    const th0 = (i / SEG) * Math.PI;
    const th1 = ((i + 1) / SEG) * Math.PI;
    const o0s = sc + Math.cos(th0) * hs;
    const o1s = sc + Math.cos(th1) * hs;
    const o0y = spring + Math.sin(th0) * rise;
    const o1y = spring + Math.sin(th1) * rise;
    const i0s = sc + Math.cos(th0) * hsIn;
    const i1s = sc + Math.cos(th1) * hsIn;
    const i0y = spring + Math.sin(th0) * riseIn;
    const i1y = spring + Math.sin(th1) * riseIn;
    const faceHint: P3 = alongX ? { x: 0, y: 0, z: -1 } : { x: -1, y: 0, z: 0 };
    const midS = (i0s + i1s) / 2;
    const midY = (i0y + i1y) / 2;
    const inHint: P3 = alongX
      ? { x: -(midS - sc) * 0.2, y: spring - midY - 20, z: 0 }
      : { x: 0, y: spring - midY - 20, z: -(midS - sc) * 0.2 };
    const outHint: P3 = alongX ? { x: (midS - sc) * 0.2, y: midY - spring + 20, z: 0 } : { x: 0, y: midY - spring + 20, z: (midS - sc) * 0.2 };
    // Front and back ring faces.
    ctx.buckets.quad(mat, P(o0s, t0, o0y), P(o1s, t0, o1y), P(i1s, t0, i1y), P(i0s, t0, i0y), faceHint, uv, col);
    ctx.buckets.quad(mat, P(o0s, t1, o0y), P(o1s, t1, o1y), P(i1s, t1, i1y), P(i0s, t1, i0y), { x: -faceHint.x, y: 0, z: -faceHint.z }, uv, col);
    // Intrados and extrados strips.
    ctx.buckets.quad(mat, P(i0s, t0, i0y), P(i1s, t0, i1y), P(i1s, t1, i1y), P(i0s, t1, i0y), inHint, uv, colDark);
    ctx.buckets.quad(mat, P(o0s, t0, o0y), P(o1s, t0, o1y), P(o1s, t1, o1y), P(o0s, t1, o0y), outHint, uv, colDark);
  }
  // Keystone sits over the crown (above the intrados) + spring-line capitals.
  const key = alongX
    ? { x0: sc - 15, x1: sc + 15, y0: b.y1 - Math.min(12, riseIn), y1: b.y1 + 8, z0: t0 - 4, z1: t1 + 4 }
    : { x0: t0 - 4, x1: t1 + 4, y0: b.y1 - Math.min(12, riseIn), y1: b.y1 + 8, z0: sc - 15, z1: sc + 15 };
  boxWith(ctx, mat, key, shader(ctx, mulColor(tint, 0.82), b.y0, 80), false);
  for (const [cs0, cs1] of [
    [s0 - 4, s0 + 24],
    [s1 - 24, s1 + 4],
  ]) {
    const cap = alongX
      ? { x0: cs0, x1: cs1, y0: spring - 18, y1: spring + 2, z0: t0 - 5, z1: t1 + 5 }
      : { x0: t0 - 5, x1: t1 + 5, y0: spring - 18, y1: spring + 2, z0: cs0, z1: cs1 };
    boxWith(ctx, mat, cap, shader(ctx, mulColor(tint, 0.9), b.y0, 90), false);
  }
}

function balcony(ctx: Ctx, p: PropDef, b: Box3): void {
  const face = p.facing ?? 's';
  const tint = propTint(p);
  const slabMat = p.material || 'wood_door';
  const slabCol = shader(ctx, tint, b.y0 - 40, 120);
  boxWith(ctx, slabMat, { ...b, y1: b.y0 + Math.min(26, b.y1 - b.y0) }, slabCol);
  const slabTop = b.y0 + Math.min(26, b.y1 - b.y0);
  const railTop = b.y1 + 34;
  const metalTint = mulColor(tint, 0.9);
  const mCol = shader(ctx, metalTint, b.y0, 100);
  const mDark = shader(ctx, mulColor(metalTint, 0.75), b.y0, 100);
  const alongX = face === 'n' || face === 's';
  // Outer rail + end rails.
  if (alongX) {
    const oz = face === 's' ? b.z1 - 4 : b.z0 + 4;
    boxWith(ctx, 'metal', { x0: b.x0, x1: b.x1, y0: railTop, y1: railTop + 8, z0: oz - 4, z1: oz + 4 }, mCol, false);
    for (const z of [b.z0 + 4, b.z1 - 4]) {
      boxWith(ctx, 'metal', { x0: b.x0, x1: b.x0 + 8, y0: slabTop, y1: railTop + 8, z0: z - 4, z1: z + 4 }, mCol, false);
      boxWith(ctx, 'metal', { x0: b.x1 - 8, x1: b.x1, y0: slabTop, y1: railTop + 8, z0: z - 4, z1: z + 4 }, mCol, false);
    }
    for (let i = 0; i < 6; i++) {
      const x = b.x0 + 6 + ((b.x1 - b.x0 - 12) * i) / 5;
      boxWith(ctx, 'metal', { x0: x - 4, x1: x + 4, y0: slabTop, y1: railTop, z0: oz - 4, z1: oz + 4 }, mDark, false);
    }
    const wz = face === 's' ? b.z0 : b.z1;
    for (const x of [b.x0 + 16, b.x1 - 16]) {
      boxWith(ctx, 'stone_wall', { x0: x - 10, x1: x + 10, y0: b.y0 - 24, y1: b.y0, z0: wz - 14, z1: wz + 14 }, shader(ctx, mulColor(tint, 0.85), b.y0 - 40, 100));
    }
  } else {
    const ox = face === 'e' ? b.x1 - 4 : b.x0 + 4;
    boxWith(ctx, 'metal', { x0: ox - 4, x1: ox + 4, y0: railTop, y1: railTop + 8, z0: b.z0, z1: b.z1 }, mCol, false);
    for (const x of [b.x0 + 4, b.x1 - 4]) {
      boxWith(ctx, 'metal', { x0: x - 4, x1: x + 4, y0: slabTop, y1: railTop + 8, z0: b.z0, z1: b.z0 + 8 }, mCol, false);
      boxWith(ctx, 'metal', { x0: x - 4, x1: x + 4, y0: slabTop, y1: railTop + 8, z0: b.z1 - 8, z1: b.z1 }, mCol, false);
    }
    for (let i = 0; i < 6; i++) {
      const z = b.z0 + 6 + ((b.z1 - b.z0 - 12) * i) / 5;
      boxWith(ctx, 'metal', { x0: ox - 4, x1: ox + 4, y0: slabTop, y1: railTop, z0: z - 4, z1: z + 4 }, mDark, false);
    }
    const wx = face === 'e' ? b.x0 : b.x1;
    for (const z of [b.z0 + 16, b.z1 - 16]) {
      boxWith(ctx, 'stone_wall', { x0: wx - 14, x1: wx + 14, y0: b.y0 - 24, y1: b.y0, z0: z - 10, z1: z + 10 }, shader(ctx, mulColor(tint, 0.85), b.y0 - 40, 100));
    }
  }
}

function crate(ctx: Ctx, p: PropDef, b: Box3): void {
  const tint = propTint(p);
  const mat = p.material || 'wood_crate';
  const tile = ctx.tileFor(mat);
  const base = shader(ctx, tint, b.y0, 90);
  const frame = shader(ctx, mulColor(tint, 0.68), b.y0, 90);
  const inset = Math.min(4, (b.x1 - b.x0) * 0.12, (b.y1 - b.y0) * 0.12, (b.z1 - b.z0) * 0.12);
  ctx.buckets.box(mat, { x0: b.x0 + inset, x1: b.x1 - inset, y0: b.y0 + inset, y1: b.y1 - inset, z0: b.z0 + inset, z1: b.z1 - inset }, tile, true, base);
  const sw = 7;
  const xs = [b.x0, b.x1 - sw];
  const ys = [b.y0, b.y1 - sw];
  const zs = [b.z0, b.z1 - sw];
  for (const x of xs) for (const z of zs) ctx.buckets.box(mat, { x0: x, x1: x + sw, y0: b.y0, y1: b.y1, z0: z, z1: z + sw }, tile, false, frame);
  for (const y of ys) {
    for (const z of zs) ctx.buckets.box(mat, { x0: b.x0, x1: b.x1, y0: y, y1: y + sw, z0: z, z1: z + sw }, tile, false, frame);
    for (const x of xs) ctx.buckets.box(mat, { x0: x, x1: x + sw, y0: y, y1: y + sw, z0: b.z0, z1: b.z1 }, tile, false, frame);
  }
}

function palm(ctx: Ctx, p: PropDef, b: Box3): void {
  const tint = propTint(p);
  const cx = (b.x0 + b.x1) / 2;
  const cz = (b.z0 + b.z1) / 2;
  const rx = (b.x1 - b.x0) / 2;
  const rz = (b.z1 - b.z0) / 2;
  const potTop = b.y0 + 30;
  const potCol = shader(ctx, tint, b.y0, 80);
  boxWith(ctx, 'terracotta', { x0: cx - rx * 0.62, x1: cx + rx * 0.62, y0: b.y0, y1: potTop, z0: cz - rz * 0.62, z1: cz + rz * 0.62 }, potCol, false);
  boxWith(ctx, 'terracotta', { x0: cx - rx * 0.74, x1: cx + rx * 0.74, y0: potTop - 8, y1: potTop + 2, z0: cz - rz * 0.74, z1: cz + rz * 0.74 }, potCol, false);
  const trunkTint = paletteColor('palm_trunk');
  const trunkJ = propTint(p)[0];
  const trunkCol = shader(ctx, [trunkTint[0] * trunkJ, trunkTint[1] * trunkJ, trunkTint[2] * trunkJ], potTop, 110);
  const topY = b.y1 - 22;
  const segs = 3;
  for (let i = 0; i < segs; i++) {
    const y0 = potTop + ((topY - potTop) * i) / segs;
    const y1 = potTop + ((topY - potTop) * (i + 1)) / segs;
    const hw = 9 - i * 1.5;
    ctx.buckets.box('palm_trunk', { x0: cx - hw, x1: cx + hw, y0, y1, z0: cz - hw, z1: cz + hw }, 64, false, trunkCol);
  }
  // Drooping fronds, double-sided.
  const leaf = paletteColor('palm_frond');
  const frondUV: UVFn = (pt) => [(pt.x - cx) / 60 + 0.5, (pt.z - cz) / 60 + 0.5];
  const fronds = 9;
  for (let k = 0; k < fronds; k++) {
    const ang = (k / fronds) * Math.PI * 2 + 0.4;
    const dx = Math.cos(ang);
    const dz = Math.sin(ang);
    const L = 52 + (k % 2) * 8;
    const P = (t: number, up: number, side: number): P3 => ({ x: cx + dx * L * t - dz * side, y: topY + up, z: cz + dz * L * t + dx * side });
    const colAt = (pt: P3): RGB => {
      const f = 0.74 + 0.34 * Math.min(1, Math.max(0, (pt.y - topY + 26) / 36));
      const zt = shade(pt, { x: 0, y: 1, z: 0 }, { tint, refY: topY - 24, span: 200, flat: true, covers: ctx.covers });
      return [leaf[0] * zt[0] * f, leaf[1] * zt[1] * f, leaf[2] * zt[2] * f];
    };
    const hint: P3 = { x: dx * 0.4, y: 1, z: dz * 0.4 };
    ctx.buckets.quad('palm_frond', P(0, 2, -7), P(0.55, 10, -13), P(0.55, 10, 13), P(0, 2, 7), hint, frondUV, colAt, { doubleSided: true, insideK: 0.86 });
    ctx.buckets.quad('palm_frond', P(0.55, 10, -13), P(1, -26, -3), P(1, -26, 3), P(0.55, 10, 13), hint, frondUV, colAt, { doubleSided: true, insideK: 0.86 });
  }
}

function lamp(ctx: Ctx, p: PropDef, b: Box3): void {
  const tint = propTint(p);
  const cx = (b.x0 + b.x1) / 2;
  const cz = (b.z0 + b.z1) / 2;
  const mCol = shader(ctx, mulColor(tint, 0.88), b.y0, 100);
  const mDark = shader(ctx, mulColor(tint, 0.68), b.y0, 100);
  boxWith(ctx, 'metal', { x0: cx - 10, x1: cx + 10, y0: b.y0, y1: b.y0 + 12, z0: cz - 10, z1: cz + 10 }, mDark, false);
  boxWith(ctx, 'metal', { x0: cx - 4, x1: cx + 4, y0: b.y0 + 10, y1: b.y1 - 22, z0: cz - 4, z1: cz + 4 }, mCol, false);
  boxWith(ctx, 'metal', { x0: cx - 12, x1: cx + 12, y0: b.y1 - 30, y1: b.y1 - 22, z0: cz - 12, z1: cz + 12 }, mDark, false);
  const glow = paletteColor('lamp_glow');
  ctx.buckets.box('lamp_glow', { x0: cx - 8, x1: cx + 8, y0: b.y1 - 23, y1: b.y1 - 4, z0: cz - 8, z1: cz + 8 }, 1, true, (_pt, n) => {
    const k = n.y > 0.5 ? 1 : 0.86;
    return [glow[0] * k, glow[1] * k, glow[2] * k];
  });
  // Cap pyramid.
  const y0 = b.y1 - 4;
  const y1 = b.y1 + 12;
  const apex: P3 = { x: cx, y: y1, z: cz };
  const corners: P3[] = [
    { x: cx - 14, y: y0, z: cz - 14 },
    { x: cx + 14, y: y0, z: cz - 14 },
    { x: cx + 14, y: y0, z: cz + 14 },
    { x: cx - 14, y: y0, z: cz + 14 },
  ];
  const uv = worldUV(64);
  for (let i = 0; i < 4; i++) {
    const a = corners[i]!;
    const c = corners[(i + 1) % 4]!;
    triFace(ctx.buckets, 'metal', a, c, apex, { x: (a.x + c.x) / 2 - cx, y: 1, z: (a.z + c.z) / 2 - cz }, uv, mDark);
  }
}

function panel(ctx: Ctx, p: PropDef, b: Box3): void {
  const mat = p.material || 'shutter';
  const tint = propTint(p);
  const col = shader(ctx, tint, b.y0, 110);
  ctx.buckets.box(mat, b, ctx.tileFor(mat), LOCAL_UV.has(mat), col);
}

function well(ctx: Ctx, p: PropDef, b: Box3): void {
  const tint = propTint(p);
  const cx = (b.x0 + b.x1) / 2;
  const cz = (b.z0 + b.z1) / 2;
  const r = Math.min(b.x1 - b.x0, b.z1 - b.z0) * 0.44;
  const rIn = r - 20;
  const yb = b.y1;
  const yt = yb + 10;
  const mat = p.material || 'stone_wall';
  const uv = worldUV(ctx.tileFor(mat));
  const col = shader(ctx, tint, b.y0, 80);
  const colIn = shader(ctx, mulColor(tint, 0.8), b.y0, 80);
  const SEG = 12;
  const pt = (i: number, rad: number, y: number): P3 => {
    const a = (i / SEG) * Math.PI * 2;
    return { x: cx + Math.cos(a) * rad, y, z: cz + Math.sin(a) * rad };
  };
  for (let i = 0; i < SEG; i++) {
    const o0 = pt(i, r, yt);
    const o1 = pt(i + 1, r, yt);
    const n0 = pt(i, rIn, yt);
    const n1 = pt(i + 1, rIn, yt);
    const ob0 = pt(i, r, yb);
    const ob1 = pt(i + 1, r, yb);
    const nb0 = pt(i, rIn, yb);
    const nb1 = pt(i + 1, rIn, yb);
    const outHint: P3 = { x: o0.x - cx, y: 0.2, z: o0.z - cz };
    const inHint: P3 = { x: cx - n0.x, y: 0, z: cz - n0.z };
    ctx.buckets.quad(mat, o0, o1, n1, n0, { x: 0, y: 1, z: 0 }, uv, col);
    ctx.buckets.quad(mat, ob0, ob1, o1, o0, outHint, uv, col);
    ctx.buckets.quad(mat, nb0, nb1, n1, n0, inHint, uv, colIn);
  }
  // Dark water basin disc just inside the rim.
  const basin = shader(ctx, [0.56, 0.7, 0.8], b.y0, 80, true);
  const center: P3 = { x: cx, y: yb + 2, z: cz };
  for (let i = 0; i < SEG; i++) {
    const p0 = pt(i, rIn, yb + 2);
    const p1 = pt(i + 1, rIn, yb + 2);
    triFace(ctx.buckets, 'dark_stone', p0, p1, center, { x: 0, y: 1, z: 0 }, uv, basin);
  }
}

export function addProp(ctx: Ctx, p: PropDef): void {
  if (!p.material && !p.kind) return;
  const b = boxOf(p);
  switch (p.kind) {
    case 'awning':
      return awning(ctx, p, b);
    case 'roof':
      return roof(ctx, p, b);
    case 'arch':
      return arch(ctx, p, b);
    case 'balcony':
      return balcony(ctx, p, b);
    case 'crate':
      return crate(ctx, p, b);
    case 'palm':
      return palm(ctx, p, b);
    case 'lamp':
      return lamp(ctx, p, b);
    case 'panel':
      return panel(ctx, p, b);
    case 'well':
      return well(ctx, p, b);
    default: {
      const mat = p.material;
      if (!mat) return;
      boxWith(ctx, mat, b, shader(ctx, propTint(p), b.y0, 110), false);
    }
  }
}
