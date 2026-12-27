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
const LIVE_BANNER_MS = 1800;
const NOTICE_MS = 2500;
const SERVER_NOTICE_MS = 4000;
const GRENADE_IDS = ['frag', 'flashbang', 'smoke', 'firebomb', 'incendiary'] as const;
const SCOPED_WEAPONS = new Set(['titan', 'kestrel']);
const LOW_AMMO_THRESHOLD = 5;
const TIME_EXPIRED_WINDOW_MS = 700;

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
  plantProgress: number;
  defuseProgress: number;
  bombPlanted: boolean;
  bombTimeMs: number;
  deathKiller: number;
  deathWeapon: string;
  spectateName: string;
  names: Map<number, string>;
  weaponNames: Map<string, string>;
  applySnapshot(s: Snapshot, localId: number, now?: number): void;
  applyEvent(e: Event, now?: number): void;
  applyNotice(message: string, now?: number): void;
  setNames(names: Map<number, string>): void;
  setWeaponNames(names: Map<string, string>): void;
  weaponLabel(id: string): string;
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
    plantProgress: 0,
    defuseProgress: 0,
    bombPlanted: false,
    bombTimeMs: 0,
    deathKiller: 0,
    deathWeapon: '',
    spectateName: '',
    names: new Map(),
    weaponNames: new Map(),
    applySnapshot,
    applyEvent,
    applyNotice,
    setNames,
    setWeaponNames,
    weaponLabel,
  };

  let localId = 0;
  let bannerUntil = 0;
  let noticeUntil = 0;
  let prevPhase: Phase = 'lobby';
  let prevRemainingMs = 0;
  let plantedThisRound = false;
  let defusedThisRound = false;
  let explodedThisRound = false;

  function setNames(names: Map<number, string>): void {
    model.names.clear();
    for (const [id, name] of names) model.names.set(id, name);
  }

  function setWeaponNames(names: Map<string, string>): void {
    model.weaponNames.clear();
    for (const [id, name] of names) model.weaponNames.set(id, name);
  }

  function weaponLabel(id: string): string {
    return model.weaponNames.get(id) ?? id;
  }

  function roundReason(): string {
    if (defusedThisRound) return 'bomb defused';
    if (explodedThisRound) return 'bomb detonated';
    if (!plantedThisRound && prevRemainingMs <= TIME_EXPIRED_WINDOW_MS) return 'time expired';
    return 'elimination';
  }

  function applySnapshot(s: Snapshot, local: number, now: number = defaultNow()): void {
    localId = local;
    const self = s.players.find((p) => p.id === local);
    const alive = self !== undefined && (self.flags & PLAYER_FLAG_ALIVE) !== 0;

    const oldPhase = prevPhase;
    const oldScoreR = model.scoreRaiders;
    const oldScoreW = model.scoreWardens;
    // Remember the last live-round remaining time so EvRoundEnd (processed right
    // after this snapshot) can tell a time-expiry from an elimination.
    if (model.phase === 'live') prevRemainingMs = model.roundTimeMs;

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
    model.plantProgress = s.bomb.planted ? 0 : Math.min(1, Math.max(0, s.bomb.plantProgress));
    model.defuseProgress = s.bomb.planted ? Math.min(1, Math.max(0, s.bomb.defuseProgress)) : 0;
    model.bombPlanted = s.bomb.planted;
    model.bombTimeMs = s.bomb.planted ? Math.max(0, Math.round((s.bomb.explodeTick - s.tick) * 1000 / TICK_RATE)) : 0;
    if (alive) {
      model.deathKiller = 0;
      model.deathWeapon = '';
    }

    if (s.phase !== oldPhase) {
      if (s.phase === 'live' && oldPhase === 'freeze') {
        model.banner = `ROUND ${s.round} — LIVE`;
        bannerUntil = now + LIVE_BANNER_MS;
      } else if ((s.phase === 'round-end' || s.phase === 'halftime') && oldPhase === 'live') {
        // Fallback when the EvRoundEnd event was missed (e.g. late snapshot).
        let winner = '';
        if (s.scoreRaiders > oldScoreR) winner = 'RAIDERS';
        else if (s.scoreWardens > oldScoreW) winner = 'WARDENS';
        if (winner) {
          model.banner = `${winner} WIN — round over`;
          bannerUntil = now + BANNER_MS;
        }
      }
      if (s.phase === 'freeze' || s.phase === 'live') {
        if (s.phase === 'freeze') {
          plantedThisRound = false;
          defusedThisRound = false;
          explodedThisRound = false;
        }
      }
      prevPhase = s.phase;
    }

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
        model.killFeed = [
          {
            actor: e.actor,
            target: e.target,
            weapon: e.weapon,
            headshot: (e.flags & 1) !== 0,
            at: now,
          },
          ...model.killFeed,
        ].slice(0, KILL_FEED_MAX);
        if (e.target === localId) {
          model.deathKiller = e.actor;
          model.deathWeapon = e.weapon;
        }
        break;
      case 'buy':
        if (e.actor === localId) {
          model.notice = `Bought ${weaponLabel(e.weapon)}`;
          noticeUntil = now + NOTICE_MS;
        }
        break;
      case 'sell':
        if (e.actor === localId) {
          model.notice = `Sold ${weaponLabel(e.weapon)}`;
          noticeUntil = now + NOTICE_MS;
        }
        break;
      case 'explosion':
        if (e.actor === 0) explodedThisRound = true;
        break;
      case 'round-start':
        model.banner = '';
        bannerUntil = 0;
        plantedThisRound = false;
        defusedThisRound = false;
        explodedThisRound = false;
        model.plantProgress = 0;
        model.defuseProgress = 0;
        break;
      case 'round-end': {
        const winner = e.value === 2 ? 'WARDENS' : 'RAIDERS';
        model.banner = `${winner} WIN — ${roundReason()}`;
        bannerUntil = now + BANNER_MS;
        break;
      }
      case 'match-end':
        model.banner = `${e.value === 2 ? 'WARDENS' : 'RAIDERS'} WIN THE MATCH`;
        bannerUntil = now + BANNER_MS;
        break;
      case 'planted':
        plantedThisRound = true;
        defusedThisRound = false;
        explodedThisRound = false;
        model.banner = `Charge planted${e.weapon ? ` at ${e.weapon.toUpperCase()}` : ''}`;
        bannerUntil = now + BANNER_MS;
        break;
      case 'defused':
        defusedThisRound = true;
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
