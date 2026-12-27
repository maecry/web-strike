// CSS/DOM crosshair and sniper scope overlay, plus persisted player settings.

export type CrosshairMode = 'cross' | 'dot' | 'static' | 'dynamic' | 'hidden';

export interface CrosshairOptions {
  mode: CrosshairMode;
  gap: number;
  color: string;
  scoped: boolean;
  zoomLevel: number;
}

export interface CrosshairSettings {
  crosshairColor: string;
  crosshairMode: CrosshairMode;
  crosshairGap: number;
  resolutionScale: number;
  /** Mouse sensitivity multiplier, 0.5..5.0 (default 1.0 = 0.08 deg/px). */
  sensitivity: number;
  masterVolume: number;
  sfxVolume: number;
  uiVolume: number;
  muted: boolean;
}

/** Degrees of view rotation per mouse pixel at sensitivity 1.0. */
export const SENSITIVITY_BASE = 0.08;

const STORAGE_KEYS = {
  crosshairColor: 'ws.crosshairColor',
  crosshairMode: 'ws.crosshairMode',
  crosshairGap: 'ws.crosshairGap',
  sensitivity: 'ws.sensitivity',
  resolutionScale: 'ws.resolutionScale',
  masterVolume: 'ws.masterVolume',
  sfxVolume: 'ws.sfxVolume',
  uiVolume: 'ws.uiVolume',
  muted: 'ws.muted',
} as const;

export const CROSSHAIR_DEFAULTS: CrosshairSettings = {
  crosshairColor: '#00ff00',
  crosshairMode: 'cross',
  crosshairGap: 5,
  resolutionScale: 1,
  sensitivity: 1,
  masterVolume: 80,
  sfxVolume: 80,
  uiVolume: 80,
  muted: false,
};

export const RESOLUTION_SCALES = [0.75, 1, 1.5] as const;

function readItem(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeItem(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Private mode or disabled storage: settings still apply for this session.
  }
}

function parseMode(value: string | null): CrosshairMode {
  return value === 'cross' || value === 'dot' || value === 'static' || value === 'dynamic' || value === 'hidden'
    ? value
    : CROSSHAIR_DEFAULTS.crosshairMode;
}

function parseNumber(value: string | null, fallback: number, lo: number, hi: number): number {
  if (value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

function parseVolume(value: string | null): number {
  return Math.round(parseNumber(value, CROSSHAIR_DEFAULTS.masterVolume, 0, 100));
}

export function loadCrosshairSettings(): CrosshairSettings {
  const color = readItem(STORAGE_KEYS.crosshairColor);
  const scale = parseNumber(readItem(STORAGE_KEYS.resolutionScale), CROSSHAIR_DEFAULTS.resolutionScale, 0.5, 1.5);
  const mutedRaw = readItem(STORAGE_KEYS.muted);
  return {
    crosshairColor: color && /^#[0-9a-fA-F]{6}$/.test(color) ? color.toLowerCase() : CROSSHAIR_DEFAULTS.crosshairColor,
    crosshairMode: parseMode(readItem(STORAGE_KEYS.crosshairMode)),
    crosshairGap: parseNumber(readItem(STORAGE_KEYS.crosshairGap), CROSSHAIR_DEFAULTS.crosshairGap, 0, 24),
    resolutionScale: RESOLUTION_SCALES.reduce((best, v) => (Math.abs(v - scale) < Math.abs(best - scale) ? v : best), 1),
    sensitivity: parseNumber(readItem(STORAGE_KEYS.sensitivity), CROSSHAIR_DEFAULTS.sensitivity, 0.5, 5),
    masterVolume: parseVolume(readItem(STORAGE_KEYS.masterVolume)),
    sfxVolume: parseNumber(readItem(STORAGE_KEYS.sfxVolume), CROSSHAIR_DEFAULTS.sfxVolume, 0, 100),
    uiVolume: parseNumber(readItem(STORAGE_KEYS.uiVolume), CROSSHAIR_DEFAULTS.uiVolume, 0, 100),
    muted: mutedRaw === 'true' ? true : mutedRaw === 'false' ? false : CROSSHAIR_DEFAULTS.muted,
  };
}

export function saveCrosshairSettings(patch: Partial<CrosshairSettings>): void {
  for (const key of Object.keys(STORAGE_KEYS) as (keyof CrosshairSettings)[]) {
    if (patch[key] !== undefined) writeItem(STORAGE_KEYS[key], String(patch[key]));
  }
}

function ensureChild(root: HTMLElement, id: string, className: string): HTMLElement {
  const existing = root.querySelector<HTMLElement>(`#${id}`);
  if (existing) return existing;
  const el = document.createElement('div');
  el.id = id;
  el.className = className;
  root.appendChild(el);
  return el;
}

export class Crosshair {
  private readonly crossEl: HTMLElement;
  private readonly scopeEl: HTMLElement;
  private readonly ownedCross: boolean;
  private readonly ownedScope: boolean;
  private lastKey = '';

  constructor(root: HTMLElement = document.body) {
    this.ownedCross = !root.querySelector('#crosshair');
    this.ownedScope = !root.querySelector('#scope-overlay');
    this.crossEl = ensureChild(root, 'crosshair', 'crosshair');
    this.scopeEl = ensureChild(root, 'scope-overlay', 'scope-overlay');
    this.crossEl.setAttribute('aria-hidden', 'true');
    this.scopeEl.setAttribute('aria-hidden', 'true');

    if (this.crossEl.childElementCount === 0) {
      for (const cls of ['ch-top', 'ch-bottom', 'ch-left', 'ch-right']) {
        const line = document.createElement('span');
        line.className = `ch-line ${cls}`;
        this.crossEl.appendChild(line);
      }
      const dot = document.createElement('span');
      dot.className = 'ch-dot';
      this.crossEl.appendChild(dot);
    }
    if (this.scopeEl.childElementCount === 0) {
      for (const cls of ['scope-h', 'scope-v', 'scope-ring']) {
        const part = document.createElement('span');
        part.className = `scope-part ${cls}`;
        this.scopeEl.appendChild(part);
      }
    }
    this.scopeEl.style.display = 'none';
  }

  update(opts: CrosshairOptions): void {
    // shortcut: static/dynamic modes share the fixed gap until dynamic spread is wired to movement.
    const scoped = opts.scoped || opts.zoomLevel > 0;
    const gap = Math.max(0, opts.gap);
    const key = `${opts.mode}|${gap}|${opts.color}|${scoped}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    this.scopeEl.classList.toggle('is-active', scoped);
    this.scopeEl.style.display = scoped ? 'block' : 'none';

    const hidden = scoped || opts.mode === 'hidden';
    this.crossEl.style.display = hidden ? 'none' : 'block';
    if (hidden) return;
    this.crossEl.dataset.mode = opts.mode;
    this.crossEl.style.setProperty('--ch-color', opts.color);
    this.crossEl.style.setProperty('--ch-gap', `${gap}px`);
  }

  dispose(): void {
    if (this.ownedCross) this.crossEl.remove();
    if (this.ownedScope) this.scopeEl.remove();
    else {
      this.scopeEl.classList.remove('is-active');
      this.scopeEl.style.display = 'none';
    }
  }
}
