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
  connect(dest: unknown): unknown {
    this.connected.push(dest);
    return dest;
  }
  disconnect(): void {}
}

class FakeGain extends FakeNode {
  gain = new FakeParam();
}

class FakeSource extends FakeNode {
  buffer: unknown = null;
  loop = false;
  started = 0;
  stopped = false;
  start(): void {
    this.started++;
  }
  stop(): void {
    this.stopped = true;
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
});
