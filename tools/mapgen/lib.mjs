// Shared helpers for the committed map generators (plain Node ESM, no deps).
export function rect(x0, x1, z0, z1) {
  return { minx: x0, maxx: x1, minz: z0, maxz: z1 };
}

export function vec(x, y, z) {
  return { x, y, z };
}

export function boxSolid(id, x0, x1, z0, z1, y0, y1, material, opts = {}) {
  return {
    id,
    kind: 'box',
    min: vec(x0, y0, z0),
    max: vec(x1, y1, z1),
    axis: '',
    ymin: 0,
    ymax: 0,
    material,
    penetrable: opts.penetrable ?? false,
    thickness: opts.thickness ?? 0,
    name: opts.name ?? id,
  };
}

export function rampSolid(id, x0, x1, z0, z1, axis, ymin, ymax, material, name) {
  return {
    id,
    kind: 'ramp',
    min: vec(x0, Math.min(ymin, ymax), z0),
    max: vec(x1, Math.max(ymin, ymax), z1),
    axis,
    ymin,
    ymax,
    material,
    penetrable: false,
    thickness: 0,
    name: name ?? id,
  };
}

export function prop(kind, name, min, max, material, extra = {}) {
  return { kind, name, min, max, material, ...extra };
}

// Floor boxes are pads under the auto walls (16 u like the original map).
export const FLOOR_PAD = 16;

/**
 * Generates the outer boundary walls by rasterising the walkable mask (floor
 * and ramp rects padded by 8 u) on a 16 u grid, emitting 128 u thick walls on
 * every edge that faces non-walkable space, merging collinear runs and
 * dropping walls fully covered by a larger one.
 *
 * @param {{x0:number,x1:number,z0:number,z1:number,y0:number,y1:number}[]} maskRects
 * @param {(cx:number, cz:number) => {material:string, top:number, bottom?:number}} styleFor
 */
export function boundaryWalls(maskRects, bounds, styleFor) {
  const CELL = 16;
  const PAD = 8;
  const { bx0, bx1, bz0, bz1 } = bounds;
  const nx = (bx1 - bx0) / CELL;
  const nz = (bz1 - bz0) / CELL;
  const rects = maskRects.map((r) => [r.x0 - PAD, r.x1 + PAD, r.z0 - PAD, r.z1 + PAD]);
  const isWalk = (ix, iz) => {
    if (ix < 0 || ix >= nx || iz < 0 || iz >= nz) return false;
    const x = bx0 + CELL * ix + CELL / 2;
    const z = bz0 + CELL * iz + CELL / 2;
    for (const [x0, x1, z0, z1] of rects) {
      if (x0 <= x && x <= x1 && z0 <= z && z <= z1) return true;
    }
    return false;
  };
  const walk = [];
  for (let iz = 0; iz < nz; iz++) {
    const row = new Uint8Array(nx);
    for (let ix = 0; ix < nx; ix++) row[ix] = isWalk(ix, iz) ? 1 : 0;
    walk.push(row);
  }
  const at = (ix, iz) => (ix < 0 || ix >= nx || iz < 0 || iz >= nz ? 0 : walk[iz][ix]);
  const runs = new Map();
  const addRun = (key, lo, hi) => {
    const list = runs.get(key);
    if (list) list.push([lo, hi]);
    else runs.set(key, [[lo, hi]]);
  };
  for (let iz = 0; iz < nz; iz++) {
    for (let ix = 0; ix < nx; ix++) {
      if (!walk[iz][ix]) continue;
      const X = bx0 + CELL * ix;
      const Z = bz0 + CELL * iz;
      if (!at(ix - 1, iz)) addRun(`west|${X}`, Z, Z + CELL);
      if (!at(ix + 1, iz)) addRun(`east|${X + CELL}`, Z, Z + CELL);
      if (!at(ix, iz - 1)) addRun(`north|${Z}`, X, X + CELL);
      if (!at(ix, iz + 1)) addRun(`south|${Z + CELL}`, X, X + CELL);
    }
  }
  let wallRects = [];
  for (const key of [...runs.keys()].sort()) {
    const [side, bStr] = key.split('|');
    const b = Number(bStr);
    const ivs = runs.get(key).sort((a, c) => a[0] - c[0]);
    const merged = [];
    for (const [lo, hi] of ivs) {
      if (merged.length && merged[merged.length - 1][1] === lo) merged[merged.length - 1][1] = hi;
      else merged.push([lo, hi]);
    }
    for (const [lo, hi] of merged) {
      if (side === 'west') wallRects.push([b - 128, b, lo, hi]);
      else if (side === 'east') wallRects.push([b, b + 128, lo, hi]);
      else if (side === 'north') wallRects.push([lo, hi, b - 128, b]);
      else wallRects.push([lo, hi, b, b + 128]);
    }
  }
  wallRects.sort((a, c) => (c[1] - c[0]) * (c[3] - c[2]) - (a[1] - a[0]) * (a[3] - a[2]));
  const kept = [];
  for (const r of wallRects) {
    const covered = kept.some((k) => k[0] <= r[0] && k[1] >= r[1] && k[2] <= r[2] && k[3] >= r[3]);
    if (!covered) kept.push(r);
  }
  // Stable output order: north-to-south, then west-to-east.
  kept.sort((a, c) => a[2] - c[2] || a[0] - c[0] || a[3] - c[3] || a[1] - c[1]);
  return kept.map(([x0, x1, z0, z1], i) => {
    const style = styleFor((x0 + x1) / 2, (z0 + z1) / 2);
    const id = `wall_${String(i + 1).padStart(3, '0')}`;
    return boxSolid(id, x0, x1, z0, z1, style.bottom ?? -128, style.top, style.material, { name: 'Wall' });
  });
}

/** Serialises the map in the one-solid-per-line format used by shared/map/siesta.json. */
export function emitMap(data) {
  const c = (o) => JSON.stringify(o);
  const lines = ['{'];
  lines.push(`"version":${data.version},"name":${c(data.name)},`);
  for (const key of ['solids', 'props']) {
    lines.push(`"${key}":[`);
    lines.push(data[key].map(c).join(',\n'));
    lines.push('],');
  }
  lines.push(
    '"spawns":{"raiders":[' +
      data.spawns.raiders.map(c).join(',') +
      '],"wardens":[' +
      data.spawns.wardens.map(c).join(',') +
      ']},',
  );
  lines.push('"bombsites":' + c(data.bombsites) + ',');
  lines.push('"buyzones":' + c(data.buyzones) + ',');
  lines.push('"callouts":[');
  lines.push(data.callouts.map(c).join(',\n'));
  lines.push(']');
  lines.push('}');
  return lines.join('\n') + '\n';
}
