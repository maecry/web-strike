import { describe, expect, it } from 'vitest';
import { smokeBlocksSegment, type SmokeSphere } from './utilityMath';

const smoke = (x: number, y: number, z: number, radius = 144): SmokeSphere => ({ pos: { x, y, z }, radius });

describe('smokeBlocksSegment', () => {
  it('blocks when the segment passes through the smoke sphere', () => {
    const smokes = [smoke(0, 0, 0)];
    expect(smokeBlocksSegment(smokes, { x: -400, y: 0, z: 0 }, { x: 400, y: 0, z: 0 })).toBe(true);
  });

  it('blocks when the start endpoint is inside the sphere', () => {
    expect(smokeBlocksSegment([smoke(0, 0, 0)], { x: 50, y: 0, z: 0 }, { x: 1000, y: 0, z: 0 })).toBe(true);
  });

  it('blocks when the end endpoint is inside the sphere', () => {
    expect(smokeBlocksSegment([smoke(0, 0, 0)], { x: -1000, y: 0, z: 0 }, { x: 0, y: -100, z: 0 })).toBe(true);
  });

  it('blocks on a grazing edge exactly at radius', () => {
    expect(smokeBlocksSegment([smoke(0, 0, 0)], { x: -400, y: 144, z: 0 }, { x: 400, y: 144, z: 0 })).toBe(true);
    expect(smokeBlocksSegment([smoke(0, 0, 0)], { x: -400, y: 143.9, z: 0 }, { x: 400, y: 143.9, z: 0 })).toBe(true);
  });

  it('does not block when the segment passes beside the sphere', () => {
    expect(smokeBlocksSegment([smoke(0, 0, 0)], { x: -400, y: 145, z: 0 }, { x: 400, y: 145, z: 0 })).toBe(false);
    expect(smokeBlocksSegment([smoke(0, 0, 0)], { x: 0, y: 200, z: 0 }, { x: 0, y: 600, z: 0 })).toBe(false);
  });

  it('does not block after the smoke is removed', () => {
    const smokes = [smoke(0, 0, 0)];
    expect(smokeBlocksSegment(smokes, { x: -400, y: 0, z: 0 }, { x: 400, y: 0, z: 0 })).toBe(true);
    smokes.length = 0;
    expect(smokeBlocksSegment(smokes, { x: -400, y: 0, z: 0 }, { x: 400, y: 0, z: 0 })).toBe(false);
    expect(smokeBlocksSegment([], { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 })).toBe(false);
  });

  it('checks every smoke and handles degenerate zero-length segments', () => {
    const smokes = [smoke(1000, 0, 0), smoke(-500, 0, 0)];
    expect(smokeBlocksSegment(smokes, { x: -1000, y: 0, z: 0 }, { x: 800, y: 0, z: 0 })).toBe(true);
    expect(smokeBlocksSegment(smokes, { x: -600, y: 0, z: 0 }, { x: -600, y: 0, z: 0 })).toBe(true);
  });
});
