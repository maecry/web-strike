import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Event, Snapshot } from '../net/protocol';
import type { Manifest } from '../render/mapMesh';
import type { GameData } from '../render/scene';
import { AudioSystem } from './audio';

class FakeParam {
  value = 0;
  setValueAtTime(v: number): void {
    this.value = v;
  }
  linearRampToValueAtTime(v: number): void {
    this.value = v;
  }
  exponentialRampToValueAtTime(v: number): void {
    this.value = v;
  }
}

class FakeNode {
  connected: unknown[] = [];
  disconnected = false;
  connect(dest: unknown): unknown {
    this.connected.push(dest);
    return dest;
  }
  disconnect(): void {
    this.disconnected = true;
  }
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  started = 0;
  stopped = false;
  stoppedAt = -1;
  onended: (() => void) | null = null;
  start(): void {
    this.started++;
  }
  stop(when = 0): void {
    this.stopped = true;
    this.stoppedAt = when;
  }
  fireEnded(): void {
    const cb = this.onended;
    if (cb) cb();
  }
}

class FakePanner extends FakeNode {
  panningModel = '';
  distanceModel = '';
  refDistance = 0;
  maxDistance = 0;
  rolloffFactor = 0;
  positionX = new FakeParam();
  positionY = new FakeParam();
  positionZ = new FakeParam();
}

class FakeListener {
  positionX = new FakeParam();
  positionY = new FakeParam();
  positionZ = new FakeParam();
  forwardX = new FakeParam();
  forwardY = new FakeParam();
  forwardZ = new FakeParam();
  upX = new FakeParam();
  upY = new FakeParam();
  upZ = new FakeParam();
}

class FakeBuffer {
  duration = 1;
  constructor(
    public channels = 1,
    public length = 8,
  ) {}
  getChannelData(): Float32Array {
    return new Float32Array(this.length);
  }
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state: 'suspended' | 'running' | 'closed' = 'suspended';
  sampleRate = 48000;
  currentTime = 0;
  destination = new FakeNode();
  listener = new FakeListener();
  gains: FakeGain[] = [];
  sources: FakeSource[] = [];
  panners: FakePanner[] = [];
  resumeCalls = 0;
  decodeCalls = 0;
  constructor() {
    FakeAudioContext.instances.push(this);
  }
  createGain(): FakeGain {
    const g = new FakeGain();
    this.gains.push(g);
    return g;
  }
  createBufferSource(): FakeSource {
    const s = new FakeSource();
    this.sources.push(s);
    return s;
  }
  createPanner(): FakePanner {
    const p = new FakePanner();
    this.panners.push(p);
    return p;
  }
  createBuffer(channels: number, length: number): FakeBuffer {
    return new FakeBuffer(channels, length);
  }
  decodeAudioData(): Promise<FakeBuffer> {
    this.decodeCalls++;
    return Promise.resolve(new FakeBuffer());
  }
  resume(): Promise<void> {
    this.resumeCalls++;
    this.state = 'running';
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
}

const manifest = (sfx: Record<string, string> = {}): Manifest =>
  ({
    version: 1,
    materials: {},
    operators: { raiders: '', wardens: '' },
    particles: {},
    sfx: {
      impact_concrete: '/assets/local/sfx/impact_concrete.wav',
      impact_metal: '/assets/local/sfx/impact_metal.wav',
      impact_wood: '/assets/local/sfx/impact_wood.wav',
      impact_flesh: '/assets/local/sfx/impact_flesh.wav',
      click: '/assets/local/sfx/click.wav',
      buy: '/assets/local/sfx/buy.wav',
      round_start: '/assets/local/sfx/round_start.wav',
      round_win: '/assets/local/sfx/round_win.wav',
      round_lose: '/assets/local/sfx/round_lose.wav',
      charge_beep: '/assets/local/sfx/charge_beep.wav',
      fire_loop: '/assets/local/sfx/fire_loop.wav',
      ...sfx,
    },
    radar: { iconUrl: '' },
    files: [],
  }) as unknown as Manifest;

const weapons: GameData = {
  weapons: {
    sparrow: {
      id: 'sparrow',
      sounds: {
        fire: '/assets/local/sounds/sparrow/fire.wav',
        clipout: '/assets/local/sounds/sparrow/clipout.wav',
        clipin: '/assets/local/sounds/sparrow/clipin.wav',
        bolt: '/assets/local/sounds/sparrow/bolt.wav',
        draw: '/assets/local/sounds/sparrow/draw.wav',
        empty: '/assets/local/sounds/sparrow/empty.wav',
      },
    },
  },
};

function makeSnapshot(): Snapshot {
  return {
    tick: 100,
    ackSeq: 0,
    self: 1,
    phase: 'live',
    phaseEndsAt: 0,
    round: 1,
    scoreRaiders: 0,
    scoreWardens: 0,
    firstTo: 8,
    you: { money: 800, primary: '', secondary: 'sparrow', grenades: [0, 0, 0, 0, 0], hasBomb: false, defuseKit: false, ownedSlots: 0 },
    players: [
      { id: 1, team: 'raiders', pos: { x: 0, y: 0, z: 0 } },
      { id: 2, team: 'wardens', pos: { x: 200, y: 0, z: 100 } },
    ] as Snapshot['players'],
    projectiles: [],
    smokes: [],
    fires: [],
    bomb: { carrier: 0, planted: false, pos: { x: 0, y: 0, z: 0 }, plantTick: 0, explodeTick: 0, defuser: 0, defuseEndTick: 0, plantProgress: 0, defuseProgress: 0 },
    spotted: [],
    events: [],
  };
}

function makeEvent(patch: Partial<Event>): Event {
  return {
    type: 'shot',
    actor: 1,
    target: 0,
    pos: { x: 0, y: 64, z: 0 },
    pos2: { x: 0, y: 64, z: -500 },
    weapon: 'sparrow',
    value: 0,
    flags: 0,
    dir: { x: 0, y: 0, z: -1 },
    group: 'chest',
    radius: 0,
    ...patch,
  };
}

function snapWith(patch: Partial<Snapshot>): Snapshot {
  return { ...makeSnapshot(), ...patch };
}

function fetchedUrls(): string[] {
  return fetchMock.mock.calls.map((c) => String(c[0]));
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i++) await Promise.resolve();
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  FakeAudioContext.instances = [];
  (globalThis as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
  fetchMock = vi.fn(async (url: unknown) => {
    if (String(url).includes('missing')) return { ok: false, status: 404, arrayBuffer: async () => new ArrayBuffer(0) };
    return { ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(16) };
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext;
  vi.restoreAllMocks();
});

describe('AudioSystem', () => {
  it('unlock creates and resumes a context and wires master -> sfx/ui gains', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    expect(FakeAudioContext.instances.length).toBe(1);
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.resumeCalls).toBeGreaterThanOrEqual(1);
    expect(ctx.state).toBe('running');
    // master, sfx, ui are the first three gains.
    expect(ctx.gains.length).toBe(3);
    expect(ctx.gains[0]!.connected).toContain(ctx.destination);
    expect(ctx.gains[1]!.connected).toContain(ctx.gains[0]!);
    expect(ctx.gains[2]!.connected).toContain(ctx.gains[0]!);
    audio.dispose();
  });

  it('self shot plays 2D, caches the decoded buffer and increments sources', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    const snap = makeSnapshot();
    audio.playEvent(makeEvent({ type: 'shot', actor: 1 }), snap, 1);
    await flush();
    audio.playEvent(makeEvent({ type: 'shot', actor: 1 }), snap, 1);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![0]).toBe('/assets/local/sounds/sparrow/fire.wav');
    expect(ctx.decodeCalls).toBe(1);
    expect(ctx.panners.length).toBe(0);
    expect(audio.debugCounters.sources).toBe(2);
    expect(audio.debugCounters.failedLoads).toBe(0);
    // Both 2D shot sources route through a gain into the sfx bus (gains[1]).
    const playGains = ctx.gains.slice(3);
    expect(playGains.length).toBe(2);
    expect(playGains[0]!.connected).toContain(ctx.gains[1]!);
    expect(playGains[0]!.gain.value).toBe(1);
    audio.dispose();
  });

  it('silenced self shots use the same WAV at reduced gain', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    audio.playEvent(makeEvent({ type: 'shot', actor: 1, flags: 1 << 1 }), makeSnapshot(), 1);
    await flush();
    expect(ctx.gains[3]!.gain.value).toBeLessThan(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    audio.dispose();
  });

  it('remote shot uses a positional HRTF PannerNode', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    const ev = makeEvent({ type: 'shot', actor: 2, pos: { x: 300, y: 64, z: -200 } });
    audio.playEvent(ev, makeSnapshot(), 1);
    await flush();
    expect(ctx.panners.length).toBe(1);
    const panner = ctx.panners[0]!;
    expect(panner.panningModel).toBe('HRTF');
    expect(panner.positionX.value).toBe(300);
    expect(panner.positionZ.value).toBe(-200);
    expect(ctx.gains[3]!.connected).toContain(panner);
    expect(panner.connected).toContain(ctx.gains[1]!);
    audio.dispose();
  });

  it("another player's reload is positional, not a centered 2D sound", async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    audio.playEvent(makeEvent({ type: 'reload-start', actor: 2 }), makeSnapshot(), 1);
    await flush();
    expect(ctx.panners.length).toBe(1);
    const playGain = ctx.gains[3]!;
    expect(playGain.connected[0]).toBeInstanceOf(FakePanner);
    expect(playGain.connected).not.toContain(ctx.gains[1]!);
    // Self reload additionally creates a 2D gain into sfx.
    const before = ctx.gains.length;
    audio.playEvent(makeEvent({ type: 'reload-start', actor: 1 }), makeSnapshot(), 1);
    await flush();
    expect(ctx.gains.length).toBeGreaterThan(before);
    expect(ctx.gains[before]!.connected).toContain(ctx.gains[1]!);
    audio.dispose();
  });

  it('missing URL increments failedLoads once and never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const audio = new AudioSystem(manifest({ click: '/assets/local/sfx/missing.wav' }), weapons);
    await audio.unlock();
    expect(() => audio.playUi('click')).not.toThrow();
    await flush();
    expect(audio.debugCounters.failedLoads).toBe(1);
    expect(audio.debugCounters.sources).toBe(0);
    audio.playUi('click');
    await flush();
    expect(audio.debugCounters.failedLoads).toBe(1);
    expect(warn).toHaveBeenCalledTimes(1);
    audio.dispose();
  });

  it('setVolumes and setMuted update the bus gain values', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    audio.setVolumes(0.5, 0.25, 0.6);
    audio.setMuted(true);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    expect(ctx.gains[0]!.gain.value).toBe(0);
    expect(ctx.gains[1]!.gain.value).toBe(0.25);
    expect(ctx.gains[2]!.gain.value).toBe(0.6);
    audio.setMuted(false);
    expect(ctx.gains[0]!.gain.value).toBe(0.5);
    audio.setVolumes(1, 0, 1);
    expect(ctx.gains[0]!.gain.value).toBe(1);
    expect(ctx.gains[1]!.gain.value).toBe(0);
    expect(ctx.gains[2]!.gain.value).toBe(1);
    audio.dispose();
  });

  it('playUi routes through the ui bus and sync updates the listener', async () => {
    const audio = new AudioSystem(manifest({ round_start: '/assets/local/sfx/round_start.wav' }), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    audio.playUi('roundStart');
    await flush();
    expect(ctx.gains[3]!.connected).toContain(ctx.gains[2]!);
    expect(audio.debugCounters.sources).toBe(1);
    audio.sync(makeSnapshot(), 1, { x: 10, y: 64, z: 20 }, 90);
    expect(ctx.listener.positionX.value).toBe(10);
    expect(ctx.listener.positionZ.value).toBe(20);
    // yaw 90 deg: forward = (-sin90, 0, -cos90) = (-1, 0, 0)
    expect(ctx.listener.forwardX.value).toBeCloseTo(-1);
    expect(ctx.listener.forwardZ.value).toBeCloseTo(0);
    audio.dispose();
  });

  it('disconnects one-shot source, gain and panner on ended', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    // Positional remote shot: source -> gain -> panner.
    audio.playEvent(makeEvent({ type: 'shot', actor: 2, pos: { x: 300, y: 64, z: -200 } }), makeSnapshot(), 1);
    await flush();
    const src = ctx.sources[0]!;
    const gain = ctx.gains[3]!;
    const panner = ctx.panners[0]!;
    expect(src.onended).toBeTypeOf('function');
    expect(src.disconnected).toBe(false);
    src.fireEnded();
    expect(src.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);
    expect(panner.disconnected).toBe(true);
    expect(src.onended).toBeNull();

    // 2D self shot: source -> gain (no panner).
    audio.playEvent(makeEvent({ type: 'shot', actor: 1 }), makeSnapshot(), 1);
    await flush();
    const src2 = ctx.sources[1]!;
    const gain2 = ctx.gains[4]!;
    expect(src2.disconnected).toBe(false);
    src2.fireEnded();
    expect(src2.disconnected).toBe(true);
    expect(gain2.disconnected).toBe(true);
    expect(audio.debugCounters.sources).toBe(2);
    expect(audio.debugCounters.failedLoads).toBe(0);
    audio.dispose();
  });

  it('emits phase cues once per transition and uses EvRoundEnd winner', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const cam = { x: 0, y: 64, z: 0 };
    audio.sync(snapWith({ phase: 'freeze' }), 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(1);
    expect(fetchedUrls()).toContain('/assets/local/sfx/round_start.wav');

    // Repeated frames in the same phase must not replay the cue.
    audio.sync(snapWith({ phase: 'freeze' }), 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(1);

    audio.sync(snapWith({ phase: 'live' }), 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(1);

    const roundEnd = snapWith({
      phase: 'round-end',
      scoreRaiders: 1,
      events: [makeEvent({ type: 'round-end', value: 1 })],
    });
    audio.playEvent(roundEnd.events[0]!, roundEnd, 1);
    audio.sync(roundEnd, 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(2);
    expect(fetchedUrls()).toContain('/assets/local/sfx/round_win.wav');
    expect(fetchedUrls()).not.toContain('/assets/local/sfx/round_lose.wav');

    audio.sync(roundEnd, 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(2);
    audio.dispose();
  });

  it('plays halftime win/lose using EvRoundEnd winner and pre-swap local team', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const cam = { x: 0, y: 64, z: 0 };
    const raiderLocal = [
      { id: 1, team: 'raiders', pos: { x: 0, y: 0, z: 0 } },
      { id: 2, team: 'wardens', pos: { x: 200, y: 0, z: 100 } },
    ] as Snapshot['players'];
    const swappedPlayers = [
      { id: 1, team: 'wardens', pos: { x: 0, y: 0, z: 0 } },
      { id: 2, team: 'raiders', pos: { x: 200, y: 0, z: 100 } },
    ] as Snapshot['players'];

    // Round that triggers halftime: local player is a raider and raiders win.
    audio.sync(snapWith({ phase: 'live', players: raiderLocal }), 1, cam, 0);
    await flush();
    const halftime = snapWith({
      phase: 'halftime',
      scoreRaiders: 0,
      scoreWardens: 1,
      players: swappedPlayers,
      events: [makeEvent({ type: 'round-end', value: 1 })],
    });
    audio.playEvent(halftime.events[0]!, halftime, 1);
    audio.sync(halftime, 1, cam, 0);
    await flush();
    expect(fetchedUrls()).toContain('/assets/local/sfx/round_win.wav');
    expect(fetchedUrls()).not.toContain('/assets/local/sfx/round_lose.wav');
    expect(audio.debugCounters.sources).toBe(1);

    // Repeated halftime frames dedupe; then the swapped round starts.
    audio.sync(halftime, 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(1);
    audio.sync(snapWith({ phase: 'freeze', players: swappedPlayers }), 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(2);
    audio.sync(snapWith({ phase: 'live', players: swappedPlayers }), 1, cam, 0);
    await flush();

    // After the swap local player is a warden and loses to raiders (EvRoundEnd value 1).
    const loseEnd = snapWith({
      phase: 'round-end',
      scoreRaiders: 1,
      scoreWardens: 1,
      players: swappedPlayers,
      events: [makeEvent({ type: 'round-end', value: 1 })],
    });
    audio.sync(loseEnd, 1, cam, 0);
    await flush();
    expect(audio.debugCounters.sources).toBe(3);
    expect(fetchedUrls()).toContain('/assets/local/sfx/round_lose.wav');
    expect(fetchedUrls().filter((u) => u === '/assets/local/sfx/round_win.wav').length).toBe(1);
    audio.dispose();
  });

  it('starts a positional fire loop, fades and disconnects it when the fire ends', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    const cam = { x: 0, y: 64, z: 0 };
    const fire = {
      id: 7,
      kind: 'firebomb',
      pos: { x: 100, y: 0, z: 200 },
      radius: 150,
      owner: 1,
      startTick: 0,
      endTick: 640,
      nextDamageTick: 0,
    };
    audio.sync(snapWith({ fires: [fire] }), 1, cam, 0);
    await flush();
    expect(ctx.sources.length).toBe(1);
    const src = ctx.sources[0]!;
    const gain = ctx.gains[3]!;
    const panner = ctx.panners[0]!;
    expect(src.loop).toBe(true);
    expect(src.started).toBe(1);
    expect(panner.panningModel).toBe('HRTF');
    expect(panner.positionX.value).toBe(100);
    expect(panner.positionZ.value).toBe(200);
    expect(gain.gain.value).toBe(0.85);
    expect(gain.connected).toContain(panner);
    expect(panner.connected).toContain(ctx.gains[1]);
    expect(audio.debugCounters.sources).toBe(1);

    // Moving fire updates the existing panner without starting another source.
    audio.sync(snapWith({ fires: [{ ...fire, pos: { x: 500, y: 0, z: -300 } }] }), 1, cam, 0);
    await flush();
    expect(ctx.sources.length).toBe(1);
    expect(panner.positionX.value).toBe(500);
    expect(panner.positionZ.value).toBe(-300);

    // Fire gone: fade ramp + scheduled stop, then onended disconnects the graph.
    ctx.currentTime = 5;
    audio.sync(makeSnapshot(), 1, cam, 0);
    await flush();
    expect(src.stopped).toBe(true);
    expect(src.stoppedAt).toBeCloseTo(5.22, 5);
    expect(gain.gain.value).toBeCloseTo(0.0001, 6);
    expect(src.disconnected).toBe(false);
    src.fireEnded();
    expect(src.disconnected).toBe(true);
    expect(gain.disconnected).toBe(true);
    expect(panner.disconnected).toBe(true);
    expect(audio.debugCounters.failedLoads).toBe(0);
    audio.dispose();
  });

  it('schedules charge beeps with the interval ramping from 1.0s toward 0.12s', async () => {
    const audio = new AudioSystem(manifest(), weapons);
    await audio.unlock();
    const ctx = FakeAudioContext.instances[0]!;
    const cam = { x: 0, y: 64, z: 0 };
    const base = makeSnapshot();
    base.bomb = {
      ...base.bomb,
      planted: true,
      pos: { x: 10, y: 0, z: 20 },
      plantTick: base.tick,
      explodeTick: base.tick + 40 * 64,
    };
    const times: number[] = [];
    let seenSources = 0;
    for (let i = 0; i <= 2050; i++) {
      const t = i / 50; // 20 ms steps over 41 s
      ctx.currentTime = t;
      audio.sync(base, 1, cam, 0);
      await flush();
      while (seenSources < ctx.sources.length) {
        seenSources++;
        times.push(t);
      }
    }
    expect(times.length).toBeGreaterThan(50);
    expect(times[0]).toBeGreaterThanOrEqual(1.0);
    expect(times[0]).toBeLessThanOrEqual(1.05);
    const gaps = times.slice(1).map((v, i) => v - times[i]!);
    expect(gaps[0]).toBeGreaterThan(0.9);
    const lastGap = gaps[gaps.length - 1]!;
    expect(lastGap).toBeLessThanOrEqual(0.2);
    expect(lastGap).toBeGreaterThanOrEqual(0.1);
    for (let i = 1; i < gaps.length; i++) {
      // 20 ms sampling jitter: gaps must trend down, not up.
      expect(gaps[i]!).toBeLessThanOrEqual(gaps[i - 1]! + 0.021);
    }
    expect(fetchedUrls().filter((u) => u === '/assets/local/sfx/charge_beep.wav').length).toBe(1);
    expect(audio.debugCounters.sources).toBe(times.length);
    expect(audio.debugCounters.failedLoads).toBe(0);
    audio.dispose();
  });
});
