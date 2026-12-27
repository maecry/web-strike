// Movement and simulation constants (Source/Hammer units, 64 Hz).
// Mirrors internal/game/const.go.
export const TICK_RATE = 64;
export const TICK_DT = 1 / 64;
export const RUN_SPEED = 260;
export const WALK_MODIFIER = 0.52;
export const CROUCH_MODIFIER = 0.34;
export const ACCEL = 5.5;
export const AIR_ACCEL = 12;
export const FRICTION = 5.2;
export const STOP_SPEED = 80;
export const MAX_SPEED = 320;
export const GRAVITY = 800;
export const JUMP_IMPULSE = 301.993377;
export const AIR_MAX_WISH_SPEED = 30;
export const MAX_VELOCITY = 3500;
export const STEP_HEIGHT = 18;
export const PLAYER_HALF_WIDTH = 16;
export const STAND_HEIGHT = 72;
export const CROUCH_HEIGHT = 54;
export const STAND_EYE = 64;
export const CROUCH_EYE = 46;
export const ACCELERATE_MIN_SCALE = 250;
export const BUNNY_JUMP_MAX_SPEED_FACTOR = 1.1;

// Stamina (sv_staminamax / STAMINA_RANGE / sv_stamina*).
export const STAMINA_MAX = 80;
export const STAMINA_RANGE = 100;
export const STAMINA_RECOVERY_RATE = 60;
export const STAMINA_JUMP_COST = 0.08;
export const STAMINA_LAND_COST = 0.05;

// Duck handling (CS_PLAYER_DUCK_SPEED_IDEAL and Duck()).
export const DUCK_SPEED_IDEAL = 8;
export const DUCK_SPEED_FACTOR = 0.8;
export const UNDUCK_MIN_SPEED = 1.5;
export const DUCK_REPEAT_WINDOW = 0.4;

// Non-jump upward velocity threshold in CategorizePosition.
export const NON_JUMP_VELOCITY = 140;
// Landing event threshold: below this fall speed the landing is silent in events.
export const LAND_EVENT_SPEED = 50;
// Footstep stride length in units for MoveFootstep events.
export const FOOTSTEP_STRIDE = 96;

// Input button bits.
export const BtnJump = 1 << 0;
export const BtnDuck = 1 << 1;
export const BtnWalk = 1 << 2;
export const BtnFire = 1 << 3;
export const BtnAlt = 1 << 4;
export const BtnReload = 1 << 5;
export const BtnUse = 1 << 6;
export const BtnCycleGrenade = 1 << 7;
export const BtnLastWeapon = 1 << 8;
export const BtnDrop = 1 << 9;
