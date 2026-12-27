import { describe, expect, it } from 'vitest';
import {
  cancelInspect,
  CLASS_INSPECT_DURATION,
  freshInspectState,
  INSPECT_NEUTRAL,
  inspectClass,
  inspectDuration,
  inspectStateOffset,
  inspectTransform,
  KNIFE_INSPECT,
  startInspect,
  stepInspect,
  type InspectClass,
  type InspectOffset,
} from './inspect';
import { freshViewModelAnim, viewmodelPose, viewmodelTransform } from './viewmodel';

const KNIVES = [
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

const CLASSES: InspectClass[] = ['knife', 'pistol', 'smg', 'rifle', 'sniper', 'shotgun'];

function magnitude(o: InspectOffset): number {
  const wrap = (a: number): number => {
    const t = ((a + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
    return Math.abs(t);
  };
  return Math.abs(o.x) + Math.abs(o.y) + Math.abs(o.z) + wrap(o.rx) + wrap(o.ry) + wrap(o.rz);
}

function mid(id: string, cls: InspectClass): InspectOffset {
  return inspectTransform(id, cls, inspectDuration(id, cls) * 0.5);
}

describe('weapon inspect transforms', () => {
  it('covers every knife and every weapon class with a 1.2-2.5 s duration', () => {
    for (const id of KNIVES) {
      expect(KNIFE_INSPECT[id], id).toBeDefined();
      const d = inspectDuration(id, 'knife');
      expect(d, id).toBeGreaterThanOrEqual(1.2);
      expect(d, id).toBeLessThanOrEqual(2.5);
      expect(inspectClass(id), id).toBe('knife');
    }
    for (const cls of CLASSES) {
      const d = CLASS_INSPECT_DURATION[cls];
      expect(d, cls).toBeGreaterThanOrEqual(1.2);
      expect(d, cls).toBeLessThanOrEqual(2.5);
    }
    expect(inspectClass('sparrow', 'pistol')).toBe('pistol');
    expect(inspectClass('marauder', 'rifle')).toBe('rifle');
    expect(inspectClass('titan', 'sniper')).toBe('sniper');
    expect(inspectClass('wasp', 'smg')).toBe('smg');
    expect(inspectClass('blade', 'melee')).toBe('knife');
  });

  it('starts neutral, peaks mid-motion and returns to neutral at the end', () => {
    for (const cls of CLASSES) {
      const id = cls === 'knife' ? 'blade_karambit' : 'sparrow';
      const duration = inspectDuration(id, cls);
      expect(inspectTransform(id, cls, 0)).toEqual(INSPECT_NEUTRAL);
      expect(inspectTransform(id, cls, -0.5)).toEqual(INSPECT_NEUTRAL);
      expect(inspectTransform(id, cls, duration)).toEqual(INSPECT_NEUTRAL);
      expect(inspectTransform(id, cls, duration + 5)).toEqual(INSPECT_NEUTRAL);
      expect(magnitude(mid(id, cls)), `${cls} mid`).toBeGreaterThan(0.5);
      // Full-turn spins are equivalent orientations; wrapped offsets settle back near idle.
      const quarter = inspectTransform(id, cls, duration * 0.25);
      const endish = inspectTransform(id, cls, duration * 0.999);
      expect(magnitude(quarter), `${cls} quarter`).toBeGreaterThan(0.2);
      expect(magnitude(endish), `${cls} endish`).toBeLessThan(0.25);
    }
  });

  it('gives knives distinct motions (butterfly flip, karambit spin, talon tumble, showcase)', () => {
    const butterfly = mid('blade_butterfly', 'knife');
    const karambit = mid('blade_karambit', 'knife');
    const talon = mid('blade_talon', 'knife');
    const showcase = mid('blade_m9', 'knife');
    const samples = [butterfly, karambit, talon, showcase];
    for (let i = 0; i < samples.length; i++) {
      for (let j = i + 1; j < samples.length; j++) {
        expect(samples[i], `motion ${i} vs ${j}`).not.toEqual(samples[j]);
      }
    }
    // Butterfly rolls hands over (roll on rz) while talon tumbles end-over-end (pitch on rx).
    expect(Math.abs(inspectTransform('blade_butterfly', 'knife', 1.0).rz)).toBeGreaterThan(1);
    expect(Math.abs(inspectTransform('blade_talon', 'knife', 0.75).rx)).toBeGreaterThan(1);
    // Every knife has a non-trivial pose at some point in its motion.
    for (const id of KNIVES) {
      const d = inspectDuration(id, 'knife');
      let peak = 0;
      for (let i = 1; i < 10; i++) peak = Math.max(peak, magnitude(inspectTransform(id, 'knife', (d * i) / 10)));
      expect(peak, id).toBeGreaterThan(0.8);
    }
  });

  it('gives each gun class a different inspect', () => {
    const samples = (['pistol', 'smg', 'rifle', 'sniper', 'shotgun'] as const).map((cls) => mid('x', cls));
    for (let i = 0; i < samples.length; i++) {
      for (let j = i + 1; j < samples.length; j++) {
        expect(samples[i], `class ${i} vs ${j}`).not.toEqual(samples[j]);
      }
    }
  });

  it('cancels immediately on action, weapon change or end of motion', () => {
    const state = freshInspectState();
    expect(state.active).toBe(false);
    startInspect(state, 'blade_karambit');
    expect(state.active).toBe(true);
    expect(stepInspect(state, 0.3, 'blade_karambit', true)).toBe(true);
    expect(state.elapsed).toBeCloseTo(0.3);
    expect(magnitude(inspectStateOffset(state))).toBeGreaterThan(0);

    // Blocked (fire / reload / death / menu): cancels at once, offset neutral.
    expect(stepInspect(state, 0.016, 'blade_karambit', false)).toBe(false);
    expect(state.active).toBe(false);
    expect(inspectStateOffset(state)).toEqual(INSPECT_NEUTRAL);

    // Retrigger restarts from zero.
    startInspect(state, 'blade_karambit');
    stepInspect(state, 0.5, 'blade_karambit', true);
    startInspect(state, 'blade_karambit');
    expect(state.elapsed).toBe(0);
    expect(stepInspect(state, 0.2, 'blade_karambit', true)).toBe(true);
    expect(state.elapsed).toBeCloseTo(0.2);

    // Weapon switch cancels.
    expect(stepInspect(state, 0.016, 'sparrow', true)).toBe(false);
    expect(state.active).toBe(false);

    // Natural end: inactive at the duration and neutral offset.
    startInspect(state, 'sparrow');
    const d = inspectDuration('sparrow');
    expect(stepInspect(state, d * 0.5, 'sparrow', true)).toBe(true);
    expect(stepInspect(state, d, 'sparrow', true)).toBe(false);
    expect(state.active).toBe(false);
    expect(inspectStateOffset(state)).toEqual(INSPECT_NEUTRAL);

    startInspect(state, 'sparrow');
    cancelInspect(state);
    expect(state.active).toBe(false);
  });

  it('composes inspect offsets on top of bob/recoil/reload/draw in viewmodelTransform', () => {
    const pose = viewmodelPose('blade_karambit');
    const anim = freshViewModelAnim();
    const base = viewmodelTransform(pose, anim, 0, true);
    const insp = { x: -3, y: 4, z: 2, rx: 0.5, ry: -0.7, rz: 1.2 };
    const composed = viewmodelTransform(pose, anim, 0, true, insp);
    expect(composed.x).toBeCloseTo(base.x + insp.x);
    expect(composed.y).toBeCloseTo(base.y + insp.y);
    expect(composed.z).toBeCloseTo(base.z + insp.z);
    expect(composed.rx).toBeCloseTo(base.rx + insp.rx);
    expect(composed.ry).toBeCloseTo(base.ry + insp.ry);
    expect(composed.rz).toBeCloseTo(base.rz + insp.rz);
    expect(composed.x, 'inspect changes the viewmodel').not.toBe(base.x);
    // The default argument keeps the old idle result unchanged.
    expect(viewmodelTransform(pose, anim, 0, true)).toEqual(base);
  });
});
