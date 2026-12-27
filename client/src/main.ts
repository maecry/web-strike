import './styles.css';
import { startModelViewer } from './debug/modelViewer';
import { Crosshair, loadCrosshairSettings, type CrosshairSettings } from './hud/crosshair';
import { Hud } from './hud/hud';
import { buildHudModel, type HudModel } from './hud/hudModel';
import { InputController, type InputDebugState } from './input/input';
import { Connection, defaultWsUrl } from './net/connection';
import {
  PLAYER_FLAG_ALIVE,
  type InputFrame,
  type LobbyState,
  type Notice,
  type PlayerState,
  type Snapshot,
  type Welcome,
} from './net/protocol';
import { Predictor } from './prediction/predictor';
import type { Manifest, RenderMapData } from './render/mapMesh';
import { SceneView, type GameData, type WeaponData } from './render/scene';
import { RUN_SPEED, TICK_DT } from './sim/constants';
import { eyeHeight } from './sim/movement';
import { ClientWorld } from './sim/world';
import { LobbyView } from './ui/lobby';

export interface DebugApi {
  localPos: () => { x: number; y: number; z: number };
  phase: () => string;
  mapSolidCount: () => number;
  viewmodelId: () => string;
  viewmodelTriangles: () => number;
  setViewModelVisible: (visible: boolean) => void;
  remotePlayerCount: () => number;
  input: () => InputDebugState;
  buy: (id: string) => void;
  sell: (id: string) => void;
}

declare global {
  interface Window {
    __debug?: DebugApi;
  }
}

interface MatchRuntime {
  localId: number;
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
  lastYaw: number;
  lastPitch: number;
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
  let bootstrapPromise: Promise<void> | null = null;
  let inMatch = false;
  let selfId: number | null = null;
  let lastSnapshot: Snapshot | null = null;
  let match: MatchRuntime | null = null;
  let inputSeq = 0;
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
  });

  function loadBootstrap(): Promise<void> {
    if (!bootstrapPromise) {
      bootstrapPromise = Promise.all([
        fetchJSON('/api/map'),
        fetchJSON('/api/weapons'),
        fetchJSON('/api/manifest'),
      ])
        .then(([map, weapons, manifest]) => {
          window.__bootstrap = { map, weapons, manifest };
        })
        .catch((err: unknown) => {
          bootstrapPromise = null;
          throw err;
        });
    }
    return bootstrapPromise;
  }

  function updateNames(lobby: LobbyState): void {
    playerNames.clear();
    for (const p of lobby.players) playerNames.set(p.id, p.name);
    match?.scene.setPlayerNames(playerNames);
    match?.hudModel.setNames(playerNames);
  }

  function destroyMatch(m: MatchRuntime): void {
    m.running = false;
    cancelAnimationFrame(m.raf);
    window.clearTimeout(m.pumpTimer);
    m.input.dispose();
    m.hud.dispose();
    m.crosshair.dispose();
    m.scene.dispose();
    m.canvas.remove();
    root.querySelector('#match-placeholder')?.classList.remove('is-live');
    if (match === m) match = null;
    window.__debug = undefined;
  }

  function stepInput(m: MatchRuntime): void {
    const c = m.input.consume();
    const snap = m.lastSnapshot;
    const local = m.local;
    const live = snap !== null && snap.phase === 'live' && local !== null && (local.flags & PLAYER_FLAG_ALIVE) !== 0;
    const f = m.frame;
    f.seq = ++inputSeq;
    f.tick = snap ? snap.tick : 0;
    // Freeze/lobby: prediction is paused and only the current view is sent.
    f.buttons = live ? c.buttons : 0;
    f.yaw = c.yawDeg;
    f.pitch = c.pitchDeg;
    f.forward = live ? c.forward : 0;
    f.side = live ? c.side : 0;
    f.slot = c.slot;
    m.predictor.predict(f, m.localWeapon?.maxSpeed || RUN_SPEED);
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
      if (m.outbox.length > 512) m.outbox.shift();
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
        m.pumpTimer = window.setTimeout(pump, period);
        return;
      }
      // Drain up to four queued frames per wake; the server keeps only the
      // latest pending input per tick, and one-shot latches stay set until acked.
      // One frame per wake: frames are never coalesced into a single server tick,
      // and local prediction stays ahead while the server acknowledges in order.
      if (now >= next - 1) {
        const frame = m.outbox.shift();
        if (frame) m.conn.sendInput(frame);
        next = now + period;
      }
      m.pumpTimer = window.setTimeout(pump, Math.max(1, next - performance.now()));
    };
    m.pumpTimer = window.setTimeout(pump, 8);
  }

  function syncLocalWeapon(m: MatchRuntime): void {
    const local = m.local;
    const id = local?.weaponId ?? null;
    if (id !== m.viewmodelWeaponId) {
      m.viewmodelWeaponId = id;
      void m.scene.setViewModelWeapon(id);
    }
    const modes = (id ? m.weapons.weapons[id]?.fireModes : undefined) ?? [];
    m.input.setFullAuto(modes.includes('full-auto'));
  }

  function applySnapshotToUi(m: MatchRuntime, snap: Snapshot): void {
    m.hudModel.applySnapshot(snap, m.localId);
    for (const e of snap.events) {
      m.hudModel.applyEvent(e);
      m.scene.onViewModelEvent(e);
    }
    syncLocalWeapon(m);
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
    if (local) {
      const speed = Math.hypot(st.vel.x, st.vel.z);
      m.scene.updateViewModel(dt, local, { dx, dy }, speed, st.onGround);
    }
    m.scene.renderFrame(m.eye, c.yawDeg, c.pitchDeg, zoomFov);
    m.hud.render(m.hudModel);
    m.crosshair.update({
      mode: m.settings.crosshairMode,
      gap: m.settings.crosshairGap,
      color: m.settings.crosshairColor,
      scoped: m.hudModel.scope,
      zoomLevel: local?.zoomLevel ?? 0,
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
          | { map: RenderMapData; weapons: GameData; manifest: Manifest }
          | undefined;
        if (!boot) throw new Error('bootstrap data missing');
        const placeholder = root.querySelector<HTMLElement>('#match-placeholder');
        const canvas = document.createElement('canvas');
        canvas.id = 'match-canvas';
        canvas.className = 'match-canvas';
        placeholder?.appendChild(canvas);
        let scene: SceneView | null = null;
        let input: InputController | null = null;
        let hud: Hud | null = null;
        let crosshair: Crosshair | null = null;
        try {
          const activeConn = conn;
          if (!activeConn) throw new Error('connection closed before match start');
          const localId = selfId ?? lastSnapshot?.self ?? 1;
          const snap = lastSnapshot;
          const local0 = snap?.players.find((p) => p.id === localId) ?? null;
          const settings = loadCrosshairSettings();
          input = new InputController(canvas, local0?.yaw ?? 0);
          input.setSensitivity(settings.sensitivity);
          if (local0) input.setView(local0.yaw, local0.pitch);
          scene = new SceneView(canvas, boot.map, boot.manifest, boot.weapons);
          const world = new ClientWorld(boot.map);
          const predictor = new Predictor(world, localId);
          if (snap) predictor.reconcile(snap);
          scene.setPlayerNames(playerNames);
          if (snap) scene.syncPlayers(snap, localId, performance.now());
          const hudRoot = placeholder ?? root;
          const hudModel = buildHudModel();
          hudModel.setNames(playerNames);
          hud = new Hud(hudRoot, boot.weapons);
          crosshair = new Crosshair(hudRoot);
          const m: MatchRuntime = {
            localId,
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
            lastYaw: local0?.yaw ?? 0,
            lastPitch: local0?.pitch ?? 0,
          };
          match = m;
          placeholder?.classList.add('is-live');
          window.__debug = {
            localPos: () => ({ x: predictor.state.pos.x, y: predictor.state.pos.y, z: predictor.state.pos.z }),
            phase: () => lastSnapshot?.phase ?? 'lobby',
            mapSolidCount: () => m.map.solids.length,
            viewmodelId: () => m.scene.viewmodelCurrentId(),
            viewmodelTriangles: () => m.scene.viewmodelTriangles(),
            setViewModelVisible: (visible: boolean) => m.scene.setViewModelVisible(visible),
            remotePlayerCount: () => m.scene.remotePlayerCount(),
            input: () => m.input.inspect(),
            buy: (id: string) => {
              conn?.sendBuy(id);
            },
            sell: (id: string) => {
              conn?.sendSell(id);
            },
          };
          if (snap) applySnapshotToUi(m, snap);
          else syncLocalWeapon(m);
          startLoop(m);
          startPump(m);
          setState('match');
        } catch (err) {
          input?.dispose();
          hud?.dispose();
          crosshair?.dispose();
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
    m.scene.syncPlayers(snap, m.localId, performance.now());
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
      setState('lobby');
      view.setConnected(welcome);
      // Warm the bootstrap cache while players are still in the lobby.
      void loadBootstrap().catch(() => {
        // Retried when the match starts.
      });
    };
    c.onLobby = (lobby: LobbyState) => {
      view.setLobby(lobby);
      updateNames(lobby);
    };
    c.onSnapshot = (snap: Snapshot) => onSnapshot(snap);
    c.onNotice = (notice: Notice) => {
      if (match) match.hudModel.applyNotice(notice.message || notice.code);
      else view.showNotice(notice);
    };
    c.onClose = (reason: string) => onClosed(reason);
    c.connect(name);
  }
}
