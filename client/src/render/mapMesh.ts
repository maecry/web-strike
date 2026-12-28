// Renders the shared siesta map as one merged BufferGeometry per material key.
// Solids become world-tiled or local-UV boxes/ramps with baked vertex colours
// (base gradient, covered cooling, zone tint, per-solid jitter); decorative
// props are built as real meshes by mapProps.ts. No shadow maps are used.
import * as THREE from 'three';
import type { BrushRenderGroup, MapData, Solid } from '../sim/world';
import { addProp, type PropDef } from './mapProps';
import {
  LOCAL_UV,
  MAP_TILE_UNITS,
  MATERIAL_TILES,
  MeshBuckets,
  PALETTE,
  hash01,
  overheadBoxes,
  shade,
  worldUV,
  type Box3,
  type ColorFn,
  type P3,
} from './mapShading';

export interface Manifest {
  materials: Record<string, string>;
  operators: Record<string, string>;
  particles?: Record<string, string>;
  radar?: { iconUrl?: string };
  /** Optional per-material world tile size in Source units (overrides MATERIAL_TILES). */
  materialTiles?: Record<string, number>;
}

export interface MapProp extends PropDef {
  min: [number, number, number];
  max: [number, number, number];
  material: string;
}

export type RenderMapData = MapData & { props?: MapProp[] };

export { MAP_TILE_UNITS, MATERIAL_TILES };
export const SAND_FALLBACK = 0xd9b36c;

function solidBox(s: Solid): Box3 {
  return { x0: s.min.x, x1: s.max.x, y0: s.min.y, y1: s.max.y, z0: s.min.z, z1: s.max.z };
}

function solidColorFn(s: Solid, covers: Box3[]): ColorFn {
  const jitter = 0.96 + hash01(s.id) * 0.08;
  const isWall = s.id.startsWith('wall_');
  const isFloor = s.id.startsWith('floor_');
  const isCeiling = s.id.startsWith('ceiling_');
  const tint: [number, number, number] = isWall ? [jitter * 1.0, jitter * 0.99, jitter * 0.97] : [jitter, jitter, jitter];
  const refY = isWall ? -64 : isFloor || isCeiling ? s.min.y : s.min.y;
  const span = isWall ? 160 : isFloor ? 64 : 110;
  return (p, n) =>
    shade(p, n, {
      tint,
      refY,
      span,
      flat: isFloor || s.kind === 'ramp',
      covers,
    });
}

function addRamp(buckets: MeshBuckets, s: Solid, tile: number, color: ColorFn): void {
  const rampHeight = (x: number, z: number): number =>
    s.axis === 'x' ? s.ymin + ((x - s.min.x) / (s.max.x - s.min.x)) * (s.ymax - s.ymin) : s.ymin + ((z - s.min.z) / (s.max.z - s.min.z)) * (s.ymax - s.ymin);
  const h00 = rampHeight(s.min.x, s.min.z);
  const h10 = rampHeight(s.max.x, s.min.z);
  const h11 = rampHeight(s.max.x, s.max.z);
  const h01 = rampHeight(s.min.x, s.max.z);
  const base = Math.min(s.min.y, s.ymin, s.ymax);
  const P = (x: number, y: number, z: number): P3 => ({ x, y, z });
  const p00 = P(s.min.x, h00, s.min.z);
  const p10 = P(s.max.x, h10, s.min.z);
  const p11 = P(s.max.x, h11, s.max.z);
  const p01 = P(s.min.x, h01, s.max.z);
  const b00 = P(s.min.x, base, s.min.z);
  const b10 = P(s.max.x, base, s.min.z);
  const b11 = P(s.max.x, base, s.max.z);
  const b01 = P(s.min.x, base, s.max.z);
  const uv = worldUV(tile);
  const mat = s.material;
  buckets.quad(mat, p00, p10, p11, p01, P(0, 1, 0), uv, color);
  buckets.quad(mat, b00, b10, p10, p00, P(0, 0, -1), uv, color);
  buckets.quad(mat, b10, b11, p11, p10, P(1, 0, 0), uv, color);
  buckets.quad(mat, b11, b01, p01, p11, P(0, 0, 1), uv, color);
  buckets.quad(mat, b01, b00, p00, p01, P(-1, 0, 0), uv, color);
  buckets.quad(mat, b00, b01, b11, b10, P(0, -1, 0), uv, color);
}

/** Adds BSP world render groups (one merged mesh per material/texture). */
function addBrushMeshes(group: THREE.Group, render: BrushRenderGroup[], loader: THREE.TextureLoader): void {
  const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  white.needsUpdate = true;
  const configure = (texture: THREE.Texture, srgb: boolean): void => {
    texture.flipY = false;
    texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    texture.wrapS = THREE.RepeatWrapping;
    texture.wrapT = THREE.RepeatWrapping;
  };
  render.forEach((bucket, i) => {
    if (bucket.pos.length === 0) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(bucket.pos, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(bucket.nor, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(bucket.uv, 2));
    const blended = Boolean(bucket.tex2);
    if (blended) {
      const alpha = bucket.alpha && bucket.alpha.length === bucket.pos.length / 3 ? bucket.alpha : new Array(bucket.pos.length / 3).fill(0);
      geometry.setAttribute('aBlend', new THREE.Float32BufferAttribute(alpha, 1));
    }
    geometry.computeBoundingSphere();
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    if (bucket.cutout) material.alphaTest = 0.5;
    const texture = loader.load(
      bucket.tex,
      (loaded) => {
        configure(loaded, true);
        loaded.needsUpdate = true;
      },
      undefined,
      () => {
        if (material.map !== texture) return;
        material.map = null;
        material.color.setHex(SAND_FALLBACK);
        material.needsUpdate = true;
        console.warn(`mapMesh: failed to load brush texture "${bucket.tex}", using sand fallback`);
      },
    );
    configure(texture, true);
    material.map = texture;
    if (blended) {
      const tex2 = loader.load(
        bucket.tex2!,
        (loaded) => {
          configure(loaded, true);
          loaded.needsUpdate = true;
        },
        undefined,
        () => {
          uniforms.uMap2.value = white;
        },
      );
      configure(tex2, true);
      const blend = bucket.blend
        ? loader.load(
            bucket.blend,
            (loaded) => {
              configure(loaded, false);
              loaded.needsUpdate = true;
            },
            undefined,
            () => {
              uniforms.uHasBlendMod.value = 0;
            },
          )
        : white;
      if (blend !== white) configure(blend, false);
      const uniforms: { uMap2: { value: THREE.Texture }; uBlendMod: { value: THREE.Texture }; uHasBlendMod: { value: number } } = {
        uMap2: { value: tex2 },
        uBlendMod: { value: blend },
        uHasBlendMod: { value: bucket.blend ? 1 : 0 },
      };
      material.onBeforeCompile = (shader) => {
        shader.uniforms.uMap2 = uniforms.uMap2;
        shader.uniforms.uBlendMod = uniforms.uBlendMod;
        shader.uniforms.uHasBlendMod = uniforms.uHasBlendMod;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute float aBlend;\nvarying float vBlend;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBlend = aBlend;');
        shader.fragmentShader = shader.fragmentShader
          .replace(
            '#include <common>',
            '#include <common>\nuniform sampler2D uMap2;\nuniform sampler2D uBlendMod;\nuniform float uHasBlendMod;\nvarying float vBlend;',
          )
          .replace(
            '#include <map_fragment>',
            `#ifdef USE_MAP
	vec4 sampledDiffuseColor = texture2D( map, vMapUv );
	vec4 layer2 = texture2D( uMap2, vMapUv );
	float blendMod = mix( 1.0, texture2D( uBlendMod, vMapUv ).r, uHasBlendMod );
	sampledDiffuseColor.rgb = mix( sampledDiffuseColor.rgb, layer2.rgb, clamp( vBlend * blendMod, 0.0, 1.0 ) );
	diffuseColor *= sampledDiffuseColor;
#endif`,
          );
      };
      material.customProgramCacheKey = () => 'brush-wvt';
    }
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = blended ? `brush-wvt-${i}` : `brush-${i}`;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
  });
}

/**
 * Builds the textured siesta map group: one Lambert mesh per material key,
 * merged from all solid boxes/ramps and decorative prop meshes of that key,
 * with vertex colours for baked AO/tint and a fixed no-shadow material palette.
 */
export function buildMapMesh(map: MapData, manifest: Manifest, loader: THREE.TextureLoader): THREE.Group {
  const group = new THREE.Group();
  group.name = 'siesta-map';
  if (map.brush?.render?.length) addBrushMeshes(group, map.brush.render, loader);
  const buckets = new MeshBuckets();
  const warned = new Set<string>();
  const renderMap = map as RenderMapData;
  const tileFor = (key: string): number => manifest.materialTiles?.[key] ?? MATERIAL_TILES[key] ?? MAP_TILE_UNITS;
  const covers = overheadBoxes(map.solids);

  for (const solid of map.solids) {
    if (!solid.material) continue;
    const tile = tileFor(solid.material);
    const color = solidColorFn(solid, covers);
    if (solid.kind === 'ramp') {
      addRamp(buckets, solid, tile, color);
      continue;
    }
    const b = solidBox(solid);
    buckets.box(solid.material, b, tile, LOCAL_UV.has(solid.material), color);
    // Boundary walls get a darker crown cap band so wall tops read as cut stone.
    if (solid.name === 'Wall') {
      const capColor = solidColorFn({ ...solid, id: `${solid.id}_cap` }, covers);
      const cap: Box3 = { x0: b.x0 - 3, x1: b.x1 + 3, y0: b.y1 - 24, y1: b.y1 + 2, z0: b.z0 - 3, z1: b.z1 + 3 };
      buckets.box('stone_wall', cap, tileFor('stone_wall'), false, (p, n) => {
        const c = capColor(p, n);
        return [c[0] * 0.74, c[1] * 0.72, c[2] * 0.68];
      });
    }
  }
  for (const prop of renderMap.props ?? []) {
    addProp({ buckets, tileFor, covers }, prop);
  }

  for (const [key, b] of buckets.buckets) {
    if (b.pos.length === 0) continue;
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    merged.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
    merged.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    merged.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
    merged.computeBoundingSphere();
    merged.name = `map-${key}`;
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true });
    const url = manifest.materials?.[key];
    if (!url) {
      if (PALETTE[key] !== undefined) {
        // Synthetic palette buckets carry their colour in vertex colours.
        if (key === 'lamp_glow') material.emissive = new THREE.Color(0x8a5a16);
      } else {
        material.color.setHex(SAND_FALLBACK);
        if (!warned.has(key)) {
          warned.add(key);
          console.warn(`mapMesh: manifest has no texture for material "${key}", using sand fallback`);
        }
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
