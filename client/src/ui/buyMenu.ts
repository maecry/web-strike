// Buy menu overlay and catalog: pure rules (canOpenBuy, buildBuyCatalog) plus
// a small DOM layer. All strings are rendered via textContent.
import type { MapData } from '../sim/world';
import type { GameData, ItemData, WeaponData } from '../render/scene';
import {
  PLAYER_FLAG_ALIVE,
  type Phase,
  type PlayerPrivate,
  type Snapshot,
  type Team,
} from '../net/protocol';

export type BuyKind = 'weapon' | 'grenade' | 'gear';
export type BuyCategoryName = 'Pistols' | 'SMGs' | 'Rifles' | 'Snipers' | 'Utility' | 'Gear';

export const BUY_CATEGORIES: BuyCategoryName[] = ['Pistols', 'SMGs', 'Rifles', 'Snipers', 'Utility', 'Gear'];

const GRENADE_IDS = ['frag', 'flashbang', 'smoke', 'firebomb', 'incendiary'] as const;
const MAX_GRENADES = 4;
const MAX_FLASHBANGS = 2;
const ROUND_DURATION_SEC = 105;
const LIVE_BUY_WINDOW_SEC = 20;

export interface BuyEntry {
  id: string;
  name: string;
  price: number;
  team: 'raiders' | 'wardens' | 'both';
  icon: string;
  kind: BuyKind;
  owned: boolean;
  affordable: boolean;
  /** Per-item Sell button is shown only for owned, sellable items. */
  sellable: boolean;
}

export interface BuyCategory {
  name: BuyCategoryName;
  entries: BuyEntry[];
}

export interface BuyState {
  money: number;
  team: Team;
  you: PlayerPrivate;
  armor?: number;
  helmet?: boolean;
}

export interface BuyMenuHandlers {
  sendBuy(id: string): void;
  sendSell(id: string): void;
  onOpenChange(open: boolean): void;
}

function normalizeTeam(team: string | undefined): 'raiders' | 'wardens' | 'both' {
  return team === 'raiders' || team === 'wardens' ? team : 'both';
}

function defaultPistol(team: Team): string {
  return team === 'raiders' ? 'sparrow' : 'hush';
}

function emptyYou(): PlayerPrivate {
  return {
    money: 0,
    primary: '',
    secondary: '',
    grenades: [0, 0, 0, 0, 0],
    hasBomb: false,
    defuseKit: false,
    ownedSlots: 0,
  };
}

function weaponCategory(category: string | undefined): BuyCategoryName | null {
  switch (category) {
    case 'melee':
    case 'pistol':
      return 'Pistols';
    case 'smg':
      return 'SMGs';
    case 'rifle':
      return 'Rifles';
    case 'sniper':
      return 'Snipers';
    default:
      return null;
  }
}

function baseEntry(id: string, name: string, price: number, team: string | undefined, icon: string, kind: BuyKind): Omit<BuyEntry, 'owned' | 'affordable' | 'sellable'> {
  return { id, name, price, team: normalizeTeam(team), icon, kind };
}

export function buildBuyCatalog(data: GameData, state?: BuyState): BuyCategory[] {
  const you = state?.you ?? emptyYou();
  const money = state?.money ?? 0;
  const team: Team = state?.team ?? 'raiders';
  const armor = state?.armor ?? 0;
  const helmet = state?.helmet ?? false;
  const out: Record<BuyCategoryName, BuyEntry[]> = {
    Pistols: [],
    SMGs: [],
    Rifles: [],
    Snipers: [],
    Utility: [],
    Gear: [],
  };

  for (const [id, w] of Object.entries(data.weapons as Record<string, WeaponData>)) {
    const cat = weaponCategory(w.category);
    if (!cat) continue;
    const slot = w.slot ?? '';
    const price = w.price ?? 0;
    let owned = false;
    let sellable = false;
    if (id === 'blade' || slot === 'melee') {
      owned = true;
    } else if (slot === 'primary') {
      owned = you.primary === id;
      sellable = owned;
    } else if (slot === 'secondary') {
      owned = you.secondary === id;
      sellable = owned && id !== defaultPistol(team);
    }
    out[cat].push({
      ...baseEntry(id, w.name ?? id, price, w.team, w.model?.icon ?? '', 'weapon'),
      owned,
      affordable: money >= price,
      sellable,
    });
  }

  const grenades = (data.grenades ?? {}) as Record<string, ItemData>;
  for (let i = 0; i < GRENADE_IDS.length; i++) {
    const id = GRENADE_IDS[i];
    const g = grenades[id];
    if (!g) continue;
    const owned = (you.grenades[i] ?? 0) > 0;
    const price = g.price ?? 0;
    out.Utility.push({
      ...baseEntry(id, g.name ?? id, price, g.team, g.icon ?? '', 'grenade'),
      owned,
      affordable: money >= price,
      sellable: owned,
    });
  }

  const gear = (data.gear ?? {}) as Record<string, ItemData>;
  for (const [id, g] of Object.entries(gear)) {
    let owned = false;
    if (id === 'vest') owned = armor >= 100;
    else if (id === 'vest_helmet') owned = armor >= 100 && helmet;
    else if (id === 'defuse_kit') owned = you.defuseKit;
    const price = g.price ?? 0;
    out.Gear.push({
      ...baseEntry(id, g.name ?? id, price, g.team, g.icon ?? '', 'gear'),
      owned,
      affordable: money >= price,
      sellable: false,
    });
  }

  return BUY_CATEGORIES.map((name) => ({ name, entries: out[name] }));
}

/** True during freeze or the first 20 s of a live round inside the buy zone. */
export function canOpenBuy(phase: Phase, liveElapsedSec: number, inBuyZone: boolean): boolean {
  if (phase === 'freeze') return true;
  if (phase === 'live') return liveElapsedSec <= LIVE_BUY_WINDOW_SEC && inBuyZone;
  return false;
}

/** Live-round elapsed seconds derived from the snapshot round countdown (105 s round). */
export function liveElapsedSec(snap: Snapshot): number {
  if (snap.phase !== 'live') return 0;
  const remaining = Math.max(0, snap.phaseEndsAt - snap.tick / 64);
  return Math.max(0, ROUND_DURATION_SEC - Math.min(ROUND_DURATION_SEC, remaining));
}

export function inOwnBuyZone(map: MapData, team: Team, pos: { x: number; z: number }): boolean {
  const rect = map.buyzones?.[team];
  if (!rect) return true; // no zone data: let the server decide
  return pos.x >= rect.minx && pos.x <= rect.maxx && pos.z >= rect.minz && pos.z <= rect.maxz;
}

export function entryDisabledReason(
  entry: BuyEntry,
  state: BuyState,
  windowReason: string,
): string {
  if (windowReason) return windowReason;
  if (entry.team !== 'both' && entry.team !== state.team) return 'Unavailable for your team';
  if (entry.kind !== 'grenade' && entry.owned) return 'Owned';
  if (entry.kind === 'grenade') {
    const total = state.you.grenades.reduce((n, c) => n + c, 0);
    const idx = GRENADE_IDS.indexOf(entry.id as (typeof GRENADE_IDS)[number]);
    if (entry.id === 'flashbang' && (state.you.grenades[idx] ?? 0) >= MAX_FLASHBANGS) return 'Grenade limit reached';
    if (total >= MAX_GRENADES) return 'Grenade limit reached';
  }
  if (!entry.affordable) return 'Not enough money';
  return '';
}

function formatMoney(value: number): string {
  return `$${Math.max(0, Math.trunc(value))}`;
}

interface Latest {
  snap: Snapshot;
  localId: number;
  notice: string;
}

interface ItemNodes {
  root: HTMLElement;
  stateEl: HTMLElement;
  sellBtn: HTMLButtonElement | null;
}

export class BuyMenu {
  private readonly root: HTMLDivElement;
  private readonly moneyEl: HTMLElement;
  private readonly reasonEl: HTMLElement;
  private readonly catsEl: HTMLElement;
  private readonly gridEl: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private readonly catBtns = new Map<string, HTMLButtonElement>();
  private readonly items = new Map<string, ItemNodes>();
  private renderedCategory: BuyCategoryName | null = null;
  private openFlag = false;
  private active: BuyCategoryName = 'Pistols';
  private latest: Latest | null = null;
  private readonly onPanelClick = (ev: MouseEvent): void => {
    const target = ev.target as HTMLElement | null;
    if (!target) return;
    const sell = target.closest<HTMLElement>('[data-sell-id]');
    if (sell) {
      ev.stopPropagation();
      const id = sell.dataset.sellId;
      if (id) this.handlers.sendSell(id);
      return;
    }
    const cat = target.closest<HTMLElement>('[data-cat]');
    if (cat) {
      const name = cat.dataset.cat as BuyCategoryName | undefined;
      if (name && BUY_CATEGORIES.includes(name)) {
        this.active = name;
        this.render();
      }
      return;
    }
    const item = target.closest<HTMLElement>('.buy-item');
    if (item && item.dataset.enabled === 'true') {
      const id = item.dataset.itemId;
      if (id) this.handlers.sendBuy(id);
    }
  };

  constructor(
    root: HTMLElement,
    private readonly data: GameData,
    private readonly map: MapData,
    private readonly handlers: BuyMenuHandlers,
  ) {
    this.root = document.createElement('div');
    this.root.id = 'buy-menu';
    this.root.className = 'buy-menu';
    this.root.hidden = true;
    const panel = document.createElement('div');
    panel.className = 'buy-panel';
    panel.addEventListener('click', this.onPanelClick);
    const head = document.createElement('div');
    head.className = 'buy-head';
    const title = document.createElement('div');
    title.className = 'buy-title';
    title.textContent = 'Buy Menu';
    this.moneyEl = document.createElement('div');
    this.moneyEl.id = 'buy-money';
    this.moneyEl.className = 'buy-money';
    const hint = document.createElement('div');
    hint.className = 'buy-hint';
    hint.textContent = '←/→ category · 1–9 buy · B/Esc close';
    head.append(title, this.moneyEl, hint);
    this.reasonEl = document.createElement('div');
    this.reasonEl.id = 'buy-reason';
    this.reasonEl.className = 'buy-reason';
    this.catsEl = document.createElement('div');
    this.catsEl.className = 'buy-cats';
    for (const name of BUY_CATEGORIES) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'buy-cat';
      btn.dataset.cat = name;
      btn.textContent = name;
      this.catsEl.appendChild(btn);
      this.catBtns.set(name, btn);
    }
    this.gridEl = document.createElement('div');
    this.gridEl.className = 'buy-grid';
    this.noticeEl = document.createElement('div');
    this.noticeEl.id = 'buy-notice';
    this.noticeEl.className = 'buy-notice';
    panel.append(head, this.reasonEl, this.catsEl, this.gridEl, this.noticeEl);
    this.root.appendChild(panel);
    root.appendChild(this.root);
  }

  get isOpen(): boolean {
    return this.openFlag;
  }

  open(): void {
    if (this.openFlag) return;
    this.openFlag = true;
    this.root.hidden = false;
    if (document.pointerLockElement) document.exitPointerLock();
    this.handlers.onOpenChange(true);
    this.render();
  }

  close(): void {
    if (!this.openFlag) return;
    this.openFlag = false;
    this.root.hidden = true;
    this.handlers.onOpenChange(false);
  }

  toggle(): void {
    if (this.openFlag) this.close();
    else this.open();
  }

  update(snap: Snapshot, localId: number, notice: string): void {
    this.latest = { snap, localId, notice };
    if (this.openFlag) this.render();
  }

  /** Handles buy-menu keys while open; returns true when the key was consumed. */
  handleKey(ev: KeyboardEvent): boolean {
    if (!this.openFlag) return false;
    if (ev.code === 'KeyB' || ev.code === 'Escape') {
      if (!ev.repeat) this.close();
      ev.preventDefault();
      return true;
    }
    if (ev.code === 'ArrowLeft' || ev.code === 'ArrowRight') {
      ev.preventDefault();
      if (ev.repeat) return true;
      const idx = BUY_CATEGORIES.indexOf(this.active);
      const step = ev.code === 'ArrowRight' ? 1 : -1;
      this.active = BUY_CATEGORIES[(idx + step + BUY_CATEGORIES.length) % BUY_CATEGORIES.length];
      this.render();
      return true;
    }
    if (/^Digit[1-9]$/.test(ev.code)) {
      ev.preventDefault();
      if (ev.repeat) return true;
      const idx = Number(ev.code.slice(5)) - 1;
      const items = this.gridEl.querySelectorAll<HTMLElement>('.buy-item');
      const item = items[idx];
      if (item && item.dataset.enabled === 'true' && item.dataset.itemId) this.handlers.sendBuy(item.dataset.itemId);
      return true;
    }
    return false;
  }

  dispose(): void {
    this.root.remove();
  }

  private render(): void {
    const latest = this.latest;
    const snap = latest?.snap ?? null;
    const local = snap && latest ? snap.players.find((p) => p.id === latest.localId) ?? null : null;
    const alive = local !== null && (local.flags & PLAYER_FLAG_ALIVE) !== 0;
    const team: Team = local?.team ?? 'raiders';
    const you = snap?.you ?? emptyYou();
    const state: BuyState = {
      money: you.money,
      team,
      you,
      armor: local?.armor ?? 0,
      helmet: local?.helmet ?? false,
    };

    let windowReason = '';
    if (!snap || !local || !alive) {
      windowReason = 'Buy window closed';
    } else {
      const elapsed = liveElapsedSec(snap);
      const zone = inOwnBuyZone(this.map, team, local.pos);
      if (!canOpenBuy(snap.phase, elapsed, zone)) windowReason = 'Buy window closed';
      else if (!zone) windowReason = 'Not in buy zone';
    }

    this.moneyEl.textContent = formatMoney(state.money);
    this.reasonEl.textContent = windowReason;
    this.reasonEl.classList.toggle('is-on', windowReason.length > 0);

    const catalog = buildBuyCatalog(this.data, state);
    const activeCatalog = catalog.find((c) => c.name === this.active) ?? catalog[0];

    for (const c of catalog) {
      this.catBtns.get(c.name)?.classList.toggle('is-active', c.name === this.active);
    }

    const entries = activeCatalog?.entries ?? [];
    if (this.renderedCategory !== this.active) {
      this.renderedCategory = this.active;
      const nodes: HTMLElement[] = [];
      for (let i = 0; i < entries.length; i++) nodes.push(this.ensureItem(entries[i], i).root);
      this.gridEl.replaceChildren(...nodes);
    }
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const item = this.ensureItem(entry, i);
      if (item.root.parentElement !== this.gridEl) this.gridEl.appendChild(item.root);
      const reason = entryDisabledReason(entry, state, windowReason);
      const enabled = reason === '';
      item.root.className = `buy-item${enabled ? '' : ' is-disabled'}${entry.owned ? ' is-owned' : ''}`;
      item.root.dataset.enabled = enabled ? 'true' : 'false';
      let stateText = '';
      if (entry.owned) {
        if (entry.kind === 'grenade') {
          const idx = GRENADE_IDS.indexOf(entry.id as (typeof GRENADE_IDS)[number]);
          stateText = `Owned ×${state.you.grenades[idx] ?? 0}`;
        } else {
          stateText = 'Owned';
        }
      }
      if (!enabled && reason !== 'Owned') stateText = reason;
      if (item.stateEl.textContent !== stateText) item.stateEl.textContent = stateText;
      if (entry.sellable && !item.sellBtn) {
        const sell = document.createElement('button');
        sell.type = 'button';
        sell.className = 'buy-sell';
        sell.dataset.sellId = entry.id;
        sell.textContent = `Sell ${formatMoney(entry.price)}`;
        item.root.appendChild(sell);
        item.sellBtn = sell;
      } else if (!entry.sellable && item.sellBtn) {
        item.sellBtn.remove();
        item.sellBtn = null;
      }
    }
    this.noticeEl.textContent = latest?.notice ?? '';
    this.noticeEl.classList.toggle('is-on', (latest?.notice ?? '').length > 0);
  }

  private ensureItem(entry: BuyEntry, index: number): ItemNodes {
    const existing = this.items.get(entry.id);
    if (existing) return existing;
    const root = document.createElement('div');
    root.dataset.itemId = entry.id;
    // Items are clickable groups (hotkeys/click), not nested buttons, so the
    // Sell button inside stays a real enabled control for assistive tech.
    root.setAttribute('role', 'group');
    const key = document.createElement('span');
    key.className = 'buy-hotkey';
    key.textContent = index < 9 ? String(index + 1) : '';
    const icon = document.createElement('img');
    icon.className = 'buy-icon';
    icon.alt = '';
    icon.draggable = false;
    if (entry.icon) icon.src = entry.icon;
    const info = document.createElement('div');
    info.className = 'buy-info';
    const name = document.createElement('div');
    name.className = 'buy-name';
    name.textContent = entry.name;
    const price = document.createElement('div');
    price.className = 'buy-price';
    price.textContent = formatMoney(entry.price);
    info.append(name, price);
    const stateEl = document.createElement('div');
    stateEl.className = 'buy-state';
    root.append(key, icon, info, stateEl);
    const nodes: ItemNodes = { root, stateEl, sellBtn: null };
    this.items.set(entry.id, nodes);
    return nodes;
  }
}
