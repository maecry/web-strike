import { describe, expect, it } from 'vitest';
import { BrushWorld } from './brushWorld';
import { vec } from './vec3';

// Same synthetic mesh as internal/game/brush_test.go: floor at y=0, wall at x=200,
// and a climbable 16 u step at x=-100..-60.
const TRIS = [
  -200, 0, -200, 200, 0, -200, 200, 0, 200,
  -200, 0, -200, 200, 0, 200, -200, 0, 200,
  200, 0, -100, 200, 120, -100, 200, 120, 100,
  200, 0, -100, 200, 120, 100, 200, 0, 100,
  -100, 16, -100, -60, 16, -100, -60, 16, 100,
  -100, 16, -100, -60, 16, 100, -100, 16, 100,
  -60, 0, -100, -60, 16, -100, -60, 16, 100,
  -60, 0, -100, -60, 16, 100, -60, 0, 100,
];

describe('BrushWorld triangle collision (mirrors internal/game/brush.go)', () => {
  const world = new BrushWorld({ tris: TRIS, mats: [] });

  it('raycasts floors and walls', () => {
    const floor = world.raycast(vec(0, 50, 0), vec(0, -1, 0), 200);
    expect(floor?.point.y).toBeCloseTo(0, 6);
    expect(floor?.normal.y).toBeGreaterThan(0.9);
    const wall = world.raycast(vec(0, 50, 0), vec(1, 0, 0), 400);
    expect(wall?.point.x).toBeCloseTo(200, 6);
    expect(wall?.normal.x).toBeLessThan(-0.9);
    expect(world.raycast(vec(0, 50, 0), vec(0, -1, 0), 0)).toBeNull();
  });

  it('checks hulls and ignores climbable steps', () => {
    expect(world.hullBlocked(vec(180, 0, 0), 16, 72, 0)).toBe(false);
    expect(world.hullBlocked(vec(190, 0, 0), 16, 72, 0)).toBe(true);
    expect(world.hullBlocked(vec(-80, 0, 0), 16, 72, 18)).toBe(false);
    expect(world.hullBlocked(vec(-80, 8, 0), 16, 72, 0)).toBe(true);
  });

  it('finds support and ceiling heights under the hull footprint', () => {
    expect(world.groundHeight(vec(0, 4, 0), 4, 16)).toBeCloseTo(0, 6);
    expect(world.groundHeight(vec(-80, 20, 0), 20, 16)).toBeCloseTo(16, 6);
    expect(world.groundHeight(vec(500, 20, 0), 20, 16)).toBeNull();
    expect(world.ceilingHeight(vec(0, 0, 0), 16, 0)).toBeNull();
  });
});
