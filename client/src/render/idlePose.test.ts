import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { decodeFrameAnimConstant, normalizeIdlePose } from './idlePose';

function identityQuat48s(view: DataView, off: number): void {
  // Quat48S: index bits 0, three stored components (0, 0, 0) around 16384, derived w = +1.
  view.setUint16(off, 0x4000, true);
  view.setUint16(off + 2, 0x4000, true);
  view.setUint16(off + 4, 0x4000, true);
}

describe('frameanim idle decoding', () => {
  it('reads constant raw position and rotation overrides and leaves unflagged bones at rest', () => {
    const nb = 3;
    const base = 0;
    const dataStart = 24 + nb;
    const bytes = new Uint8Array(dataStart + 6 + 6 + 6 + 4);
    const view = new DataView(bytes.buffer);
    view.setInt32(base, dataStart, true);
    view.setInt32(base + 4, 100, true);
    view.setInt32(base + 8, 0, true);
    view.setUint8(base + 24, 0x41); // bone 0: RAW_POS | CONST_ROT2
    view.setUint8(base + 25, 0x00);
    view.setUint8(base + 26, 0x40); // bone 2: CONST_ROT2
    identityQuat48s(view, dataStart);
    view.setUint16(dataStart + 6, 0x3c00, true); // 1.0
    view.setUint16(dataStart + 8, 0x4000, true); // 2.0
    view.setUint16(dataStart + 10, 0xbc00, true); // -1.0
    identityQuat48s(view, dataStart + 12);

    const rest = [1, 2, 3].map((x) => ({ pos: new THREE.Vector3(x, x, x), quat: new THREE.Quaternion() }));
    const pose = decodeFrameAnimConstant(view, base, rest);
    expect(pose).not.toBeNull();
    expect(pose![0]!.pos.toArray()).toEqual([1, 2, -1]);
    expect(pose![0]!.quat.w).toBeCloseTo(1, 5);
    expect(pose![1]!.pos.toArray()).toEqual([2, 2, 2]);
    expect(pose![2]!.pos.toArray()).toEqual([3, 3, 3]);
    expect(pose![0]!.pos).not.toBe(rest[0]!.pos);
    expect(decodeFrameAnimConstant(view, 0, rest)?.length).toBe(3);
  });

  it('returns null when there is no constant frameanim block', () => {
    const view = new DataView(new ArrayBuffer(64));
    const rest = [{ pos: new THREE.Vector3(), quat: new THREE.Quaternion() }];
    expect(decodeFrameAnimConstant(view, 0, rest)).toBeNull();
  });
});

describe('idle pose re-anchoring', () => {
  it('keeps the gun anchor at rest while placing the hand relative to it in idle space', () => {
    const bones = [
      { name: 'v_weapon.gun_parent', parent: -1 },
      { name: 'v_weapon.Hand', parent: 0 },
    ];
    const rest = [
      { pos: new THREE.Vector3(0, 0, 0), quat: new THREE.Quaternion() },
      { pos: new THREE.Vector3(10, 0, 0), quat: new THREE.Quaternion() },
    ];
    const idleAnchorQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    const idle = [
      { pos: new THREE.Vector3(5, 2, 0), quat: idleAnchorQuat },
      { pos: new THREE.Vector3(0, 3, 0), quat: new THREE.Quaternion() },
    ];
    const out = normalizeIdlePose(rest, idle, bones);
    expect(out).not.toBeNull();
    expect(out![0]!.pos.toArray().map((v) => +v.toFixed(4))).toEqual([0, 0, 0]);
    expect(out![0]!.quat.angleTo(new THREE.Quaternion())).toBeCloseTo(0, 5);
    expect(out![1]!.pos.toArray().map((v) => +v.toFixed(4))).toEqual([0, 3, 0]);
    expect(normalizeIdlePose(rest, idle, [{ name: 'no_anchor', parent: -1 }, bones[1]!])).toBeNull();
  });
});
