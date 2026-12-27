// Keyboard/mouse input for the local player: pointer-lock aim plus WASD and
// button bits. Movement keys work even without pointer lock (e.g. headless E2E).
// Slot requests and tap actions are latched until the server acknowledges a
// frame that carried them, so they are sent on press (never sticky forever) and
// survive frame coalescing when the page renders slowly.
import {
  BTN_ALT,
  BTN_CYCLE_GRENADE,
  BTN_DUCK,
  BTN_FIRE,
  BTN_JUMP,
  BTN_LAST_WEAPON,
  BTN_RELOAD,
  BTN_USE,
  BTN_WALK,
} from '../net/protocol';

export interface InputConsume {
  forward: number;
  side: number;
  buttons: number;
  slot: number;
  yawDeg: number;
  pitchDeg: number;
}

export interface InputDebugState extends InputConsume {
  keys: string[];
  pointerLocked: boolean;
}

const DEFAULT_SENSITIVITY = 0.08; // degrees per mouse pixel
const PITCH_LIMIT = 89;

const KEY_BITS: Record<string, number> = {
  Space: BTN_JUMP,
  ControlLeft: BTN_DUCK,
  ControlRight: BTN_DUCK,
  KeyC: BTN_DUCK,
  ShiftLeft: BTN_WALK,
  ShiftRight: BTN_WALK,
  KeyR: BTN_RELOAD,
  KeyE: BTN_USE,
  KeyQ: BTN_LAST_WEAPON,
};

const KEY_BIT_ENTRIES = Object.entries(KEY_BITS);

const DIGIT_SLOTS: Record<string, number> = {
  Digit1: 1,
  Digit2: 2,
  Digit3: 3,
  Digit4: 4,
  Digit5: 5,
};

function isFormTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable || tag === 'BUTTON' || tag === 'A';
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function wrapYaw(yaw: number): number {
  let y = ((yaw + 180) % 360 + 360) % 360 - 180;
  if (y === -180) y = 180;
  return y;
}

export class InputController {
  /** Cosmetic weapon inspect (F); game-only, never sent to the server. */
  onInspect?: () => void;
  private readonly canvas: HTMLCanvasElement;
  private readonly pressed = new Set<string>();
  private readonly result: InputConsume = { forward: 0, side: 0, buttons: 0, slot: 0, yawDeg: 0, pitchDeg: 0 };
  private mouseButtons = 0;
  private fireLatch = false;
  private altLatch = false;
  private tapBits = 0;
  private slotRequest = 0;
  private fullAuto = false;
  private uiOpen = false;
  private hadPointerLock = false;
  private sensitivity = DEFAULT_SENSITIVITY;
  private yawDeg: number;
  private pitchDeg = 0;

  private readonly onKeyDown = (ev: KeyboardEvent) => {
    if (isFormTarget(ev.target)) return;
    if (this.uiOpen) {
      // Menus disable game actions (slots/fire/use), but movement keys stay active.
      if (ev.code === 'KeyW' || ev.code === 'KeyA' || ev.code === 'KeyS' || ev.code === 'KeyD') {
        this.pressed.add(ev.code);
        ev.preventDefault();
      }
      return;
    }
    if (ev.code === 'KeyF' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (!ev.repeat) this.onInspect?.();
      ev.preventDefault();
      return;
    }
    const slot = DIGIT_SLOTS[ev.code];
    if (slot !== undefined) {
      if (!ev.repeat) this.slotRequest = slot;
      ev.preventDefault();
      return;
    }
    this.pressed.add(ev.code);
    const bit = KEY_BITS[ev.code];
    if (bit !== undefined && !ev.repeat) this.tapBits |= bit;
    if (ev.code in KEY_BITS || ev.code === 'KeyW' || ev.code === 'KeyA' || ev.code === 'KeyS' || ev.code === 'KeyD') {
      ev.preventDefault();
    }
  };

  private readonly onKeyUp = (ev: KeyboardEvent) => {
    this.pressed.delete(ev.code);
  };

  private readonly onMouseMove = (ev: MouseEvent) => {
    if (document.pointerLockElement !== this.canvas) return;
    this.yawDeg = wrapYaw(this.yawDeg - ev.movementX * this.sensitivity);
    this.pitchDeg = clamp(this.pitchDeg - ev.movementY * this.sensitivity, -PITCH_LIMIT, PITCH_LIMIT);
  };

  private readonly onMouseDown = (ev: MouseEvent) => {
    // Only the game canvas may fire; lobby buttons, HUD overlays and form controls never do.
    if (ev.target !== this.canvas || this.uiOpen) return;
    // Re-acquiring pointer lock after a menu or Esc must not also fire a shot
    // (headless browsers never lock, so their first canvas click still fires).
    if (this.hadPointerLock && document.pointerLockElement !== this.canvas) {
      this.requestPointerLock();
      return;
    }
    if (ev.button === 0) {
      this.mouseButtons |= BTN_FIRE;
      this.fireLatch = true;
    } else if (ev.button === 2) {
      this.mouseButtons |= BTN_ALT;
      this.altLatch = true;
    }
  };

  private readonly onMouseUp = (ev: MouseEvent) => {
    if (ev.button === 0) this.mouseButtons &= ~BTN_FIRE;
    else if (ev.button === 2) this.mouseButtons &= ~BTN_ALT;
  };

  private readonly onContextMenu = (ev: Event) => {
    if (ev.target === this.canvas) ev.preventDefault();
  };

  private readonly onPointerLockChange = () => {
    if (document.pointerLockElement === this.canvas) this.hadPointerLock = true;
  };

  private readonly onCanvasClick = () => {
    if (this.uiOpen) return;
    this.requestPointerLock();
  };

  // Wheel cycles owned grenade types while slot 4 is active (server ignores it otherwise).
  private readonly onWheel = (ev: WheelEvent) => {
    if (this.uiOpen || ev.target !== this.canvas) return;
    ev.preventDefault();
    this.tapBits |= BTN_CYCLE_GRENADE;
  };

  private readonly onBlur = () => {
    // Held movement/aim clears on blur; one-shot presses already latched stay
    // deliverable (a click that also grabs pointer lock must still fire).
    this.pressed.clear();
    this.mouseButtons = 0;
  };

  constructor(canvas: HTMLCanvasElement, initialYawDeg = 0) {
    this.canvas = canvas;
    this.yawDeg = wrapYaw(initialYawDeg);
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    document.addEventListener('mousemove', this.onMouseMove);
    document.addEventListener('mousedown', this.onMouseDown);
    document.addEventListener('mouseup', this.onMouseUp);
    document.addEventListener('pointerlockchange', this.onPointerLockChange);
    canvas.addEventListener('contextmenu', this.onContextMenu);
    canvas.addEventListener('click', this.onCanvasClick);
    window.addEventListener('wheel', this.onWheel, { passive: false });
  }

  requestPointerLock(): void {
    if (document.pointerLockElement === this.canvas) return;
    try {
      const maybePromise = this.canvas.requestPointerLock() as unknown as Promise<void> | undefined;
      if (maybePromise && typeof maybePromise.catch === 'function') maybePromise.catch(() => {});
    } catch {
      // Pointer lock unavailable (headless / denied): keyboard controls still work.
    }
  }

  /** Seeds the view direction from the authoritative spawn yaw/pitch (degrees). */
  setView(yawDeg: number, pitchDeg: number): void {
    if (Number.isFinite(yawDeg)) this.yawDeg = wrapYaw(yawDeg);
    if (Number.isFinite(pitchDeg)) this.pitchDeg = clamp(pitchDeg, -PITCH_LIMIT, PITCH_LIMIT);
  }

  setSensitivity(v: number): void {
    if (!Number.isFinite(v) || v <= 0) return;
    this.sensitivity = clamp(v, 0.001, 5);
  }

  /** While an overlay menu is open, game actions are suppressed but WASD stays tracked. */
  setUiOpen(open: boolean): void {
    if (this.uiOpen === open) return;
    this.uiOpen = open;
    if (open) {
      this.fireLatch = false;
      this.altLatch = false;
      this.tapBits = 0;
      this.slotRequest = 0;
      this.mouseButtons = 0;
    }
  }

  /** Full-auto weapons fire while held; every other mode fires once per press. */
  setFullAuto(value: boolean): void {
    this.fullAuto = value;
  }

  /** Current frame input; returns the same object every call (no per-frame GC). */
  consume(): InputConsume {
    const p = this.pressed;
    const out = this.result;
    // Menus disable game actions and movement; they never move the player blind.
    out.forward = this.uiOpen ? 0 : (p.has('KeyW') ? 1 : 0) - (p.has('KeyS') ? 1 : 0);
    out.side = this.uiOpen ? 0 : (p.has('KeyD') ? 1 : 0) - (p.has('KeyA') ? 1 : 0);
    let buttons = this.tapBits;
    if ((this.fullAuto && (this.mouseButtons & BTN_FIRE) !== 0) || this.fireLatch) buttons |= BTN_FIRE;
    if ((this.mouseButtons & BTN_ALT) !== 0 || this.altLatch) buttons |= BTN_ALT;
    for (const [code, bit] of KEY_BIT_ENTRIES) {
      if (p.has(code)) buttons |= bit;
    }
    out.buttons = buttons;
    out.slot = this.slotRequest;
    out.yawDeg = this.yawDeg;
    out.pitchDeg = this.pitchDeg;
    return out;
  }

  /** One-shot latches go into exactly one input frame, which is sent at once. */
  markSent(): void {
    this.fireLatch = false;
    this.altLatch = false;
    this.tapBits = 0;
    this.slotRequest = 0;
  }

  /** Test/debug view of held keys and buttons (fresh object, only for window.__debug.input). */
  inspect(): InputDebugState {
    const c = this.consume();
    return {
      forward: c.forward,
      side: c.side,
      buttons: c.buttons,
      slot: c.slot,
      yawDeg: c.yawDeg,
      pitchDeg: c.pitchDeg,
      keys: Array.from(this.pressed),
      pointerLocked: document.pointerLockElement === this.canvas,
    };
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    document.removeEventListener('mousemove', this.onMouseMove);
    document.removeEventListener('mousedown', this.onMouseDown);
    document.removeEventListener('mouseup', this.onMouseUp);
    document.removeEventListener('pointerlockchange', this.onPointerLockChange);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
    this.canvas.removeEventListener('click', this.onCanvasClick);
    window.removeEventListener('wheel', this.onWheel);
    this.pressed.clear();
    this.mouseButtons = 0;
    this.fireLatch = false;
    this.altLatch = false;
    this.tapBits = 0;
    this.slotRequest = 0;
  }
}
