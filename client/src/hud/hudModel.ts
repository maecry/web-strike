// Pure HUD state reducer: snapshots and simulation events in, display state out.
import {
  PLAYER_FLAG_ALIVE,
  type Event,
  type Phase,
  type Snapshot,
} from '../net/protocol';

const TICK_RATE = 64;
const KILL_FEED_MAX = 5;
const BANNER_MS = 4500;
const NOTICE_MS = 2500;
const SERVER_NOTICE_MS = 4000;
const GRENADE_IDS = ['frag', 'flashbang', 'smoke', 'firebomb', 'incendiary'] as const;
const SCOPED_WEAPONS = new Set(['titan', 'kestrel']);
const LOW_AMMO_THRESHOLD = 5;

export interface KillFeedEntry {
  actor: number;
  target: number;
  weapon: string;
  headshot: boolean;
  at: number;
}

export interface HudModel {
  money: number;
  health: number;
  armor: number;
  helmet: boolean;
  ammo: number;
  reserve: number;
  weaponId: string;
  weaponSlot: number;
  grenadeCounts: Record<string, number>;
  hasBomb: boolean;
  roundTimeMs: number;
  scoreRaiders: number;
  scoreWardens: number;
  phase: Phase;
  killFeed: KillFeedEntry[];
  hitMarkerAt: number;
  damageAt: number;
  flashUntil: number;
  scope: boolean;
  spectating: boolean;
  banner: string;
  notice: string;
  locationCallout: string;
  lowAmmo: boolean;
  names: Map<number, string>;
  applySnapshot(s: Snapshot, localId: number, now?: number): void;
  applyEvent(e: Event, now?: number): void;
  applyNotice(message: string, now?: number): void;
  setNames(names: Map<number, string>): void;
}

export function formatMoney(money: number): string {
  return `$${Math.max(0, Math.trunc(money))}`;
}

export function formatAmmo(ammo: number, reserve: number): string {
  return `${Math.max(0, Math.trunc(ammo))} / ${Math.max(0, Math.trunc(reserve))}`;
}

export function formatRoundTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

function defaultNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** Builds the mutable HUD state; the DOM layer only reads it. */
export function buildHudModel(): HudModel {
  const model: HudModel = {
    money: 0,
    health: 0,
    armor: 0,
    helmet: false,
    ammo: 0,
    reserve: 0,
    weaponId: '',
    weaponSlot: 0,
    grenadeCounts: {},
    hasBomb: false,
    roundTimeMs: 0,
    scoreRaiders: 0,
    scoreWardens: 0,
    phase: 'lobby',
    killFeed: [],
    hitMarkerAt: 0,
    damageAt: 0,
    flashUntil: 0,
    scope: false,
    spectating: false,
    banner: '',
    notice: '',
    locationCallout: '',
    lowAmmo: false,
    names: new Map(),
    applySnapshot,
    applyEvent,
    applyNotice,
    setNames,
  };

  let localId = 0;
  let bannerUntil = 0;
  let noticeUntil = 0;

  function setNames(names: Map<number, string>): void {
    model.names.clear();
    for (const [id, name] of names) model.names.set(id, name);
  }

  function applySnapshot(s: Snapshot, local: number, now: number = defaultNow()): void {
    localId = local;
    const self = s.players.find((p) => p.id === local);
    const alive = self !== undefined && (self.flags & PLAYER_FLAG_ALIVE) !== 0;

    model.money = s.you.money;
    model.armor = self ? self.armor : 0;
    model.helmet = self ? self.helmet : false;
    model.health = self ? (alive ? self.health : 0) : 0;
    model.ammo = self ? self.ammo : 0;
    model.reserve = self ? self.reserve : 0;
    model.weaponId = self ? self.weaponId : '';
    model.weaponSlot = self ? self.activeSlot : 0;
    model.hasBomb = s.you.hasBomb;
    const counts: Record<string, number> = {};
    for (let i = 0; i < GRENADE_IDS.length; i++) counts[GRENADE_IDS[i]] = s.you.grenades[i] ?? 0;
    model.grenadeCounts = counts;
    model.roundTimeMs = Math.max(0, Math.round((s.phaseEndsAt - s.tick / TICK_RATE) * 1000));
    model.scoreRaiders = s.scoreRaiders;
    model.scoreWardens = s.scoreWardens;
    model.phase = s.phase;
    model.scope = self ? SCOPED_WEAPONS.has(self.weaponId) && self.zoomLevel > 0 : false;
    model.spectating = !alive;
    model.lowAmmo = self !== undefined && self.ammo > 0 && self.ammo <= LOW_AMMO_THRESHOLD;

    if (model.banner && now >= bannerUntil) model.banner = '';
    if (model.notice && now >= noticeUntil) model.notice = '';
  }

  function applyEvent(e: Event, now: number = defaultNow()): void {
    switch (e.type) {
      case 'hit-confirm':
        if (e.actor === localId) model.hitMarkerAt = now;
        break;
      case 'damage':
        if (e.target === localId) model.damageAt = now;
        break;
      case 'flash':
        if (e.target === localId) model.flashUntil = Math.max(model.flashUntil, now + Math.max(0, e.value) * 1000 / TICK_RATE);
        break;
      case 'kill':
        model.killFeed.unshift({
          actor: e.actor,
          target: e.target,
          weapon: e.weapon,
          headshot: (e.flags & 1) !== 0,
          at: now,
        });
        if (model.killFeed.length > KILL_FEED_MAX) model.killFeed.length = KILL_FEED_MAX;
        break;
      case 'buy':
        if (e.actor === localId) {
          model.notice = `Bought ${e.weapon}`;
          noticeUntil = now + NOTICE_MS;
        }
        break;
      case 'sell':
        if (e.actor === localId) {
          model.notice = `Sold ${e.weapon}`;
          noticeUntil = now + NOTICE_MS;
        }
        break;
      case 'round-start':
        model.banner = '';
        bannerUntil = 0;
        break;
      case 'round-end':
        model.banner = `${e.value === 2 ? 'Wardens' : 'Raiders'} win the round`;
        bannerUntil = now + BANNER_MS;
        break;
      case 'match-end':
        model.banner = `${e.value === 2 ? 'Wardens' : 'Raiders'} win the match`;
        bannerUntil = now + BANNER_MS;
        break;
      case 'planted':
        model.banner = `Charge planted${e.weapon ? ` at ${e.weapon}` : ''}`;
        bannerUntil = now + BANNER_MS;
        break;
      case 'defused':
        model.banner = 'Charge defused';
        bannerUntil = now + BANNER_MS;
        break;
      default:
        break;
    }
  }

  function applyNotice(message: string, now: number = defaultNow()): void {
    model.notice = message;
    noticeUntil = now + SERVER_NOTICE_MS;
  }

  return model;
}
