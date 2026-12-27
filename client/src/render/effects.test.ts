import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Snapshot } from '../net/protocol';
import { Effects } from './effects';
import type { Manifest } from './mapMesh';
import type { GameData } from './scene';

const manifest = { particles: {} } as unknown as Manifest;
const weapons = {} as unknown as GameData;
const camera = { position: new THREE.Vector3(0, 64, 300) } as unknown as THREE.PerspectiveCamera;

function smoke(id: number): Snapshot['smokes'][number] {
  return { id, pos: { x: id * 20, y: 0, z: 0 }, radius: 144, owner: 1, startTick: 0, endTick: 1280 };
}

function snapshot(smokes: Snapshot['smokes']): Snapshot {
  return {
    tick: 64,
    ackSeq: 0,
    self: 1,
    phase: 'live',
    phaseEndsAt: 0,
    round: 1,
    scoreRaiders: 0,
    scoreWardens: 0,
    firstTo: 8,
    you: { money: 800, primary: '', secondary: 'sparrow', grenades: [0, 0, 0, 0, 0], hasBomb: false, defuseKit: false, ownedSlots: 0 },
    players: [],
    projectiles: [],
    smokes,
    fires: [],
    bomb: { carrier: 0, planted: false, pos: { x: 0, y: 0, z: 0 }, plantTick: 0, explodeTick: 0, defuser: 0, defuseEndTick: 0, plantProgress: 0, defuseProgress: 0 },
    spotted: [],
    events: [],
  };
}

describe('Effects billboard pool', () => {
  it('retries a dropped smoke once the shared pool frees up', () => {
    const effects = new Effects(new THREE.Scene(), manifest, weapons);
    try {
      const first = [1, 2, 3, 4, 5].map((id) => smoke(id));
      effects.sync(snapshot(first), 1, 1 / 64, camera);
      expect(effects.smokeCount()).toBe(5);
      expect(effects.billboardCount()).toBe(60);

      // 6th smoke exceeds the shared 64-billboard cap (only 4 free): record kept, no billboards.
      effects.sync(snapshot([...first, smoke(6)]), 1, 1 / 64, camera);
      expect(effects.smokeCount()).toBe(6);
      expect(effects.billboardCount()).toBe(60);

      // Drop smoke 1 (its 12 slots free at the end of this sync) ...
      effects.sync(snapshot([2, 3, 4, 5, 6].map((id) => smoke(id))), 1, 1 / 64, camera);
      expect(effects.billboardCount()).toBe(48);
      // ... and the next sync retries the pending smoke and claims them.
      effects.sync(snapshot([2, 3, 4, 5, 6].map((id) => smoke(id))), 1, 1 / 64, camera);
      expect(effects.billboardCount()).toBe(60);
      const smokes = (effects as unknown as { smokes: Map<number, { slots: unknown[] }> }).smokes;
      expect(smokes.get(6)?.slots.length).toBe(12);
      for (const id of [2, 3, 4, 5]) expect(smokes.get(id)?.slots.length).toBe(12);
    } finally {
      effects.dispose();
    }
  });
});
