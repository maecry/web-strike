import { describe, expect, it } from 'vitest';
import {
  DRAW_RISE_S,
  freshViewModelAnim,
  RECOIL_RECOVER_S,
  stepViewModelAnim,
  viewmodelPose,
  viewmodelTransform,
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
