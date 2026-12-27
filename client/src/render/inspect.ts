// Cosmetic weapon inspect (CS:GO-style "look at weapon"): pure transform curves
// per weapon class and knife flavour, plus a tiny state helper for play-once,
// cancel-on-action semantics. Offsets are added on top of the idle viewmodel pose.

export type InspectClass = 'knife' | 'pistol' | 'rifle' | 'sniper' | 'shotgun' | 'smg';

export interface InspectOffset {
  x: number;
  y: number;
  z: number;
  rx: number;
  ry: number;
  rz: number;
}

export interface InspectState {
  active: boolean;
  elapsed: number;
  weaponId: string | null;
}

const TAU = Math.PI * 2;

export const INSPECT_NEUTRAL: Readonly<InspectOffset> = Object.freeze({ x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0 });

type KnifeMotion = 'flip' | 'spin' | 'spinUp' | 'flick' | 'showcase';

interface KnifeSpec {
  motion: KnifeMotion;
  duration: number;
  turns?: number;
}

// Every knife id (plus the implicit default blade) gets a motion flavour and duration.
export const KNIFE_INSPECT: Record<string, KnifeSpec> = {
  blade: { motion: 'showcase', duration: 1.8 },
  blade_butterfly: { motion: 'flip', duration: 1.9, turns: 2 },
  blade_karambit: { motion: 'spin', duration: 1.6, turns: 2 },
  blade_m9: { motion: 'showcase', duration: 2.0 },
  blade_flip: { motion: 'flick', duration: 1.5, turns: 1 },
  blade_huntsman: { motion: 'showcase', duration: 1.8 },
  blade_falchion: { motion: 'flick', duration: 1.3, turns: 1 },
  blade_bowie: { motion: 'showcase', duration: 2.0 },
  blade_stiletto: { motion: 'spinUp', duration: 1.6, turns: 1 },
  blade_talon: { motion: 'spinUp', duration: 1.8, turns: 1 },
  blade_ursus: { motion: 'showcase', duration: 1.9 },
  blade_navaja: { motion: 'flick', duration: 1.5, turns: 1 },
  blade_gut: { motion: 'showcase', duration: 1.7 },
};

export const CLASS_INSPECT_DURATION: Record<InspectClass, number> = {
  knife: 1.8,
  pistol: 1.4,
  smg: 1.6,
  rifle: 1.9,
  sniper: 2.3,
  shotgun: 1.8,
};

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** Smoothstep ease with zero derivative at both ends. */
function smooth(t: number): number {
  const x = clamp01(t);
  return x * x * (3 - 2 * x);
}

/** Raise/lower envelope: 0 at the start and end, 1 in the held middle. */
function env(u: number): number {
  return smooth(u / 0.18) * (1 - smooth((u - 0.82) / 0.18));
}

/** Attack/decay pulse used to layer a secondary beat on the base envelope. */
function bell(u: number): number {
  const s = Math.sin(Math.PI * clamp01(u));
  return s * s;
}

export function inspectClass(weaponId: string | null | undefined, category?: string): InspectClass {
  const id = weaponId ?? '';
  if (category === 'melee' || id === 'blade' || id.startsWith('blade_')) return 'knife';
  switch (category) {
    case 'pistol':
      return 'pistol';
    case 'smg':
      return 'smg';
    case 'sniper':
      return 'sniper';
    case 'shotgun':
      return 'shotgun';
    case 'rifle':
      return 'rifle';
    default:
      break;
  }
  if (id === 'sparrow' || id === 'hush' || id === 'rook' || id === 'hammer') return 'pistol';
  if (id === 'wasp' || id === 'veil') return 'smg';
  if (id === 'kestrel' || id === 'titan') return 'sniper';
  return 'rifle';
}

export function inspectDuration(weaponId: string | null | undefined, cls?: InspectClass): number {
  const kind = cls ?? inspectClass(weaponId);
  if (kind === 'knife') {
    const spec = weaponId ? KNIFE_INSPECT[weaponId] : undefined;
    return spec ? spec.duration : CLASS_INSPECT_DURATION.knife;
  }
  return CLASS_INSPECT_DURATION[kind];
}

function knifeOffset(id: string, u: number): InspectOffset {
  const spec = KNIFE_INSPECT[id] ?? KNIFE_INSPECT.blade!;
  const turns = spec.turns ?? 1;
  const w = env(u);
  const b = bell(u);
  switch (spec.motion) {
    case 'flip': {
      // Butterfly-style: raise to centre, open/close wrist flick while rolling twice.
      const roll = TAU * turns * smooth(u);
      const open = Math.sin(TAU * u);
      return {
        x: -3.4 * w + 0.4 * b * open,
        y: 3.2 * w,
        z: 1.6 * w,
        rx: (-0.5 * w) + 0.45 * open * w,
        ry: (-0.55 * w) + roll,
        rz: 0.55 * roll + 0.35 * open * w,
      };
    }
    case 'spin': {
      // Karambit finger spin: lift, spin about the blade axis twice, small circular flourish.
      const spin = TAU * turns * smooth(u);
      return {
        x: -2.8 * w + Math.sin(TAU * u) * 0.8 * w,
        y: 3.4 * w + Math.cos(TAU * u) * 0.5 * w - 0.5 * w,
        z: 1.8 * w,
        rx: -0.35 * w,
        ry: 0.45 * w + Math.sin(TAU * u) * 0.35 * w,
        rz: spin,
      };
    }
    case 'spinUp': {
      // Talon/Stiletto: toss up and tumble end-over-end once, tilting sideways on the way.
      const tumble = TAU * turns * smooth(u);
      return {
        x: -3.0 * w - Math.sin(Math.PI * u) * 0.9 * w,
        y: 4.2 * w + Math.sin(Math.PI * u) * 1.2,
        z: 2.0 * w,
        rx: 0.3 * w + tumble,
        ry: -0.7 * w,
        rz: 0.35 * w + Math.sin(TAU * u) * 0.25 * w,
      };
    }
    case 'flick': {
      // Flip/Navaja/Falchion: quick snappy wrist flick with a half-turn and a wiggle.
      const flick = Math.sin(TAU * u);
      const roll = TAU * turns * smooth(u);
      return {
        x: -2.4 * w + 0.6 * b * flick,
        y: 2.6 * w + 0.4 * b,
        z: 1.2 * w,
        rx: -0.4 * w + 0.35 * flick * w,
        ry: -0.35 * w + roll,
        rz: 0.9 * flick * w,
      };
    }
    case 'showcase':
    default: {
      // Default/heavy knives: raise upright, turn the flat to the camera, hold, lower.
      const turn = Math.PI * 0.5 * smooth(u);
      const wobble = Math.sin(TAU * u);
      return {
        x: -2.4 * w,
        y: 2.8 * w + 0.25 * b,
        z: 1.3 * w,
        rx: -0.25 * w + 0.12 * wobble * w,
        ry: (spec.motion === 'showcase' ? -turn : turn) - 0.2 * w,
        rz: 0.3 * w + 0.15 * wobble * w,
      };
    }
  }
}

function gunOffset(cls: Exclude<InspectClass, 'knife'>, u: number): InspectOffset {
  const w = env(u);
  const b = bell(u);
  switch (cls) {
    case 'pistol':
      // Raise and cant the slide toward the camera to check the chamber.
      return {
        x: -2.0 * w,
        y: 1.6 * w,
        z: 1.2 * w,
        rx: -0.35 * w,
        ry: (-1.0 + 0.1 * Math.sin(TAU * u)) * w,
        rz: 0.6 * w + 0.12 * Math.sin(TAU * u) * w,
      };
    case 'smg':
      // Roll the receiver flat and dip into a quick mag/bolt glance.
      return {
        x: -2.4 * w,
        y: 1.8 * w - 0.5 * b,
        z: 1.3 * w,
        rx: -0.25 * w + 0.18 * Math.sin(TAU * u) * w,
        ry: -0.85 * w,
        rz: 0.75 * w,
      };
    case 'rifle':
      // Cant the rifle broadside, drift forward to show the receiver, then settle.
      return {
        x: -2.8 * w,
        y: 2.2 * w,
        z: 1.6 * w - 0.6 * b,
        rx: -0.3 * w + 0.15 * Math.sin(TAU * u) * w,
        ry: (-1.05 + 0.12 * Math.sin(TAU * u)) * w,
        rz: 0.65 * w,
      };
    case 'sniper':
      // Heavy raise: look down the scope, then pitch up to check the muzzle/bolt.
      return {
        x: -2.4 * w,
        y: 3.2 * w,
        z: 2.2 * w,
        rx: (-0.8 + 0.3 * Math.sin(TAU * u)) * w,
        ry: -0.75 * w,
        rz: 0.35 * w + 0.15 * Math.sin(TAU * u) * w,
      };
    case 'shotgun':
      // Raise, cant sideways and rock fore-aft like a pump check.
      return {
        x: -2.2 * w + 0.5 * Math.sin(3 * Math.PI * u) * w,
        y: 2.2 * w,
        z: 1.4 * w,
        rx: -0.3 * w + 0.14 * Math.sin(3 * Math.PI * u) * w,
        ry: -0.7 * w,
        rz: 0.55 * w,
      };
    default:
      return { ...INSPECT_NEUTRAL };
  }
}

/**
 * Inspect offset for a weapon/knife id at `elapsedSeconds` into the animation.
 * Returns the neutral offset before the start and from the end of the motion.
 */
export function inspectTransform(
  weaponId: string | null | undefined,
  cls: InspectClass,
  elapsedSeconds: number,
): InspectOffset {
  if (!(elapsedSeconds > 0) || !Number.isFinite(elapsedSeconds)) return { ...INSPECT_NEUTRAL };
  const duration = inspectDuration(weaponId, cls);
  if (elapsedSeconds >= duration) return { ...INSPECT_NEUTRAL };
  const u = elapsedSeconds / duration;
  return cls === 'knife' ? knifeOffset(weaponId ?? 'blade', u) : gunOffset(cls, u);
}

export function freshInspectState(): InspectState {
  return { active: false, elapsed: 0, weaponId: null };
}

/** Starts (or restarts) an inspect for `weaponId`. */
export function startInspect(state: InspectState, weaponId: string): void {
  state.active = true;
  state.elapsed = 0;
  state.weaponId = weaponId;
}

export function cancelInspect(state: InspectState): void {
  state.active = false;
  state.elapsed = 0;
  state.weaponId = null;
}

/**
 * Advances an active inspect by dt. Cancels immediately when `allowed` is false
 * or the held weapon changed; finishes (becomes inactive) at the end of the motion.
 * Returns whether the inspect is still active after the step.
 */
export function stepInspect(state: InspectState, dtSeconds: number, weaponId: string | null, allowed: boolean): boolean {
  if (!state.active) return false;
  if (!allowed || weaponId !== state.weaponId || weaponId === null) {
    cancelInspect(state);
    return false;
  }
  state.elapsed += Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
  if (state.elapsed >= inspectDuration(weaponId)) {
    cancelInspect(state);
    return false;
  }
  return true;
}

/** Current offset of the inspect state, neutral when inactive. */
export function inspectStateOffset(state: InspectState, cls?: InspectClass): InspectOffset {
  if (!state.active || !state.weaponId) return { ...INSPECT_NEUTRAL };
  const kind = cls ?? inspectClass(state.weaponId);
  return inspectTransform(state.weaponId, kind, state.elapsed);
}
