// DOM HUD overlay: only writes to the DOM when a displayed value changes.
import type { GameData } from '../render/scene';
import {
  formatAmmo,
  formatMoney,
  formatRoundTime,
  type HudModel,
  type KillFeedEntry,
} from './hudModel';

const HIT_MARKER_MS = 220;
const DAMAGE_VIGNETTE_MS = 400;
const FLASH_FADE_MS = 800;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  id: string,
  className: string,
  parent: HTMLElement,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.id = id;
  node.dataset.role = id;
  if (className) node.className = className;
  parent.appendChild(node);
  return node;
}

export class Hud {
  private readonly container: HTMLDivElement;
  private readonly weapons: GameData | undefined;
  private readonly moneyEl: HTMLElement;
  private readonly healthEl: HTMLElement;
  private readonly armorEl: HTMLElement;
  private readonly ammoEl: HTMLElement;
  private readonly weaponEl: HTMLImageElement;
  private readonly timerEl: HTMLElement;
  private readonly scoreRaidersEl: HTMLElement;
  private readonly scoreWardensEl: HTMLElement;
  private readonly killFeedEl: HTMLElement;
  private readonly hitMarkerEl: HTMLElement;
  private readonly damageEl: HTMLElement;
  private readonly flashEl: HTMLElement;
  private readonly bannerEl: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private readonly freezeEl: HTMLElement;
  private readonly bombTimerEl: HTMLElement;
  private readonly plantBarEl: HTMLElement;
  private readonly plantFillEl: HTMLElement;
  private readonly defuseBarEl: HTMLElement;
  private readonly defuseFillEl: HTMLElement;
  private readonly deathCardEl: HTMLElement;
  private readonly deathKillerEl: HTMLElement;
  private readonly deathSpectateEl: HTMLElement;

  private readonly textCache = new Map<HTMLElement, string>();
  private lastWeaponId: string | null = null;
  private lastIcon = '';
  private lastFeed: KillFeedEntry[] | null = null;
  private lastBanner: string | null = null;
  private lastNotice: string | null = null;
  private lastHitOn: boolean | null = null;
  private lastDamageOn: boolean | null = null;
  private lastFlashOpacity = -1;
  private lastPlantPct = -1;
  private lastDefusePct = -1;
  private lastKillLine = '';
  private lastSpectateLine = '';
  private lastFreezeOn: boolean | null = null;
  private lastBombOn: boolean | null = null;
  private lastBombUrgent: boolean | null = null;
  private lastDeathOn: boolean | null = null;

  constructor(root: HTMLElement, weapons?: GameData) {
    this.weapons = weapons;
    this.container = document.createElement('div');
    this.container.id = 'hud';
    this.container.className = 'hud';
    this.container.setAttribute('aria-hidden', 'true');
    root.appendChild(this.container);

    const tl = document.createElement('div');
    tl.className = 'hud-corner hud-tl';
    const moneyLabel = document.createElement('div');
    moneyLabel.className = 'hud-label';
    moneyLabel.textContent = 'Cash';
    tl.appendChild(moneyLabel);
    this.moneyEl = el('div', 'hud-money', 'hud-money', tl);
    this.container.appendChild(tl);

    const top = document.createElement('div');
    top.className = 'hud-top';
    this.scoreRaidersEl = el('span', 'hud-score-raiders', 'hud-score hud-score-raiders', top);
    this.timerEl = el('span', 'hud-timer', 'hud-timer', top);
    this.scoreWardensEl = el('span', 'hud-score-wardens', 'hud-score hud-score-wardens', top);
    this.container.appendChild(top);

    this.killFeedEl = el('div', 'kill-feed', 'kill-feed', this.container);

    const bl = document.createElement('div');
    bl.className = 'hud-corner hud-bl';
    const hp = document.createElement('div');
    hp.className = 'hud-stat';
    const hpLabel = document.createElement('span');
    hpLabel.className = 'hud-label';
    hpLabel.textContent = 'HP';
    hp.appendChild(hpLabel);
    this.healthEl = el('span', 'hud-health', 'hud-health', hp);
    bl.appendChild(hp);
    const ar = document.createElement('div');
    ar.className = 'hud-stat';
    const arLabel = document.createElement('span');
    arLabel.className = 'hud-label';
    arLabel.textContent = 'Armor';
    ar.appendChild(arLabel);
    this.armorEl = el('span', 'hud-armor', 'hud-armor', ar);
    bl.appendChild(ar);
    this.container.appendChild(bl);

    const br = document.createElement('div');
    br.className = 'hud-corner hud-br';
    this.weaponEl = el('img', 'hud-weapon', 'hud-weapon-icon', br);
    this.weaponEl.alt = '';
    this.weaponEl.draggable = false;
    this.ammoEl = el('div', 'hud-ammo', 'hud-ammo', br);
    this.container.appendChild(br);

    this.noticeEl = el('div', 'hud-notice', 'hud-notice', this.container);
    this.bannerEl = el('div', 'round-banner', 'round-banner', this.container);
    this.freezeEl = el('div', 'freeze-prompt', 'freeze-prompt', this.container);
    this.freezeEl.textContent = 'Freeze time — buy with B';
    this.bombTimerEl = el('div', 'bomb-timer', 'bomb-timer', this.container);
    const plant = el('div', 'plant-progress', 'progress-bar plant-progress', this.container);
    const plantLabel = document.createElement('span');
    plantLabel.className = 'progress-label';
    plantLabel.textContent = 'Planting Charge';
    this.plantFillEl = document.createElement('span');
    this.plantFillEl.className = 'progress-fill';
    plant.append(plantLabel, this.plantFillEl);
    this.plantBarEl = plant;
    const defuse = el('div', 'defuse-progress', 'progress-bar defuse-progress', this.container);
    const defuseLabel = document.createElement('span');
    defuseLabel.className = 'progress-label';
    defuseLabel.textContent = 'Defusing Charge';
    this.defuseFillEl = document.createElement('span');
    this.defuseFillEl.className = 'progress-fill';
    defuse.append(defuseLabel, this.defuseFillEl);
    this.defuseBarEl = defuse;
    this.deathCardEl = el('div', 'death-card', 'death-card', this.container);
    this.deathKillerEl = el('div', 'death-killer', 'death-killer', this.deathCardEl);
    this.deathSpectateEl = el('div', 'death-spectate', 'death-spectate', this.deathCardEl);
    this.hitMarkerEl = el('div', 'hit-marker', 'hit-marker', this.container);
    this.damageEl = el('div', 'damage-vignette', 'damage-vignette', this.container);
    this.flashEl = el('div', 'flash-overlay', 'flash-overlay', this.container);

    this.setText(this.timerEl, formatRoundTime(0));
  }

  render(model: HudModel): void {
    const now = performance.now();
    this.setText(this.moneyEl, formatMoney(model.money));
    this.setText(this.healthEl, String(Math.max(0, Math.trunc(model.health))));
    this.setText(this.armorEl, String(Math.max(0, Math.trunc(model.armor))));
    this.setText(this.ammoEl, formatAmmo(model.ammo, model.reserve));
    this.setText(this.timerEl, formatRoundTime(model.roundTimeMs));
    this.setText(this.scoreRaidersEl, String(model.scoreRaiders));
    this.setText(this.scoreWardensEl, String(model.scoreWardens));

    this.healthEl.classList.toggle('is-low', model.health > 0 && model.health <= 25);
    this.ammoEl.classList.toggle('is-low', model.lowAmmo);

    this.renderWeapon(model.weaponId);

    if (model.killFeed !== this.lastFeed) {
      this.lastFeed = model.killFeed;
      this.renderFeed(model);
    }

    const banner = model.banner;
    if (banner !== this.lastBanner) {
      this.lastBanner = banner;
      this.bannerEl.textContent = banner;
    }
    this.bannerEl.classList.toggle('is-on', banner.length > 0);

    const notice = model.notice;
    if (notice !== this.lastNotice) {
      this.lastNotice = notice;
      this.noticeEl.textContent = notice;
    }
    this.noticeEl.classList.toggle('is-on', notice.length > 0);

    const freezeOn = model.phase === 'freeze';
    if (freezeOn !== this.lastFreezeOn) {
      this.lastFreezeOn = freezeOn;
      this.freezeEl.classList.toggle('is-on', freezeOn);
    }

    const bombOn = model.bombPlanted;
    if (bombOn !== this.lastBombOn) {
      this.lastBombOn = bombOn;
      this.bombTimerEl.classList.toggle('is-on', bombOn);
    }
    if (bombOn) {
      this.setText(this.bombTimerEl, formatRoundTime(model.bombTimeMs));
      const urgent = model.bombTimeMs <= 10_000;
      if (urgent !== this.lastBombUrgent) {
        this.lastBombUrgent = urgent;
        this.bombTimerEl.classList.toggle('is-urgent', urgent);
      }
    }

    const plantPct = Math.round(Math.min(1, Math.max(0, model.plantProgress)) * 100);
    if (plantPct !== this.lastPlantPct) {
      this.lastPlantPct = plantPct;
      this.plantFillEl.style.width = `${plantPct}%`;
      this.plantBarEl.classList.toggle('is-on', plantPct > 0);
    }
    const defusePct = Math.round(Math.min(1, Math.max(0, model.defuseProgress)) * 100);
    if (defusePct !== this.lastDefusePct) {
      this.lastDefusePct = defusePct;
      this.defuseFillEl.style.width = `${defusePct}%`;
      this.defuseBarEl.classList.toggle('is-on', defusePct > 0);
    }

    const deathOn = model.spectating;
    if (deathOn !== this.lastDeathOn) {
      this.lastDeathOn = deathOn;
      this.deathCardEl.classList.toggle('is-on', deathOn);
    }
    if (deathOn) {
      let killLine = '';
      if (model.deathKiller > 0) {
        killLine = `Killed by ${this.nameOf(model, model.deathKiller)} · ${model.weaponLabel(model.deathWeapon) || 'unknown'}`;
      } else if (model.deathWeapon) {
        killLine = `Killed by ${model.weaponLabel(model.deathWeapon)}`;
      }
      if (killLine !== this.lastKillLine) {
        this.lastKillLine = killLine;
        this.deathKillerEl.textContent = killLine;
        this.deathKillerEl.style.display = killLine ? 'block' : 'none';
      }
      const spectateLine = model.spectateName
        ? `Spectating ${model.spectateName} — LMB to switch`
        : 'No living teammates to spectate';
      if (spectateLine !== this.lastSpectateLine) {
        this.lastSpectateLine = spectateLine;
        this.deathSpectateEl.textContent = spectateLine;
      }
    }

    const hitOn = model.hitMarkerAt > 0 && now - model.hitMarkerAt < HIT_MARKER_MS;
    if (hitOn !== this.lastHitOn) {
      this.lastHitOn = hitOn;
      this.hitMarkerEl.classList.toggle('is-on', hitOn);
    }
    const damageOn = model.damageAt > 0 && now - model.damageAt < DAMAGE_VIGNETTE_MS;
    if (damageOn !== this.lastDamageOn) {
      this.lastDamageOn = damageOn;
      this.damageEl.classList.toggle('is-on', damageOn);
    }
    const remaining = model.flashUntil - now;
    const flashOpacity = remaining > 0 ? Math.min(1, remaining / FLASH_FADE_MS) : 0;
    if (Math.abs(flashOpacity - this.lastFlashOpacity) > 0.005) {
      this.lastFlashOpacity = flashOpacity;
      this.flashEl.style.opacity = flashOpacity.toFixed(2);
      this.flashEl.classList.toggle('is-on', flashOpacity > 0);
    }
  }

  dispose(): void {
    this.container.remove();
    this.textCache.clear();
    this.lastFeed = null;
  }

  private setText(node: HTMLElement, value: string): void {
    if (this.textCache.get(node) === value) return;
    this.textCache.set(node, value);
    node.textContent = value;
  }

  private renderWeapon(weaponId: string): void {
    if (weaponId === this.lastWeaponId) return;
    this.lastWeaponId = weaponId;
    const weapon = weaponId && this.weapons ? this.weapons.weapons[weaponId] : undefined;
    const grenade = weaponId && this.weapons?.grenades ? this.weapons.grenades[weaponId] : undefined;
    const gear = weaponId && this.weapons?.gear ? this.weapons.gear[weaponId] : undefined;
    const icon = weapon?.model?.icon ?? grenade?.icon ?? gear?.icon ?? '';
    const name = weapon?.name ?? grenade?.name ?? gear?.name ?? weaponId;
    this.weaponEl.alt = name;
    this.weaponEl.title = name;
    if (icon === this.lastIcon) return;
    this.lastIcon = icon;
    if (icon) {
      this.weaponEl.style.display = 'block';
      if (this.weaponEl.getAttribute('src') !== icon) this.weaponEl.src = icon;
    } else {
      this.weaponEl.style.display = 'none';
      this.weaponEl.removeAttribute('src');
    }
  }

  private nameOf(model: HudModel, id: number): string {
    if (id === 0) return 'World';
    return model.names.get(id) ?? `Player ${id}`;
  }

  private renderFeed(model: HudModel): void {
    const frag = document.createDocumentFragment();
    for (const entry of model.killFeed) {
      const row = document.createElement('div');
      row.className = 'kill-feed-entry';
      const actor = document.createElement('span');
      actor.className = 'kf-actor';
      actor.textContent = this.nameOf(model, entry.actor);
      const weapon = document.createElement('span');
      weapon.className = 'kf-weapon';
      const label = model.weaponLabel(entry.weapon);
      weapon.textContent = entry.headshot ? `${label} · HS` : label;
      const target = document.createElement('span');
      target.className = 'kf-target';
      target.textContent = this.nameOf(model, entry.target);
      row.append(actor, weapon, target);
      frag.appendChild(row);
    }
    this.killFeedEl.replaceChildren(frag);
  }
}
