import type * as THREE from 'three';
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
}

/** Loads a Source MDL/VVD/VTX bundle plus its VMT/VTF materials from a public URL base. */
export function loadSourceModel(baseUrl: string): Promise<LoadedSourceModel> {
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
        resolve({ group, bones, stats: { meshes, triangles, bones: bones.length } });
      },
      undefined,
      (err: unknown) => reject(err instanceof Error ? err : new Error(String(err))),
    );
  });
}
