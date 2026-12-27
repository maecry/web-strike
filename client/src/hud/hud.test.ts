import { describe, expect, it } from 'vitest';
import type { Event, PlayerState, Snapshot } from '../net/protocol';
import { PLAYER_FLAG_ALIVE, PLAYER_FLAG_SCOPED } from '../net/protocol';
import { buildHudModel, formatAmmo, formatMoney, formatRoundTime } from './hudModel';

function player(over: Partial<PlayerState> = {}): PlayerState {
  return {
    id: 1,
    team: 'raiders',
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    onGround: true,
    duckFrac: 0,
    stamina: 0,
    yaw: 0,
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
    ...over,
  };
}

function snapshot(over: Partial<Snapshot> = {}, local: Partial<PlayerState> = {}): Snapshot {
  return {
    tick: 0,
    ackSeq: 0,
    self: 1,
    phase: 'live',
    phaseEndsAt: 97.4,
    round: 1,
    scoreRaiders: 3,
    scoreWardens: 2,
    firstTo: 8,
    you: {
      money: 4450,
      primary: '',
      secondary: 'sparrow',
      grenades: [0, 0, 0, 0, 0],
      hasBomb: false,
      defuseKit: false,
      ownedSlots: 0,
    },
    players: [player(local)],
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

function event(over: Partial<Event>): Event {
  return {
    type: 'shot',
    actor: 0,
    target: 0,
    pos: { x: 0, y: 0, z: 0 },
    pos2: { x: 0, y: 0, z: 0 },
    weapon: '',
    value: 0,
    flags: 0,
    dir: { x: 0, y: 0, z: 0 },
    group: 'chest',
    radius: 0,
    ...over,
  };
}

describe('HUD formatting', () => {
  it('formats money, ammo and round timer', () => {
    expect(formatMoney(4450)).toBe('$4450');
    expect(formatMoney(800)).toBe('$800');
    expect(formatAmmo(27, 90)).toBe('27 / 90');
    expect(formatAmmo(20, 120)).toBe('20 / 120');
    expect(formatRoundTime(97_400)).toBe('1:37');
    expect(formatRoundTime(5_000)).toBe('0:05');
    expect(formatRoundTime(0)).toBe('0:00');
    expect(formatRoundTime(-50)).toBe('0:00');
  });
});

describe('HUD snapshot reducer', () => {
  it('maps local state, timer and scores', () => {
    const m = buildHudModel();
    m.applySnapshot(
      snapshot(
        { tick: 0, phaseEndsAt: 97.4, scoreRaiders: 3, scoreWardens: 2 },
        { health: 87, armor: 100, helmet: true, ammo: 27, reserve: 90, weaponId: 'marauder', activeSlot: 1 },
      ),
      1,
    );
    expect(m.money).toBe(4450);
    expect(m.health).toBe(87);
    expect(m.armor).toBe(100);
    expect(m.helmet).toBe(true);
    expect(m.ammo).toBe(27);
    expect(m.reserve).toBe(90);
    expect(m.weaponId).toBe('marauder');
    expect(m.weaponSlot).toBe(1);
    expect(m.phase).toBe('live');
    expect(m.roundTimeMs).toBeCloseTo(97_400, 0);
    expect(m.scoreRaiders).toBe(3);
    expect(m.scoreWardens).toBe(2);
    expect(m.spectating).toBe(false);
    expect(formatMoney(m.money)).toBe('$4450');
    expect(formatAmmo(m.ammo, m.reserve)).toBe('27 / 90');
    expect(formatRoundTime(m.roundTimeMs)).toBe('1:37');
  });

  it('tracks freeze timer from the simulation clock', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot({ phase: 'freeze', tick: 0, phaseEndsAt: 5 }), 1);
    expect(m.phase).toBe('freeze');
    expect(m.roundTimeMs).toBe(5000);
    expect(formatRoundTime(m.roundTimeMs)).toBe('0:05');
  });

  it('marks a dead local player as spectating', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot({}, { flags: 0, health: 0, ammo: 0 }), 1);
    expect(m.health).toBe(0);
    expect(m.spectating).toBe(true);
  });

  it('copies private grenade counts, bomb flag and low ammo', () => {
    const m = buildHudModel();
    const s = snapshot({}, { ammo: 3, weaponId: 'marauder', activeSlot: 1 });
    s.you = { ...s.you, grenades: [1, 2, 0, 0, 0], hasBomb: true };
    m.applySnapshot(s, 1);
    expect(m.hasBomb).toBe(true);
    expect(m.grenadeCounts.frag).toBe(1);
    expect(m.grenadeCounts.flashbang).toBe(2);
    expect(m.lowAmmo).toBe(true);
    m.applySnapshot(snapshot({}, { ammo: 12, weaponId: 'marauder', activeSlot: 1 }), 1);
    expect(m.lowAmmo).toBe(false);
  });

  it('sets scope only for scoped sniper weapons', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot({}, { weaponId: 'titan', zoomLevel: 1, flags: PLAYER_FLAG_ALIVE | PLAYER_FLAG_SCOPED }), 1);
    expect(m.scope).toBe(true);
    m.applySnapshot(snapshot({}, { weaponId: 'kestrel', zoomLevel: 2, flags: PLAYER_FLAG_ALIVE | PLAYER_FLAG_SCOPED }), 1);
    expect(m.scope).toBe(true);
    m.applySnapshot(snapshot({}, { weaponId: 'titan', zoomLevel: 0 }), 1);
    expect(m.scope).toBe(false);
    m.applySnapshot(snapshot({}, { weaponId: 'sparrow', zoomLevel: 0 }), 1);
    expect(m.scope).toBe(false);
  });
});

describe('HUD event reducer', () => {
  it('sets hitMarkerAt on own hit confirm only', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot(), 1);
    m.applyEvent(event({ type: 'hit-confirm', actor: 2, target: 1, value: 20 }), 1000);
    expect(m.hitMarkerAt).toBe(0);
    m.applyEvent(event({ type: 'hit-confirm', actor: 1, target: 2, value: 20 }), 1234);
    expect(m.hitMarkerAt).toBe(1234);
  });

  it('sets damageAt on own damage and takes lowered health from the next snapshot', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot({}, { health: 100 }), 1);
    m.applyEvent(event({ type: 'damage', actor: 2, target: 1, value: 13 }), 2500);
    expect(m.damageAt).toBe(2500);
    expect(m.health).toBe(100);
    m.applySnapshot(snapshot({}, { health: 87 }), 1);
    expect(m.health).toBe(87);
    expect(m.damageAt).toBe(2500);
  });

  it('keeps kill feed newest first capped at five', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot(), 1);
    for (let i = 1; i <= 7; i++) {
      m.applyEvent(
        event({ type: 'kill', actor: 1, target: 10 + i, weapon: 'sparrow', flags: i === 7 ? 1 : 0 }),
        1000 + i,
      );
    }
    expect(m.killFeed).toHaveLength(5);
    expect(m.killFeed[0].target).toBe(17);
    expect(m.killFeed[0].headshot).toBe(true);
    expect(m.killFeed[4].target).toBe(13);
    const previous = m.killFeed;
    m.applyEvent(event({ type: 'kill', actor: 1, target: 99, weapon: 'sparrow', flags: 0 }), 2000);
    expect(m.killFeed).not.toBe(previous);
  });

  it('sets flashUntil from blind ticks', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot(), 1);
    m.applyEvent(event({ type: 'flash', actor: 2, target: 1, value: 64 }), 5000);
    expect(m.flashUntil).toBe(6000);
    m.applyEvent(event({ type: 'flash', actor: 2, target: 99, value: 128 }), 5000);
    expect(m.flashUntil).toBe(6000);
  });

  it('shows round, plant and match banners', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot(), 1);
    m.applyEvent(event({ type: 'round-end', value: 1 }), 1000);
    expect(m.banner).toMatch(/Raiders/i);
    m.applyEvent(event({ type: 'planted', actor: 1, weapon: 'A' }), 2000);
    expect(m.banner).toMatch(/planted/i);
    expect(m.banner).toMatch(/A/);
    m.applyEvent(event({ type: 'match-end', value: 2 }), 3000);
    expect(m.banner).toMatch(/Wardens/i);
    expect(m.banner).toMatch(/match/i);
  });

  it('shows a notice for own buy/sell and server notices, then expires it', () => {
    const m = buildHudModel();
    m.applySnapshot(snapshot(), 1);
    m.applyEvent(event({ type: 'buy', actor: 1, weapon: 'marauder', value: 2700 }), 1000);
    expect(m.notice).toMatch(/marauder/i);
    m.applySnapshot(snapshot(), 1, 5000);
    expect(m.notice).toBe('');
    m.applyNotice('Not enough money', 6000);
    expect(m.notice).toBe('Not enough money');
  });
});
