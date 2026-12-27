import type { LobbyState, MapOption, Notice, Phase, Team, Welcome } from '../net/protocol';
import { mapDisplayName } from './voteMenu';

export interface KnifeOption {
  id: string;
  name: string;
}

export interface LobbyHandlers {
  onConnect(name: string): void;
  onTeam(team: Team): void;
  onReady(ready: boolean): void;
  onFirstTo(firstTo: 5 | 8 | 13): void;
  onKnife(knife: string): void;
}

const NAME_KEY = 'webstrike.name';
const KNIFE_KEY = 'webstrike.knife';
const DEFAULT_KNIFE = 'blade';
const MAX_TEAM = 5;
const NOTICE_MS = 4000;
const DEFAULT_NAME = 'Player';

function requireEl<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const el = root.querySelector<T>(selector);
  if (!el) throw new Error(`lobby: missing element ${selector}`);
  return el;
}

function loadName(): string {
  try {
    return window.localStorage.getItem(NAME_KEY) ?? '';
  } catch {
    return '';
  }
}

function saveName(name: string): void {
  try {
    window.localStorage.setItem(NAME_KEY, name);
  } catch {
    // Private mode or disabled storage: the name still works for this session.
  }
}

function loadKnife(): string {
  try {
    const saved = window.localStorage.getItem(KNIFE_KEY) ?? '';
    return saved && (saved === DEFAULT_KNIFE || saved.startsWith('blade_')) ? saved : DEFAULT_KNIFE;
  } catch {
    return DEFAULT_KNIFE;
  }
}

function saveKnife(knife: string): void {
  try {
    window.localStorage.setItem(KNIFE_KEY, knife);
  } catch {
    // Storage disabled: the picker still works for this session.
  }
}

function defaultKnifeLabel(id: string): string {
  if (id === DEFAULT_KNIFE) return 'Standard Blade';
  return id.replace(/^blade_/, '').replace(/^\w/, (c) => c.toUpperCase()) + ' Blade';
}

/**
 * Owns the lobby/menu overlay DOM (markup lives in index.html). Player names
 * are only ever written with textContent; nothing from the wire reaches innerHTML.
 */
export class LobbyView {
  private readonly handlers: LobbyHandlers;
  private readonly lobbyEl: HTMLElement;
  private readonly placeholderEl: HTMLElement;
  private readonly formEl: HTMLFormElement;
  private readonly nameEl: HTMLInputElement;
  private readonly knifeEl: HTMLSelectElement;
  private readonly connectEl: HTMLButtonElement;
  private readonly readyEl: HTMLButtonElement;
  private readonly teamEls: Record<Team, HTMLButtonElement>;
  private readonly teamCountEls: Record<Team, HTMLElement>;
  private readonly countEl: HTMLElement;
  private readonly playersEl: HTMLElement;
  private readonly firstToEl: HTMLSelectElement;
  private readonly firstToLabelEl: HTMLElement | null;
  private readonly hostNoteEl: HTMLElement | null;
  private readonly statusEl: HTMLElement;
  private readonly mapNameEl: HTMLElement;
  private readonly placeholderTextEl: HTMLElement | null;

  private connected = false;
  private mapId = '';
  private mapList: MapOption[] = [];
  private mapInitialized = false;
  private mapName = 'Siesta';
  private myId: number | null = null;
  private lobby: LobbyState | null = null;
  private phase: Phase = 'lobby';
  private ready = false;
  private statusTimer: number | undefined;
  private knives: KnifeOption[] = [{ id: DEFAULT_KNIFE, name: defaultKnifeLabel(DEFAULT_KNIFE) }];
  private selectedKnife = loadKnife();
  private confirmedKnife: string | null = null;

  constructor(root: ParentNode, handlers: LobbyHandlers) {
    this.handlers = handlers;
    this.lobbyEl = requireEl(root, '#lobby');
    this.placeholderEl = requireEl(root, '#match-placeholder');
    this.formEl = requireEl<HTMLFormElement>(root, '#connect-form');
    this.nameEl = requireEl<HTMLInputElement>(root, '#player-name');
    this.knifeEl = requireEl<HTMLSelectElement>(root, '#knife-select');
    this.connectEl = requireEl<HTMLButtonElement>(root, '#connect-btn');
    this.readyEl = requireEl<HTMLButtonElement>(root, '#ready-btn');
    this.teamEls = {
      raiders: requireEl<HTMLButtonElement>(root, '[data-team="raiders"]'),
      wardens: requireEl<HTMLButtonElement>(root, '[data-team="wardens"]'),
    };
    this.teamCountEls = {
      raiders: requireEl(root, '#team-count-raiders'),
      wardens: requireEl(root, '#team-count-wardens'),
    };
    this.countEl = requireEl(root, '#lobby-count');
    this.playersEl = requireEl(root, '#lobby-players');
    this.firstToEl = requireEl<HTMLSelectElement>(root, '#first-to');
    this.firstToLabelEl = root.querySelector<HTMLElement>('#lobby-first-to-label');
    this.hostNoteEl = root.querySelector<HTMLElement>('#host-note');
    this.statusEl = requireEl(root, '#lobby-status');
    this.mapNameEl = requireEl(root, '#lobby-map-name');
    this.placeholderTextEl = root.querySelector<HTMLElement>('#match-placeholder p');

    this.nameEl.value = loadName();
    this.knifeEl.addEventListener('change', () => {
      this.setKnife(this.knifeEl.value);
    });

    this.formEl.addEventListener('submit', (ev) => {
      ev.preventDefault();
      if (this.connected) return;
      const name = this.nameEl.value.trim() || DEFAULT_NAME;
      this.nameEl.value = name;
      saveName(name);
      this.handlers.onConnect(name);
    });
    for (const team of ['raiders', 'wardens'] as const) {
      this.teamEls[team].addEventListener('click', () => {
        if (this.connected && !this.teamEls[team].disabled) this.handlers.onTeam(team);
      });
    }
    this.readyEl.addEventListener('click', () => {
      if (this.connected && !this.readyEl.disabled) this.handlers.onReady(!this.ready);
    });
    this.firstToEl.addEventListener('change', () => {
      const value = Number(this.firstToEl.value);
      if (this.connected && !this.firstToEl.disabled && (value === 5 || value === 8 || value === 13)) {
        this.handlers.onFirstTo(value);
      }
    });

    this.populateKnives();
    this.render();
  }

  get playerName(): string {
    return this.nameEl.value.trim() || DEFAULT_NAME;
  }

  get selectedKnifeId(): string {
    return this.selectedKnife;
  }

  /** Server-confirmed knife once welcome/lobby arrived, else the local pick. */
  get knifeId(): string {
    return this.confirmedKnife ?? this.selectedKnife;
  }

  /** Fills the picker from game data knives plus the implicit default blade. */
  setKnives(knives: readonly KnifeOption[]): void {
    const seen = new Set<string>();
    const list: KnifeOption[] = [{ id: DEFAULT_KNIFE, name: defaultKnifeLabel(DEFAULT_KNIFE) }];
    seen.add(DEFAULT_KNIFE);
    for (const k of knives) {
      if (!k || typeof k.id !== 'string' || seen.has(k.id)) continue;
      seen.add(k.id);
      list.push({ id: k.id, name: k.name || defaultKnifeLabel(k.id) });
    }
    this.knives = list;
    if (!seen.has(this.selectedKnife)) this.selectedKnife = DEFAULT_KNIFE;
    this.populateKnives();
  }

  private populateKnives(): void {
    const frag = document.createDocumentFragment();
    const options = this.knives.slice();
    if (!options.some((k) => k.id === this.selectedKnife)) {
      options.push({ id: this.selectedKnife, name: defaultKnifeLabel(this.selectedKnife) });
    }
    for (const k of options) {
      const opt = document.createElement('option');
      opt.value = k.id;
      opt.textContent = k.name;
      frag.appendChild(opt);
    }
    this.knifeEl.replaceChildren(frag);
    this.knifeEl.value = this.selectedKnife;
  }

  private knifeName(id: string): string {
    const found = this.knives.find((k) => k.id === id);
    return found?.name ?? defaultKnifeLabel(id || DEFAULT_KNIFE);
  }

  /** Programmatic picker change used by the select element and test hooks. */
  setKnife(id: string): void {
    const next = this.knives.some((k) => k.id === id) ? id : DEFAULT_KNIFE;
    this.selectedKnife = next;
    saveKnife(next);
    if (this.knifeEl.value !== next) this.knifeEl.value = next;
    if (this.connected && this.phase === 'lobby') this.handlers.onKnife(next);
  }

  /** Updates the current map shown in the lobby header; announces a rotation. */
  setMapInfo(mapId: string, maps: readonly MapOption[] | undefined): void {
    if (maps && maps.length > 0) this.mapList = maps.slice();
    const id = mapId || this.mapId;
    const name = mapDisplayName(this.mapList, id) || this.mapName;
    const rotated = this.mapInitialized && id !== '' && id !== this.mapId;
    this.mapId = id;
    this.mapName = name;
    this.mapInitialized = true;
    document.title = `Web-Strike — ${name}`;
    this.mapNameEl.textContent = name;
    if (this.placeholderTextEl) this.placeholderTextEl.textContent = `${name} — loading world…`;
    if (rotated) this.setStatus('info', `Next map: ${name}`, 6000);
  }

  get currentMapName(): string {
    return this.mapName;
  }

  /** Socket opened; hello sent, waiting for welcome. */
  setConnecting(): void {
    this.connectEl.disabled = true;
    this.connectEl.textContent = 'Connecting…';
    this.nameEl.disabled = true;
    this.setStatus('info', 'Connecting…');
  }

  setConnected(welcome: Welcome): void {
    this.connected = true;
    this.myId = welcome.playerId;
    this.confirmedKnife = welcome.knife || DEFAULT_KNIFE;
    this.connectEl.disabled = true;
    this.connectEl.textContent = 'Connected';
    this.nameEl.disabled = true;
    this.setStatus('info', '');
    this.render();
  }

  setLobby(lobby: LobbyState): void {
    this.lobby = lobby;
    this.phase = lobby.phase;
    this.setMapInfo(lobby.mapId, lobby.maps);
    const self = this.myId === null ? undefined : lobby.players.find((p) => p.id === this.myId);
    this.ready = self?.ready ?? false;
    if (self?.knife) this.confirmedKnife = self.knife;
    this.render();
  }

  showNotice(notice: Notice): void {
    if (notice.code === 'bad_setting' && this.confirmedKnife) {
      this.selectedKnife = this.confirmedKnife;
      this.knifeEl.value = this.confirmedKnife;
      saveKnife(this.confirmedKnife);
    }
    this.setStatus('notice', notice.message || notice.code, NOTICE_MS);
  }

  showError(text: string): void {
    this.setStatus('error', text);
  }

  /** Connection closed: no reconnect in v1, so the overlay becomes read-only. */
  showDisconnected(reason: string): void {
    this.connected = false;
    this.ready = false;
    this.lobbyEl.hidden = false;
    this.placeholderEl.hidden = true;
    this.connectEl.disabled = true;
    this.connectEl.textContent = 'Disconnected';
    this.nameEl.disabled = true;
    this.setStatus('error', reason || 'Disconnected — reload to rejoin');
    this.render();
  }

  /** 'lobby' shows the overlay; 'match' hides it and shows the world placeholder. */
  setOverlay(mode: 'lobby' | 'match'): void {
    this.lobbyEl.hidden = mode === 'match';
    this.placeholderEl.hidden = mode !== 'match';
    if (mode === 'lobby') this.render();
  }

  private setStatus(kind: 'info' | 'notice' | 'error', text: string, autoHideMs = 0): void {
    if (this.statusTimer !== undefined) {
      window.clearTimeout(this.statusTimer);
      this.statusTimer = undefined;
    }
    this.statusEl.textContent = text;
    this.statusEl.dataset.kind = kind;
    this.statusEl.classList.toggle('is-error', kind === 'error');
    this.statusEl.classList.toggle('is-notice', kind === 'notice');
    if (autoHideMs > 0) {
      this.statusTimer = window.setTimeout(() => {
        this.statusEl.textContent = '';
        this.statusEl.dataset.kind = '';
        this.statusEl.classList.remove('is-error', 'is-notice');
        this.statusTimer = undefined;
      }, autoHideMs);
    }
  }

  private render(): void {
    const players = this.lobby?.players ?? [];
    const self = this.myId === null ? undefined : players.find((p) => p.id === this.myId);
    const myTeam = self?.team;
    const isHost = this.connected && this.myId !== null && this.lobby?.host === this.myId;
    const counts: Record<Team, number> = { raiders: 0, wardens: 0 };
    for (const p of players) counts[p.team]++;

    this.lobbyEl.dataset.state = this.connected ? 'connected' : 'menu';
    this.lobbyEl.dataset.phase = this.phase;
    this.lobbyEl.dataset.host = String(isHost);

    for (const team of ['raiders', 'wardens'] as const) {
      const btn = this.teamEls[team];
      btn.disabled = !this.connected || this.phase !== 'lobby' || myTeam === team || counts[team] >= MAX_TEAM;
      btn.setAttribute('aria-pressed', String(myTeam === team));
      btn.classList.toggle('is-selected', myTeam === team);
      btn.classList.toggle('is-full', counts[team] >= MAX_TEAM);
      this.teamCountEls[team].textContent = `${counts[team]}/${MAX_TEAM}`;
    }

    this.countEl.textContent = `${players.length}/10`;
    // Knife is a lobby-only server setting; lock the picker once a match is running.
    this.knifeEl.disabled = this.connected && this.phase !== 'lobby';
    this.knifeEl.value = this.selectedKnife;

    const canAct = this.connected && this.phase === 'lobby' && this.lobby !== null;
    this.readyEl.disabled = !canAct;
    this.readyEl.setAttribute('aria-pressed', String(this.ready));
    this.readyEl.dataset.ready = String(this.ready);
    this.readyEl.classList.toggle('is-ready', this.ready);
    this.readyEl.textContent = this.ready ? 'Ready ✓' : 'Ready';

    const firstTo = this.lobby?.firstTo ?? 8;
    this.firstToEl.value = String(firstTo);
    this.firstToEl.disabled = !(canAct && isHost);
    this.firstToEl.dataset.host = String(isHost);
    if (this.firstToLabelEl) this.firstToLabelEl.textContent = String(firstTo);
    if (this.hostNoteEl) {
      this.hostNoteEl.textContent = isHost ? 'You are host — pick the match length' : 'Host picks the match length';
    }

    this.renderPlayers(players, this.myId);
  }

  private renderPlayers(players: LobbyState['players'], myId: number | null): void {
    const frag = document.createDocumentFragment();
    if (players.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'roster-empty';
      empty.textContent = 'No players yet — connect to join the lobby.';
      frag.appendChild(empty);
    }
    for (const p of players) {
      const card = document.createElement('div');
      card.className = `player-card team-${p.team}`;
      card.dataset.playerId = String(p.id);
      card.dataset.playerTeam = p.team;
      card.dataset.playerKnife = p.knife || DEFAULT_KNIFE;

      const tag = document.createElement('span');
      tag.className = 'team-tag';
      tag.textContent = p.team === 'raiders' ? 'Raider' : 'Warden';

      const name = document.createElement('span');
      name.className = 'player-name';
      name.textContent = p.name;

      const knife = document.createElement('span');
      knife.className = 'player-knife';
      knife.dataset.knife = p.knife || DEFAULT_KNIFE;
      knife.textContent = this.knifeName(p.knife || DEFAULT_KNIFE);

      const badges = document.createElement('span');
      badges.className = 'player-badges';
      if (p.id === myId) badges.appendChild(badge('you', 'You'));
      if (p.id === this.lobby?.host) badges.appendChild(badge('host', 'Host'));
      if (p.ready) badges.appendChild(badge('ready', 'Ready'));
      if (!p.connected) badges.appendChild(badge('offline', 'Offline'));

      card.append(tag, name, knife, badges);
      frag.appendChild(card);
    }
    this.playersEl.replaceChildren(frag);
  }
}

function badge(kind: string, text: string): HTMLSpanElement {
  const el = document.createElement('span');
  el.className = `badge badge-${kind}`;
  el.textContent = text;
  return el;
}
