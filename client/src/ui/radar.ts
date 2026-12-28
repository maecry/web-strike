// Radar: pure marker selection (radarMarkers) plus a 180 px DPR-aware circular
// canvas rendered player-up from siesta floor/wall footprints.
import type { MapCallout, MapData, MapRect } from '../sim/world';
import { PLAYER_FLAG_ALIVE, type Snapshot, type Team } from '../net/protocol';

export interface RadarPlayerMarker {
  id: number;
  team: Team;
  x: number;
  z: number;
  yaw: number;
  alive: boolean;
}

export interface RadarBlob {
  x: number;
  z: number;
  radius: number;
}

export interface RadarBombMarkers {
  planted: { x: number; z: number } | null;
  carrier: { id: number; x: number; z: number } | null;
}

export interface RadarMarkers {
  self: RadarPlayerMarker | null;
  teammates: RadarPlayerMarker[];
  enemies: RadarPlayerMarker[];
  bomb: RadarBombMarkers;
  smokes: RadarBlob[];
  fires: RadarBlob[];
}

function markerOf(p: Snapshot['players'][number]): RadarPlayerMarker {
  return {
    id: p.id,
    team: p.team,
    x: p.pos.x,
    z: p.pos.z,
    yaw: p.yaw,
    alive: (p.flags & PLAYER_FLAG_ALIVE) !== 0,
  };
}

/**
 * Teammates are always visible; enemies only when their ID is in Spotted (the
 * server's FOV/LOS-filtered list). The planted Charge and its carrier are shown
 * to both teams.
 */
export function radarMarkers(snapshot: Snapshot, localId: number, _mapCallouts?: MapCallout[]): RadarMarkers {
  const players = snapshot.players;
  const local = players.find((p) => p.id === localId) ?? null;
  const localTeam = local?.team ?? null;
  const spotted = new Set(snapshot.spotted);

  const teammates: RadarPlayerMarker[] = [];
  const enemies: RadarPlayerMarker[] = [];
  for (const p of players) {
    if (p.id === localId) continue;
    if (localTeam === null) {
      if (spotted.has(p.id)) enemies.push(markerOf(p));
    } else if (p.team === localTeam) {
      teammates.push(markerOf(p));
    } else if (spotted.has(p.id)) {
      enemies.push(markerOf(p));
    }
  }

  let planted: { x: number; z: number } | null = null;
  if (snapshot.bomb.planted) planted = { x: snapshot.bomb.pos.x, z: snapshot.bomb.pos.z };
  let carrier: { id: number; x: number; z: number } | null = null;
  if (snapshot.bomb.carrier) {
    const c = players.find((p) => p.id === snapshot.bomb.carrier);
    if (c) carrier = { id: c.id, x: c.pos.x, z: c.pos.z };
  }

  return {
    self: local ? markerOf(local) : null,
    teammates,
    enemies,
    bomb: { planted, carrier },
    smokes: snapshot.smokes.map((s) => ({ x: s.pos.x, z: s.pos.z, radius: s.radius })),
    fires: snapshot.fires.map((f) => ({ x: f.pos.x, z: f.pos.z, radius: f.radius })),
  };
}

const SIZE = 180;
const RAIDER_COLOR = '#f0a83c';
const WARDEN_COLOR = '#5fb0f0';
const ENEMY_COLOR = '#ff4d4d';

export interface Rect {
  minx: number;
  minz: number;
  w: number;
  h: number;
}

export interface RadarFootprint {
  floors: Rect[];
  obstacles: Rect[];
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

const RADAR_CELL = 32;

// brushRadarFootprint rasterizes BSP collision triangles onto a coarse top-down
// grid: upward-facing surfaces become floor runs, steep faces become wall runs.
// Floors win when both land in one cell so pillars do not cover walkable space.
export function brushRadarFootprint(map: MapData): RadarFootprint | null {
  const tris = map.brush?.tris;
  if (!tris || tris.length < 9) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  const addRect = (r: MapRect | undefined): void => {
    if (!r) return;
    minX = Math.min(minX, r.minx);
    maxX = Math.max(maxX, r.maxx);
    minZ = Math.min(minZ, r.minz);
    maxZ = Math.max(maxZ, r.maxz);
  };
  for (const c of map.callouts ?? []) addRect(c.rect);
  for (const r of Object.values(map.bombsites ?? {})) addRect(r);
  for (const r of Object.values(map.buyzones ?? {})) addRect(r);
  for (const spawns of Object.values(map.spawns ?? {})) {
    for (const sp of spawns) addRect({ minx: sp.pos.x - 64, maxx: sp.pos.x + 64, minz: sp.pos.z - 64, maxz: sp.pos.z + 64 });
  }
  if (!Number.isFinite(minX)) return null;
  const cell = RADAR_CELL;
  const ix0 = Math.floor(minX / cell);
  const iz0 = Math.floor(minZ / cell);
  const nx = Math.ceil(maxX / cell) - ix0 + 1;
  const nz = Math.ceil(maxZ / cell) - iz0 + 1;
  const floors = new Uint8Array(nx * nz);
  const walls = new Uint8Array(nx * nz);
  const markEdge = (x0: number, z0: number, x1: number, z1: number): void => {
    const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, z1 - z0) / (cell / 2)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const ix = Math.floor((x0 + (x1 - x0) * t) / cell) - ix0;
      const iz = Math.floor((z0 + (z1 - z0) * t) / cell) - iz0;
      if (ix >= 0 && ix < nx && iz >= 0 && iz < nz) walls[iz * nx + ix] = 1;
    }
  };
  for (let i = 0; i + 8 < tris.length; i += 9) {
    const x0 = tris[i]!;
    const y0 = tris[i + 1]!;
    const z0 = tris[i + 2]!;
    const x1 = tris[i + 3]!;
    const y1 = tris[i + 4]!;
    const z1 = tris[i + 5]!;
    const x2 = tris[i + 6]!;
    const y2 = tris[i + 7]!;
    const z2 = tris[i + 8]!;
    const bx0 = Math.min(x0, x1, x2);
    const bx1 = Math.max(x0, x1, x2);
    const bz0 = Math.min(z0, z1, z2);
    const bz1 = Math.max(z0, z1, z2);
    if (bx1 < minX - cell * 2 || bx0 > maxX + cell * 2 || bz1 < minZ - cell * 2 || bz0 > maxZ + cell * 2) continue;
    const e1x = x1 - x0, e1y = y1 - y0, e1z = z1 - z0;
    const e2x = x2 - x0, e2y = y2 - y0, e2z = z2 - z0;
    const nyl = e1z * e2x - e1x * e2z;
    const len = Math.hypot(e1y * e2z - e1z * e2y, nyl, e1x * e2y - e1y * e2x);
    if (len < 1e-6) continue;
    if (Math.abs(nyl) / len > 0.35) {
      if (nyl <= 0) continue; // downward-facing ceilings do not belong on the floor plan
      const cix0 = Math.max(0, Math.floor(bx0 / cell) - ix0);
      const cix1 = Math.min(nx - 1, Math.floor(bx1 / cell) - ix0);
      const ciz0 = Math.max(0, Math.floor(bz0 / cell) - iz0);
      const ciz1 = Math.min(nz - 1, Math.floor(bz1 / cell) - iz0);
      const d = (z1 - z2) * (x0 - x2) + (x2 - x1) * (z0 - z2);
      if (Math.abs(d) < 1e-9) continue;
      for (let iz = ciz0; iz <= ciz1; iz++) {
        for (let ix = cix0; ix <= cix1; ix++) {
          const cx = (ix + ix0 + 0.5) * cell;
          const cz = (iz + iz0 + 0.5) * cell;
          const a = (z1 - z2) * (cx - x2) + (x2 - x1) * (cz - z2);
          const b = (z2 - z0) * (cx - x2) + (x0 - x2) * (cz - z2);
          const c = d - a - b;
          if ((a >= 0 && b >= 0 && c >= 0) || (a <= 0 && b <= 0 && c <= 0)) floors[iz * nx + ix] = 1;
        }
      }
    } else {
      markEdge(x0, z0, x1, z1);
      markEdge(x1, z1, x2, z2);
      markEdge(x2, z2, x0, z0);
    }
  }
  const mergeRuns = (grid: Uint8Array, skip: Uint8Array | null): Rect[] => {
    const out: Rect[] = [];
    for (let iz = 0; iz < nz; iz++) {
      let start = -1;
      for (let ix = 0; ix <= nx; ix++) {
        const on = ix < nx && grid[iz * nx + ix] === 1 && !(skip && skip[iz * nx + ix] === 1);
        if (on && start < 0) start = ix;
        if (!on && start >= 0) {
          out.push({ minx: (ix0 + start) * cell, minz: (iz0 + iz) * cell, w: (ix - start) * cell, h: cell });
          start = -1;
        }
      }
    }
    return out;
  };
  return { floors: mergeRuns(floors, null), obstacles: mergeRuns(walls, floors), minX, maxX, minZ, maxZ };
}

export class Radar {
  private readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D | null;
  private readonly dpr: number;
  private readonly floors: Rect[] = [];
  private readonly obstacles: Rect[] = [];
  private readonly center: { x: number; z: number };
  private readonly halfExtent: number;
  private readonly sites: { letter: string; x: number; z: number }[] = [];
  private readonly siteRects: Record<string, { minx: number; minz: number; maxx: number; maxz: number }>;

  constructor(root: HTMLElement, map: MapData) {
    this.root = document.createElement('div');
    this.root.id = 'radar';
    this.root.className = 'radar';
    this.canvas = document.createElement('canvas');
    this.canvas.id = 'radar-canvas';
    this.canvas.className = 'radar-canvas';
    this.canvas.width = SIZE;
    this.canvas.height = SIZE;
    this.canvas.style.width = `${SIZE}px`;
    this.canvas.style.height = `${SIZE}px`;
    this.root.appendChild(this.canvas);
    root.appendChild(this.root);
    this.dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, 2);
    this.canvas.width = Math.round(SIZE * this.dpr);
    this.canvas.height = Math.round(SIZE * this.dpr);
    this.ctx = this.canvas.getContext('2d');

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const s of map.solids) {
      const w = s.max.x - s.min.x;
      const h = s.max.z - s.min.z;
      if (w <= 0 || h <= 0) continue;
      if (s.kind === 'ramp' || s.max.y <= 32) {
        this.floors.push({ minx: s.min.x, minz: s.min.z, w, h });
      } else {
        this.obstacles.push({ minx: s.min.x, minz: s.min.z, w, h });
      }
      if (s.min.x < minX) minX = s.min.x;
      if (s.max.x > maxX) maxX = s.max.x;
      if (s.min.z < minZ) minZ = s.min.z;
      if (s.max.z > maxZ) maxZ = s.max.z;
    }
    if (!Number.isFinite(minX)) {
      // BSP maps have no blockout solids; draw their floor/wall footprint.
      const fp = brushRadarFootprint(map);
      if (fp) {
        this.floors.push(...fp.floors);
        this.obstacles.push(...fp.obstacles);
        minX = fp.minX;
        maxX = fp.maxX;
        minZ = fp.minZ;
        maxZ = fp.maxZ;
      }
    }
    if (!Number.isFinite(minX)) {
      minX = -2000;
      maxX = 2000;
      minZ = -2000;
      maxZ = 2000;
    }
    this.center = { x: (minX + maxX) / 2, z: (minZ + maxZ) / 2 };
    this.halfExtent = Math.max((maxX - minX) / 2, (maxZ - minZ) / 2) + 80;
    this.siteRects = map.bombsites ?? {};
    for (const key of ['a', 'b'] as const) {
      const r = map.bombsites?.[key];
      if (r) this.sites.push({ letter: key.toUpperCase(), x: (r.minx + r.maxx) / 2, z: (r.minz + r.maxz) / 2 });
    }
  }

  render(snapshot: Snapshot, localId: number, viewYawDeg?: number): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const m = radarMarkers(snapshot, localId);
    const cx = SIZE / 2;
    const cy = SIZE / 2;
    const R = SIZE / 2 - 2;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, SIZE, SIZE);

    const anchor = m.self ?? m.teammates[0] ?? null;
    const px = anchor?.x ?? this.center.x;
    const pz = anchor?.z ?? this.center.z;
    const label = m.self?.yaw ?? 0;
    const yaw = viewYawDeg !== undefined && Number.isFinite(viewYawDeg) ? viewYawDeg : label;
    const yawRad = (yaw * Math.PI) / 180;
    const scale = R / this.halfExtent;
    const cos = Math.cos(yawRad);
    const sin = Math.sin(yawRad);
    const project = (x: number, z: number): [number, number] => {
      const dx = x - px;
      const dz = z - pz;
      return [cx + (dx * cos - dz * sin) * scale, cy + (dx * sin + dz * cos) * scale];
    };

    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = '#101922';
    ctx.fillRect(0, 0, SIZE, SIZE);

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(yawRad);
    ctx.scale(scale, scale);
    ctx.translate(-px, -pz);
    ctx.fillStyle = '#6f624a';
    for (const r of this.floors) ctx.fillRect(r.minx, r.minz, r.w, r.h);
    ctx.fillStyle = '#2f3d4e';
    for (const r of this.obstacles) ctx.fillRect(r.minx, r.minz, r.w, r.h);
    ctx.fillStyle = 'rgba(240, 168, 60, 0.14)';
    for (const key of Object.keys(this.siteRects)) {
      const rect = this.siteRects[key];
      if (rect) ctx.fillRect(rect.minx, rect.minz, rect.maxx - rect.minx, rect.maxz - rect.minz);
    }
    ctx.restore();

    // Smoke and fire dots.
    for (const sm of m.smokes) {
      const [x, y] = project(sm.x, sm.z);
      ctx.fillStyle = 'rgba(205, 212, 220, 0.55)';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    }
    for (const f of m.fires) {
      const [x, y] = project(f.x, f.z);
      ctx.fillStyle = 'rgba(255, 122, 32, 0.8)';
      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Site letters.
    ctx.font = 'bold 12px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const s of this.sites) {
      const [x, y] = project(s.x, s.z);
      ctx.fillStyle = 'rgba(240, 200, 120, 0.85)';
      ctx.fillText(s.letter, x, y);
    }

    // Teammates.
    for (const t of m.teammates) {
      const [x, y] = project(t.x, t.z);
      ctx.globalAlpha = t.alive ? 1 : 0.4;
      ctx.fillStyle = t.team === 'raiders' ? RAIDER_COLOR : WARDEN_COLOR;
      ctx.beginPath();
      ctx.arc(x, y, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Spotted enemies only.
    for (const e of m.enemies) {
      const [x, y] = project(e.x, e.z);
      ctx.globalAlpha = e.alive ? 1 : 0.45;
      ctx.fillStyle = ENEMY_COLOR;
      ctx.beginPath();
      ctx.arc(x, y, 3.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // Bomb carrier ring (both teams) and planted Charge.
    if (m.bomb.carrier) {
      const [x, y] = project(m.bomb.carrier.x, m.bomb.carrier.z);
      ctx.strokeStyle = '#ffd400';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (m.bomb.planted) {
      const [x, y] = project(m.bomb.planted.x, m.bomb.planted.z);
      const pulse = 0.65 + 0.35 * Math.abs(Math.sin(Date.now() / 220));
      ctx.globalAlpha = pulse;
      ctx.fillStyle = ENEMY_COLOR;
      ctx.beginPath();
      ctx.moveTo(x, y - 6);
      ctx.lineTo(x + 6, y);
      ctx.lineTo(x, y + 6);
      ctx.lineTo(x - 6, y);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    // Self arrow at the centre, always pointing up (player-up rotation).
    ctx.save();
    ctx.translate(cx, cy);
    ctx.beginPath();
    ctx.moveTo(0, -7);
    ctx.lineTo(5, 5.5);
    ctx.lineTo(0, 2.8);
    ctx.lineTo(-5, 5.5);
    ctx.closePath();
    ctx.fillStyle = '#f2f7ff';
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.75)';
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.restore();
    ctx.restore();

    ctx.strokeStyle = 'rgba(147, 164, 184, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.stroke();
  }

  dispose(): void {
    this.root.remove();
  }
}
