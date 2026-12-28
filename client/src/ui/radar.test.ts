import { describe, expect, it } from 'vitest';
import { PLAYER_FLAG_ALIVE, type PlayerState, type Snapshot } from '../net/protocol';
import { brushRadarFootprint, radarMarkers } from './radar';
import type { MapData } from '../sim/world';

function player(id: number, team: 'raiders' | 'wardens', over: Partial<PlayerState> = {}): PlayerState {
  return {
    id,
    team,
    pos: { x: id * 100, y: 0, z: -id * 50 },
    vel: { x: 0, y: 0, z: 0 },
    onGround: true,
    duckFrac: 0,
    stamina: 0,
    yaw: id * 10,
    pitch: 0,
    flags: PLAYER_FLAG_ALIVE,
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

function snapshot(over: Partial<Snapshot> = {}): Snapshot {
  return {
    tick: 640,
    ackSeq: 0,
    self: 1,
    phase: 'live',
    phaseEndsAt: 90,
    round: 1,
    scoreRaiders: 0,
    scoreWardens: 0,
    firstTo: 8,
    you: {
      money: 800,
      primary: '',
      secondary: 'sparrow',
      grenades: [0, 0, 0, 0, 0],
      hasBomb: false,
      defuseKit: false,
      ownedSlots: 0,
    },
    players: [],
    projectiles: [],
    smokes: [],
    fires: [],
    bomb: {
      carrier: 0,
      planted: false,
      pos: { x: 0, y: 0, z: 0 },
      plantTick: 0,
      explodeTick: 0,
      defuser: 0,
      defuseEndTick: 0,
      plantProgress: 0,
      defuseProgress: 0,
    },
    spotted: [],
    events: [],
    ...over,
  };
}

describe('radarMarkers', () => {
  it('always includes self and all teammates, including dead ones', () => {
    const snap = snapshot({
      players: [
        player(1, 'raiders'),
        player(2, 'raiders', { pos: { x: 10, y: 0, z: 20 } }),
        player(3, 'raiders', { flags: 0, pos: { x: 30, y: 0, z: 40 } }),
      ],
    });
    const m = radarMarkers(snap, 1);
    expect(m.self?.id).toBe(1);
    expect(m.teammates.map((t) => t.id)).toEqual([2, 3]);
    expect(m.enemies).toEqual([]);
  });

  it('includes an enemy only when their ID is in snapshot.spotted', () => {
    const snap = snapshot({
      players: [
        player(1, 'raiders'),
        player(2, 'wardens', { pos: { x: 500, y: 0, z: 700 } }),
        player(3, 'wardens', { pos: { x: -500, y: 0, z: -700 } }),
      ],
      spotted: [2],
    });
    const m = radarMarkers(snap, 1);
    expect(m.enemies.map((e) => e.id)).toEqual([2]);
    expect(m.enemies[0].x).toBe(500);
    expect(m.enemies[0].z).toBe(700);
    // Enemy 3 is out of FOV (not in Spotted) and must not leak on the radar.
    expect(m.enemies.some((e) => e.id === 3)).toBe(false);
    expect(m.teammates).toEqual([]);
  });

  it('excludes enemies not in Spotted even if Spotted contains a teammate', () => {
    const snap = snapshot({
      players: [player(1, 'raiders'), player(2, 'raiders'), player(3, 'wardens')],
      spotted: [2],
    });
    const m = radarMarkers(snap, 1);
    expect(m.enemies).toEqual([]);
    expect(m.teammates.map((t) => t.id)).toEqual([2]);
  });

  it('shows the planted bomb and the bomb carrier for both teams', () => {
    const raiderView = snapshot({
      players: [player(1, 'raiders'), player(2, 'wardens', { pos: { x: 120, y: 0, z: -40 } })],
      bomb: {
        carrier: 2,
        planted: false,
        pos: { x: 0, y: 0, z: 0 },
        plantTick: 0,
        explodeTick: 0,
        defuser: 0,
        defuseEndTick: 0,
        plantProgress: 0,
        defuseProgress: 0,
      },
    });
    const r = radarMarkers(raiderView, 1);
    expect(r.bomb.carrier).toEqual({ id: 2, x: 120, z: -40 });
    expect(r.bomb.planted).toBeNull();

    const planted = snapshot({
      players: [player(1, 'raiders'), player(2, 'wardens')],
      bomb: {
        carrier: 0,
        planted: true,
        pos: { x: 1150, y: 24, z: -1100 },
        plantTick: 100,
        explodeTick: 2660,
        defuser: 0,
        defuseEndTick: 0,
        plantProgress: 0,
        defuseProgress: 0,
      },
    });
    for (const local of [1, 2]) {
      const m = radarMarkers(planted, local);
      expect(m.bomb.planted).toEqual({ x: 1150, z: -1100 });
      expect(m.bomb.carrier).toBeNull();
    }
  });

  it('carries smoke and fire positions', () => {
    const snap = snapshot({
      players: [player(1, 'raiders')],
      smokes: [{ id: 1, pos: { x: 10, y: 0, z: 20 }, radius: 144, owner: 2, startTick: 1, endTick: 999 }],
      fires: [{ id: 2, kind: 'incendiary', pos: { x: -30, y: 0, z: 40 }, radius: 150, owner: 2, startTick: 1, endTick: 999, nextDamageTick: 10 }],
    });
    const m = radarMarkers(snap, 1);
    expect(m.smokes).toEqual([{ x: 10, z: 20, radius: 144 }]);
    expect(m.fires).toEqual([{ x: -30, z: 40, radius: 150 }]);
  });
});

describe('brushRadarFootprint', () => {
  it('returns null without brush geometry', () => {
    expect(brushRadarFootprint({ solids: [] })).toBeNull();
  });

  it('rasterizes floors and walls inside the callout bounds', () => {
    const map = {
      solids: [],
      callouts: [{ name: 'Test', rect: { minx: 0, maxx: 256, minz: 0, maxz: 256 } }],
      brush: {
        mats: [],
        // 128x128 floor at y=0 plus a 64 u tall wall at x=128.
        tris: [
          0, 0, 0, 128, 0, 128, 128, 0, 0,
          0, 0, 0, 0, 0, 128, 128, 0, 128,
          128, 0, 0, 128, 0, 128, 128, 64, 128,
          128, 0, 0, 128, 64, 128, 128, 64, 0,
        ],
      },
    } as unknown as MapData;
    const fp = brushRadarFootprint(map);
    expect(fp).not.toBeNull();
    expect(fp!.minX).toBe(0);
    expect(fp!.maxX).toBe(256);
    const floorArea = fp!.floors.reduce((sum, r) => sum + r.w * r.h, 0);
    expect(floorArea).toBe(128 * 128);
    expect(fp!.obstacles.length).toBeGreaterThan(0);
    // The wall strip sits at x=128..160, just outside the floor run.
    for (const o of fp!.obstacles) expect(o.minx).toBeGreaterThanOrEqual(128);
  });
});
