package game

import "math"

// Movement and simulation constants (Source/Hammer units, 64 Hz).
// Values follow cs_gamemovement.cpp, cs_shareddefs.cpp and movevars_shared.cpp.
const (
	TickRate                = 64
	TickDT                  = 1.0 / 64.0
	RunSpeed                = 260.0
	WalkModifier            = 0.52
	CrouchModifier          = 0.34
	Accel                   = 5.5
	AirAccel                = 12.0
	Friction                = 5.2
	StopSpeed               = 80.0
	MaxSpeed                = 320.0
	Gravity                 = 800.0
	JumpImpulse             = 301.993377
	AirMaxWishSpeed         = 30.0
	MaxVelocity             = 3500.0
	StepHeight              = 18.0
	PlayerHalfWidth         = 16.0
	StandHeight             = 72.0
	CrouchHeight            = 54.0
	StandEye                = 64.0
	CrouchEye               = 46.0
	AccelerateMinScale      = 250.0 // CS:GO Accelerate override: flMaxSpeed = 250
	BunnyJumpMaxSpeedFactor = 1.1   // BUNNYJUMP_MAX_SPEED_FACTOR

	// Stamina (sv_staminamax / STAMINA_RANGE / sv_stamina*).
	StaminaMax          = 80.0
	StaminaRange        = 100.0
	StaminaRecoveryRate = 60.0
	StaminaJumpCost     = 0.080
	StaminaLandCost     = 0.050

	// Duck handling (CS_PLAYER_DUCK_SPEED_IDEAL and Duck()).
	DuckSpeedIdeal   = 8.0
	DuckSpeedFactor  = 0.8 // ducking is slower than unducking: 6.4/s vs 8/s
	UnduckMinSpeed   = 1.5
	DuckRepeatWindow = 0.4 // sv_timebetweenducks

	// Non-jump upward velocity threshold in CategorizePosition.
	nonJumpVelocity = 140.0
	// Landing event threshold: below this fall speed the landing is silent in events.
	landEventSpeed = 50.0
	// Footstep stride length in units for MoveFootstep events.
	footstepStride = 96.0
)

// Input button bits.
const (
	BtnJump uint32 = 1 << iota
	BtnDuck
	BtnWalk
	BtnFire
	BtnAlt
	BtnReload
	BtnUse
	BtnCycleGrenade
	BtnLastWeapon
	BtnDrop
)

// Input is one tick of client movement input.
type Input struct {
	Seq     uint32
	Tick    uint32
	Forward int8
	Side    int8
	Yaw     float32
	Pitch   float32
	Buttons uint32
	Slot    uint8
}

// MoveState is the authoritative movement state of one player.
type MoveState struct {
	Pos                 Vec3
	Vel                 Vec3
	OnGround            bool
	DuckFrac            float64
	Stamina             float64
	DuckHeld            bool
	JumpHeld            bool
	LastDuckReleaseTick uint32
	LastJumpTick        uint32
	LastLandTick        uint32
	FallSpeed           float64
}

// MoveEventType identifies a movement event emitted by StepMovement.
type MoveEventType uint8

const (
	MoveFootstep MoveEventType = iota
	MoveLanded
	MoveJumped
)

// MoveEvent is a discrete movement event at a world position.
type MoveEvent struct {
	Type MoveEventType
	Pos  Vec3
}

// HullHeight returns the player hull height for a crouch fraction in [0, 1].
func HullHeight(duckFrac float64) float64 {
	f := clampF(duckFrac, 0, 1)
	return StandHeight - (StandHeight-CrouchHeight)*f
}

// EyeHeight returns the eye height above the feet for a crouch fraction in [0, 1].
func EyeHeight(duckFrac float64) float64 {
	f := clampF(duckFrac, 0, 1)
	return StandEye - (StandEye-CrouchEye)*f
}

// ForwardFromYaw returns the horizontal forward vector: yaw 0 is north (-Z)
// and positive yaw turns left (counter-clockwise seen from above).
func ForwardFromYaw(yawDeg float64) Vec3 {
	r := yawDeg * math.Pi / 180
	return Vec3{-math.Sin(r), 0, -math.Cos(r)}
}

// RightFromYaw returns the horizontal right vector for a yaw in degrees.
func RightFromYaw(yawDeg float64) Vec3 {
	r := yawDeg * math.Pi / 180
	return Vec3{math.Cos(r), 0, -math.Sin(r)}
}
