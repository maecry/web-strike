// CSS/DOM crosshair and sniper scope overlay, plus persisted player settings.

export type CrosshairMode = 'cross' | 'dot' | 'hidden';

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
  sensitivity: number;
  resolutionScale: number;
}

const STORAGE_KEYS = {
  crosshairColor: 'crosshairColor',
  crosshairMode: 'crosshairMode',
  crosshairGap: 'crosshairGap',
  sensitivity: 'sensitivity',
  resolutionScale: 'resolutionScale',
} as const;

export const CROSSHAIR_DEFAULTS: CrosshairSettings = {
  crosshairColor: '#3df5a5',
  crosshairMode: 'cross',
  crosshairGap: 5,
  sensitivity: 0.08,
  resolutionScale: 1,
};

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
  return value === 'cross' || value === 'dot' || value === 'hidden' ? value : CROSSHAIR_DEFAULTS.crosshairMode;
}

function parseNumber(value: string | null, fallback: number, lo: number, hi: number): number {
  if (value === null) return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(hi, Math.max(lo, n));
}

export function loadCrosshairSettings(): CrosshairSettings {
  const color = readItem(STORAGE_KEYS.crosshairColor);
  return {
    crosshairColor: color && /^#[0-9a-fA-F]{3,8}$/.test(color) ? color : CROSSHAIR_DEFAULTS.crosshairColor,
    crosshairMode: parseMode(readItem(STORAGE_KEYS.crosshairMode)),
    crosshairGap: parseNumber(readItem(STORAGE_KEYS.crosshairGap), CROSSHAIR_DEFAULTS.crosshairGap, 0, 24),
    sensitivity: parseNumber(readItem(STORAGE_KEYS.sensitivity), CROSSHAIR_DEFAULTS.sensitivity, 0.001, 5),
    resolutionScale: parseNumber(readItem(STORAGE_KEYS.resolutionScale), CROSSHAIR_DEFAULTS.resolutionScale, 0.5, 1.5),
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
