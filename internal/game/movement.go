package game

import "math"

func clampF(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func approachF(cur, target, step float64) float64 {
	if cur < target {
		return math.Min(cur+step, target)
	}
	return math.Max(cur-step, target)
}

// clampVelocity mirrors CheckVelocity: NaN components become 0 and every
// component is bounded by +/-MaxVelocity.
func clampVelocity(v *Vec3) {
	for _, c := range []*float64{&v.X, &v.Y, &v.Z} {
		if math.IsNaN(*c) || math.IsInf(*c, 0) {
			*c = 0
			continue
		}
		*c = clampF(*c, -MaxVelocity, MaxVelocity)
	}
}

// StepMovement advances one player tick. It ports the Kisak-Strike/CS:GO
// movement pipeline in source order:
//
//	CheckParameters (duck anti-spam, walk crop, stamina slow)
//	ReduceTimers (stamina recovery)
//	CategorizePosition / fall-velocity store
//	Duck + HandleDuckingSpeedCrop
//	FullWalkMove: StartGravity, CheckJumpButton, Friction, Accelerate/WalkMove
//	or AirMove, CategorizePosition, FinishGravity, CheckFalling
//
// The trace interface is adapted to siesta's box/ramp world (see collision.go).
func StepMovement(w *World, st *MoveState, in Input, weaponMaxSpeed float64, tick uint32, dt float64) []MoveEvent {
	if w == nil || st == nil || dt <= 0 {
		return nil
	}
	var events []MoveEvent

	baseMax := weaponMaxSpeed
	if baseMax <= 0 {
		baseMax = RunSpeed
	}
	hw := PlayerHalfWidth

	// Sanitize persistent state.
	st.Stamina = clampF(st.Stamina, 0, StaminaMax)
	st.DuckFrac = clampF(st.DuckFrac, 0, 1)
	if math.IsNaN(st.FallSpeed) || st.FallSpeed < 0 {
		st.FallSpeed = 0
	}
	clampVelocity(&st.Vel)

	// ---- CheckParameters: duck button anti-spam (DuckingEnabled) ----
	// shortcut: the 0.4 s sv_timebetweenducks window is anchored on the release
	// tick (LastDuckReleaseTick) rather than FinishDuck's m_flLastDuckTime, and
	// tick 0 doubles as the "never released" sentinel, so a release on tick 0
	// is not delayed; tick differences assume no uint32 wrap. Upgrade if duck
	// state must be rebuilt from a snapshot mid-session or a session can
	// release on tick 0 / run past 2^32 ticks.
	rawDuck := in.Buttons&BtnDuck != 0
	if rawDuck {
		if !st.DuckHeld {
			if st.LastDuckReleaseTick == 0 || float64(tick-st.LastDuckReleaseTick)*dt >= DuckRepeatWindow {
				st.DuckHeld = true
			}
		}
	} else {
		if st.DuckHeld {
			st.LastDuckReleaseTick = tick
		}
		st.DuckHeld = false
	}

	// ---- CheckParameters: walk crop and stamina slow ----
	ducking := st.DuckHeld || st.DuckFrac > 0
	// bIsWalking is the raw walk button (cs_gamemovement.cpp:1272) and drives
	// the Accelerate walking branch. CheckParameters only crops the max speed
	// once near walking speed; above that friction/accelerate bring the player
	// down naturally.
	walkPressed := in.Buttons&BtnWalk != 0 && !ducking
	maxSpeed := baseMax
	walking := walkPressed
	if walkPressed && st.Vel.Len() < baseMax*WalkModifier+25.0 {
		maxSpeed *= WalkModifier
	}
	if st.Stamina > 0 {
		scale := clampF(1-st.Stamina/StaminaRange, 0, 1)
		maxSpeed *= scale * scale
	}

	// ---- CategorizePosition (tick start) ----
	h := HullHeight(st.DuckFrac)
	if st.OnGround {
		if st.Vel.Y > nonJumpVelocity {
			st.OnGround = false
		} else if floor, ok := w.groundHeight(st.Pos, st.Pos.Y+insideEp, hw); ok && st.Pos.Y-floor <= StepHeight+insideEp {
			st.Pos.Y = floor
		} else {
			st.OnGround = false
		}
	}
	// Store downward speed before gravity/move (PlayerMove m_flFallVelocity).
	if !st.OnGround {
		st.FallSpeed = -st.Vel.Y
	}

	// ---- ReduceTimers: stamina recovery ----
	if st.Stamina > 0 {
		st.Stamina -= dt * StaminaRecoveryRate
		if st.Stamina < 0 {
			st.Stamina = 0
		}
	}

	// ---- Duck() ----
	touchingGround := st.OnGround
	canUnduck := !w.OverlapHull(st.Pos, hw, StandHeight)
	if st.DuckHeld {
		if st.DuckFrac < 1 {
			if !touchingGround {
				// FinishDuck: ducking finishes immediately in the air.
				st.DuckFrac = 1
			} else {
				st.DuckFrac = approachF(st.DuckFrac, 1, dt*DuckSpeedIdeal*DuckSpeedFactor)
			}
		}
	} else if st.DuckFrac > 0 {
		if canUnduck {
			if !touchingGround {
				// FinishUnDuck: unducking finishes immediately in the air.
				st.DuckFrac = 0
			} else {
				st.DuckFrac = approachF(st.DuckFrac, 0, dt*math.Max(UnduckMinSpeed, DuckSpeedIdeal))
			}
		} else {
			// Blocked by a low ceiling: stay fully ducked.
			st.DuckFrac = 1
		}
	}
	h = HullHeight(st.DuckFrac)
	if st.OnGround {
		st.Pos = w.depenetrate(st.Pos, hw, h, StepHeight)
	} else {
		st.Pos = w.depenetrate(st.Pos, hw, h, 0)
	}

	// ---- HandleDuckingSpeedCrop ----
	ducking = st.DuckHeld || st.DuckFrac > 0
	if ducking {
		maxSpeed *= CrouchModifier*st.DuckFrac + 1 - st.DuckFrac
	}

	// ---- Wish direction and speed ----
	// Input Forward/Side are unit fractions; the command magnitude is clamped
	// to the speed cap (diagonal movement does not exceed maxSpeed).
	fwd := ForwardFromYaw(float64(in.Yaw))
	right := RightFromYaw(float64(in.Yaw))
	fmove, smove := float64(in.Forward), float64(in.Side)
	wish := Vec3{fwd.X*fmove + right.X*smove, 0, fwd.Z*fmove + right.Z*smove}
	wishLen := wish.Len2D()
	var wishdir Vec3
	if wishLen > 0 {
		wishdir = wish.Mul(1 / wishLen)
	}
	wishFrac := math.Min(wishLen, 1)
	wishspeed := maxSpeed * wishFrac

	// ---- FullWalkMove ----
	// StartGravity.
	st.Vel.Y -= Gravity * dt * 0.5

	// CheckJumpButton.
	if in.Buttons&BtnJump != 0 {
		if !st.OnGround {
			st.JumpHeld = true // in air: no effect, don't pogo on landing
		} else if !st.JumpHeld {
			// PreventBunnyJumping (cs_gamemovement.cpp:603): crop to
			// BUNNYJUMP_MAX_SPEED_FACTOR * player->m_flMaxspeed. CCSPlayer pins
			// m_flMaxspeed at CS_PLAYER_SPEED_RUN (cs_player.cpp:1490), so the
			// Source cap is 1.1 * 260 = 286 u/s.
			maxScaled := math.Min(RunSpeed*BunnyJumpMaxSpeedFactor, MaxSpeed)
			if maxScaled > 0 {
				if spd := st.Vel.Len(); spd > maxScaled {
					st.Vel = st.Vel.Mul(maxScaled / spd)
				}
			}
			st.OnGround = false
			startz := st.Vel.Y
			if st.DuckHeld || st.DuckFrac > 0 {
				st.Vel.Y = JumpImpulse
			} else {
				st.Vel.Y += JumpImpulse
			}
			if st.Stamina > 0 {
				st.Vel.Y *= clampF(1-st.Stamina/StaminaRange, 0, 1)
			}
			// FinishGravity inside CheckJumpButton.
			st.Vel.Y -= Gravity * dt * 0.5
			clampVelocity(&st.Vel)
			outJump := st.Vel.Y - startz
			st.Stamina = clampF(st.Stamina+StaminaJumpCost*outJump, 0, StaminaMax)
			st.JumpHeld = true
			st.LastJumpTick = tick
			events = append(events, MoveEvent{Type: MoveJumped, Pos: st.Pos})
		}
	} else {
		st.JumpHeld = false
	}

	landedThisTick := false
	if st.OnGround {
		// Grounded: no vertical velocity, clear fall speed, friction.
		st.Vel.Y = 0
		st.FallSpeed = 0
		applyFriction(st, dt)

		// WalkMove: Accelerate override, then the max speed clamp.
		accelerateCSGO(st, wishdir, wishspeed, Accel, baseMax, ducking, walking, dt)
		st.Vel.Y = 0
		if l := st.Vel.Len(); l > maxSpeed && l > 0 {
			st.Vel = st.Vel.Mul(maxSpeed / l)
		}
		if spd := st.Vel.Len(); spd < 1.0 {
			st.Vel.X, st.Vel.Z = 0, 0
		}

		// Horizontal move with step tolerance; floor snap below handles steps,
		// ramps and step-downs (Source WalkMove + StepMove + StayOnGround).
		// Hitting an axis-aligned wall clips that velocity component (Source
		// ClipVelocity against the wall plane).
		var bx, bz bool
		st.Pos, bx, bz = w.moveHorizontal(st.Pos, st.Vel.X*dt, st.Vel.Z*dt, hw, h, StepHeight)
		if bx {
			st.Vel.X = 0
		}
		if bz {
			st.Vel.Z = 0
		}
		if floor, ok := w.groundHeight(st.Pos, st.Pos.Y+StepHeight, hw); ok && floor >= st.Pos.Y-StepHeight-insideEp {
			st.Pos.Y = floor
		} else {
			// Walked off an edge taller than step height.
			st.OnGround = false
		}
	} else {
		// AirMove: air accelerate, then swept 3D translation.
		airAccelerate(st, wishdir, wishspeed, AirAccel, dt)

		var bx, bz bool
		st.Pos, bx, bz = w.moveHorizontal(st.Pos, st.Vel.X*dt, st.Vel.Z*dt, hw, h, 0)
		if bx {
			st.Vel.X = 0
		}
		if bz {
			st.Vel.Z = 0
		}
		if st.Vel.Y > 0 {
			newY := st.Pos.Y + st.Vel.Y*dt
			if ceil, ok := w.ceilingHeight(st.Pos, hw, st.Pos.Y); ok && newY+h > ceil {
				// A ceiling lower than the hull height must stop the jump at the
				// current feet height instead of pushing the player underground.
				newY = math.Max(st.Pos.Y, ceil-h)
				st.Vel.Y = 0
			}
			st.Pos.Y = newY
		} else {
			newY := st.Pos.Y + st.Vel.Y*dt
			if floor, ok := w.groundHeight(st.Pos, st.Pos.Y+insideEp, hw); ok && newY <= floor {
				st.Pos.Y = floor
				st.Vel.Y = 0
				st.OnGround = true
				landedThisTick = true
			} else {
				st.Pos.Y = newY
			}
		}
	}

	// CategorizePosition after the move.
	if !st.OnGround && !landedThisTick {
		if floor, ok := w.groundHeight(st.Pos, st.Pos.Y+insideEp, hw); ok && st.Vel.Y <= 0 && st.Pos.Y-floor <= 2.0+insideEp {
			st.Pos.Y = floor
			st.OnGround = true
			st.Vel.Y = 0
		}
	}

	// FinishGravity.
	st.Vel.Y -= Gravity * dt * 0.5
	clampVelocity(&st.Vel)
	if st.OnGround {
		st.Vel.Y = 0
	}

	// CheckFalling / OnLand.
	if st.OnGround && st.FallSpeed > 0 {
		if st.FallSpeed >= landEventSpeed {
			events = append(events, MoveEvent{Type: MoveLanded, Pos: st.Pos})
		}
		st.Stamina = clampF(st.Stamina+StaminaLandCost*st.FallSpeed, 0, StaminaMax)
		st.FallSpeed = 0
		st.LastLandTick = tick
	}

	// Footsteps: one event per ~96 u stride while running on the ground.
	if st.OnGround {
		if spd := st.Vel.Len2D(); spd > 140 {
			p0 := float64(tick) * spd * dt / footstepStride
			p1 := float64(tick+1) * spd * dt / footstepStride
			if int(p1) != int(p0) {
				events = append(events, MoveEvent{Type: MoveFootstep, Pos: st.Pos})
			}
		}
	}
	return events
}

// applyFriction is CGameMovement::Friction (ground friction only).
func applyFriction(st *MoveState, dt float64) {
	speed := st.Vel.Len()
	if speed < 0.1 {
		return
	}
	drop := 0.0
	if st.OnGround {
		control := speed
		if control < StopSpeed {
			control = StopSpeed
		}
		drop = control * Friction * dt
	}
	newspeed := speed - drop
	if newspeed < 0 {
		newspeed = 0
	}
	if newspeed != speed {
		st.Vel = st.Vel.Mul(newspeed / speed)
	}
}

// accelerateCSGO is the CCSGameMovement::Accelerate override with
// sv_accelerate_use_weapon_speed = 1 and SV_ACCELERATE_EXPONENT_TIME = 0.
// The slow-scoped-sniper exception needs zoom state that movement does not
// carry and is omitted.
func accelerateCSGO(st *MoveState, wishdir Vec3, wishspeed, accel, baseMax float64, ducking, walking bool, dt float64) {
	currentspeed := st.Vel.Dot(wishdir)
	addspeed := wishspeed - currentspeed
	if addspeed <= 0 {
		return
	}
	if currentspeed < 0 {
		currentspeed = 0
	}
	flMaxSpeed := AccelerateMinScale
	fAccelerationScale := math.Max(flMaxSpeed, wishspeed)
	flGoalSpeed := fAccelerationScale
	flStoredAccel := accel
	weaponScale := math.Min(1.0, baseMax/flMaxSpeed)
	flGoalSpeed *= weaponScale
	if !ducking && !walking {
		fAccelerationScale *= weaponScale
	}
	if ducking {
		fAccelerationScale *= CrouchModifier
		flGoalSpeed *= CrouchModifier
	}
	if walking {
		fAccelerationScale *= WalkModifier
		flGoalSpeed *= WalkModifier
		if currentspeed > flGoalSpeed-5 {
			flStoredAccel *= clampF(1-(math.Max(0, currentspeed-(flGoalSpeed-5))/math.Max(0, 5)), 0, 1)
		}
	}
	accelspeed := flStoredAccel * dt * fAccelerationScale
	if accelspeed > addspeed {
		accelspeed = addspeed
	}
	st.Vel = st.Vel.Add(wishdir.Mul(accelspeed))
}

// airAccelerate is CGameMovement::AirAccelerate: addspeed uses wishspeed capped
// at AirMaxWishSpeed (30), while accelspeed scales with the uncapped wishspeed.
func airAccelerate(st *MoveState, wishdir Vec3, wishspeed, accel, dt float64) {
	wishspd := wishspeed
	if wishspd > AirMaxWishSpeed {
		wishspd = AirMaxWishSpeed
	}
	currentspeed := st.Vel.Dot(wishdir)
	addspeed := wishspd - currentspeed
	if addspeed <= 0 {
		return
	}
	accelspeed := accel * wishspeed * dt
	if accelspeed > addspeed {
		accelspeed = addspeed
	}
	st.Vel = st.Vel.Add(wishdir.Mul(accelspeed))
}
