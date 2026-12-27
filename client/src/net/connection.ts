import {
  decodeJSON,
  decodeSnapshot,
  encodeInput,
  PROTOCOL_VERSION,
  type InputFrame,
  type LobbyState,
  type Notice,
  type Phase,
  type Snapshot,
  type Team,
  type VoteState,
  type Welcome,
} from './protocol';

const HIDDEN_CLOSE_MS = 30_000;
const DISCONNECTED_TEXT = 'Disconnected — reload to rejoin';

interface ErrorMessage {
  type: 'error';
  message: string;
}

type ServerMessage = Welcome | LobbyState | Notice | VoteState | ErrorMessage | { type?: string };

/** Same-origin WebSocket URL: ws:// (or wss:// behind https) on the page's host + /ws. */
export function defaultWsUrl(loc: Pick<Location, 'protocol' | 'host'> = window.location): string {
  const scheme = loc.protocol === 'https:' ? 'wss://' : 'ws://';
  return `${scheme}${loc.host}/ws`;
}

/**
 * Single WebSocket connection to the game server. Text frames are protocol 1
 * JSON messages; binary frames are snapshots out and 24-byte inputs in.
 * Never auto-reconnects: a closed socket stays closed until the page reloads.
 */
export class Connection {
  onWelcome?: (w: Welcome) => void;
  onLobby?: (l: LobbyState) => void;
  onSnapshot?: (s: Snapshot) => void;
  onNotice?: (n: Notice) => void;
  onVote?: (v: VoteState) => void;
  onClose?: (reason: string) => void;

  private readonly url: string;
  private ws: WebSocket | null = null;
  private lastError = '';
  private lastPhase: Phase | null = null;
  private hiddenAt: number | null = null;
  private visibilityClose = false;

  constructor(url: string) {
    this.url = url;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => this.onVisibilityChange());
      if (document.hidden) this.hiddenAt = Date.now();
    }
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(name: string): void {
    if (this.ws) return;
    this.lastError = '';
    this.visibilityClose = false;
    const ws = new WebSocket(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    ws.onopen = () => {
      this.sendJSON({ type: 'hello', protocol: PROTOCOL_VERSION, name });
    };
    ws.onmessage = (ev: MessageEvent) => this.onMessage(ev.data);
    ws.onclose = (ev: CloseEvent) => this.handleClose(ev);
    ws.onerror = () => {
      // The close event that follows carries the reason.
    };
  }

  sendInput(i: InputFrame): void {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(encodeInput(i));
  }

  sendTeam(team: Team): void {
    this.sendJSON({ type: 'team', team });
  }

  sendReady(ready: boolean): void {
    this.sendJSON({ type: 'ready', ready });
  }

  sendSetting(firstTo: 5 | 8 | 13): void {
    this.sendJSON({ type: 'setting', firstTo });
  }

  sendKnife(knife: string): void {
    this.sendJSON({ type: 'knife', knife });
  }

  sendBuy(item: string): void {
    this.sendJSON({ type: 'buy', item });
  }

  sendSell(item: string): void {
    this.sendJSON({ type: 'sell', item });
  }

  sendVote(map: string): void {
    this.sendJSON({ type: 'vote', map });
  }

  /** Test-only fast-forward; the server rejects it unless test hooks are enabled. */
  sendTestFinishMatch(winner: 'raiders' | 'wardens'): void {
    this.sendJSON({ type: 'testFinishMatch', winner });
  }

  private sendJSON(msg: object): void {
    const ws = this.ws;
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
  }

  private onMessage(data: unknown): void {
    if (typeof data === 'string') {
      let msg: ServerMessage;
      try {
        msg = decodeJSON<ServerMessage>(data);
      } catch {
        return; // Ignore malformed text from the server; it must never crash the client.
      }
      if (!msg || typeof msg !== 'object') return;
      switch (msg.type) {
        case 'welcome':
          this.onWelcome?.(msg as Welcome);
          break;
        case 'lobby':
          this.onLobby?.(msg as LobbyState);
          break;
        case 'notice':
          this.onNotice?.(msg as Notice);
          break;
        case 'voteState':
          this.onVote?.(msg as VoteState);
          break;
        case 'error':
          this.lastError = (msg as ErrorMessage).message || 'server error';
          break;
        default:
          break;
      }
      return;
    }
    if (data instanceof ArrayBuffer) {
      let snap: Snapshot;
      try {
        snap = decodeSnapshot(data);
      } catch {
        return; // Ignore a bad snapshot frame rather than tearing down the page.
      }
      this.lastPhase = snap.phase;
      this.onSnapshot?.(snap);
    }
  }

  private handleClose(ev: CloseEvent): void {
    this.ws = null;
    const visibilityClose = this.visibilityClose;
    this.visibilityClose = false;
    const reason = visibilityClose
      ? DISCONNECTED_TEXT
      : this.lastError || ev.reason || `connection closed (${ev.code})`;
    if (typeof window !== 'undefined') {
      const state = window.__appState;
      if (state === 'loading' || state === 'match') window.__appState = 'error';
    }
    this.onClose?.(reason);
  }

  // Spec hidden-tab rule: coming back to a tab hidden for 30 s or more during a
  // match closes the socket so the sim does not keep a zombie player.
  private onVisibilityChange(): void {
    if (typeof document === 'undefined') return;
    if (document.hidden) {
      this.hiddenAt = Date.now();
      return;
    }
    const hiddenAt = this.hiddenAt;
    this.hiddenAt = null;
    if (hiddenAt === null || Date.now() - hiddenAt < HIDDEN_CLOSE_MS) return;
    if (this.lastPhase === null || this.lastPhase === 'lobby') return;
    const ws = this.ws;
    if (!ws || ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) return;
    this.visibilityClose = true;
    ws.close();
  }
}
