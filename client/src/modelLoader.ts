import type * as THREE from 'three';
import { applyIdlePose } from './render/idlePose';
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
}
interface RawSourceModel {
  group: THREE.Group;
  bones: THREE.Bone[];
  mdl: unknown;
}
export interface LoadSourceModelOptions {
  /** Bake the viewmodel MDL's idle grip pose from its external `.ani` block into the skeleton. */
  idlePose?: boolean;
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
        const finish = (): void => resolve({ group, bones, stats: { meshes, triangles, bones: bones.length } });
        if (!options.idlePose) {
          finish();
          return;
        }
        fetch(`${baseUrl}.ani`)
          .then((res) => (res.ok ? res.arrayBuffer() : null))
          .catch(() => null)
          .then((ani) => {
            const mdl = raw.mdl as Parameters<typeof applyIdlePose>[0];
            const ok = applyIdlePose(mdl, ani);
            if (ok) {
              // applyIdlePose updated the parsed MDL bones; mirror them onto the Three bones.
              for (let i = 0; i < bones.length; i++) {
                bones[i]!.position.copy(mdl.bones[i]!.pos);
                bones[i]!.quaternion.copy(mdl.bones[i]!.quaternion);
                bones[i]!.updateMatrix();
              }
            }
            group.updateMatrixWorld(true);
            finish();
          });
      },
      undefined,
      (err: unknown) => reject(err instanceof Error ? err : new Error(String(err))),
    );
  });
}
