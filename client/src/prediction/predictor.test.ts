import { describe, expect, it } from 'vitest';
import { PLAYER_FLAG_ALIVE, type InputFrame, type Phase, type PlayerState, type Snapshot } from '../net/protocol';
import { TICK_DT } from '../sim/constants';
import { stateFromPlayer, stepMovement, type MoveState } from '../sim/movement';
import { distance, len, vec } from '../sim/vec3';
import { ClientWorld, type MapData } from '../sim/world';
import { Predictor } from './predictor';

async function readText(url: URL): Promise<string> {
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as {
    readFileSync(path: URL, enc: string): string;
  };
  return fs.readFileSync(url, 'utf8');
}

async function loadJSON<T>(path: string): Promise<T> {
  return JSON.parse(await readText(new URL(path, import.meta.url))) as T;
}

const VECTORS = '../../../shared/testdata/movement_vectors.json';
const SIESTA = '../../../shared/map/siesta.json';

async function flatMap(): Promise<MapData> {
  return (await loadJSON<{ map: MapData }>(VECTORS)).map;
}

function player(over: Partial<PlayerState> = {}): PlayerState {
  return {
    id: 1,
    team: 'raiders',
    pos: vec(0, 0, 1000),
    vel: vec(0, 0, 0),
    onGround: true,
    duckFrac: 0,
    stamina: 0,
    yaw: 270,
    pitch: 0,
    flags: PLAYER_FLAG_ALIVE | (1 << 1),
    health: 100,
    armor: 0,
    helmet: false,
    activeSlot: 2,
    weaponId: 'sparrow',
    ammo: 20,
    reserve: 120,
    zoomLevel: 0,
    kills: 0,
    deaths: 0,
    assists: 0,
    ...over,
  };
}

function snapshot(tick: number, phase: Phase, players: PlayerState[], ackSeq = 0, self = 1): Snapshot {
  return {
    tick,
    ackSeq,
    self,
    phase,
    phaseEndsAt: 0,
    round: 1,
    scoreRaiders: 0,
    scoreWardens: 0,
    firstTo: 8,
    you: { money: 800, primary: '', secondary: 'sparrow', grenades: [0, 0, 0, 0, 0], hasBomb: false, defuseKit: false, ownedSlots: 2 },
    players,
    projectiles: [],
    smokes: [],
    fires: [],
    bomb: {
      carrier: 0,
      planted: false,
      pos: vec(0, 0, 0),
      plantTick: 0,
      explodeTick: 0,
      defuser: 0,
      defuseEndTick: 0,
      plantProgress: 0,
      defuseProgress: 0,
    },
    spotted: [],
    events: [],
  };
}

function input(seq: number, tick: number, over: Partial<InputFrame> = {}): InputFrame {
  return { seq, tick, buttons: 0, yaw: 270, pitch: 0, forward: 1, side: 0, slot: 0, ...over };
}

function replay(start: MoveState, inputs: InputFrame[], weaponSpeed = 260): MoveState {
  const st: MoveState = {
    ...start,
    pos: { ...start.pos },
    vel: { ...start.vel },
  };
  for (const inp of inputs) {
    stepMovement(WORLD, st, inp, weaponSpeed, inp.tick, TICK_DT);
  }
  return st;
}

let WORLD: ClientWorld;

function useFlatWorld(fx: { map: MapData }): void {
  WORLD = new ClientWorld(fx.map);
}

function expectState(got: MoveState, want: MoveState, tol = 1e-6): void {
  expect(distance(got.pos, want.pos)).toBeLessThanOrEqual(tol);
  expect(distance(got.vel, want.vel)).toBeLessThanOrEqual(tol);
  expect(got.onGround).toBe(want.onGround);
  expect(Math.abs(got.duckFrac - want.duckFrac)).toBeLessThanOrEqual(tol);
  expect(Math.abs(got.stamina - want.stamina)).toBeLessThanOrEqual(tol);
}

describe('Predictor', () => {
  it('5 predicted inputs, snapshot acking first 3 leaves pendingCount 2 and state equal to replay', async () => {
    useFlatWorld({ map: await flatMap() });
    const p = new Predictor(WORLD, 1);
    p.reconcile(snapshot(1, 'live', [player()]));
    expect(p.pendingCount).toBe(0);

    const inputs = [input(1, 10), input(2, 11), input(3, 12), input(4, 13), input(5, 14)];
    for (const inp of inputs) p.predict(inp, 260);
    expect(p.pendingCount).toBe(5);
    const predictedFinal: MoveState = { ...p.state, pos: { ...p.state.pos }, vel: { ...p.state.vel } };

    // Authoritative state after inputs 1..3, computed independently from spawn.
    const acked = replay(stateFromPlayer(player()), inputs.slice(0, 3));
    const expectAfterReplay = replay(acked, inputs.slice(3));
    p.reconcile(
      snapshot(2, 'live', [player({ pos: acked.pos, vel: acked.vel, onGround: acked.onGround, duckFrac: acked.duckFrac, stamina: acked.stamina })], 3),
    );
    expect(p.pendingCount).toBe(2);
    expectState(p.state, expectAfterReplay);
    // Matching server state means the reconciled prediction equals the original prediction.
    expectState(p.state, predictedFinal);
  });

  it('snaps to an offset (10 u) server position and replays the remaining inputs from there', async () => {
    useFlatWorld({ map: await flatMap() });
    const p = new Predictor(WORLD, 1);
    p.reconcile(snapshot(1, 'live', [player()]));
    const inputs = [input(1, 10), input(2, 11), input(3, 12), input(4, 13), input(5, 14)];
    for (const inp of inputs) p.predict(inp, 260);
    const predictedFinal: MoveState = { ...p.state, pos: { ...p.state.pos }, vel: { ...p.state.vel } };

    const acked = replay(stateFromPlayer(player()), inputs.slice(0, 3));
    const serverPos = vec(acked.pos.x + 10, acked.pos.y, acked.pos.z);
    const serverVel = vec(acked.vel.x, acked.vel.y, acked.vel.z);
    p.reconcile(snapshot(2, 'live', [player({ pos: serverPos, vel: serverVel, onGround: acked.onGround })], 3));

    expect(p.pendingCount).toBe(2);
    const expected = replay({ ...acked, pos: serverPos, vel: serverVel }, inputs.slice(3));
    expectState(p.state, expected);
    expect(p.state.pos.x - predictedFinal.pos.x).toBeCloseTo(10, 6);
    expect(len(p.state.vel)).toBeCloseTo(len(predictedFinal.vel), 6);
  });

  it('replays to the server correction and never ends overlapping a wall or the ground', async () => {
    WORLD = new ClientWorld({
      solids: [
        { id: 'floor', kind: 'box', min: vec(-2000, -48, -2000), max: vec(2000, 0, 2000), axis: '', ymin: 0, ymax: 0, material: 'sand_floor', penetrable: false, thickness: 0, name: '' },
        { id: 'wall', kind: 'box', min: vec(100, 0, -200), max: vec(150, 200, 200), axis: '', ymin: 0, ymax: 0, material: 'stone_wall', penetrable: false, thickness: 0, name: '' },
      ],
    });
    const p = new Predictor(WORLD, 1);
    p.reconcile(snapshot(1, 'live', [player({ pos: vec(-150, 0, 0) })]));
    const inputs: InputFrame[] = [];
    for (let i = 0; i < 60; i++) {
      const inp = input(i + 1, i + 1);
      inputs.push(inp);
      p.predict(inp, 260);
    }
    // Predicted motion stops cleanly at the wall (x = 100 - 16 = 84).
    expect(p.state.pos.x).toBeLessThanOrEqual(84.001);
    expect(WORLD.overlapHull(p.state.pos, 16, 72)).toBe(false);

    // Server lags behind, acking only the first 20 inputs from x = -20.
    const server = player({ pos: vec(-20, 0, 0), vel: vec(200, 0, 0) });
    p.reconcile(snapshot(2, 'live', [server], 20));
    expect(p.pendingCount).toBe(40);
    const expected = replay(stateFromPlayer(server), inputs.slice(20));
    expectState(p.state, expected);
    expect(p.state.pos.x).toBeLessThanOrEqual(84.001);
    expect(WORLD.overlapHull(p.state.pos, 16, 72)).toBe(false);
    expect(p.state.pos.y).toBe(0);
  });

  it('keeps a siesta ramp replay overlap-free after a correction', async () => {
    useFlatWorld({ map: await loadJSON<MapData>(SIESTA) });
    const p = new Predictor(WORLD, 1);
    // Pit floor, running north (yaw 0) up ramp_pit_north toward the plaza.
    p.reconcile(snapshot(1, 'live', [player({ pos: vec(1100, -48, 360) })]));
    const inputs: InputFrame[] = [];
    for (let i = 0; i < 80; i++) {
      const inp = input(i + 1, i + 1, { yaw: 0 });
      inputs.push(inp);
      p.predict(inp, 260);
    }
    const predicted: MoveState = { ...p.state, pos: { ...p.state.pos }, vel: { ...p.state.vel } };
    // Server correction 5 u south of the predicted position, acking 60 inputs.
    const server = player({ pos: vec(predicted.pos.x, predicted.pos.y, predicted.pos.z + 5), vel: predicted.vel });
    p.reconcile(snapshot(2, 'live', [server], 60));
    expect(p.pendingCount).toBe(20);
    expect(WORLD.overlapHull(p.state.pos, 16, 72)).toBe(false);
    expect(p.state.onGround).toBe(true);
    expect(p.state.pos.y).toBeGreaterThan(-48.001);
    expect(p.state.pos.y).toBeGreaterThan(-40); // climbed the ramp north out of the pit
    expect(Math.abs(p.state.pos.x - 1100)).toBeLessThan(1);
  });

  it('ignores stale and duplicate snapshots by tick', async () => {
    useFlatWorld({ map: await flatMap() });
    const p = new Predictor(WORLD, 1);
    p.reconcile(snapshot(100, 'live', [player()]));
    p.predict(input(1, 100), 260);
    const before: MoveState = { ...p.state, pos: { ...p.state.pos }, vel: { ...p.state.vel } };

    // Same tick again: ignored even though it carries a different position and ack.
    p.reconcile(snapshot(100, 'live', [player({ pos: vec(500, 0, 500) })], 1));
    expect(p.pendingCount).toBe(1);
    expectState(p.state, before);

    // Older tick: ignored.
    p.reconcile(snapshot(99, 'freeze', [player({ pos: vec(500, 0, 500) })], 1));
    expect(p.pendingCount).toBe(1);
    expectState(p.state, before);
  });

  it('does not predict in lobby, freeze or while dead, and clears pending on death', async () => {
    useFlatWorld({ map: await flatMap() });
    for (const phase of ['lobby', 'freeze', 'round-end', 'halftime', 'match-end'] as const) {
      const p = new Predictor(WORLD, 1);
      p.reconcile(snapshot(1, phase, [player({ pos: vec(10, 0, 1000) })]));
      for (let i = 1; i <= 3; i++) p.predict(input(i, i), 260);
      expect(p.pendingCount, phase).toBe(0);
      expect(p.state.pos).toEqual(vec(10, 0, 1000));
    }

    // Dead local player in a live round: no prediction, state follows snapshot.
    const dead = new Predictor(WORLD, 1);
    dead.reconcile(snapshot(1, 'live', [player({ flags: 0, health: 0, pos: vec(20, 0, 1000) })]));
    dead.predict(input(1, 1), 260);
    expect(dead.pendingCount).toBe(0);
    expect(dead.state.pos).toEqual(vec(20, 0, 1000));

    // Alive, predict two, then die: pending cleared and state adopted.
    const p = new Predictor(WORLD, 1);
    p.reconcile(snapshot(1, 'live', [player()]));
    p.predict(input(1, 1), 260);
    p.predict(input(2, 2), 260);
    expect(p.pendingCount).toBe(2);
    p.reconcile(snapshot(2, 'live', [player({ flags: 0, health: 0, pos: vec(30, 0, 900) })]));
    expect(p.pendingCount).toBe(0);
    expect(p.state.pos).toEqual(vec(30, 0, 900));
    p.predict(input(3, 3), 260);
    expect(p.pendingCount).toBe(0);
    expect(p.state.pos).toEqual(vec(30, 0, 900));

    // Snapshot without the local player: pending cleared, no prediction.
    p.reconcile(snapshot(3, 'live', [player({ id: 1 })]));
    p.predict(input(4, 4), 260);
    const q = new Predictor(WORLD, 1);
    q.reconcile(snapshot(1, 'live', [player({ id: 1 })]));
    q.predict(input(1, 1), 260);
    expect(q.pendingCount).toBe(1);
    q.reconcile(snapshot(2, 'live', [player({ id: 99 })]));
    expect(q.pendingCount).toBe(0);
    q.predict(input(2, 2), 260);
    expect(q.pendingCount).toBe(0);
  });
});
