import { describe, expect, it } from 'vitest';
import { BtnDuck, BtnJump, BtnWalk, TICK_DT } from './constants';
import { ClientWorld, type MapData } from './world';
import {
  MoveFootstep,
  MoveJumped,
  MoveLanded,
  eyeHeight,
  forwardFromYaw,
  hullHeight,
  rightFromYaw,
  stepMovement,
  type MoveState,
} from './movement';
import type { InputFrame } from '../net/protocol';
import { add, distance, len, len2D, vec } from './vec3';

// The client tsconfig has no Node types, so load node:fs dynamically.
async function readText(url: URL): Promise<string> {
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as {
    readFileSync(path: URL, enc: string): string;
  };
  return fs.readFileSync(url, 'utf8');
}

interface VectorSpan {
  from: number;
  to: number;
  forward: number;
  side: number;
  yaw: number;
  pitch: number;
  buttons: number;
}

interface VectorCase {
  name: string;
  spawn: { x: number; y: number; z: number };
  onGround: boolean;
  duckFrac: number;
  yaw: number;
  weaponSpeed: number;
  ticks: number;
  inputs: VectorSpan[];
  expect: {
    pos: { x: number; y: number; z: number };
    vel: { x: number; y: number; z: number };
    onGround: boolean;
    duckFrac: number;
    stamina: number;
    events: Record<string, number>;
  };
}

interface VectorFile {
  map: MapData;
  cases: VectorCase[];
}

let fixturePromise: Promise<VectorFile> | null = null;
function loadVectors(): Promise<VectorFile> {
  fixturePromise ??= readText(new URL('../../../shared/testdata/movement_vectors.json', import.meta.url)).then(
    (s) => JSON.parse(s) as VectorFile,
  );
  return fixturePromise;
}

function input(over: Partial<InputFrame> = {}): InputFrame {
  return { seq: 0, tick: 0, buttons: 0, yaw: 270, pitch: 0, forward: 0, side: 0, slot: 0, ...over };
}

function freshState(over: Partial<MoveState> = {}): MoveState {
  return {
    pos: vec(0, 0, 1000),
    vel: vec(0, 0, 0),
    onGround: true,
    duckFrac: 0,
    stamina: 0,
    duckHeld: false,
    jumpHeld: false,
    lastDuckReleaseTick: 0,
    lastJumpTick: 0,
    lastLandTick: 0,
    fallSpeed: 0,
    ...over,
  };
}

function runTicks(
  w: ClientWorld,
  st: MoveState,
  weaponSpeed: number,
  count: number,
  startTick: number,
  make: (i: number) => Partial<InputFrame>,
): ReturnType<typeof stepMovement>[] {
  const out: ReturnType<typeof stepMovement>[] = [];
  for (let i = 0; i < count; i++) {
    const tick = startTick + i;
    out.push(stepMovement(w, st, input({ seq: tick, tick, ...make(i) }), weaponSpeed, tick, TICK_DT));
  }
  return out;
}

describe('movement vectors parity (Go fixture)', () => {
  it('matches every case in shared/testdata/movement_vectors.json', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    expect(fx.cases.length).toBeGreaterThanOrEqual(11);
    for (const c of fx.cases) {
      const st: MoveState = {
        ...freshState(),
        pos: vec(c.spawn.x, c.spawn.y, c.spawn.z),
        onGround: c.onGround,
        duckFrac: c.duckFrac,
      };
      const counts: Record<string, number> = { footstep: 0, landed: 0, jumped: 0 };
      for (let i = 0; i < c.ticks; i++) {
        const inp = input({ seq: i, tick: i, yaw: c.yaw });
        for (const s of c.inputs) {
          if (i >= s.from && i < s.to) {
            inp.forward = s.forward;
            inp.side = s.side;
            inp.yaw = s.yaw;
            inp.pitch = s.pitch;
            inp.buttons = s.buttons;
          }
        }
        for (const e of stepMovement(w, st, inp, c.weaponSpeed, i, TICK_DT)) {
          if (e.type === MoveFootstep) counts.footstep++;
          else if (e.type === MoveLanded) counts.landed++;
          else if (e.type === MoveJumped) counts.jumped++;
        }
      }
      const exp = c.expect;
      expect(distance(st.pos, exp.pos), `${c.name}: pos`).toBeLessThanOrEqual(0.01);
      expect(distance(st.vel, exp.vel), `${c.name}: vel`).toBeLessThanOrEqual(0.01);
      expect(st.onGround, `${c.name}: onGround`).toBe(exp.onGround);
      expect(Math.abs(st.duckFrac - exp.duckFrac), `${c.name}: duckFrac`).toBeLessThanOrEqual(1e-3);
      expect(Math.abs(st.stamina - exp.stamina), `${c.name}: stamina`).toBeLessThanOrEqual(1e-3);
      for (const ev of ['footstep', 'landed', 'jumped']) {
        expect(counts[ev], `${c.name}: ${ev} events`).toBe(exp.events[ev]);
      }
    }
  });
});

describe('Source movement rules', () => {
  it('holds walk from a run down to 135.2', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    const st = freshState();
    runTicks(w, st, 260, 64, 0, () => ({ forward: 1 }));
    expect(Math.abs(len2D(st.vel) - 260)).toBeLessThan(1);
    runTicks(w, st, 260, 160, 64, () => ({ forward: 1, buttons: BtnWalk }));
    expect(Math.abs(len2D(st.vel) - 135.2)).toBeLessThan(1);
  });

  it('crops bunny-jump velocity at 1.1x run speed (286), not at weapon base speed', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    const cap = 260 * 1.1;
    const st = freshState({ vel: vec(cap + 40, 0, 0) });
    const ev = stepMovement(w, st, input({ buttons: BtnJump }), 260, 0, TICK_DT);
    expect(ev.some((e) => e.type === MoveJumped)).toBe(true);
    const got = len2D(st.vel);
    expect(Math.abs(got - cap)).toBeLessThan(0.2);
    expect(got).toBeLessThanOrEqual(320);
    // Below the cap the crop must not boost or change speed.
    const st2 = freshState({ vel: vec(270, 0, 0) });
    stepMovement(w, st2, input({ buttons: BtnJump }), 260, 0, TICK_DT);
    expect(Math.abs(len2D(st2.vel) - 270)).toBeLessThan(0.05);
  });

  it('allows a duck-jump from duckFrac 0.875', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    const st = freshState();
    runTicks(w, st, 260, 10, 0, () => ({ buttons: BtnDuck }));
    runTicks(w, st, 260, 1, 10, () => ({}));
    expect(st.duckFrac).toBeGreaterThan(0.75);
    expect(st.duckFrac).toBeLessThan(1);
    const ev = stepMovement(w, st, input({ tick: 11, buttons: BtnJump }), 260, 11, TICK_DT);
    expect(ev.some((e) => e.type === MoveJumped)).toBe(true);
    expect(st.onGround).toBe(false);
    expect(st.vel.y).toBeGreaterThan(0);
  });

  it('climbs an 18 u step and is stopped by a 24 u block', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    // Run east from x=250 onto step18 (x 300..420, top 18).
    const st = freshState({ pos: vec(250, 0, 0) });
    runTicks(w, st, 260, 35, 0, () => ({ forward: 1 }));
    expect(st.pos.y).toBeCloseTo(18, 3);
    expect(st.pos.x).toBeGreaterThan(300);
    expect(st.pos.x).toBeLessThan(420);
    expect(st.onGround).toBe(true);
    // The gap past step18 drops back to the floor and block24 stops the hull at 584.
    runTicks(w, st, 260, 200, 35, () => ({ forward: 1 }));
    expect(st.pos.x).toBeLessThanOrEqual(585);
    expect(st.pos.x).toBeGreaterThan(583);
    expect(st.pos.y).toBe(0);
    expect(st.onGround).toBe(true);
    // From the floor at grade the 24 u block is a wall: hull stops at 600-16=584.
    const st2 = freshState({ pos: vec(400, 0, 0) });
    runTicks(w, st2, 260, 120, 0, () => ({ forward: 1 }));
    expect(st2.pos.x).toBeLessThanOrEqual(585);
    expect(st2.pos.x).toBeGreaterThan(583);
    expect(st2.pos.y).toBe(0);
  });

  it('walks smoothly up and along the 36 u ramp', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    const st = freshState({ pos: vec(850, 0, -300) });
    let leftGround = false;
    for (let i = 0; i < 170; i++) {
      stepMovement(w, st, input({ seq: i, tick: i, forward: 1 }), 260, i, TICK_DT);
      if (!st.onGround) leftGround = true;
    }
    expect(leftGround).toBe(false);
    expect(st.pos.y).toBeCloseTo(36, 3);
    expect(st.pos.x).toBeGreaterThan(1300);
  });

  it('keeps a crouched player ducked under a 60 u ceiling until they walk out', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    // Ceiling box x 0..400, underside y=60; hull at x=360 overlaps it.
    const st = freshState({ pos: vec(360, 0, -600), duckFrac: 1 });
    runTicks(w, st, 260, 30, 0, () => ({}));
    // Releasing duck under the ceiling keeps duckFrac at 1.
    expect(st.duckFrac).toBe(1);
    runTicks(w, st, 260, 5, 30, () => ({}));
    expect(st.duckFrac).toBe(1);
    // Walking east out from under the ceiling lets the hull stand up.
    runTicks(w, st, 260, 180, 35, () => ({ forward: 1 }));
    expect(st.pos.x).toBeGreaterThan(416);
    expect(st.duckFrac).toBe(0);
    expect(Math.abs(hullHeight(0) - 72)).toBe(0);
    expect(hullHeight(1)).toBe(54);
    expect(eyeHeight(0)).toBe(64);
    expect(eyeHeight(1)).toBe(46);
    expect(eyeHeight(0.5)).toBe(55);
    expect(hullHeight(0.5)).toBe(63);
  });

  it('counter-strafes to a stop quickly with little reverse drift', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    const st = freshState();
    runTicks(w, st, 260, 64, 0, () => ({ forward: 1 }));
    const runEndX = st.pos.x;
    let maxEast = runEndX;
    let stopTicks = -1;
    for (let i = 0; i < 32 && stopTicks < 0; i++) {
      stepMovement(w, st, input({ seq: 64 + i, tick: 64 + i, forward: 1, yaw: 90 }), 260, 64 + i, TICK_DT);
      if (st.pos.x > maxEast) maxEast = st.pos.x;
      if (len2D(st.vel) < 20) stopTicks = i + 1;
    }
    expect(stopTicks).toBeGreaterThan(0);
    expect(stopTicks * TICK_DT).toBeLessThanOrEqual(0.3);
    runTicks(w, st, 260, 40, 100, () => ({ yaw: 90 }));
    expect(Math.max(0, maxEast - st.pos.x)).toBeLessThan(30);
    expect(len2D(st.vel)).toBeLessThanOrEqual(0.1);
  });

  it('gains speed over 260 with an air-strafe turn', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    const st = freshState();
    runTicks(w, st, 260, 40, 0, () => ({ forward: 1 }));
    let maxAir = 0;
    let crossedYaw = false;
    for (let i = 40; i < 140; i++) {
      let over: Partial<InputFrame>;
      if (i < 42) over = { forward: 1, buttons: BtnJump };
      else if (i < 110) over = { forward: 1, side: 1, yaw: (i - 42) * 2 };
      else over = { yaw: 0 };
      stepMovement(w, st, input({ seq: i, tick: i, ...over }), 260, i, TICK_DT);
      if (i >= 42 && !st.onGround) {
        maxAir = Math.max(maxAir, len2D(st.vel));
        if ((over.yaw ?? 0) > 45) crossedYaw = true;
      }
    }
    expect(crossedYaw).toBe(true);
    expect(maxAir).toBeGreaterThan(280);
  });

  it('jumps to the discrete CS:GO apex and never pogos while held', async () => {
    const fx = await loadVectors();
    const w = new ClientWorld(fx.map);
    const st = freshState();
    let apex = 0;
    let jumpEvents = 0;
    let landEvents = 0;
    for (let i = 0; i < 120; i++) {
      const ev = stepMovement(w, st, input({ seq: i, tick: i, buttons: BtnJump }), 260, i, TICK_DT);
      apex = Math.max(apex, st.pos.y);
      jumpEvents += ev.filter((e) => e.type === MoveJumped).length;
      landEvents += ev.filter((e) => e.type === MoveLanded).length;
    }
    expect(jumpEvents).toBe(1);
    expect(landEvents).toBe(1);
    expect(apex).toBeGreaterThan(53);
    expect(apex).toBeLessThan(56);
    expect(st.onGround).toBe(true);
  });

  it('computes yaw basis vectors with positive yaw turning left', () => {
    const f = forwardFromYaw(0);
    expect(f.x).toBeCloseTo(0, 12);
    expect(f.y).toBe(0);
    expect(f.z).toBeCloseTo(-1, 12);
    const r = rightFromYaw(0);
    expect(r.x).toBeCloseTo(1, 12);
    expect(r.z).toBeCloseTo(0, 12);
    // yaw 90 faces west (-X); right is north (-Z).
    expect(forwardFromYaw(90).x).toBeCloseTo(-1, 12);
    expect(forwardFromYaw(90).z).toBeCloseTo(0, 12);
    expect(rightFromYaw(90).x).toBeCloseTo(0, 12);
    expect(rightFromYaw(90).z).toBeCloseTo(-1, 12);
    // yaw 270 (east) forward = +X, right = +Z.
    expect(forwardFromYaw(270).x).toBeCloseTo(1, 12);
    expect(rightFromYaw(270).z).toBeCloseTo(1, 12);
    // vec math sanity.
    expect(add(vec(1, 2, 3), vec(4, 5, 6))).toEqual(vec(5, 7, 9));
    expect(len(vec(3, 4, 0))).toBe(5);
  });
});

describe('BrushWorld low ceilings', () => {
  it('stops a jump under a low ceiling without pushing the player below the floor', () => {
    const floor = [-200, 0, -200, 200, 0, -200, 200, 0, 200, -200, 0, -200, 200, 0, 200, -200, 0, 200];
    const ceiling = [-60, 40, -60, 60, 40, 60, 60, 40, -60, -60, 40, -60, -60, 40, 60, 60, 40, 60];
    const w = new ClientWorld({ solids: [], brush: { tris: [...floor, ...ceiling], mats: [] } });
    const st = freshState({ pos: vec(0, 0, 0), onGround: true });
    for (let i = 0; i < 64; i++) {
      const tick = i + 1;
      stepMovement(w, st, input({ seq: tick, tick, buttons: i === 0 ? BtnJump : 0 }), 250, tick, TICK_DT);
      expect(st.pos.y).toBeGreaterThanOrEqual(-1e-6);
    }
    expect(st.onGround).toBe(true);
    expect(st.pos.y).toBeCloseTo(0, 6);
  });

  it('nudges an embedded hull out of a wall instead of freezing it', () => {
    const floor = [-200, 0, -200, 200, 0, -200, 200, 0, 200, -200, 0, -200, 200, 0, 200, -200, 0, 200];
    const wall = [200, 0, -100, 200, 120, -100, 200, 120, 100, 200, 0, -100, 200, 120, 100, 200, 0, 100];
    const w = new ClientWorld({ solids: [], brush: { tris: [...floor, ...wall], mats: [] } });
    const st = freshState({ pos: vec(190, 0, 0), onGround: true });
    for (let i = 0; i < 16; i++) {
      const tick = i + 1;
      stepMovement(w, st, input({ seq: tick, tick, forward: 1, yaw: -90 }), 250, tick, TICK_DT);
    }
    expect(w.overlapHull(st.pos, 16, 72)).toBe(false);
    expect(st.pos.x).toBeLessThan(185);
    expect(st.onGround).toBe(true);
    expect(st.pos.y).toBeCloseTo(0, 6);
  });
});

describe('ClientWorld on siesta.json', () => {
  it('raycasts floors, ramps, walls and inside origins like Go', async () => {
    const map = JSON.parse(await readText(new URL('../../../shared/map/siesta.json', import.meta.url))) as MapData;
    const w = new ClientWorld(map);
    const down = vec(0, -1, 0);
    const floor = (x: number, z: number): number => {
      const hit = w.raycast(vec(x, 140, z), down, 400);
      expect(hit, `floor at ${x},${z}`).not.toBeNull();
      return hit!.point.y;
    };
    expect(floor(-100, 1360)).toBeCloseTo(64, 2); // raider spawn terrace
    expect(floor(0, -1600)).toBeCloseTo(48, 2); // warden spawn plateau
    expect(floor(0, 300)).toBeCloseTo(0, 2); // mid plaza (datum)
    expect(floor(1100, 250)).toBeCloseTo(-48, 2); // pit
    expect(floor(850, -900)).toBeCloseTo(96, 2); // A plateau
    expect(floor(-1300, -1300)).toBeCloseTo(40, 2); // B site courtyard
    expect(floor(150, -1200)).toBeCloseTo(32, 2); // window room
    expect(floor(-500, -500)).toBeCloseTo(8, 2); // B Link underpass
    expect(floor(1080, -1380)).toBeCloseTo(120, 2); // A back terrace
    expect(floor(-1500, -1000)).toBeCloseTo(64, 2); // B platform
    for (const [x, z, want] of [
      [740, -300, 24], // catwalk lower ramp
      [740, -700, 72], // catwalk upper ramp
      [830, -1600, 72], // ticket ramp
      [1100, -600, 48], // rambla to A ramp
      [1100, 60, -24], // pit north ramp
      [1100, 480, -24], // pit south ramp
      [-1180, 100, 28], // bazaar bend ramp
      [0, 625, 12], // mid doors ramp
    ] as const) {
      expect(Math.abs(floor(x, z) - want), `ramp at ${x},${z}`).toBeLessThan(0.5);
    }
    // Hull at every spawn is clear and stands on the floor.
    for (const team of ['raiders', 'wardens'] as const) {
      const spawns = map.spawns?.[team] ?? [];
      expect(spawns.length).toBeGreaterThanOrEqual(5);
      for (const sp of spawns) {
        expect(w.overlapHull(sp.pos, 16, 72)).toBe(false);
        const hit = w.raycast(add(sp.pos, vec(0, 8, 0)), down, 32);
        expect(hit).not.toBeNull();
        expect(Math.abs(hit!.point.y - sp.pos.y)).toBeLessThanOrEqual(2);
      }
    }
    // Origin inside the floor slab reports T=0.
    const inside = w.raycast(vec(0, 30, 1600), down, 100);
    expect(inside).not.toBeNull();
    expect(inside!.t).toBe(0);
    // Horizontal ray from inside the open plaza hits the first wall face, normal pointing back.
    const probe = w.raycast(vec(0, 40, 600), vec(0, 0, 1), 4000);
    if (probe) {
      expect(probe.t).toBeGreaterThan(0);
      expect(probe.normal.z).toBeLessThan(0);
      expect(probe.point.z).toBeGreaterThan(600);
    }
  });

  it('matches Go raycast and hull step semantics on a synthetic map', () => {
    const map: MapData = {
      solids: [
        { id: 'wood', kind: 'box', min: vec(0, 0, 10), max: vec(10, 10, 20), axis: '', ymin: 0, ymax: 0, material: 'wood_crate', penetrable: true, thickness: 16, name: '' },
        { id: 'near', kind: 'box', min: vec(0, 0, 4), max: vec(10, 10, 6), axis: '', ymin: 0, ymax: 0, material: 'stone_wall', penetrable: false, thickness: 0, name: '' },
        { id: 'step18', kind: 'box', min: vec(100, 0, 0), max: vec(110, 18, 10), axis: '', ymin: 0, ymax: 0, material: 'stone_wall', penetrable: false, thickness: 0, name: '' },
        { id: 'step24', kind: 'box', min: vec(130, 0, 0), max: vec(140, 24, 10), axis: '', ymin: 0, ymax: 0, material: 'stone_wall', penetrable: false, thickness: 0, name: '' },
        { id: 'ramp', kind: 'ramp', min: vec(0, 0, 100), max: vec(100, 24, 200), axis: 'z', ymin: 0, ymax: 24, material: 'sand_floor', penetrable: false, thickness: 0, name: '' },
      ],
    };
    const w = new ClientWorld(map);
    let hit = w.raycast(vec(5, 5, -5), vec(0, 0, 1), 100);
    expect(hit).not.toBeNull();
    expect(hit!.solidId).toBe('near');
    expect(hit!.t).toBeCloseTo(9, 9);
    expect(hit!.normal).toEqual(vec(0, 0, -1));

    hit = w.raycast(vec(5, 5, 25), vec(0, 0, -1), 100);
    expect(hit).not.toBeNull();
    expect(hit!.solidId).toBe('wood');
    expect(hit!.t).toBeCloseTo(5, 9);
    expect(hit!.normal).toEqual(vec(0, 0, 1));
    expect(hit!.penetrable).toBe(true);
    expect(hit!.thickness).toBe(16);
    expect(hit!.material).toBe('wood_crate');

    hit = w.raycast(vec(15, 5, 5), vec(-1, 0, 0), 100);
    expect(hit).not.toBeNull();
    expect(hit!.solidId).toBe('near');
    expect(hit!.t).toBeCloseTo(5, 9);
    expect(hit!.normal).toEqual(vec(1, 0, 0));

    hit = w.raycast(vec(5, 5, 15), vec(0, 0, 1), 100);
    expect(hit).not.toBeNull();
    expect(hit!.t).toBe(0);
    expect(hit!.solidId).toBe('wood');

    // Downward ray at mid-ramp hits y=12 at T=88 with +Y/-Z normal.
    hit = w.raycast(vec(50, 100, 150), vec(0, -1, 0), 200);
    expect(hit).not.toBeNull();
    expect(hit!.solidId).toBe('ramp');
    expect(hit!.t).toBeCloseTo(88, 9);
    expect(hit!.point.y).toBeCloseTo(12, 9);
    expect(hit!.normal.y).toBeGreaterThan(0);
    expect(hit!.normal.z).toBeLessThan(0);

    // Ramp origin inside its volume returns T=0.
    const inRamp = w.raycast(vec(50, 6, 150), vec(0, 1, 0), 100);
    expect(inRamp).not.toBeNull();
    expect(inRamp!.t).toBe(0);

    // Misses return null.
    expect(w.raycast(vec(50, 500, 150), vec(0, 1, 0), 100)).toBeNull();
    expect(w.raycast(vec(50, 5, 5), vec(0, 0, 1), 0)).toBeNull();

    // 18 u step is climbable, 24 u blocks.
    expect(w.overlapHull(vec(105, 0, 5), 16, 72)).toBe(false);
    expect(w.overlapHull(vec(120, 0, 5), 16, 72)).toBe(true);
    // Hull standing on ramp is clear; at grade against the tall end is blocked.
    expect(w.overlapHull(vec(50, 12, 150), 16, 72)).toBe(false);
    expect(w.overlapHull(vec(50, 0, 180), 16, 72)).toBe(true);
    expect(w.overlapHull(vec(50, 0, 180), 0, 72)).toBe(false);
  });
});
