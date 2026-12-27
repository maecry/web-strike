import './styles.css';
import { startModelViewer } from './debug/modelViewer';
import { Connection, defaultWsUrl } from './net/connection';
import type { LobbyState, Notice, Snapshot, Welcome } from './net/protocol';
import { LobbyView } from './ui/lobby';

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

  function enterMatch(): void {
    if (inMatch) return;
    inMatch = true;
    setState('loading');
    view.setOverlay('match');
    void loadBootstrap()
      .then(() => {
        if (!inMatch || state !== 'loading') return;
        // Task 13 hook will build the scene here before flipping to match.
        setState('match');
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
    if (!inMatch) return;
    inMatch = false;
    view.setOverlay('lobby');
    setState('lobby');
  }

  function onSnapshot(snap: Snapshot): void {
    if (snap.phase === 'lobby') {
      leaveMatch();
      return;
    }
    enterMatch();
  }

  function onClosed(reason: string): void {
    const wasActive = state === 'loading' || state === 'match';
    conn = null;
    inMatch = false;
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
      setState('lobby');
      view.setConnected(welcome);
      // Warm the bootstrap cache while players are still in the lobby.
      void loadBootstrap().catch(() => {
        // Retried when the match starts.
      });
    };
    c.onLobby = (lobby: LobbyState) => {
      view.setLobby(lobby);
    };
    c.onSnapshot = (snap: Snapshot) => onSnapshot(snap);
    c.onNotice = (notice: Notice) => view.showNotice(notice);
    c.onClose = (reason: string) => onClosed(reason);
    c.connect(name);
  }
}
