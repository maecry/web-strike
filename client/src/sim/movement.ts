// Movement pipeline ported from internal/game/movement.go (Kisak-Strike/CS:GO
// source order, Source/Hammer units, 64 Hz). The trace interface is adapted to
// siesta's box/ramp world (see world.ts).
import type { InputFrame, PlayerState } from '../net/protocol';
import {
  ACCEL,
  ACCELERATE_MIN_SCALE,
  AIR_ACCEL,
  AIR_MAX_WISH_SPEED,
  BUNNY_JUMP_MAX_SPEED_FACTOR,
  CROUCH_EYE,
  CROUCH_HEIGHT,
  CROUCH_MODIFIER,
  DUCK_REPEAT_WINDOW,
  DUCK_SPEED_FACTOR,
  DUCK_SPEED_IDEAL,
  FOOTSTEP_STRIDE,
  FRICTION,
  GRAVITY,
  JUMP_IMPULSE,
  LAND_EVENT_SPEED,
  MAX_SPEED,
  MAX_VELOCITY,
  NON_JUMP_VELOCITY,
  PLAYER_HALF_WIDTH,
  RUN_SPEED,
  STAMINA_JUMP_COST,
  STAMINA_LAND_COST,
  STAMINA_MAX,
  STAMINA_RANGE,
  STAMINA_RECOVERY_RATE,
  STAND_EYE,
  STAND_HEIGHT,
  STEP_HEIGHT,
  STOP_SPEED,
  TICK_DT,
  UNDUCK_MIN_SPEED,
  WALK_MODIFIER,
  BtnDuck,
  BtnJump,
  BtnWalk,
} from './constants';
import { add, dot, len, len2D, mul, type Vec3 } from './vec3';
import { ClientWorld } from './world';

// MoveEventType values mirror Go: MoveFootstep=0, MoveLanded=1, MoveJumped=2.
export const MoveFootstep = 0;
export const MoveLanded = 1;
export const MoveJumped = 2;
export type MoveEventType = typeof MoveFootstep | typeof MoveLanded | typeof MoveJumped;

export interface MoveEvent {
  type: MoveEventType;
  pos: Vec3;
}

// Authoritative movement state of one player.
export interface MoveState {
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  duckFrac: number;
  stamina: number;
  duckHeld: boolean;
  jumpHeld: boolean;
  lastDuckReleaseTick: number;
  lastJumpTick: number;
  lastLandTick: number;
  fallSpeed: number;
}

const INSIDE_EP = 1e-6;

export function clampF(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

function approachF(cur: number, target: number, step: number): number {
  if (cur < target) return Math.min(cur + step, target);
  return Math.max(cur - step, target);
}

// CheckVelocity: NaN/Inf components become 0 and every component is bounded by +/-MaxVelocity.
function clampVelocity(v: Vec3): void {
  if (!Number.isFinite(v.x)) v.x = 0;
  else v.x = clampF(v.x, -MAX_VELOCITY, MAX_VELOCITY);
  if (!Number.isFinite(v.y)) v.y = 0;
  else v.y = clampF(v.y, -MAX_VELOCITY, MAX_VELOCITY);
  if (!Number.isFinite(v.z)) v.z = 0;
  else v.z = clampF(v.z, -MAX_VELOCITY, MAX_VELOCITY);
}

// Hull height for a crouch fraction in [0, 1].
export function hullHeight(duckFrac: number): number {
  const f = clampF(duckFrac, 0, 1);
  return STAND_HEIGHT - (STAND_HEIGHT - CROUCH_HEIGHT) * f;
}

// Eye height above the feet for a crouch fraction in [0, 1].
export function eyeHeight(duckFrac: number): number {
  const f = clampF(duckFrac, 0, 1);
  return STAND_EYE - (STAND_EYE - CROUCH_EYE) * f;
}

// Horizontal forward vector: yaw 0 is north (-Z), positive yaw turns left.
export function forwardFromYaw(yawDeg: number): Vec3 {
  const r = (yawDeg * Math.PI) / 180;
  return { x: -Math.sin(r), y: 0, z: -Math.cos(r) };
}

// Horizontal right vector for a yaw in degrees.
export function rightFromYaw(yawDeg: number): Vec3 {
  const r = (yawDeg * Math.PI) / 180;
  return { x: Math.cos(r), y: 0, z: -Math.sin(r) };
}

export function freshMoveState(): MoveState {
  return {
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    onGround: false,
    duckFrac: 0,
    stamina: 0,
    duckHeld: false,
    jumpHeld: false,
    lastDuckReleaseTick: 0,
    lastJumpTick: 0,
    lastLandTick: 0,
    fallSpeed: 0,
  };
}

// Builds a predicted move state from the snapshot's authoritative move fields.
export function stateFromPlayer(p: PlayerState): MoveState {
  return {
    pos: { x: p.pos.x, y: p.pos.y, z: p.pos.z },
    vel: { x: p.vel.x, y: p.vel.y, z: p.vel.z },
    onGround: p.onGround,
    duckFrac: p.duckFrac,
    stamina: p.stamina,
    duckHeld: false,
    jumpHeld: false,
    lastDuckReleaseTick: 0,
    lastJumpTick: 0,
    lastLandTick: 0,
    fallSpeed: 0,
  };
}

// Advances one player tick. Ports CheckParameters (duck anti-spam, walk crop,
// stamina slow), ReduceTimers, CategorizePosition, Duck + speed crop,
// FullWalkMove (gravity, jump, friction, accelerate/air move), FinishGravity
// and CheckFalling in source order.
export function stepMovement(
  world: ClientWorld,
  st: MoveState,
  input: InputFrame,
  weaponMaxSpeed: number,
  tick: number,
  dt: number = TICK_DT,
): MoveEvent[] {
  if (!world || !st || dt <= 0) return [];
  const events: MoveEvent[] = [];

  let baseMax = weaponMaxSpeed;
  if (baseMax <= 0) baseMax = RUN_SPEED;
  const hw = PLAYER_HALF_WIDTH;

  // Sanitize persistent state.
  st.stamina = clampF(st.stamina, 0, STAMINA_MAX);
  st.duckFrac = clampF(st.duckFrac, 0, 1);
  if (Number.isNaN(st.fallSpeed) || st.fallSpeed < 0) st.fallSpeed = 0;
  clampVelocity(st.vel);

  // ---- CheckParameters: duck button anti-spam ----
  // shortcut: the 0.4 s window is anchored on the release tick and tick 0 is
  // the "never released" sentinel, matching the Go port; upgrade if duck state
  // must be rebuilt mid-session or a session can release on tick 0 / wrap uint32.
  const rawDuck = (input.buttons & BtnDuck) !== 0;
  if (rawDuck) {
    if (!st.duckHeld) {
      if (st.lastDuckReleaseTick === 0 || ((tick - st.lastDuckReleaseTick) >>> 0) * dt >= DUCK_REPEAT_WINDOW) {
        st.duckHeld = true;
      }
    }
  } else {
    if (st.duckHeld) st.lastDuckReleaseTick = tick;
    st.duckHeld = false;
  }

  // ---- CheckParameters: walk crop and stamina slow ----
  let ducking = st.duckHeld || st.duckFrac > 0;
  const walkPressed = (input.buttons & BtnWalk) !== 0 && !ducking;
  let maxSpeed = baseMax;
  const walking = walkPressed;
  if (walkPressed && len(st.vel) < baseMax * WALK_MODIFIER + 25) {
    maxSpeed *= WALK_MODIFIER;
  }
  if (st.stamina > 0) {
    const scale = clampF(1 - st.stamina / STAMINA_RANGE, 0, 1);
    maxSpeed *= scale * scale;
  }

  // ---- CategorizePosition (tick start) ----
  let h = hullHeight(st.duckFrac);
  if (st.onGround) {
    if (st.vel.y > NON_JUMP_VELOCITY) {
      st.onGround = false;
    } else {
      const floor = world.groundHeight(st.pos, st.pos.y + INSIDE_EP, hw);
      if (floor !== null && st.pos.y - floor <= STEP_HEIGHT + INSIDE_EP) {
        st.pos.y = floor;
      } else {
        st.onGround = false;
      }
    }
  }
  // Store downward speed before gravity/move (PlayerMove m_flFallVelocity).
  if (!st.onGround) st.fallSpeed = -st.vel.y;

  // ---- ReduceTimers: stamina recovery ----
  if (st.stamina > 0) {
    st.stamina -= dt * STAMINA_RECOVERY_RATE;
    if (st.stamina < 0) st.stamina = 0;
  }

  // ---- Duck() ----
  const touchingGround = st.onGround;
  const canUnduck = !world.overlapHull(st.pos, hw, STAND_HEIGHT);
  if (st.duckHeld) {
    if (st.duckFrac < 1) {
      if (!touchingGround) {
        st.duckFrac = 1; // FinishDuck finishes immediately in the air.
      } else {
        st.duckFrac = approachF(st.duckFrac, 1, dt * DUCK_SPEED_IDEAL * DUCK_SPEED_FACTOR);
      }
    }
  } else if (st.duckFrac > 0) {
    if (canUnduck) {
      if (!touchingGround) {
        st.duckFrac = 0; // FinishUnDuck finishes immediately in the air.
      } else {
        st.duckFrac = approachF(st.duckFrac, 0, dt * Math.max(UNDUCK_MIN_SPEED, DUCK_SPEED_IDEAL));
      }
    } else {
      st.duckFrac = 1; // Blocked by a low ceiling: stay fully ducked.
    }
  }
  h = hullHeight(st.duckFrac);
  st.pos = world.depenetrate(st.pos, hw, h, st.onGround ? STEP_HEIGHT : 0);

  // ---- HandleDuckingSpeedCrop ----
  ducking = st.duckHeld || st.duckFrac > 0;
  if (ducking) maxSpeed *= CROUCH_MODIFIER * st.duckFrac + 1 - st.duckFrac;

  // ---- Wish direction and speed ----
  const fwd = forwardFromYaw(input.yaw);
  const right = rightFromYaw(input.yaw);
  const fmove = input.forward;
  const smove = input.side;
  const wish = { x: fwd.x * fmove + right.x * smove, y: 0, z: fwd.z * fmove + right.z * smove };
  const wishLen = len2D(wish);
  let wishdir = { x: 0, y: 0, z: 0 };
  if (wishLen > 0) wishdir = mul(wish, 1 / wishLen);
  const wishFrac = Math.min(wishLen, 1);
  const wishspeed = maxSpeed * wishFrac;

  // ---- FullWalkMove ----
  // StartGravity.
  st.vel.y -= GRAVITY * dt * 0.5;

  // CheckJumpButton.
  if ((input.buttons & BtnJump) !== 0) {
    if (!st.onGround) {
      st.jumpHeld = true; // in air: no effect, don't pogo on landing
    } else if (!st.jumpHeld) {
      // PreventBunnyJumping: crop full 3D velocity to 1.1 * run speed = 286.
      const maxScaled = Math.min(RUN_SPEED * BUNNY_JUMP_MAX_SPEED_FACTOR, MAX_SPEED);
      if (maxScaled > 0) {
        const spd = len(st.vel);
        if (spd > maxScaled) st.vel = mul(st.vel, maxScaled / spd);
      }
      st.onGround = false;
      const startz = st.vel.y;
      if (st.duckHeld || st.duckFrac > 0) st.vel.y = JUMP_IMPULSE;
      else st.vel.y += JUMP_IMPULSE;
      if (st.stamina > 0) st.vel.y *= clampF(1 - st.stamina / STAMINA_RANGE, 0, 1);
      // FinishGravity inside CheckJumpButton.
      st.vel.y -= GRAVITY * dt * 0.5;
      clampVelocity(st.vel);
      const outJump = st.vel.y - startz;
      st.stamina = clampF(st.stamina + STAMINA_JUMP_COST * outJump, 0, STAMINA_MAX);
      st.jumpHeld = true;
      st.lastJumpTick = tick;
      events.push({ type: MoveJumped, pos: { ...st.pos } });
    }
  } else {
    st.jumpHeld = false;
  }

  let landedThisTick = false;
  if (st.onGround) {
    // Grounded: no vertical velocity, clear fall speed, friction.
    st.vel.y = 0;
    st.fallSpeed = 0;
    applyFriction(st, dt);

    // WalkMove: Accelerate override, then the max speed clamp.
    accelerateCSGO(st, wishdir, wishspeed, ACCEL, baseMax, ducking, walking, dt);
    st.vel.y = 0;
    const l = len(st.vel);
    if (l > maxSpeed && l > 0) st.vel = mul(st.vel, maxSpeed / l);
    if (len(st.vel) < 1.0) {
      st.vel.x = 0;
      st.vel.z = 0;
    }

    // Horizontal move with step tolerance; floor snap below handles steps,
    // ramps and step-downs. A blocked axis clips that velocity component.
    const moved = world.moveHorizontal(st.pos, st.vel.x * dt, st.vel.z * dt, hw, h, STEP_HEIGHT);
    st.pos = moved.pos;
    if (moved.blockedX) st.vel.x = 0;
    if (moved.blockedZ) st.vel.z = 0;
    const floor = world.groundHeight(st.pos, st.pos.y + STEP_HEIGHT, hw);
    if (floor !== null && floor >= st.pos.y - STEP_HEIGHT - INSIDE_EP) {
      st.pos.y = floor;
    } else {
      st.onGround = false; // Walked off an edge taller than step height.
    }
  } else {
    // AirMove: air accelerate, then swept translation.
    airAccelerate(st, wishdir, wishspeed, AIR_ACCEL, dt);

    const moved = world.moveHorizontal(st.pos, st.vel.x * dt, st.vel.z * dt, hw, h, 0);
    st.pos = moved.pos;
    if (moved.blockedX) st.vel.x = 0;
    if (moved.blockedZ) st.vel.z = 0;
    if (st.vel.y > 0) {
      let newY = st.pos.y + st.vel.y * dt;
      const ceil = world.ceilingHeight(st.pos, hw, st.pos.y);
      if (ceil !== null && newY + h > ceil) {
        // A ceiling lower than the hull height must stop the jump at the
        // current feet height instead of pushing the player underground.
        newY = Math.max(st.pos.y, ceil - h);
        st.vel.y = 0;
      }
      st.pos.y = newY;
    } else {
      const newY = st.pos.y + st.vel.y * dt;
      const floor = world.groundHeight(st.pos, st.pos.y + INSIDE_EP, hw);
      if (floor !== null && newY <= floor) {
        st.pos.y = floor;
        st.vel.y = 0;
        st.onGround = true;
        landedThisTick = true;
      } else {
        st.pos.y = newY;
      }
    }
  }

  // CategorizePosition after the move.
  if (!st.onGround && !landedThisTick) {
    const floor = world.groundHeight(st.pos, st.pos.y + INSIDE_EP, hw);
    if (floor !== null && st.vel.y <= 0 && st.pos.y - floor <= 2.0 + INSIDE_EP) {
      st.pos.y = floor;
      st.onGround = true;
      st.vel.y = 0;
    }
  }

  // FinishGravity.
  st.vel.y -= GRAVITY * dt * 0.5;
  clampVelocity(st.vel);
  if (st.onGround) st.vel.y = 0;

  // CheckFalling / OnLand.
  if (st.onGround && st.fallSpeed > 0) {
    if (st.fallSpeed >= LAND_EVENT_SPEED) events.push({ type: MoveLanded, pos: { ...st.pos } });
    st.stamina = clampF(st.stamina + STAMINA_LAND_COST * st.fallSpeed, 0, STAMINA_MAX);
    st.fallSpeed = 0;
    st.lastLandTick = tick;
  }

  // Footsteps: one event per ~96 u stride while running on the ground.
  if (st.onGround) {
    const spd = len2D(st.vel);
    if (spd > 140) {
      const p0 = (tick * spd * dt) / FOOTSTEP_STRIDE;
      const p1 = ((tick + 1) * spd * dt) / FOOTSTEP_STRIDE;
      if (Math.trunc(p1) !== Math.trunc(p0)) events.push({ type: MoveFootstep, pos: { ...st.pos } });
    }
  }
  return events;
}

// Friction (ground friction only).
function applyFriction(st: MoveState, dt: number): void {
  const speed = len(st.vel);
  if (speed < 0.1) return;
  let drop = 0;
  if (st.onGround) {
    let control = speed;
    if (control < STOP_SPEED) control = STOP_SPEED;
    drop = control * FRICTION * dt;
  }
  let newspeed = speed - drop;
  if (newspeed < 0) newspeed = 0;
  if (newspeed !== speed) st.vel = mul(st.vel, newspeed / speed);
}

// CCSGameMovement::Accelerate override with sv_accelerate_use_weapon_speed=1
// and SV_ACCELERATE_EXPONENT_TIME=0. The slow-scoped-sniper exception needs
// zoom state that movement does not carry and is omitted.
function accelerateCSGO(
  st: MoveState,
  wishdir: Vec3,
  wishspeed: number,
  accel: number,
  baseMax: number,
  ducking: boolean,
  walking: boolean,
  dt: number,
): void {
  let currentspeed = dot(st.vel, wishdir);
  const addspeed = wishspeed - currentspeed;
  if (addspeed <= 0) return;
  if (currentspeed < 0) currentspeed = 0;
  const flMaxSpeed = ACCELERATE_MIN_SCALE;
  let fAccelerationScale = Math.max(flMaxSpeed, wishspeed);
  let flGoalSpeed = fAccelerationScale;
  let flStoredAccel = accel;
  const weaponScale = Math.min(1.0, baseMax / flMaxSpeed);
  flGoalSpeed *= weaponScale;
  if (!ducking && !walking) fAccelerationScale *= weaponScale;
  if (ducking) {
    fAccelerationScale *= CROUCH_MODIFIER;
    flGoalSpeed *= CROUCH_MODIFIER;
  }
  if (walking) {
    fAccelerationScale *= WALK_MODIFIER;
    flGoalSpeed *= WALK_MODIFIER;
    if (currentspeed > flGoalSpeed - 5) {
      flStoredAccel *= clampF(1 - Math.max(0, currentspeed - (flGoalSpeed - 5)) / Math.max(0, 5), 0, 1);
    }
  }
  let accelspeed = flStoredAccel * dt * fAccelerationScale;
  if (accelspeed > addspeed) accelspeed = addspeed;
  st.vel = add(st.vel, mul(wishdir, accelspeed));
}

// CGameMovement::AirAccelerate: addspeed uses wishspeed capped at 30, while
// accelspeed scales with the uncapped wishspeed.
function airAccelerate(st: MoveState, wishdir: Vec3, wishspeed: number, accel: number, dt: number): void {
  let wishspd = wishspeed;
  if (wishspd > AIR_MAX_WISH_SPEED) wishspd = AIR_MAX_WISH_SPEED;
  const currentspeed = dot(st.vel, wishdir);
  const addspeed = wishspd - currentspeed;
  if (addspeed <= 0) return;
  let accelspeed = accel * wishspeed * dt;
  if (accelspeed > addspeed) accelspeed = addspeed;
  st.vel = add(st.vel, mul(wishdir, accelspeed));
}
