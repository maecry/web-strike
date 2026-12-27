// Esc pause/settings overlay. No game pause: releases pointer lock, dims the
// view and edits persisted settings (localStorage via crosshair settings).
import {
  CROSSHAIR_DEFAULTS,
  RESOLUTION_SCALES,
  saveCrosshairSettings,
  type CrosshairMode,
  type CrosshairSettings,
} from '../hud/crosshair';

export interface PauseMenuHandlers {
  onChange(settings: CrosshairSettings): void;
  onResume(): void;
  onOpenChange?(open: boolean): void;
}

const COLOR_PRESETS = ['#00ff00', '#3df5a5', '#ffffff', '#ff4d4d', '#ffd400', '#4da6ff'];
const CROSSHAIR_MODES: { value: CrosshairMode; label: string }[] = [
  { value: 'cross', label: 'Cross' },
  { value: 'dot', label: 'Dot' },
  { value: 'static', label: 'Static cross' },
  { value: 'dynamic', label: 'Dynamic cross' },
];
const CONTROL_ROWS: [string, string][] = [
  ['W A S D', 'Move'],
  ['Mouse', 'Aim'],
  ['LMB', 'Fire / spectate next'],
  ['RMB', 'Alt-fire / scope'],
  ['Space', 'Jump / spectate next'],
  ['Ctrl / C', 'Crouch'],
  ['Shift', 'Walk (silent)'],
  ['R', 'Reload'],
  ['E', 'Use / plant / defuse'],
  ['B', 'Buy menu'],
  ['1–5', 'Primary, pistol, blade, grenades, Charge'],
  ['Tab', 'Scoreboard'],
  ['M', 'Mute'],
  ['Esc', 'Pause / close menu'],
];

function el<K extends keyof HTMLElementTagNameMap>(tag: K, id: string, className: string, parent?: HTMLElement): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (id) node.id = id;
  if (className) node.className = className;
  if (parent) parent.appendChild(node);
  return node;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export class PauseMenu {
  private readonly root: HTMLDivElement;
  private readonly sensitivity: HTMLInputElement;
  private readonly sensitivityValue: HTMLElement;
  private readonly resolution: HTMLSelectElement;
  private readonly color: HTMLInputElement;
  private readonly mode: HTMLSelectElement;
  private readonly master: HTMLInputElement;
  private readonly sfx: HTMLInputElement;
  private readonly ui: HTMLInputElement;
  private readonly masterValue: HTMLElement;
  private readonly sfxValue: HTMLElement;
  private readonly uiValue: HTMLElement;
  private readonly mute: HTMLInputElement;
  private readonly muteState: HTMLElement;
  private readonly noticeEl: HTMLElement;
  private settings: CrosshairSettings;
  private openFlag = false;
  private notice = '';

  constructor(
    root: HTMLElement,
    settings: CrosshairSettings,
    private readonly handlers: PauseMenuHandlers,
  ) {
    this.settings = { ...settings };
    this.root = el('div', 'pause-menu', 'pause-menu');
    this.root.hidden = true;
    const panel = el('div', '', 'pause-panel', this.root);

    const head = el('div', '', 'pause-head', panel);
    const title = el('h2', 'pause-title', 'pause-title', head);
    title.textContent = 'Paused';
    this.muteState = el('span', 'pause-mute-state', 'pause-mute-state', head);
    const resume = el('button', 'pause-resume', 'btn btn-primary pause-resume', panel);
    resume.type = 'button';
    resume.textContent = 'Resume';
    resume.addEventListener('click', () => this.handlers.onResume());
    const note = el('div', '', 'pause-note', panel);
    note.textContent = 'The match keeps running while this menu is open. Click Resume to recapture the mouse.';
    this.noticeEl = el('div', 'pause-notice', 'pause-notice', panel);

    const grid = el('div', '', 'pause-grid', panel);
    const settingsSection = el('section', '', 'pause-section', grid);
    const sh = el('h3', '', '', settingsSection);
    sh.textContent = 'Settings';

    // Sensitivity
    const sensRow = el('label', '', 'pause-row', settingsSection);
    const sensLabel = el('span', '', 'pause-label', sensRow);
    sensLabel.textContent = 'Sensitivity';
    this.sensitivity = el('input', 'set-sensitivity', '', sensRow);
    this.sensitivity.type = 'range';
    this.sensitivity.min = '0.5';
    this.sensitivity.max = '5';
    this.sensitivity.step = '0.05';
    this.sensitivityValue = el('span', '', 'pause-value', sensRow);
    this.sensitivity.addEventListener('input', () => {
      this.update({ sensitivity: clamp(Number(this.sensitivity.value) || 1, 0.5, 5) });
    });

    // Resolution scale
    const resRow = el('label', '', 'pause-row', settingsSection);
    const resLabel = el('span', '', 'pause-label', resRow);
    resLabel.textContent = 'Resolution scale';
    this.resolution = el('select', 'set-resolution', '', resRow);
    for (const scale of RESOLUTION_SCALES) {
      const opt = document.createElement('option');
      opt.value = String(scale);
      opt.textContent = scale.toFixed(2);
      this.resolution.appendChild(opt);
    }
    this.resolution.addEventListener('change', () => {
      const n = Number(this.resolution.value);
      const scale = RESOLUTION_SCALES.find((v) => v === n) ?? 1;
      this.update({ resolutionScale: scale });
    });

    // Crosshair color + presets
    const colorRow = el('div', '', 'pause-row', settingsSection);
    const colorLabel = el('span', '', 'pause-label', colorRow);
    colorLabel.textContent = 'Crosshair color';
    this.color = el('input', 'set-crosshair-color', 'pause-color', colorRow);
    this.color.type = 'color';
    this.color.addEventListener('input', () => {
      const c = this.color.value.toLowerCase();
      if (/^#[0-9a-f]{6}$/.test(c)) this.update({ crosshairColor: c });
    });
    const swatches = el('div', '', 'pause-swatches', settingsSection);
    for (const preset of COLOR_PRESETS) {
      const btn = el('button', '', 'pause-swatch', swatches);
      btn.type = 'button';
      btn.dataset.color = preset;
      btn.style.background = preset;
      btn.title = preset;
      btn.setAttribute('aria-label', `Crosshair color ${preset}`);
      btn.addEventListener('click', () => this.update({ crosshairColor: preset }));
    }

    // Crosshair mode
    const modeRow = el('label', '', 'pause-row', settingsSection);
    const modeLabel = el('span', '', 'pause-label', modeRow);
    modeLabel.textContent = 'Crosshair mode';
    this.mode = el('select', 'set-crosshair-mode', '', modeRow);
    for (const { value, label } of CROSSHAIR_MODES) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = label;
      this.mode.appendChild(opt);
    }
    this.mode.addEventListener('change', () => {
      const mode = CROSSHAIR_MODES.find((m) => m.value === this.mode.value)?.value ?? 'cross';
      this.update({ crosshairMode: mode });
    });

    // Volumes
    const vol = (id: string, label: string, key: 'masterVolume' | 'sfxVolume' | 'uiVolume'): [HTMLInputElement, HTMLElement] => {
      const row = el('label', '', 'pause-row', settingsSection);
      const l = el('span', '', 'pause-label', row);
      l.textContent = label;
      const input = el('input', id, '', row);
      input.type = 'range';
      input.min = '0';
      input.max = '100';
      input.step = '1';
      const value = el('span', '', 'pause-value', row);
      input.addEventListener('input', () => this.update({ [key]: clamp(Math.round(Number(input.value) || 0), 0, 100) }));
      return [input, value];
    };
    [this.master, this.masterValue] = vol('set-master-volume', 'Master volume', 'masterVolume');
    [this.sfx, this.sfxValue] = vol('set-sfx-volume', 'SFX volume', 'sfxVolume');
    [this.ui, this.uiValue] = vol('set-ui-volume', 'UI volume', 'uiVolume');

    // Mute
    const muteRow = el('label', '', 'pause-row pause-mute-row', settingsSection);
    const muteLabel = el('span', '', 'pause-label', muteRow);
    muteLabel.textContent = 'Mute (M)';
    this.mute = el('input', 'set-mute', '', muteRow);
    this.mute.type = 'checkbox';
    this.mute.addEventListener('change', () => this.update({ muted: this.mute.checked }));

    // Controls list
    const controlsSection = el('section', '', 'pause-section pause-controls', grid);
    const ch = el('h3', '', '', controlsSection);
    ch.textContent = 'Controls';
    const list = el('dl', '', 'pause-binds', controlsSection);
    for (const [key, action] of CONTROL_ROWS) {
      const row = el('div', '', '', list);
      const dt = document.createElement('dt');
      dt.textContent = key;
      const dd = document.createElement('dd');
      dd.textContent = action;
      row.append(dt, dd);
    }

    root.appendChild(this.root);
    this.syncControls();
  }

  get isOpen(): boolean {
    return this.openFlag;
  }

  get currentSettings(): CrosshairSettings {
    return this.settings;
  }

  open(): void {
    if (this.openFlag) return;
    this.openFlag = true;
    this.root.hidden = false;
    if (document.pointerLockElement) document.exitPointerLock();
    this.syncControls();
    this.handlers.onOpenChange?.(true);
  }

  close(): void {
    if (!this.openFlag) return;
    this.openFlag = false;
    this.root.hidden = true;
    this.handlers.onOpenChange?.(false);
  }

  toggle(): void {
    if (this.openFlag) this.close();
    else this.open();
  }

  toggleMute(): void {
    this.update({ muted: !this.settings.muted });
  }

  setNotice(text: string): void {
    this.notice = text;
    this.renderNotice();
  }

  dispose(): void {
    this.root.remove();
  }

  private update(patch: Partial<CrosshairSettings>): void {
    this.settings = { ...this.settings, ...patch };
    saveCrosshairSettings(patch);
    this.syncControls();
    this.handlers.onChange(this.settings);
  }

  private syncControls(): void {
    const s = this.settings;
    this.sensitivity.value = String(s.sensitivity);
    this.sensitivityValue.textContent = `${s.sensitivity.toFixed(2)}×`;
    this.resolution.value = String(s.resolutionScale);
    this.color.value = /^#[0-9a-fA-F]{6}$/.test(s.crosshairColor) ? s.crosshairColor : CROSSHAIR_DEFAULTS.crosshairColor;
    for (const btn of Array.from(this.root.querySelectorAll<HTMLElement>('.pause-swatch'))) {
      btn.classList.toggle('is-active', btn.dataset.color === s.crosshairColor);
    }
    this.mode.value = s.crosshairMode === 'hidden' ? 'cross' : s.crosshairMode;
    this.master.value = String(s.masterVolume);
    this.masterValue.textContent = String(Math.round(s.masterVolume));
    this.sfx.value = String(s.sfxVolume);
    this.sfxValue.textContent = String(Math.round(s.sfxVolume));
    this.ui.value = String(s.uiVolume);
    this.uiValue.textContent = String(Math.round(s.uiVolume));
    this.mute.checked = s.muted;
    this.muteState.textContent = s.muted ? 'Muted' : `Vol ${Math.round(s.masterVolume)}%`;
    this.muteState.classList.toggle('is-muted', s.muted);
    this.renderNotice();
  }

  private renderNotice(): void {
    const tone = this.settings.muted ? '[muted] ' : '';
    this.noticeEl.textContent = this.notice ? `${tone}${this.notice}` : tone;
    this.noticeEl.classList.toggle('is-on', this.noticeEl.textContent.length > 0);
  }
}
