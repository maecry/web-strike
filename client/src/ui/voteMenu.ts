// Post-match map vote overlay: 3 map cards with live vote counts, voters,
// an own-vote highlight, a local countdown and the winner banner. Purely a
// view over the server's voteState JSON; the server owns the vote and rotation.
import type { MapOption, Phase, VoteEntry, VoteState } from '../net/protocol';

export interface VoteMenuHandlers {
  onVote(mapId: string): void;
  onOpenChange?(): void;
}

const POLL_MS = 200;

/** Vote count per map id (maps with no votes are present with 0). */
export function tallyVotes(maps: readonly MapOption[], votes: readonly VoteEntry[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const m of maps) counts.set(m.id, 0);
  for (const v of votes) {
    if (counts.has(v.map)) counts.set(v.map, (counts.get(v.map) ?? 0) + 1);
  }
  return counts;
}

/** Whole seconds left for a countdown, rounded up and clamped at 0. */
export function countdownSeconds(endsInMs: number): number {
  if (!Number.isFinite(endsInMs) || endsInMs <= 0) return 0;
  return Math.ceil(endsInMs / 1000);
}

export function mapDisplayName(maps: readonly MapOption[], id: string): string {
  const found = maps.find((m) => m.id === id);
  if (found) return found.name;
  return id ? id.charAt(0).toUpperCase() + id.slice(1) : '';
}

/** Names of the players who voted for mapId, in vote order. */
export function votersFor(maps: readonly MapOption[], votes: readonly VoteEntry[], mapId: string, names: Map<number, string>): string[] {
  if (!maps.some((m) => m.id === mapId)) return [];
  return votes.filter((v) => v.map === mapId).map((v) => names.get(v.playerId) ?? `Player ${v.playerId}`);
}

/** Banner text once the vote is closed, or '' while it is open. */
export function voteResultText(state: VoteState): string {
  if (state.open || !state.winner) return '';
  return `Next map: ${mapDisplayName(state.maps, state.winner)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, id: string, className: string, parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (id) node.id = id;
  if (className) node.className = className;
  if (parent) parent.appendChild(node);
  return node;
}

export class VoteMenu {
  private readonly menuEl: HTMLDivElement;
  private readonly panelEl: HTMLDivElement;
  private readonly lastMapEl: HTMLElement;
  private readonly titleEl: HTMLElement;
  private readonly hintEl: HTMLElement;
  private readonly countdownEl: HTMLElement;
  private readonly cardsEl: HTMLDivElement;
  private readonly resultEl: HTMLElement;

  private state: VoteState | null = null;
  private phase: Phase = 'lobby';
  private selfId: number | null = null;
  private players: Map<number, string> = new Map();
  private deadlineAt = 0;
  private timer: number | undefined;
  private visible = false;

  constructor(
    root: HTMLElement,
    private readonly handlers: VoteMenuHandlers,
  ) {
    this.menuEl = el('div', 'vote-menu', 'vote-menu', root);
    this.menuEl.hidden = true;
    this.panelEl = el('div', '', 'vote-panel', this.menuEl);
    this.panelEl.setAttribute('role', 'dialog');
    this.panelEl.setAttribute('aria-label', 'Vote for the next map');

    const kicker = el('p', '', 'vote-kicker', this.panelEl);
    kicker.append('Match over · Last map: ');
    this.lastMapEl = el('span', 'vote-last-map', '', kicker);

    this.titleEl = el('h2', 'vote-title', 'vote-title', this.panelEl);
    this.titleEl.textContent = 'Vote for the next map';

    const status = el('p', '', 'vote-status', this.panelEl);
    status.append('Next map in ');
    this.countdownEl = el('span', 'vote-countdown', 'vote-countdown', status);
    status.append('s');

    this.cardsEl = el('div', 'vote-cards', 'vote-cards', this.panelEl);
    this.cardsEl.setAttribute('role', 'group');
    this.cardsEl.setAttribute('aria-label', 'Map choices');

    this.hintEl = el('p', 'vote-hint', 'vote-hint', this.panelEl);
    this.resultEl = el('p', 'vote-result', 'vote-result', this.panelEl);
    this.resultEl.hidden = true;
  }

  setSelf(id: number | null): void {
    this.selfId = id;
    if (this.visible) this.render();
  }

  setPlayers(names: Map<number, string>): void {
    this.players = new Map(names);
    if (this.visible) this.render();
  }

  setPhase(phase: Phase): void {
    if (this.phase === phase) return;
    this.phase = phase;
    this.syncVisibility();
  }

  setState(state: VoteState): void {
    if (state.open) this.deadlineAt = performance.now() + Math.max(0, state.endsInMs);
    this.state = state;
    this.syncVisibility();
    this.syncTimer();
    this.render();
  }

  isOpen(): boolean {
    return this.visible;
  }

  /** Number keys 1-3 pick a map while voting is open; returns true when consumed. */
  handleKey(ev: KeyboardEvent): boolean {
    if (!this.isOpen() || !this.state?.open || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return false;
    const match = /^(?:Digit|Numpad)([1-9])$/.exec(ev.code);
    if (!match) return false;
    const index = Number(match[1]) - 1;
    const option = this.state.maps[index];
    if (!option) return false;
    ev.preventDefault();
    this.vote(option.id);
    return true;
  }

  dispose(): void {
    this.stopTimer();
    this.menuEl.remove();
    this.state = null;
    this.visible = false;
  }

  private vote(mapId: string): void {
    if (!this.state?.open) return;
    this.handlers.onVote(mapId);
  }

  private syncVisibility(): void {
    const visible = this.phase === 'match-end' && this.state !== null;
    this.menuEl.hidden = !visible;
    if (visible !== this.visible) {
      this.visible = visible;
      this.handlers.onOpenChange?.();
    }
    this.syncTimer();
    if (visible) this.render();
  }

  private syncTimer(): void {
    const run = this.visible && Boolean(this.state?.open);
    if (run && this.timer === undefined) {
      this.timer = window.setInterval(() => this.tick(), POLL_MS);
    } else if (!run && this.timer !== undefined) {
      this.stopTimer();
    }
    this.tick();
  }

  private stopTimer(): void {
    if (this.timer !== undefined) {
      window.clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private tick(): void {
    const state = this.state;
    if (!state) return;
    const ms = state.open ? Math.max(0, this.deadlineAt - performance.now()) : 0;
    this.countdownEl.textContent = String(countdownSeconds(ms));
  }

  private render(): void {
    const state = this.state;
    if (!state) {
      this.cardsEl.replaceChildren();
      return;
    }
    this.panelEl.dataset.open = String(state.open);
    this.panelEl.dataset.winner = state.winner ?? '';
    this.lastMapEl.textContent = mapDisplayName(state.maps, state.lastMap) || '—';
    this.titleEl.textContent = state.open ? 'Vote for the next map' : 'Map vote closed';
    this.hintEl.textContent = state.open
      ? 'Click a map or press 1–3 · closes when everyone has voted or time runs out'
      : 'Rotating to the next map…';
    const result = voteResultText(state);
    this.resultEl.textContent = result;
    this.resultEl.hidden = result === '';
    this.tick();

    const counts = tallyVotes(state.maps, state.votes);
    const own = state.votes.find((v) => v.playerId === this.selfId)?.map ?? null;
    const frag = document.createDocumentFragment();
    state.maps.forEach((m, i) => {
      const count = counts.get(m.id) ?? 0;
      const voters = votersFor(state.maps, state.votes, m.id, this.players);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'vote-card';
      btn.dataset.mapId = m.id;
      btn.dataset.voteCount = String(count);
      btn.dataset.voted = String(own === m.id);
      btn.dataset.last = String(state.lastMap === m.id);
      btn.disabled = !state.open;
      btn.setAttribute('aria-pressed', String(own === m.id));
      btn.classList.toggle('is-selected', own === m.id);
      btn.classList.toggle('is-winner', !state.open && state.winner === m.id);
      btn.classList.toggle('is-last', state.lastMap === m.id);

      const key = document.createElement('span');
      key.className = 'vote-card-key';
      key.textContent = String(i + 1);
      const name = document.createElement('span');
      name.className = 'vote-card-name';
      name.textContent = m.name;
      const total = document.createElement('span');
      total.className = 'vote-card-count';
      total.textContent = `${count} vote${count === 1 ? '' : 's'}`;
      const who = document.createElement('span');
      who.className = 'vote-card-voters';
      who.textContent = voters.join(', ');
      const tags = document.createElement('span');
      tags.className = 'vote-card-tags';
      if (own === m.id) tags.appendChild(tag('you', 'Your vote'));
      if (state.lastMap === m.id) tags.appendChild(tag('last', 'Just played'));
      if (!state.open && state.winner === m.id) tags.appendChild(tag('winner', 'Next map'));

      btn.append(key, name, total, who, tags);
      btn.addEventListener('click', () => this.vote(m.id));
      frag.appendChild(btn);
    });
    this.cardsEl.replaceChildren(frag);
  }
}

function tag(kind: string, text: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = `vote-tag vote-tag-${kind}`;
  span.textContent = text;
  return span;
}
