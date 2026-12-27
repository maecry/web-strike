import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  applyArmPose,
  armsOffset,
  DRAW_RISE_S,
  freshViewModelAnim,
  RECOIL_RECOVER_S,
  stepViewModelAnim,
  viewmodelPose,
  viewmodelTransform,
  VIEWMODEL_ARMS_OFFSET,
  VIEWMODEL_POSE,
} from './viewmodel';

const ZERO = { dx: 0, dy: 0 };

describe('viewmodel procedural animation', () => {
  it('has a pose for every weapon id and a default fallback', () => {
    for (const id of ['blade', 'sparrow', 'marauder', 'titan', 'kestrel']) {
      expect(VIEWMODEL_POSE[id]).toBeDefined();
    }
    expect(viewmodelPose('unknown')).toEqual(viewmodelPose(null));
  });

  it('recovers recoil kick in about 0.15 s', () => {
    const anim = freshViewModelAnim();
    anim.kick = 1;
    stepViewModelAnim(anim, RECOIL_RECOVER_S / 2, 0, true, ZERO);
    expect(anim.kick).toBeCloseTo(0.5, 2);
    stepViewModelAnim(anim, RECOIL_RECOVER_S, 0, true, ZERO);
    expect(anim.kick).toBe(0);
  });

  it('decays draw rise over DRAW_RISE_S', () => {
    const anim = freshViewModelAnim();
    anim.rise = 1;
    for (let i = 0; i < 10; i++) stepViewModelAnim(anim, DRAW_RISE_S / 10, 0, true, ZERO);
    expect(anim.rise).toBeCloseTo(0, 6);
  });

  it('advances walk bob only when moving on the ground', () => {
    const moving = freshViewModelAnim();
    stepViewModelAnim(moving, 0.05, 260, true, ZERO);
    expect(moving.bobPhase).toBeGreaterThan(0.5);
    const still = freshViewModelAnim();
    stepViewModelAnim(still, 0.05, 0, true, ZERO);
    expect(still.bobPhase).toBeLessThan(0.1);
    const air = freshViewModelAnim();
    stepViewModelAnim(air, 0.05, 260, false, ZERO);
    expect(air.bobPhase).toBeLessThan(0.1);
  });

  it('sways opposite to look input and settles back', () => {
    const anim = freshViewModelAnim();
    stepViewModelAnim(anim, 0.016, 0, true, { dx: 8, dy: 0 });
    expect(anim.swayY).toBeLessThan(0);
    stepViewModelAnim(anim, 0.016, 0, true, { dx: 0, dy: 6 });
    expect(anim.swayX).toBeGreaterThan(0);
    for (let i = 0; i < 80; i++) stepViewModelAnim(anim, 0.016, 0, true, ZERO);
    expect(Math.abs(anim.swayX)).toBeLessThan(0.01);
    expect(Math.abs(anim.swayY)).toBeLessThan(0.01);
  });

  it('offsets the pose for recoil, reload dip and draw rise', () => {
    const pose = viewmodelPose('sparrow');
    const base = viewmodelTransform(pose, freshViewModelAnim(), 0, true);
    const kick = freshViewModelAnim();
    kick.kick = 1;
    const kicked = viewmodelTransform(pose, kick, 0, true);
    expect(kicked.z).toBeGreaterThan(base.z);
    expect(kicked.rx).toBeLessThan(base.rx);

    const reload = freshViewModelAnim();
    reload.reloadActive = true;
    reload.reloadT = 0.5;
    const dipped = viewmodelTransform(pose, reload, 0, true);
    expect(dipped.y).toBeLessThan(base.y);
    expect(dipped.rx).toBeLessThan(base.rx);

    const rise = freshViewModelAnim();
    rise.rise = 1;
    const raised = viewmodelTransform(pose, rise, 0, true);
    expect(raised.y).toBeLessThan(base.y);
  });
});

function bone(name: string, x: number, y: number, z: number, rz = 0): THREE.Bone {
  const b = new THREE.Bone();
  b.name = name;
  b.position.set(x, y, z);
  b.rotation.z = rz;
  b.updateMatrix();
  return b;
}

function localToRoot(boneObj: THREE.Object3D): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  let cur: THREE.Object3D | null = boneObj;
  while (cur) {
    m.premultiply(cur.matrix);
    cur = cur.parent;
  }
  return m;
}

function expectMatrix(actual: THREE.Matrix4, expected: THREE.Matrix4): void {
  for (let i = 0; i < 16; i++) expect(actual.elements[i]).toBeCloseTo(expected.elements[i]!, 5);
}

describe('viewmodel arms', () => {
  it('offsets the arms per weapon with a shared default', () => {
    expect(armsOffset('unknown')).toEqual(armsOffset(null));
    expect(armsOffset('blade')).not.toEqual(armsOffset(null));
    for (const id of Object.keys(VIEWMODEL_ARMS_OFFSET)) {
      expect(armsOffset(id), id).toHaveLength(3);
      expect(armsOffset(id), id).not.toEqual(armsOffset(null));
    }
  });

  it('gives every knife a pose and an arms target (horizontal knives use their own offset)', () => {
    const knives = [
      'blade',
      'blade_butterfly',
      'blade_karambit',
      'blade_m9',
      'blade_flip',
      'blade_huntsman',
      'blade_falchion',
      'blade_bowie',
      'blade_stiletto',
      'blade_talon',
      'blade_ursus',
      'blade_navaja',
      'blade_gut',
    ];
    for (const id of knives) {
      expect(VIEWMODEL_POSE[id], `pose ${id}`).toBeDefined();
      expect(VIEWMODEL_ARMS_OFFSET[id], `arms offset ${id}`).toBeDefined();
      expect(armsOffset(id), id).toHaveLength(3);
    }
    const horizontal = ['blade_flip', 'blade_falchion', 'blade_stiletto', 'blade_navaja'];
    for (const id of horizontal) {
      expect(armsOffset(id), id).toEqual(armsOffset('blade_flip'));
      expect(armsOffset(id), id).not.toEqual(armsOffset('blade'));
    }
  });

  it('merges arm bones onto the same-named weapon bones and keeps unmatched bones at rest', () => {
    const weapon = new THREE.Group();
    const wRoot = bone('v_weapon', 0, 0, 0);
    const wForearm = bone('v_weapon.Bip01_R_Forearm', 5, 1, -2, 0.3);
    const wHand = bone('v_weapon.Bip01_R_Hand', 10, 0, 0, -0.5);
    wForearm.add(wHand);
    wRoot.add(wForearm);
    weapon.add(wRoot);

    // Arm skeleton in its T-pose bind layout, plus a bone the weapon does not have.
    const aRoot = bone('v_weapon', 0, 0, 0);
    const aForearm = bone('v_weapon.Bip01_R_Forearm', 30, 0, 0, 0.1);
    const aHand = bone('v_weapon.Bip01_R_Hand', 10, 0, 0, 0.2);
    const aSpine = bone('v_weapon.Bip01_Spine', 1, 2, 3, 0.4);
    const aSpine2 = bone('v_weapon.Bip01_Spine2', 4, 0, 0, 0.1);
    aForearm.add(aHand);
    aRoot.add(aForearm);
    aSpine.add(aSpine2);
    const armBones = [aRoot, aForearm, aHand, aSpine, aSpine2];
    const rest = new Map(armBones.map((b) => [b, b.matrix.clone()]));

    expect(applyArmPose(weapon, armBones, rest)).toBe(3);

    expectMatrix(localToRoot(aRoot), new THREE.Matrix4());
    expectMatrix(localToRoot(aForearm), localToRoot(wForearm));
    expectMatrix(localToRoot(aHand), localToRoot(wHand));
    // Unmatched arm bones are left in their bind offsets.
    expect(aSpine.position.toArray()).toEqual([1, 2, 3]);
    expectMatrix(localToRoot(aSpine2), rest.get(aSpine)!.clone().multiply(rest.get(aSpine2)!));
  });
});
