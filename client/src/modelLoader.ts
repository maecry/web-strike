import type * as THREE from 'three';
import {
  classifyClips,
  decodeMdlClips,
  remapClipsRaw,
  type MdlAnimModel,
  type ModelAnimations,
} from './render/anim';
import { MDLLoader } from './vendor/source-model/MDLLoader.js';
import { SourceModelLoader } from './vendor/source-model/SourceModelLoader.js';
export interface SourceModelStats {
  meshes: number;
  triangles: number;
  bones: number;
}
export interface LoadedSourceModel {
  group: THREE.Group;
  bones: THREE.Bone[];
  stats: SourceModelStats;
  /** Decoded CS:GO viewmodel clips in viewmodel camera space; absent if none. */
  animations?: ModelAnimations;
}
interface RawSourceModel {
  group: THREE.Group;
  bones: THREE.Bone[];
  mdl: unknown;
}
export interface LoadSourceModelOptions {
  /** Decode the real idle/fire/reload/draw/inspect clips from the model's `.ani` block. */
  animations?: boolean;
  /** Separate animation-model URL base (knife `*_anim` MDL/ANI) mapped onto this viewmodel. */
  animSourceUrl?: string;
}

// MDLLoader uses `quaternion`; the animation decoder uses `quat`.
function toAnimMdl(parsed: {
  bones: { name: string; parent: number; pos: THREE.Vector3; quaternion: THREE.Quaternion }[];
  animDescriptions: {
    name: string;
    fps: number;
    flags: number;
    numframes: number;
    animblock: number;
    animindex: number;
    sectionindex?: number;
    sectionframes?: number;
  }[];
  header: { localanimindex: number; animblockindex: number };
  buffer: ArrayBuffer;
}): MdlAnimModel {
  return {
    bones: parsed.bones.map((b) => ({
      name: b.name,
      parent: b.parent,
      pos: b.pos.clone(),
      quat: b.quaternion.clone(),
    })),
    animDescriptions: parsed.animDescriptions.map((a) => ({
      name: a.name,
      fps: a.fps,
      flags: a.flags,
      numframes: a.numframes,
      animblock: a.animblock,
      animindex: a.animindex,
      sectionindex: a.sectionindex,
      sectionframes: a.sectionframes,
    })),
    header: {
      localanimindex: parsed.header.localanimindex,
      animblockindex: parsed.header.animblockindex,
    },
    buffer: parsed.buffer,
  };
}

async function fetchBuffer(url: string): Promise<ArrayBuffer | null> {
  try {
    const res = await fetch(url);
    return res.ok ? await res.arrayBuffer() : null;
  } catch {
    return null;
  }
}

/** Loads a Source MDL/VVD/VTX bundle plus its VMT/VTF materials from a public URL base. */
export function loadSourceModel(baseUrl: string, options: LoadSourceModelOptions = {}): Promise<LoadedSourceModel> {
  return new Promise((resolve, reject) => {
    new SourceModelLoader().load(
      baseUrl,
      (raw: RawSourceModel) => {
        const { group, bones } = raw;
        let meshes = 0;
        let triangles = 0;
        group.updateMatrixWorld(true);
        group.traverse((object: THREE.Object3D) => {
          const mesh = object as THREE.Mesh;
          if (!mesh.isMesh) return;
          meshes += 1;
          const geometry = mesh.geometry;
          if (geometry.index) triangles += Math.floor(geometry.index.count / 3);
          else if (geometry.attributes.position) triangles += Math.floor(geometry.attributes.position.count / 3);
        });
        const finish = (animations?: ModelAnimations): void =>
          resolve({ group, bones, stats: { meshes, triangles, bones: bones.length }, animations });
        if (!options.animations) {
          finish();
          return;
        }
        const run = async (): Promise<ModelAnimations | undefined> => {
          const viewAnim = toAnimMdl(raw.mdl as Parameters<typeof toAnimMdl>[0]);
          const target = viewAnim.bones;
          if (options.animSourceUrl) {
            const [animMdlBuf, ani] = await Promise.all([
              fetchBuffer(`${options.animSourceUrl}.mdl`),
              fetchBuffer(`${options.animSourceUrl}.ani`),
            ]);
            if (!animMdlBuf) return undefined;
            const Parser = MDLLoader as unknown as { new (): { parse(buffer: ArrayBuffer): unknown } };
            const animMdl = toAnimMdl(new Parser().parse(animMdlBuf) as Parameters<typeof toAnimMdl>[0]);
            const rawClips = decodeMdlClips(animMdl, ani);
            return classifyClips(remapClipsRaw(rawClips, animMdl.bones, target));
          }
          const ani = await fetchBuffer(`${baseUrl}.ani`);
          const rawClips = decodeMdlClips(viewAnim, ani);
          return classifyClips(remapClipsRaw(rawClips, target, target));
        };
        run().then(
          (animations) => finish(animations),
          () => finish(undefined),
        );
      },
      undefined,
      (err: unknown) => reject(err instanceof Error ? err : new Error(String(err))),
    );
  });
}
