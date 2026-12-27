import './styles.css';
import { startModelViewer } from './debug/modelViewer';
import { Crosshair, loadCrosshairSettings, SENSITIVITY_BASE, type CrosshairSettings } from './hud/crosshair';
import { Hud } from './hud/hud';
import { buildHudModel, type HudModel } from './hud/hudModel';
import { InputController, type InputDebugState } from './input/input';
import { Connection, defaultWsUrl } from './net/connection';
import {
  BTN_ALT,
  BTN_FIRE,
  BTN_JUMP,
  BTN_RELOAD,
  PLAYER_FLAG_ALIVE,
  type InputFrame,
  type LobbyState,
  type MapOption,
  type Notice,
  type PlayerState,
  type Snapshot,
  type VoteState,
  type Welcome,
} from './net/protocol';
import { AudioSystem } from './audio/audio';
import { Predictor } from './prediction/predictor';
import { Effects } from './render/effects';
import type { Manifest, RenderMapData } from './render/mapMesh';
import { SceneView, type GameData, type WeaponData } from './render/scene';
import { RUN_SPEED, TICK_DT } from './sim/constants';
import { eyeHeight } from './sim/movement';
import { ClientWorld } from './sim/world';
import { BuyMenu, liveElapsedSec } from './ui/buyMenu';
import { LobbyView } from './ui/lobby';
import { PauseMenu } from './ui/pauseMenu';
import { Radar } from './ui/radar';
import { Scoreboard } from './ui/scoreboard';
import { VoteMenu } from './ui/voteMenu';

export interface DebugApi {
  localPos: () => { x: number; y: number; z: number };
  phase: () => string;
  mapSolidCount: () => number;
  viewmodelId: () => string;
  viewmodelTriangles: () => number;
  viewmodelReady: () => boolean;
  setViewModelVisible: (visible: boolean) => void;
  remotePlayerCount: () => number;
  input: () => InputDebugState;
  buy: (id: string) => void;
  sell: (id: string) => void;
  buyOpen: () => boolean;
  pauseOpen: () => boolean;
  spectating: () => boolean;
  spectateTarget: () => number | null;
  liveElapsed: () => number;
  knife: () => string;
  setKnife: (id: string) => void;
  setViewModel: (id: string | null) => void;
  inspectActive: () => boolean;
  inspectTime: () => number;
  smokeCount: () => number;
  fireCount: () => number;
  audioCounters: () => { sources: number; failedLoads: number };
  smokePositions: () => { x: number; y: number; z: number; radius: number }[];
  setView: (yawDeg: number, pitchDeg: number) => void;
  mapId: () => string;
  voteState: () => VoteState | null;
  lastVoteResult: () => { winner: string; maps: MapOption[] } | null;
  /** Only exposed when the server announced test hooks (WEBSTRIKE_TEST_FAST_MATCH=1). */
  testFinishMatch?: (winner?: 'raiders' | 'wardens') => void;
  perf: () => PerfSnapshot;
}

/** Last completed 5 s perf window; zeros until the first window closes. */
export interface PerfSnapshot {
  avgFps: number;
  p95FrameMs: number;
  drawCalls: number;
  triangles: number;
  smokeAndFireSprites: number;
  transientSprites: number;
}

const PERF_WINDOW_MS = 5000;
const PERF_MAX_SAMPLES = 2048;

interface PerfWindow {
  windowMs: number;
  frames: number;
  samples: Float32Array;
  sampleCount: number;
  drawCalls: number;
  triangles: number;
  smokeFire: number;
  transient: number;
  snapshot: PerfSnapshot;
}

function createPerfWindow(): PerfWindow {
  return {
    windowMs: 0,
    frames: 0,
    samples: new Float32Array(PERF_MAX_SAMPLES),
    sampleCount: 0,
    drawCalls: 0,
    triangles: 0,
    smokeFire: 0,
    transient: 0,
    snapshot: { avgFps: 0, p95FrameMs: 0, drawCalls: 0, triangles: 0, smokeAndFireSprites: 0, transientSprites: 0 },
  };
}

// Fixed-window accumulator: one sample per rendered frame, one small snapshot
// per 5 s; per-frame work only writes into preallocated fields and the ring.
function samplePerf(p: PerfWindow, frameMs: number, scene: SceneView, effects: Effects): void {
  p.windowMs += frameMs;
  p.frames++;
  if (p.sampleCount < p.samples.length) p.samples[p.sampleCount++] = frameMs;
  const stats = scene.renderStats();
  p.drawCalls += stats.drawCalls;
  p.triangles += stats.triangles;
  p.smokeFire += effects.billboardCount();
  p.transient += effects.transientSpriteCount();
  if (p.windowMs < PERF_WINDOW_MS || p.frames === 0) return;
  const sorted = Array.from(p.samples.subarray(0, p.sampleCount)).sort((a, b) => a - b);
  const p95 = sorted.length > 0 ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]! : 0;
  p.snapshot = {
    avgFps: p.frames / (p.windowMs / 1000),
    p95FrameMs: p95,
    drawCalls: Math.round(p.drawCalls / p.frames),
    triangles: Math.round(p.triangles / p.frames),
    smokeAndFireSprites: Math.round(p.smokeFire / p.frames),
    transientSprites: Math.round(p.transient / p.frames),
  };
  p.windowMs = 0;
  p.frames = 0;
  p.sampleCount = 0;
  p.drawCalls = 0;
  p.triangles = 0;
  p.smokeFire = 0;
  p.transient = 0;
}

declare global {
  interface Window {
    __debug?: DebugApi;
  }
}

interface MatchRuntime {
  localId: number;
  mapId: string;
  map: RenderMapData;
  weapons: GameData;
  predictor: Predictor;
  scene: SceneView;
  input: InputController;
  canvas: HTMLCanvasElement;
  conn: Connection;
  raf: number;
  pumpTimer: number;
  running: boolean;
  acc: number;
  lastFrame: number;
  lastSnapshot: Snapshot | null;
  local: PlayerState | null;
  localWeapon: WeaponData | undefined;
  frame: InputFrame;
  outbox: InputFrame[];
  eye: { x: number; y: number; z: number };
  hudModel: HudModel;
  hud: Hud;
  crosshair: Crosshair;
  settings: CrosshairSettings;
  viewmodelWeaponId: string | null;
  /** Debug-only viewmodel override (screenshots/tests); null follows the server slot. */
  previewWeapon: string | null;
  lastYaw: number;
  lastPitch: number;
  buyMenu: BuyMenu;
  scoreboard: Scoreboard;
  radar: Radar;
  pauseMenu: PauseMenu;
  voteMenu: VoteMenu;
  syncUi: () => void;
  spectateIndex: number;
  spectateTarget: number | null;
  prevCycleButtons: number;
  lastRadarAt: number;
  effects: Effects;
  audio: AudioSystem;
  perf: PerfWindow;
  unlockAudio: () => void;
  onKeyDown: (ev: KeyboardEvent) => void;
  onKeyUp: (ev: KeyboardEvent) => void;
}

const app = document.querySelector<HTMLDivElement>('#app');
if (!app) throw new Error('#app root element missing');

const debugModel = new URLSearchParams(window.location.search).get('debugModel');
if (debugModel) {
  // The model-proof page only shows its canvas; drop the lobby overlay markup.
  app.replaceChildren();
  void startModelViewer(debugModel, app);
} else {
  startApp(app);
}

async function fetchJSON(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} failed with ${res.status}`);
  return res.json();
}

function disconnectText(reason: string): string {
  if (!reason || reason.startsWith('connection closed')) return 'Disconnected — reload to rejoin';
  return reason;
}

function startApp(root: HTMLElement): void {
  let state: AppState = 'menu';
  let conn: Connection | null = null;
  let weaponsPromise: Promise<void> | null = null;
  let bootWeapons: GameData | null = null;
  let bootManifest: Manifest | null = null;
  const weaponNames = new Map<string, string>();
  const mapCache = new Map<string, RenderMapData>();
  let currentMapId = '';
  let currentMaps: MapOption[] = [];
  let voteState: VoteState | null = null;
  let lastVoteResult: { winner: string; maps: MapOption[] } | null = null;
  let testHooks = false;
  let inMatch = false;
  let selfId: number | null = null;
  let lastSnapshot: Snapshot | null = null;
  let match: MatchRuntime | null = null;
  let inputSeq = 0;
  let myKnife = 'blade';
  const playerNames = new Map<number, string>();

  function setState(next: AppState): void {
    state = next;
    window.__appState = next;
  }
  setState('menu');

  const view = new LobbyView(root, {
    onConnect(name) {
      connect(name);
    },
    onTeam(team) {
      conn?.sendTeam(team);
    },
    onReady(ready) {
      conn?.sendReady(ready);
    },
    onFirstTo(firstTo) {
      conn?.sendSetting(firstTo);
    },
    onKnife(knife) {
      if (state === 'lobby' && !inMatch) conn?.sendKnife(knife);
    },
  });
  window.__lobbyDebug = {
    knife: () => view.knifeId,
    setKnife: (id: string) => view.setKnife(id),
  };
  window.__voteDebug = {
    state: () => voteState,
    lastResult: () => lastVoteResult,
  };

  function isKnownKnife(id: string): boolean {
    if (id === 'blade') return true;
    const boot = window.__bootstrap as { weapons?: GameData } | undefined;
    return Boolean(boot?.weapons?.knives?.some((k) => k.id === id));
  }

  function loadWeapons(): Promise<void> {
    if (!weaponsPromise) {
      weaponsPromise = Promise.all([fetchJSON('/api/weapons'), fetchJSON('/api/manifest')])
        .then(([weapons, manifest]) => {
          bootWeapons = weapons as GameData;
          bootManifest = manifest as Manifest;
          const data = weapons as GameData;
          weaponNames.clear();
          for (const group of [data.weapons, data.grenades, data.gear] as Record<string, { name?: string }>[]) {
            for (const [id, item] of Object.entries(group ?? {})) {
              if (item?.name) weaponNames.set(id, item.name);
            }
          }
          for (const k of data.knives ?? []) if (k.id && k.name) weaponNames.set(k.id, k.name);
          view.setKnives(((bootWeapons.knives ?? []).flatMap((k) => (k.id ? [{ id: k.id, name: k.name ?? k.id }] : []))));
        })
        .catch((err: unknown) => {
          weaponsPromise = null;
          throw err;
        });
    }
    return weaponsPromise;
  }

  // Loads weapons/manifest once and the map JSON for the current map id, so a
  // rotation fetches /api/map?map=<id> and the next match builds a fresh world.
  function loadBootstrap(): Promise<void> {
    const want = currentMapId;
    const mapSource = want
      ? (mapCache.has(want) ? Promise.resolve(mapCache.get(want)!) : fetchJSON(`/api/map?map=${encodeURIComponent(want)}`).then((m) => m as RenderMapData))
      : fetchJSON('/api/map').then((m) => m as RenderMapData);
    return Promise.all([loadWeapons(), mapSource]).then(([, map]) => {
      if (!bootWeapons || !bootManifest) throw new Error('weapons data missing');
      let id = want;
      if (!id) {
        id = (map as RenderMapData & { name?: string }).name ?? '';
        if (id && !currentMapId) currentMapId = id;
        // A welcome received while this default fetch was in flight may have
        // set a rotated map id; never let the stale response overwrite it.
        if (id && currentMapId !== id) return;
      }
      if (id) mapCache.set(id, map);
      window.__bootstrap = { map, weapons: bootWeapons, manifest: bootManifest, mapId: id };
    });
  }

  function updateNames(lobby: LobbyState): void {
    playerNames.clear();
    for (const p of lobby.players) playerNames.set(p.id, p.name);
    match?.scene.setPlayerNames(playerNames);
    match?.hudModel.setNames(playerNames);
    match?.voteMenu.setPlayers(playerNames);
  }

  function destroyMatch(m: MatchRuntime): void {
    m.running = false;
    cancelAnimationFrame(m.raf);
    window.clearTimeout(m.pumpTimer);
    window.removeEventListener('keydown', m.onKeyDown);
    window.removeEventListener('keyup', m.onKeyUp);
    window.removeEventListener('pointerdown', m.unlockAudio, true);
    window.removeEventListener('keydown', m.unlockAudio, true);
    if (document.pointerLockElement) document.exitPointerLock();
    m.input.dispose();
    m.hud.dispose();
    m.crosshair.dispose();
    m.buyMenu.dispose();
    m.scoreboard.dispose();
    m.radar.dispose();
    m.pauseMenu.dispose();
    m.effects.dispose();
    m.audio.dispose();
    m.voteMenu.dispose();
    m.scene.dispose();
    m.canvas.remove();
    root.querySelector('#match-placeholder')?.classList.remove('is-live');
    if (match === m) match = null;
    window.__debug = undefined;
  }

  function livingTeammates(snap: Snapshot | null, local: PlayerState | null, localId: number): PlayerState[] {
    if (!snap || !local) return [];
    return snap.players
      .filter((p) => p.id !== localId && p.team === local.team && (p.flags & PLAYER_FLAG_ALIVE) !== 0)
      .sort((a, b) => a.id - b.id);
  }

  function updateSpectate(m: MatchRuntime, snap: Snapshot | null): void {
    if (!m.local || (m.local.flags & PLAYER_FLAG_ALIVE) !== 0) {
      m.spectateIndex = 0;
      m.spectateTarget = null;
      m.hudModel.spectateName = '';
      return;
    }
    const list = livingTeammates(snap ?? m.lastSnapshot, m.local, m.localId);
    if (list.length === 0) {
      m.spectateIndex = 0;
      m.spectateTarget = null;
      m.hudModel.spectateName = '';
      return;
    }
    let idx = list.findIndex((p) => p.id === m.spectateTarget);
    if (idx < 0) idx = ((m.spectateIndex % list.length) + list.length) % list.length;
    m.spectateIndex = idx;
    const target = list[idx];
    m.spectateTarget = target.id;
    m.hudModel.spectateName = playerNames.get(target.id) ?? `Player ${target.id}`;
  }

  function cycleSpectate(m: MatchRuntime): void {
    const list = livingTeammates(m.lastSnapshot, m.local, m.localId);
    if (list.length === 0) return;
    const cur = list.findIndex((p) => p.id === m.spectateTarget);
    const next = (cur + 1 + list.length) % list.length;
    m.spectateIndex = next;
    m.spectateTarget = list[next].id;
    m.hudModel.spectateName = playerNames.get(list[next].id) ?? `Player ${list[next].id}`;
  }

  function isSpectating(m: MatchRuntime): boolean {
    return m.local === null || (m.local.flags & PLAYER_FLAG_ALIVE) === 0;
  }

  function stepInput(m: MatchRuntime): void {
    const c = m.input.consume();
    if ((c.buttons & (BTN_FIRE | BTN_RELOAD | BTN_ALT)) !== 0 || c.slot !== 0) m.scene.cancelInspect();
    const snap = m.lastSnapshot;
    const local = m.local;
    const alive = local !== null && (local.flags & PLAYER_FLAG_ALIVE) !== 0;
    const live = snap !== null && snap.phase === 'live' && alive;
    const spectating = isSpectating(m);
    // LMB / Space cycle the spectated teammate; only a fresh press counts.
    const cycleBits = spectating ? c.buttons & (BTN_FIRE | BTN_JUMP) : 0;
    if ((cycleBits & ~m.prevCycleButtons) !== 0) cycleSpectate(m);
    m.prevCycleButtons = cycleBits;
    const f = m.frame;
    f.seq = ++inputSeq;
    f.tick = snap ? snap.tick : 0;
    // Freeze/lobby/dead: prediction is paused and only the current view is sent.
    f.buttons = live ? c.buttons : 0;
    f.yaw = c.yawDeg;
    f.pitch = c.pitchDeg;
    f.forward = live ? c.forward : 0;
    f.side = live ? c.side : 0;
    f.slot = spectating ? 0 : c.slot;
    if (!spectating) m.predictor.predict(f, m.localWeapon?.maxSpeed || RUN_SPEED);
    m.input.markSent();
    // Queue instead of sending a burst at once: the server keeps only one
    // pending input per tick, so a slow render frame must not collapse 4 into 1.
    if (f.buttons !== 0 || f.slot !== 0) {
      // One-shot/held action frames jump the queue so the send pipeline can
      // deliver them alone and never let a following zero frame overwrite them.
      for (let i = m.outbox.length - 1; i >= 0; i--) {
        const queued = m.outbox[i];
        if (queued.buttons !== 0 || queued.slot !== 0) m.outbox.splice(i, 1);
      }
      m.outbox.unshift({ ...f });
    } else {
      m.outbox.push({ ...f });
      if (m.outbox.length > 512) {
        // Never drop a pending one-shot action frame when trimming the backlog.
        const zero = m.outbox.findIndex((queued) => queued.buttons === 0 && queued.slot === 0);
        m.outbox.splice(zero >= 0 ? zero : 0, 1);
      }
    }
  }

  function startPump(m: MatchRuntime): void {
    const period = TICK_DT * 1000;
    let next = performance.now() + period;
    const pump = (): void => {
      if (!m.running) return;
      const now = performance.now();
      if (m.outbox.length === 0) {
        next = now + period;
        // Keep polling at 4 ms: setTimeout(15.625 ms) on Windows can slip to the
        // next OS timer tick (~31 ms), stalling input and filling the outbox.
        m.pumpTimer = window.setTimeout(pump, 4);
        return;
      }
      // Poll faster than the tick period: Windows setTimeout(15.625 ms) can miss
      // the OS timer tick and fire at ~31 ms, halving the send rate and filling
      // the outbox. Waking every 4 ms lands on the first timer tick instead.
      if (now >= next - 1) {
        // One frame per wake: the server keeps only one pending input per tick,
        // so never burst catch-up frames (they would coalesce into one tick).
        const frame = m.outbox.shift();
        if (frame) m.conn.sendInput(frame);
        next = now + period;
      }
      m.pumpTimer = window.setTimeout(pump, 4);
    };
    m.pumpTimer = window.setTimeout(pump, 4);
  }

  function syncLocalWeapon(m: MatchRuntime): void {
    const local = m.local;
    const realId = local?.weaponId ?? null;
    const weaponId = m.previewWeapon ?? realId;
    // Slot 3 reports "blade"; the cosmetic knife picked in the lobby swaps its viewmodel.
    const id = weaponId === 'blade' ? (isKnownKnife(myKnife) ? myKnife : 'blade') : weaponId;
    if (id !== m.viewmodelWeaponId) {
      m.viewmodelWeaponId = id;
      void m.scene.setViewModelWeapon(id);
    }
    const modes = (realId ? m.weapons.weapons[realId]?.fireModes : undefined) ?? [];
    m.input.setFullAuto(modes.includes('full-auto'));
  }

  function applySnapshotToUi(m: MatchRuntime, snap: Snapshot): void {
    if (snap.phase !== 'live' && snap.phase !== 'freeze') m.scene.cancelInspect();
    if (snap.phase === 'match-end' && document.pointerLockElement) document.exitPointerLock();
    m.voteMenu.setPhase(snap.phase);
    m.hudModel.applySnapshot(snap, m.localId);
    for (const e of snap.events) {
      m.hudModel.applyEvent(e);
      m.scene.onViewModelEvent(e);
      m.effects.onEvent(e, snap, m.localId);
      m.audio.playEvent(e, snap, m.localId);
    }
    syncLocalWeapon(m);
    updateSpectate(m, snap);
    m.buyMenu.update(snap, m.localId, m.hudModel.notice);
    m.scoreboard.render(snap, m.localId, playerNames);
    // Radar is a 20 Hz redraw (cheap on its own, but keeps SwiftShader pages responsive).
    const now = performance.now();
    if (now - m.lastRadarAt >= 50) {
      m.lastRadarAt = now;
      // Use the live view yaw (updates during freeze too) or the spectated
      // teammate's yaw so the player-up radar rotates immediately.
      const specTarget = isSpectating(m) && m.spectateTarget !== null
        ? snap.players.find((p) => p.id === m.spectateTarget) ?? null
        : null;
      m.radar.render(snap, m.localId, specTarget ? specTarget.yaw : m.lastYaw);
    }
    m.pauseMenu.setNotice(m.hudModel.notice);
  }

  function renderMatch(m: MatchRuntime, dt: number): void {
    const st = m.predictor.state;
    m.eye.x = st.pos.x;
    m.eye.y = st.pos.y + eyeHeight(st.duckFrac);
    m.eye.z = st.pos.z;
    const c = m.input.consume();
    let zoomFov: number | null = null;
    const local = m.local;
    if (local && local.zoomLevel > 0) {
      const z = m.localWeapon?.zoom?.[local.zoomLevel - 1];
      if (z && typeof z.fov === 'number') zoomFov = z.fov;
    }
    let dx = c.yawDeg - m.lastYaw;
    if (dx > 180) dx -= 360;
    else if (dx < -180) dx += 360;
    const dy = c.pitchDeg - m.lastPitch;
    m.lastYaw = c.yawDeg;
    m.lastPitch = c.pitchDeg;

    const spectating = isSpectating(m);
    const syncWorld = (yawDeg: number): { x: number; y: number; z: number } | null => {
      const snap = m.lastSnapshot;
      if (!snap) return null;
      m.effects.sync(snap, m.localId, dt, m.scene.viewCamera);
      m.audio.sync(snap, m.localId, m.eye, yawDeg);
      return m.effects.shakeOffset();
    };
    if (spectating) {
      const target = m.spectateTarget !== null && m.lastSnapshot
        ? m.lastSnapshot.players.find((p) => p.id === m.spectateTarget) ?? null
        : null;
      if (target) {
        const view = m.scene.spectateView(target.id);
        const px = view ? view.x : target.pos.x;
        const py = view ? view.y : target.pos.y;
        const pz = view ? view.z : target.pos.z;
        m.eye.x = px;
        m.eye.y = py + eyeHeight(target.duckFrac);
        m.eye.z = pz;
        const yawUsed = view ? view.yawDeg : target.yaw;
        if (local) m.scene.updateViewModel(dt, local, { dx: 0, dy: 0 }, 0, true);
        const shake = syncWorld(yawUsed);
        m.scene.renderFrame(m.eye, yawUsed, view ? view.pitchDeg : target.pitch, null, shake);
      } else {
        const shake = syncWorld(c.yawDeg);
        m.scene.renderFrame(m.eye, c.yawDeg, c.pitchDeg, null, shake);
      }
    } else {
      if (local) {
        const speed = Math.hypot(st.vel.x, st.vel.z);
        m.scene.updateViewModel(dt, local, { dx, dy }, speed, st.onGround);
      }
      const shake = syncWorld(c.yawDeg);
      m.scene.renderFrame(m.eye, c.yawDeg, c.pitchDeg, zoomFov, shake);
    }
    m.hud.render(m.hudModel);
    m.crosshair.update({
      mode: spectating ? 'hidden' : m.settings.crosshairMode,
      gap: m.settings.crosshairGap,
      color: m.settings.crosshairColor,
      scoped: spectating ? false : m.hudModel.scope,
      zoomLevel: spectating ? 0 : local?.zoomLevel ?? 0,
    });
  }

  function startLoop(m: MatchRuntime): void {
    m.lastFrame = performance.now();
    const step = (now: number): void => {
      if (!m.running) return;
      m.raf = requestAnimationFrame(step);
      if (document.hidden) {
        m.lastFrame = now;
        m.acc = 0;
        return;
      }
      let dt = (now - m.lastFrame) / 1000;
      const frameMs = Math.max(0, now - m.lastFrame);
      m.lastFrame = now;
      if (dt < 0) dt = 0;
      if (dt > 0.25) dt = 0.25;
      m.acc += dt;
      let steps = 0;
      while (m.acc >= TICK_DT && steps < 4) {
        stepInput(m);
        m.acc -= TICK_DT;
        steps++;
      }
      if (steps === 4) m.acc = 0;
      renderMatch(m, dt);
      samplePerf(m.perf, frameMs, m.scene, m.effects);
    };
    m.raf = requestAnimationFrame(step);
  }

  function enterMatch(): void {
    if (inMatch) return;
    inMatch = true;
    setState('loading');
    view.setOverlay('match');
    void loadBootstrap()
      .then(() => {
        if (!inMatch || state !== 'loading') return;
        const boot = window.__bootstrap as
          | { map: RenderMapData; weapons: GameData; manifest: Manifest; mapId?: string }
          | undefined;
        if (!boot) throw new Error('bootstrap data missing');
        if (boot.mapId && currentMapId && boot.mapId !== currentMapId) {
          throw new Error(`bootstrap map ${boot.mapId} does not match current map ${currentMapId}`);
        }
        const matchMapId = boot.mapId || currentMapId;
        const placeholder = root.querySelector<HTMLElement>('#match-placeholder');
        const canvas = document.createElement('canvas');
        canvas.id = 'match-canvas';
        canvas.className = 'match-canvas';
        placeholder?.appendChild(canvas);
        let scene: SceneView | null = null;
        let input: InputController | null = null;
        let hud: Hud | null = null;
        let crosshair: Crosshair | null = null;
        let buyMenu: BuyMenu | null = null;
        let scoreboard: Scoreboard | null = null;
        let radar: Radar | null = null;
        let pauseMenu: PauseMenu | null = null;
        let effects: Effects | null = null;
        let audio: AudioSystem | null = null;
        const unlockAudio = (): void => {
          void audio?.unlock();
        };
        let listeners: {
          down: (ev: KeyboardEvent) => void;
          up: (ev: KeyboardEvent) => void;
        } | null = null;
        try {
          const activeConn = conn;
          if (!activeConn) throw new Error('connection closed before match start');
          const localId = selfId ?? lastSnapshot?.self ?? 1;
          const snap = lastSnapshot;
          const local0 = snap?.players.find((p) => p.id === localId) ?? null;
          const settings = loadCrosshairSettings();
          input = new InputController(canvas, local0?.yaw ?? 0);
          input.setSensitivity(SENSITIVITY_BASE * settings.sensitivity);
          if (local0) input.setView(local0.yaw, local0.pitch);
          scene = new SceneView(canvas, boot.map, boot.manifest, boot.weapons);
          effects = new Effects(scene.renderScene, boot.manifest, boot.weapons);
          audio = new AudioSystem(boot.manifest, boot.weapons);
          audio.setVolumes(settings.masterVolume / 100, settings.sfxVolume / 100, settings.uiVolume / 100);
          audio.setMuted(settings.muted);
          window.addEventListener('pointerdown', unlockAudio, true);
          window.addEventListener('keydown', unlockAudio, true);
          const world = new ClientWorld(boot.map);
          const predictor = new Predictor(world, localId);
          if (snap) predictor.reconcile(snap);
          scene.setPlayerNames(playerNames);
          if (snap) {
            const eye0 = { x: local0?.pos.x ?? 0, y: (local0?.pos.y ?? 0) + 64, z: local0?.pos.z ?? 0 };
            scene.syncPlayers(snap, localId, performance.now(), (p) => Effects.smokeBlocksEnemy(snap, eye0, p.pos));
          }
          const hudRoot = placeholder ?? root;
          const hudModel = buildHudModel();
          hudModel.setNames(playerNames);
          hudModel.setWeaponNames(weaponNames);
          hud = new Hud(hudRoot, boot.weapons);
          crosshair = new Crosshair(hudRoot);
          const scoreboardUi = new Scoreboard(hudRoot);
          scoreboard = scoreboardUi;
          // Attached to body (not the match root) so the match canvas stays the only canvas in #match-placeholder.
          const radarUi = new Radar(document.body, boot.map);
          radar = radarUi;

          let pauseRef: PauseMenu | null = null;
          let buyRef: BuyMenu | null = null;
          let voteUi: VoteMenu | null = null;
          let prevUiOpen = false;
          const syncUi = (): void => {
            const open = Boolean(buyRef?.isOpen || pauseRef?.isOpen || voteUi?.isOpen());
            input?.setUiOpen(open);
            if (open) {
              scoreboardUi.show(false);
              match?.scene.cancelInspect();
            } else if (prevUiOpen) {
              // Closing buy/pause with a key may still be a user gesture; if
              // the browser refuses the lock, the next canvas click re-locks
              // without firing a shot.
              input?.requestPointerLock();
            }
            prevUiOpen = open;
          };
          const pauseUi = new PauseMenu(hudRoot, settings, {
            onChange(updated) {
              const cur = match;
              if (!cur) return;
              cur.settings = updated;
              cur.input.setSensitivity(SENSITIVITY_BASE * updated.sensitivity);
              cur.scene.resize();
              cur.audio.setVolumes(updated.masterVolume / 100, updated.sfxVolume / 100, updated.uiVolume / 100);
              cur.audio.setMuted(updated.muted);
            },
            onResume() {
              pauseRef?.close();
              syncUi();
              input?.requestPointerLock();
            },
            onOpenChange() {
              syncUi();
            },
          });
          pauseRef = pauseUi;
          pauseMenu = pauseUi;
          const buyUi = new BuyMenu(hudRoot, boot.weapons, boot.map, {
            sendBuy(id) {
              audio?.playUi('click');
              activeConn.sendBuy(id);
            },
            sendSell(id) {
              audio?.playUi('click');
              activeConn.sendSell(id);
            },
            onOpenChange() {
              syncUi();
            },
          });
          buyRef = buyUi;
          buyMenu = buyUi;
          const voteMenuUi = new VoteMenu(hudRoot, {
            onVote(mapId) {
              activeConn.sendVote(mapId);
            },
            onOpenChange() {
              syncUi();
            },
          });
          voteUi = voteMenuUi;
          voteMenuUi.setSelf(localId);
          voteMenuUi.setPlayers(playerNames);
          voteMenuUi.setPhase(snap?.phase ?? 'lobby');
          if (voteState) voteMenuUi.setState(voteState);

          const m: MatchRuntime = {
            localId,
            mapId: matchMapId,
            map: boot.map,
            weapons: boot.weapons,
            predictor,
            scene,
            input,
            canvas,
            conn: activeConn,
            raf: 0,
            pumpTimer: 0,
            running: true,
            acc: 0,
            lastFrame: 0,
            lastSnapshot: snap,
            local: local0,
            localWeapon: local0 ? boot.weapons.weapons[local0.weaponId] : undefined,
            frame: { seq: 0, tick: 0, buttons: 0, yaw: 0, pitch: 0, forward: 0, side: 0, slot: 0 },
            outbox: [],
            eye: { x: 0, y: 0, z: 0 },
            hudModel,
            hud,
            crosshair,
            settings,
            viewmodelWeaponId: null,
            previewWeapon: null,
            lastYaw: local0?.yaw ?? 0,
            lastPitch: local0?.pitch ?? 0,
            buyMenu: buyUi,
            scoreboard: scoreboardUi,
            radar: radarUi,
            pauseMenu: pauseUi,
            voteMenu: voteMenuUi,
            syncUi,
            spectateIndex: 0,
            spectateTarget: null,
            prevCycleButtons: 0,
            lastRadarAt: 0,
            effects,
            audio,
            perf: createPerfWindow(),
            unlockAudio,
            onKeyDown: () => {},
            onKeyUp: () => {},
          };
          match = m;
          const onKeyDown = (ev: KeyboardEvent): void => {
            if (!m.running) return;
            if (m.voteMenu.handleKey(ev)) return;
            // The match-end vote overlay is modal: no pause/buy/scoreboard under it.
            if (m.voteMenu.isOpen()) {
              if (ev.code === 'Escape' || ev.code === 'KeyB') ev.preventDefault();
              return;
            }
            if (m.buyMenu.isOpen && m.buyMenu.handleKey(ev)) return;
            const t = ev.target as HTMLElement | null;
            const tag = t && typeof t.tagName === 'string' ? t.tagName.toUpperCase() : '';
            const form = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || Boolean(t?.isContentEditable);
            if (ev.code === 'Escape') {
              if (ev.repeat) return;
              ev.preventDefault();
              if (m.buyMenu.isOpen) m.buyMenu.close();
              else if (m.pauseMenu.isOpen) m.pauseMenu.close();
              else m.pauseMenu.open();
              return;
            }
            if (ev.code === 'KeyB' && !ev.repeat && !form && !m.pauseMenu.isOpen) {
              ev.preventDefault();
              if (m.buyMenu.isOpen) m.buyMenu.close();
              else m.buyMenu.open();
              return;
            }
            if (ev.code === 'KeyM' && !ev.repeat) {
              ev.preventDefault();
              m.pauseMenu.toggleMute();
              return;
            }
            if (ev.code === 'Tab') {
              // Menus own the keyboard so Tab can move focus between controls.
              if (m.buyMenu.isOpen || m.pauseMenu.isOpen) return;
              ev.preventDefault();
              if (ev.repeat) return;
              if (!m.voteMenu.isOpen()) m.scoreboard.show(true);
              m.scene.cancelInspect();
            }
          };
          const onKeyUp = (ev: KeyboardEvent): void => {
            if (ev.code === 'Tab') {
              if (!m.buyMenu.isOpen && !m.pauseMenu.isOpen) ev.preventDefault();
              m.scoreboard.show(false);
            }
          };
          m.onKeyDown = onKeyDown;
          m.onKeyUp = onKeyUp;
          window.addEventListener('keydown', onKeyDown);
          window.addEventListener('keyup', onKeyUp);
          listeners = { down: onKeyDown, up: onKeyUp };
          placeholder?.classList.add('is-live');
          window.__debug = {
            localPos: () => ({ x: predictor.state.pos.x, y: predictor.state.pos.y, z: predictor.state.pos.z }),
            phase: () => lastSnapshot?.phase ?? 'lobby',
            mapSolidCount: () => m.map.solids.length,
            viewmodelId: () => m.scene.viewmodelCurrentId(),
            viewmodelTriangles: () => m.scene.viewmodelTriangles(),
            viewmodelReady: () => m.scene.viewmodelReady(),
            setViewModelVisible: (visible: boolean) => m.scene.setViewModelVisible(visible),
            remotePlayerCount: () => m.scene.remotePlayerCount(),
            input: () => m.input.inspect(),
            buy: (id: string) => {
              conn?.sendBuy(id);
            },
            sell: (id: string) => {
              conn?.sendSell(id);
            },
            buyOpen: () => m.buyMenu.isOpen,
            pauseOpen: () => m.pauseMenu.isOpen,
            spectating: () => isSpectating(m),
            spectateTarget: () => m.spectateTarget,
            liveElapsed: () => (m.lastSnapshot ? liveElapsedSec(m.lastSnapshot) : 0),
            knife: () => (isKnownKnife(myKnife) ? myKnife : 'blade'),
            setKnife: (id: string) => {
              if (!isKnownKnife(id)) return;
              myKnife = id;
              m.viewmodelWeaponId = null;
              syncLocalWeapon(m);
            },
            setViewModel: (id: string | null) => {
              m.previewWeapon = id;
              m.viewmodelWeaponId = null;
              syncLocalWeapon(m);
            },
            inspectActive: () => m.scene.inspectActive(),
            inspectTime: () => m.scene.inspectTime(),
            smokeCount: () => m.effects.smokeCount(),
            fireCount: () => m.effects.fireCount(),
            audioCounters: () => ({ ...m.audio.debugCounters }),
            smokePositions: () => m.effects.smokePositions(),
            setView: (yawDeg: number, pitchDeg: number) => {
              m.input.setView(yawDeg, pitchDeg);
              m.lastYaw = yawDeg;
              m.lastPitch = pitchDeg;
            },
            mapId: () => m.mapId,
            voteState: () => voteState,
            lastVoteResult: () => lastVoteResult,
            testFinishMatch: testHooks
              ? (winner: 'raiders' | 'wardens' = 'raiders') => activeConn.sendTestFinishMatch(winner)
              : undefined,
            perf: () => ({ ...m.perf.snapshot }),
          };
          input.onInspect = () => {
            const phase = lastSnapshot?.phase;
            if (phase !== 'live' && phase !== 'freeze') return;
            if (!m.local || (m.local.flags & PLAYER_FLAG_ALIVE) === 0) return;
            m.scene.startInspect();
          };
          if (snap) applySnapshotToUi(m, snap);
          else syncLocalWeapon(m);
          startLoop(m);
          startPump(m);
          setState('match');
        } catch (err) {
          if (listeners) {
            window.removeEventListener('keydown', listeners.down);
            window.removeEventListener('keyup', listeners.up);
          }
          window.removeEventListener('pointerdown', unlockAudio, true);
          window.removeEventListener('keydown', unlockAudio, true);
          input?.dispose();
          hud?.dispose();
          crosshair?.dispose();
          buyMenu?.dispose();
          scoreboard?.dispose();
          radar?.dispose();
          pauseMenu?.dispose();
          effects?.dispose();
          audio?.dispose();
          scene?.dispose();
          canvas.remove();
          placeholder?.classList.remove('is-live');
          throw err;
        }
      })
      .catch(() => {
        if (!inMatch) return;
        inMatch = false;
        view.setOverlay('lobby');
        setState('error');
        view.showError('Failed to load game data — reload to try again');
      });
  }

  function leaveMatch(): void {
    if (match) destroyMatch(match);
    if (!inMatch) return;
    inMatch = false;
    view.setOverlay('lobby');
    setState('lobby');
  }

  function onSnapshot(snap: Snapshot): void {
    lastSnapshot = snap;
    if (snap.phase === 'lobby') {
      voteState = null;
      leaveMatch();
      return;
    }
    const m = match;
    if (!m) {
      enterMatch();
      return;
    }
    if (m.lastSnapshot && snap.tick <= m.lastSnapshot.tick) return; // stale or duplicate
    m.lastSnapshot = snap;
    m.predictor.reconcile(snap);
    m.local = snap.players.find((p) => p.id === m.localId) ?? null;
    m.localWeapon = m.local ? m.weapons.weapons[m.local.weaponId] : undefined;
    applySnapshotToUi(m, snap);
    m.scene.syncPlayers(snap, m.localId, performance.now(), (p) => Effects.smokeBlocksEnemy(snap, m.eye, p.pos), m.spectateTarget);
  }

  function onClosed(reason: string): void {
    const wasActive = state === 'loading' || state === 'match';
    if (match) destroyMatch(match);
    conn = null;
    inMatch = false;
    window.__debug = undefined;
    if (wasActive) {
      setState('error');
      view.showDisconnected('Disconnected — reload to rejoin');
      return;
    }
    if (state === 'menu') setState('error');
    view.showDisconnected(disconnectText(reason));
  }

  function connect(name: string): void {
    if (conn || state !== 'menu') return;
    const c = new Connection(defaultWsUrl());
    conn = c;
    view.setConnecting();
    c.onWelcome = (welcome: Welcome) => {
      selfId = welcome.playerId;
      myKnife = welcome.knife || 'blade';
      testHooks = Boolean(welcome.testHooks);
      if (welcome.mapId) currentMapId = welcome.mapId;
      if (welcome.maps?.length) currentMaps = welcome.maps;
      view.setMapInfo(currentMapId, currentMaps);
      setState('lobby');
      view.setConnected(welcome);
      // A knife picked before joining is sent once the server has admitted us.
      if (view.selectedKnifeId !== myKnife) c.sendKnife(view.selectedKnifeId);
      // Warm the bootstrap cache while players are still in the lobby.
      void loadBootstrap().catch(() => {
        // Retried when the match starts.
      });
    };
    c.onLobby = (lobby: LobbyState) => {
      const self = selfId === null ? undefined : lobby.players.find((p) => p.id === selfId);
      if (self?.knife) myKnife = self.knife;
      if (lobby.mapId) currentMapId = lobby.mapId;
      if (lobby.maps?.length) currentMaps = lobby.maps;
      view.setMapInfo(currentMapId, currentMaps);
      view.setLobby(lobby);
      updateNames(lobby);
      if (currentMapId && !mapCache.has(currentMapId)) {
        void loadBootstrap().catch(() => {
          // Retried when the next match starts.
        });
      }
    };
    c.onVote = (vote: VoteState) => {
      voteState = vote;
      if (!vote.open && vote.winner) lastVoteResult = { winner: vote.winner, maps: vote.maps };
      match?.voteMenu.setState(vote);
    };
    c.onSnapshot = (snap: Snapshot) => onSnapshot(snap);
    c.onNotice = (notice: Notice) => {
      const text = notice.message || notice.code;
      if (match) {
        match.hudModel.applyNotice(text);
        match.pauseMenu.setNotice(text);
        if (match.buyMenu.isOpen && match.lastSnapshot) match.buyMenu.update(match.lastSnapshot, match.localId, text);
      } else {
        view.showNotice(notice);
      }
    };
    c.onClose = (reason: string) => onClosed(reason);
    c.connect(name);
  }

  // Populate the lobby knife picker before the player connects; a failed fetch
  // still leaves the default blade selectable and the match load retries it.
  void loadBootstrap().catch(() => {});
}
