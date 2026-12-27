// Renders the shared siesta map as one merged BufferGeometry per material key.
// Boxes become world-aligned-UV boxes; ramps become wedges (sloped top + four
// sides + bottom). Props are decorative boxes using the same material lookup.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { MapData, Solid } from '../sim/world';

export interface Manifest {
  materials: Record<string, string>;
  operators: Record<string, string>;
  particles?: Record<string, string>;
  radar?: { iconUrl?: string };
  /** Optional per-material world tile size in Source units (default 128). */
  materialTiles?: Record<string, number>;
}

export interface MapProp {
  kind?: string;
  name?: string;
  min: [number, number, number];
  max: [number, number, number];
  material: string;
}

export type RenderMapData = MapData & { props?: MapProp[] };

export const MAP_TILE_UNITS = 128;
export const SAND_FALLBACK = 0xd9b36c;

interface P3 {
  x: number;
  y: number;
  z: number;
}

// World-aligned planar UVs: horizontal faces use (x, z), x-facing (z, y), z-facing (x, y).
function applyWorldUVs(geometry: THREE.BufferGeometry, tile: number): void {
  const pos = geometry.attributes.position;
  const norm = geometry.attributes.normal;
  const uv = geometry.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const nx = Math.abs(norm.getX(i));
    const ny = Math.abs(norm.getY(i));
    const nz = Math.abs(norm.getZ(i));
    if (ny >= nx && ny >= nz) uv.setXY(i, x / tile, z / tile);
    else if (nx >= nz) uv.setXY(i, z / tile, y / tile);
    else uv.setXY(i, x / tile, y / tile);
  }
  uv.needsUpdate = true;
}

function boxGeometry(min: P3, max: P3, tile: number): THREE.BufferGeometry {
  const geometry = new THREE.BoxGeometry(max.x - min.x, max.y - min.y, max.z - min.z);
  geometry.translate((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
  const nonIndexed = geometry.toNonIndexed();
  geometry.dispose();
  applyWorldUVs(nonIndexed, tile);
  return nonIndexed;
}

function rampHeight(s: Solid, x: number, z: number): number {
  if (s.axis === 'x') return s.ymin + ((x - s.min.x) / (s.max.x - s.min.x)) * (s.ymax - s.ymin);
  return s.ymin + ((z - s.min.z) / (s.max.z - s.min.z)) * (s.ymax - s.ymin);
}

function pushQuad(positions: number[], normals: number[], a: P3, b: P3, c: P3, d: P3, hint: P3): void {
  let n = cross(b, a, c);
  if (n.x * hint.x + n.y * hint.y + n.z * hint.z < 0) {
    const tmp = b;
    b = d;
    d = tmp;
    n = cross(b, a, c);
  }
  const len = Math.hypot(n.x, n.y, n.z) || 1;
  const nx = n.x / len;
  const ny = n.y / len;
  const nz = n.z / len;
  for (const p of [a, b, c, a, c, d]) {
    positions.push(p.x, p.y, p.z);
    normals.push(nx, ny, nz);
  }
}

function cross(a: P3, o: P3, c: P3): P3 {
  const ux = a.x - o.x;
  const uy = a.y - o.y;
  const uz = a.z - o.z;
  const vx = c.x - o.x;
  const vy = c.y - o.y;
  const vz = c.z - o.z;
  return { x: uy * vz - uz * vy, y: uz * vx - ux * vz, z: ux * vy - uy * vx };
}

function rampGeometry(s: Solid, tile: number): THREE.BufferGeometry {
  const h00 = rampHeight(s, s.min.x, s.min.z);
  const h10 = rampHeight(s, s.max.x, s.min.z);
  const h11 = rampHeight(s, s.max.x, s.max.z);
  const h01 = rampHeight(s, s.min.x, s.max.z);
  const base = Math.min(s.min.y, s.ymin, s.ymax);
  const p00 = { x: s.min.x, y: h00, z: s.min.z };
  const p10 = { x: s.max.x, y: h10, z: s.min.z };
  const p11 = { x: s.max.x, y: h11, z: s.max.z };
  const p01 = { x: s.min.x, y: h01, z: s.max.z };
  const b00 = { x: s.min.x, y: base, z: s.min.z };
  const b10 = { x: s.max.x, y: base, z: s.min.z };
  const b11 = { x: s.max.x, y: base, z: s.max.z };
  const b01 = { x: s.min.x, y: base, z: s.max.z };

  const positions: number[] = [];
  const normals: number[] = [];
  pushQuad(positions, normals, p00, p10, p11, p01, { x: 0, y: 1, z: 0 }); // sloped top
  pushQuad(positions, normals, b00, b10, p10, p00, { x: 0, y: 0, z: -1 }); // -Z side
  pushQuad(positions, normals, b10, b11, p11, p10, { x: 1, y: 0, z: 0 }); // +X side
  pushQuad(positions, normals, b11, b01, p01, p11, { x: 0, y: 0, z: 1 }); // +Z side
  pushQuad(positions, normals, b01, b00, p00, p01, { x: -1, y: 0, z: 0 }); // -X side
  pushQuad(positions, normals, b00, b01, b11, b10, { x: 0, y: -1, z: 0 }); // bottom

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  const uvs = new Float32Array((positions.length / 3) * 2);
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  applyWorldUVs(geometry, tile);
  return geometry;
}

function addGeometry(buckets: Map<string, THREE.BufferGeometry[]>, material: string, geometry: THREE.BufferGeometry): void {
  const list = buckets.get(material);
  if (list) list.push(geometry);
  else buckets.set(material, [geometry]);
}

/**
 * Builds the textured siesta map group: one Lambert mesh per material key,
 * merged from all solid boxes/ramps and decorative props of that key.
 */
export function buildMapMesh(map: MapData, manifest: Manifest, loader: THREE.TextureLoader): THREE.Group {
  const group = new THREE.Group();
  group.name = 'siesta-map';
  const buckets = new Map<string, THREE.BufferGeometry[]>();
  const warned = new Set<string>();
  const renderMap = map as RenderMapData;
  const tileFor = (key: string): number => manifest.materialTiles?.[key] ?? MAP_TILE_UNITS;

  for (const solid of map.solids) {
    if (!solid.material) continue;
    const tile = tileFor(solid.material);
    const geometry = solid.kind === 'ramp' ? rampGeometry(solid, tile) : boxGeometry(solid.min, solid.max, tile);
    addGeometry(buckets, solid.material, geometry);
  }
  for (const prop of renderMap.props ?? []) {
    if (!prop.material) continue;
    const min = { x: prop.min[0], y: prop.min[1], z: prop.min[2] };
    const max = { x: prop.max[0], y: prop.max[1], z: prop.max[2] };
    addGeometry(buckets, prop.material, boxGeometry(min, max, tileFor(prop.material)));
  }

  for (const [key, geoms] of buckets) {
    const merged = geoms.length === 1 ? geoms[0] : mergeGeometries(geoms, false);
    if (geoms.length > 1) for (const g of geoms) g.dispose();
    if (!merged) throw new Error(`mapMesh: failed to merge geometry for material "${key}"`);
    merged.name = `map-${key}`;
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    const url = manifest.materials?.[key];
    if (!url) {
      material.color.setHex(SAND_FALLBACK);
      if (!warned.has(key)) {
        warned.add(key);
        console.warn(`mapMesh: manifest has no texture for material "${key}", using sand fallback`);
      }
    } else {
      const texture = loader.load(
        url,
        undefined,
        undefined,
        () => {
          if (material.map !== texture) return;
          material.map = null;
          material.color.setHex(SAND_FALLBACK);
          material.needsUpdate = true;
          console.warn(`mapMesh: failed to load texture for "${key}" (${url}), using sand fallback`);
        },
      );
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      material.map = texture;
    }
    const mesh = new THREE.Mesh(merged, material);
    mesh.name = `map-${key}`;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  }
  return group;
}
