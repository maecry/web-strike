// Web Audio playback for match events. All real sounds are reference-game WAVs
// from manifest.sfx / weapons.json; only EvSmokeBloom's hiss is synthesized.
//
// Event flag convention (must match internal/game/combat.go and sim.go):
//   all events flags: bit0 = headshot, bit1 = silenced, bit2 = underhand
//   EvImpact flags bits 0-1 = surface class: 0 concrete/other, 1 metal, 2 wood, 3 flesh
// A silenced shot reuses the weapon's reference fire WAV at lower gain and
// shorter panner range (manifest.sfx has no separate silenced clip).
import type { Event, Phase, Snapshot, Team } from '../net/protocol';
import type { Manifest } from '../render/mapMesh';
import type { GameData } from '../render/scene';

const FLAG_SILENCED = 1 << 1;
const TICK_RATE = 64;
const BOMB_TIMER_SECONDS = 40;
const IMPACT_KEYS = ['impact_concrete', 'impact_metal', 'impact_wood', 'impact_flesh'] as const;
const UI_KEYS = {
  click: 'click',
  buy: 'buy',
  roundStart: 'round_start',
  roundWin: 'round_win',
  roundLose: 'round_lose',
} as const;

export type UiSoundName = keyof typeof UI_KEYS;

export interface AudioCounters {
  sources: number;
  failedLoads: number;
}

interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

interface PlayOptions {
  target: 'sfx' | 'ui';
  gain?: number;
  pos?: Vec3Like;
  refDistance?: number;
  maxDistance?: number;
}

interface LoopFx {
  src: AudioBufferSourceNode | null;
  gain: GainNode | null;
  panner: PannerNode | null;
  pos: Vec3Like;
  stopping: boolean;
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function teamFromEventValue(v: number): Team | null {
  if (v === 1) return 'raiders';
  if (v === 2) return 'wardens';
  return null;
}

/** Release a finished source's node graph so one-shots don't accumulate. */
function cleanupOnEnded(src: AudioBufferSourceNode, nodes: (AudioNode | null)[]): void {
  try {
    src.onended = () => {
      try {
        src.disconnect();
      } catch {
        // already disconnected
      }
      for (const n of nodes) {
        if (!n) continue;
        try {
          n.disconnect();
        } catch {
          // already disconnected
        }
      }
      src.onended = null;
    };
  } catch {
    // ignore implementations that reject onended assignment
  }
}

function setPannerPos(p: PannerNode, pos: Vec3Like): void {
  try {
    const anyP = p as unknown as {
      positionX?: AudioParam;
      positionY?: AudioParam;
      positionZ?: AudioParam;
    };
    if (anyP.positionX && anyP.positionY && anyP.positionZ) {
      anyP.positionX.value = pos.x;
      anyP.positionY.value = pos.y;
      anyP.positionZ.value = pos.z;
    } else {
      (p as unknown as { setPosition?: (x: number, y: number, z: number) => void }).setPosition?.(pos.x, pos.y, pos.z);
    }
  } catch {
    // ignore listener/param differences across implementations
  }
}

export class AudioSystem {
  readonly debugCounters: AudioCounters = { sources: 0, failedLoads: 0 };

  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private uiGain: GainNode | null = null;
  private volumes = { master: 0.8, sfx: 0.8, ui: 0.8 };
  private muted = false;
  private disposed = false;

  private readonly buffers = new Map<string, AudioBuffer | null>();
  private readonly pending = new Map<string, Promise<AudioBuffer | null>>();
  private readonly failedUrls = new Set<string>();
  private noiseBuffer: AudioBuffer | null = null;
  private readonly timers = new Set<number>();

  private readonly loops = new Map<number, LoopFx>();
  private lastPhase: Phase | null = null;
  private localTeam: Team | null = null;
  private roundWinner: Team | null = null;
  private planted = false;
  private plantedAt = 0;
  private explodeAtAbs = 0;
  private nextBeepAt = 0;
  private listenerPos: Vec3Like = { x: 0, y: 0, z: 0 };
  private listenerYaw = 0;

  constructor(
    private readonly manifest: Manifest,
    private readonly weapons: GameData,
  ) {}

  private get sfxUrls(): Record<string, string> {
    return (this.manifest.sfx ?? {}) as Record<string, string>;
  }

  /** Creates/resumes the AudioContext; call from a user gesture. */
  async unlock(): Promise<void> {
    if (this.disposed) return;
    if (!this.ctx) {
      const g = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
      const Ctor = g.AudioContext ?? g.webkitAudioContext;
      if (!Ctor) return;
      try {
        const ctx = new Ctor();
        this.ctx = ctx;
        this.master = ctx.createGain();
        this.sfxGain = ctx.createGain();
        this.uiGain = ctx.createGain();
        this.master.connect(ctx.destination);
        this.sfxGain.connect(this.master);
        this.uiGain.connect(this.master);
        this.applyGains();
      } catch {
        this.ctx = null;
        return;
      }
    }
    try {
      if (this.ctx.state === 'suspended' && typeof this.ctx.resume === 'function') await this.ctx.resume();
    } catch {
      // resume can reject without a gesture; later gestures retry unlock()
    }
  }

  /** Volumes are 0..1 fractions. Master follows mute. */
  setVolumes(master: number, sfx: number, ui: number): void {
    this.volumes = {
      master: clamp01(Number.isFinite(master) ? master : this.volumes.master),
      sfx: clamp01(Number.isFinite(sfx) ? sfx : this.volumes.sfx),
      ui: clamp01(Number.isFinite(ui) ? ui : this.volumes.ui),
    };
    this.applyGains();
  }

  setMuted(m: boolean): void {
    this.muted = Boolean(m);
    this.applyGains();
  }

  private applyGains(): void {
    if (this.master) this.master.gain.value = this.muted ? 0 : this.volumes.master;
    if (this.sfxGain) this.sfxGain.gain.value = this.volumes.sfx;
    if (this.uiGain) this.uiGain.gain.value = this.volumes.ui;
  }

  private markFailed(url: string, err?: unknown): void {
    if (this.failedUrls.has(url)) return;
    this.failedUrls.add(url);
    this.debugCounters.failedLoads++;
    console.warn(`audio: failed to load ${url}`, err instanceof Error ? err.message : err ?? '');
  }

  private async getBuffer(url: string): Promise<AudioBuffer | null> {
    if (!url) {
      this.markFailed('(missing url)');
      return null;
    }
    if (this.buffers.has(url)) return this.buffers.get(url) ?? null;
    const inFlight = this.pending.get(url);
    if (inFlight) return inFlight;
    const ctx = this.ctx;
    if (!ctx) return null;
    const request = (async (): Promise<AudioBuffer | null> => {
      try {
        const res = await fetch(url);
        if (!res || res.ok === false) throw new Error(`HTTP ${res ? res.status : 'error'}`);
        const data = await res.arrayBuffer();
        const buf = await ctx.decodeAudioData(data);
        if (!buf) throw new Error('decode returned no buffer');
        this.buffers.set(url, buf);
        return buf;
      } catch (err) {
        this.buffers.set(url, null);
        this.markFailed(url, err);
        return null;
      } finally {
        this.pending.delete(url);
      }
    })();
    this.pending.set(url, request);
    return request;
  }

  private playUrl(url: string, opts: PlayOptions): void {
    const ctx = this.ctx;
    if (!ctx || !url) {
      if (!url) this.markFailed('(missing url)');
      return;
    }
    void this.getBuffer(url).then((buf) => {
      if (!buf || this.disposed) return;
      this.startBuffer(buf, opts);
    });
  }

  private startBuffer(buf: AudioBuffer, opts: PlayOptions): void {
    const ctx = this.ctx;
    if (!ctx || this.disposed) return;
    try {
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      gain.gain.value = opts.gain ?? 1;
      src.connect(gain);
      const dest = opts.target === 'ui' ? this.uiGain : this.sfxGain;
      let panner: PannerNode | null = null;
      if (opts.pos) {
        panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = opts.refDistance ?? 200;
        panner.maxDistance = opts.maxDistance ?? 8000;
        panner.rolloffFactor = 1.2;
        setPannerPos(panner, opts.pos);
        gain.connect(panner);
        panner.connect(dest ?? ctx.destination);
      } else {
        gain.connect(dest ?? ctx.destination);
      }
      cleanupOnEnded(src, [gain, panner]);
      src.start();
      this.debugCounters.sources++;
    } catch {
      // never let a playback failure crash the match loop
    }
  }

  private play2D(url: string, gain: number, target: 'sfx' | 'ui' = 'sfx'): void {
    this.playUrl(url, { target, gain });
  }

  private playPos(url: string, pos: Vec3Like, gain = 1, refDistance = 200, maxDistance = 8000): void {
    this.playUrl(url, { target: 'sfx', gain, pos, refDistance, maxDistance });
  }

  playUi(name: UiSoundName): void {
    const key = UI_KEYS[name];
    const url = this.sfxUrls[key];
    if (!url) {
      this.markFailed(`sfx.${key}`);
      return;
    }
    this.play2D(url, 1, 'ui');
  }

  private weaponSound(weapon: string, name: string): string {
    return this.weapons.weapons?.[weapon]?.sounds?.[name] ?? '';
  }

  playEvent(e: Event, snapshot: Snapshot, localId: number): void {
    if (this.disposed || !this.ctx) return;
    const sfx = this.sfxUrls;
    const self = e.actor === localId;
    const actorPos = (): Vec3Like => {
      const p = snapshot.players.find((pl) => pl.id === e.actor);
      if (p) return { x: p.pos.x, y: p.pos.y + 56, z: p.pos.z };
      return { x: e.pos.x, y: e.pos.y, z: e.pos.z };
    };
    const pos = (): Vec3Like => ({ x: e.pos.x, y: e.pos.y, z: e.pos.z });

    switch (e.type) {
      case 'shot': {
        const url = this.weaponSound(e.weapon, 'fire');
        if (!url) break;
        const silenced = (e.flags & FLAG_SILENCED) !== 0;
        if (self) this.play2D(url, silenced ? 0.55 : 1);
        else this.playPos(url, pos(), silenced ? 0.55 : 1, silenced ? 120 : 340, silenced ? 2500 : 9000);
        break;
      }
      case 'reload-start': {
        const url = this.weaponSound(e.weapon, 'clipout') || this.weaponSound(e.weapon, 'reload');
        if (!url) break;
        if (self) this.play2D(url, 0.85);
        else this.playPos(url, actorPos(), 0.85, 120);
        break;
      }
      case 'reload-end': {
        const clipIn = this.weaponSound(e.weapon, 'clipin');
        const bolt = this.weaponSound(e.weapon, 'bolt');
        const url = clipIn || bolt;
        if (!url) break;
        if (self) this.play2D(url, 0.85);
        else this.playPos(url, actorPos(), 0.85, 120);
        if (clipIn && bolt && bolt !== clipIn) {
          const t = globalThis.setTimeout(() => {
            this.timers.delete(t);
            if (this.disposed || !this.ctx) return;
            if (self) this.play2D(bolt, 0.75);
            else this.playPos(bolt, actorPos(), 0.75, 120);
          }, 180) as unknown as number;
          this.timers.add(t);
        }
        break;
      }
      case 'switch': {
        const url = this.weaponSound(e.weapon, 'draw');
        if (!url) break;
        if (self) this.play2D(url, 0.8);
        else this.playPos(url, actorPos(), 0.8, 120);
        break;
      }
      case 'zoom': {
        const zoomIn = this.weaponSound(e.weapon, 'zoomIn');
        const zoomOut = this.weaponSound(e.weapon, 'zoomOut');
        const url = e.value > 0 ? zoomIn || zoomOut : zoomOut || zoomIn;
        if (!url) break;
        if (self) this.play2D(url, 0.8);
        else this.playPos(url, actorPos(), 0.6, 120);
        break;
      }
      case 'dry-fire': {
        const url = this.weaponSound(e.weapon, 'empty') || sfx.empty;
        if (!url) break;
        if (self) this.play2D(url, 0.8);
        else this.playPos(url, actorPos(), 0.8, 120);
        break;
      }
      case 'footstep': {
        const url = sfx.footstep;
        if (!url) break;
        if (self) this.play2D(url, 0.35);
        else this.playPos(url, { x: e.pos.x, y: e.pos.y + 12, z: e.pos.z }, 0.9, 130);
        break;
      }
      case 'landed': {
        const url = sfx.footstep;
        if (!url) break;
        if (self) this.play2D(url, 0.55);
        else this.playPos(url, { x: e.pos.x, y: e.pos.y + 12, z: e.pos.z }, 0.95, 130);
        break;
      }
      case 'grenade-bounce': {
        if (sfx.bounce) this.playPos(sfx.bounce, pos(), 0.8, 170);
        break;
      }
      case 'explosion': {
        if (sfx.explosion) this.playPos(sfx.explosion, pos(), 1.15, 520, 14000);
        break;
      }
      case 'flash': {
        if (e.target === localId && sfx.flash_pop) this.playPos(sfx.flash_pop, pos(), 1, 420, 10000);
        break;
      }
      case 'smoke-bloom': {
        this.playSmokeHiss(pos());
        break;
      }
      case 'plant-start': {
        if (sfx.click) this.playPos(sfx.click, pos(), 0.7, 140);
        break;
      }
      case 'planted': {
        if (sfx.bounce) this.playPos(sfx.bounce, pos(), 0.7, 180);
        break;
      }
      case 'hit-confirm': {
        if (e.actor === localId && sfx.click) this.play2D(sfx.click, 0.7);
        if (sfx.impact_flesh) this.playPos(sfx.impact_flesh, pos(), 0.75, 150);
        break;
      }
      case 'kill': {
        if (e.actor === localId && sfx.click) this.play2D(sfx.click, 0.95);
        break;
      }
      case 'impact': {
        const key = IMPACT_KEYS[e.flags & 3] ?? 'impact_concrete';
        if (sfx[key]) this.playPos(sfx[key], pos(), 0.75, 140);
        break;
      }
      case 'buy': {
        if (self) this.playUi('buy');
        break;
      }
      case 'round-start': {
        // Handled by sync() phase transition so initial freeze and later rounds match.
        break;
      }
      case 'round-end': {
        // Captured here and also scanned in syncPhase; the cue waits for syncPhase.
        this.roundWinner = teamFromEventValue(e.value);
        break;
      }
      default:
        break;
    }
  }

  private playSmokeHiss(pos: Vec3Like): void {
    const ctx = this.ctx;
    if (!ctx || typeof ctx.createBuffer !== 'function') return;
    try {
      if (!this.noiseBuffer) {
        const len = Math.max(1, Math.floor(ctx.sampleRate * 0.9));
        const buf = ctx.createBuffer(1, len, ctx.sampleRate);
        const data = buf.getChannelData(0);
        let seed = 0x9e3779b9;
        for (let i = 0; i < len; i++) {
          seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
          data[i] = (seed / 2147483648 - 1) * 0.6;
        }
        this.noiseBuffer = buf;
      }
      const src = ctx.createBufferSource();
      src.buffer = this.noiseBuffer;
      const gain = ctx.createGain();
      const t = ctx.currentTime;
      try {
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.linearRampToValueAtTime(0.3, t + 0.08);
        gain.gain.exponentialRampToValueAtTime(0.001, t + 0.85);
      } catch {
        gain.gain.value = 0.25;
      }
      src.connect(gain);
      let panner: PannerNode | null = null;
      if (typeof ctx.createPanner === 'function') {
        panner = ctx.createPanner();
        panner.panningModel = 'HRTF';
        panner.distanceModel = 'inverse';
        panner.refDistance = 180;
        panner.maxDistance = 5000;
        panner.rolloffFactor = 1.2;
        setPannerPos(panner, pos);
        gain.connect(panner);
        panner.connect(this.sfxGain ?? ctx.destination);
      } else {
        gain.connect(this.sfxGain ?? ctx.destination);
      }
      cleanupOnEnded(src, [gain, panner]);
      src.start();
      this.debugCounters.sources++;
    } catch {
      // ignore synthesis failures
    }
  }

  private updateListener(cameraPos: Vec3Like, yawDeg: number): void {
    this.listenerPos = { x: cameraPos.x, y: cameraPos.y, z: cameraPos.z };
    this.listenerYaw = yawDeg;
    const ctx = this.ctx;
    if (!ctx) return;
    try {
      const l = ctx.listener as unknown as {
        positionX?: AudioParam;
        positionY?: AudioParam;
        positionZ?: AudioParam;
        forwardX?: AudioParam;
        forwardY?: AudioParam;
        forwardZ?: AudioParam;
        upX?: AudioParam;
        upY?: AudioParam;
        upZ?: AudioParam;
        setPosition?: (x: number, y: number, z: number) => void;
        setOrientation?: (fx: number, fy: number, fz: number, ux: number, uy: number, uz: number) => void;
      };
      const rad = (yawDeg * Math.PI) / 180;
      const fx = -Math.sin(rad);
      const fz = -Math.cos(rad);
      if (l.positionX && l.positionY && l.positionZ) {
        l.positionX.value = cameraPos.x;
        l.positionY.value = cameraPos.y;
        l.positionZ.value = cameraPos.z;
        if (l.forwardX && l.forwardY && l.forwardZ) {
          l.forwardX.value = fx;
          l.forwardY.value = 0;
          l.forwardZ.value = fz;
        }
        if (l.upX && l.upY && l.upZ) {
          l.upX.value = 0;
          l.upY.value = 1;
          l.upZ.value = 0;
        }
      } else {
        l.setPosition?.(cameraPos.x, cameraPos.y, cameraPos.z);
        l.setOrientation?.(fx, 0, fz, 0, 1, 0);
      }
    } catch {
      // ignore
    }
  }

  sync(snapshot: Snapshot, localId: number, cameraPos: Vec3Like, yawDeg: number): void {
    if (this.disposed) return;
    this.updateListener(cameraPos, yawDeg);
    this.syncPhase(snapshot, localId);
    this.syncFires(snapshot);
    this.syncChargeBeep(snapshot);
  }

  private syncPhase(snapshot: Snapshot, localId: number): void {
    const phase = snapshot.phase;
    const prev = this.lastPhase;
    const local = snapshot.players.find((p) => p.id === localId);
    const currentTeam = local?.team ?? null;
    if (phase !== prev) {
      if (phase === 'round-end' || phase === 'halftime' || phase === 'match-end') {
        for (const e of snapshot.events) {
          if (e.type === 'round-end') this.roundWinner = teamFromEventValue(e.value);
        }
      }
      if (phase === 'freeze') {
        this.playUi('roundStart');
      } else if (prev === 'live' && (phase === 'round-end' || phase === 'halftime' || phase === 'match-end')) {
        // EvRoundEnd.Value is the winning side before any halftime swap; compare
        // against the local player's team from the round that just ended.
        const winner = this.roundWinner;
        const myTeam = this.localTeam ?? currentTeam;
        if (winner && myTeam) this.playUi(winner === myTeam ? 'roundWin' : 'roundLose');
        this.roundWinner = null;
      }
      if (phase === 'freeze' || phase === 'live') this.roundWinner = null;
      this.lastPhase = phase;
    }
    this.localTeam = currentTeam;
  }

  private syncChargeBeep(snapshot: Snapshot): void {
    const bomb = snapshot.bomb;
    const ctx = this.ctx;
    if (!bomb.planted) {
      this.planted = false;
      return;
    }
    if (!ctx) return;
    const now = ctx.currentTime;
    if (!this.planted) {
      this.planted = true;
      this.plantedAt = now;
      const remain = Math.max(0, (bomb.explodeTick - snapshot.tick) / TICK_RATE);
      this.explodeAtAbs = now + remain;
      this.nextBeepAt = now + 1.0;
    }
    const bombPos = { x: bomb.pos.x, y: bomb.pos.y + 8, z: bomb.pos.z };
    let guard = 0;
    while (now >= this.nextBeepAt && guard < 4) {
      guard++;
      const beep = this.sfxUrls.charge_beep;
      if (beep) this.playPos(beep, bombPos, 0.9, 220, 6000);
      const elapsed = clamp01((now - this.plantedAt) / BOMB_TIMER_SECONDS);
      const interval = 1.0 - (1.0 - 0.12) * elapsed;
      this.nextBeepAt += interval;
      if (this.nextBeepAt > this.explodeAtAbs + 0.5) break;
    }
  }

  private syncFires(snapshot: Snapshot): void {
    const ctx = this.ctx;
    const url = this.sfxUrls.fire_loop;
    if (!ctx) return;
    const seen = new Set<number>();
    for (const f of snapshot.fires) {
      seen.add(f.id);
      let loop = this.loops.get(f.id);
      if (!loop) {
        loop = {
          src: null,
          gain: null,
          panner: null,
          pos: { x: f.pos.x, y: f.pos.y + 20, z: f.pos.z },
          stopping: false,
        };
        const rec = loop;
        this.loops.set(f.id, rec);
        if (url) {
          void this.getBuffer(url).then((buf) => {
            if (!buf || this.disposed || rec.stopping || !this.ctx || this.loops.get(f.id) !== rec) return;
            try {
              const c = this.ctx;
              const src = c.createBufferSource();
              src.buffer = buf;
              src.loop = true;
              const gain = c.createGain();
              gain.gain.value = 0.0001;
              src.connect(gain);
              let panner: PannerNode | null = null;
              if (typeof c.createPanner === 'function') {
                panner = c.createPanner();
                panner.panningModel = 'HRTF';
                panner.distanceModel = 'inverse';
                panner.refDistance = 260;
                panner.maxDistance = 6000;
                panner.rolloffFactor = 1.1;
                setPannerPos(panner, rec.pos);
                gain.connect(panner);
                panner.connect(this.sfxGain ?? c.destination);
              } else {
                gain.connect(this.sfxGain ?? c.destination);
              }
              cleanupOnEnded(src, [gain, panner]);
              src.start();
              const t = c.currentTime;
              try {
                gain.gain.linearRampToValueAtTime(0.85, t + 0.25);
              } catch {
                gain.gain.value = 0.85;
              }
              rec.src = src;
              rec.gain = gain;
              rec.panner = panner;
              this.debugCounters.sources++;
            } catch {
              // ignore loop start failure
            }
          });
        }
      } else if (!loop.stopping) {
        loop.pos = { x: f.pos.x, y: f.pos.y + 20, z: f.pos.z };
        if (loop.panner) setPannerPos(loop.panner, loop.pos);
      }
    }
    for (const [id, loop] of this.loops) {
      if (seen.has(id)) continue;
      loop.stopping = true;
      this.loops.delete(id);
      if (loop.src && loop.gain) {
        try {
          const t = ctx.currentTime;
          loop.gain.gain.linearRampToValueAtTime(0.0001, t + 0.2);
          loop.src.stop(t + 0.22);
        } catch {
          try {
            loop.src.stop();
          } catch {
            // ignore
          }
        }
      }
    }
  }

  /** Current listener snapshot (for tests/diagnostics). */
  listenerState(): { pos: Vec3Like; yawDeg: number } {
    return { pos: { ...this.listenerPos }, yawDeg: this.listenerYaw };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const t of this.timers) globalThis.clearTimeout(t);
    this.timers.clear();
    for (const loop of this.loops.values()) {
      loop.stopping = true;
      try {
        loop.src?.stop();
      } catch {
        // ignore
      }
    }
    this.loops.clear();
    const ctx = this.ctx;
    this.ctx = null;
    if (ctx && typeof ctx.close === 'function') {
      try {
        void ctx.close().catch(() => {});
      } catch {
        // ignore
      }
    }
  }
}
