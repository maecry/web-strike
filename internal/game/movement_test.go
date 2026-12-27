package game

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"testing"
)

// flatCourse builds the synthetic movement test map: a 4000x4000 floor at y=0,
// an 18 u step box, a 24 u block, a 36 u ramp along +x with a top platform and
// a floating 60 u-clearance ceiling box. Features sit in separate z lanes.
func flatCourse() (*MapData, *World) {
	m := &MapData{
		Version: 1,
		Name:    "flat_course",
		Solids: []Solid{
			{ID: "floor", Kind: "box", Min: Vec3{-2000, -48, -2000}, Max: Vec3{2000, 0, 2000}, Material: "sand_floor"},
			{ID: "step18", Kind: "box", Min: Vec3{300, 0, -100}, Max: Vec3{420, 18, 100}, Material: "stone_wall"},
			{ID: "block24", Kind: "box", Min: Vec3{600, 0, -100}, Max: Vec3{720, 24, 100}, Material: "stone_wall"},
			{ID: "ramp", Kind: "ramp", Min: Vec3{900, 0, -400}, Max: Vec3{1300, 36, -200}, Axis: "x", YMin: 0, YMax: 36, Material: "sand_floor"},
			{ID: "ramp_top", Kind: "box", Min: Vec3{1300, 0, -400}, Max: Vec3{1700, 36, -200}, Material: "sand_floor"},
			{ID: "low_ceiling", Kind: "box", Min: Vec3{0, 60, -700}, Max: Vec3{400, 96, -500}, Material: "stone_wall"},
		},
	}
	w, err := buildWorld(m)
	if err != nil {
		panic(err)
	}
	return m, w
}

const yawEast = 270.0

func testInput(tick int, yaw float64, fwd, side int8, buttons uint32) Input {
	return Input{Seq: uint32(tick), Tick: uint32(tick), Forward: fwd, Side: side, Yaw: float32(yaw), Buttons: buttons}
}

func runTicks(w *World, st *MoveState, weaponSpeed float64, ticks int, in func(tick int) Input) []MoveEvent {
	var all []MoveEvent
	for i := 0; i < ticks; i++ {
		all = append(all, StepMovement(w, st, in(i), weaponSpeed, uint32(i), TickDT)...)
	}
	return all
}

func TestRunWalkCrouchWeaponSpeeds(t *testing.T) {
	_, w := flatCourse()
	cases := []struct {
		name    string
		buttons uint32
		weapon  float64
		want    float64
	}{
		{"run", 0, 260, 260},
		{"walk", BtnWalk, 260, 135.2},
		{"crouch", BtnDuck, 260, 88.4},
		{"blade", 0, 250, 250},
		{"marauder", 0, 215, 215},
		{"titan", 0, 200, 200},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			st := MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
			runTicks(w, &st, c.weapon, 320, func(i int) Input {
				return testInput(i, yawEast, 1, 0, c.buttons)
			})
			if c.buttons == BtnDuck && st.DuckFrac != 1 {
				t.Fatalf("DuckFrac = %v, want 1", st.DuckFrac)
			}
			if got := st.Vel.Len2D(); math.Abs(got-c.want) > 1 {
				t.Errorf("speed = %.3f, want %.1f +/- 1", got, c.want)
			}
		})
	}
	t.Run("run_then_walk", func(t *testing.T) {
		// 1 s run at 260, then 2.5 s holding BtnWalk must decelerate to 135.2.
		st := MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
		runTicks(w, &st, 260, 64, func(i int) Input { return testInput(i, yawEast, 1, 0, 0) })
		if got := st.Vel.Len2D(); math.Abs(got-260) > 1 {
			t.Fatalf("run speed = %.3f, want 260", got)
		}
		runTicks(w, &st, 260, 160, func(i int) Input { return testInput(i+64, yawEast, 1, 0, BtnWalk) })
		if got := st.Vel.Len2D(); math.Abs(got-135.2) > 1 {
			t.Errorf("speed after 2.5 s of walk from run = %.3f, want 135.2 +/- 1", got)
		}
	})
}

func TestCounterStrafeStopsFast(t *testing.T) {
	_, w := flatCourse()
	st := MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	runTicks(w, &st, 260, 64, func(i int) Input { return testInput(i, yawEast, 1, 0, 0) })
	runEnd := st.Pos
	maxEast := runEnd.X
	stopTicks := -1
	for i := 0; i < 32 && stopTicks < 0; i++ {
		// Hold the opposite (west) direction until horizontal speed drops below 20.
		StepMovement(w, &st, testInput(64+i, 90, 1, 0, 0), 260, uint32(64+i), TickDT)
		if st.Pos.X > maxEast {
			maxEast = st.Pos.X
		}
		if st.Vel.Len2D() < 20 {
			stopTicks = i + 1
		}
	}
	if stopTicks < 0 || float64(stopTicks)*TickDT > 0.3 {
		t.Fatalf("speed did not drop below 20 within 0.3 s (stopTicks=%d, speed=%.2f)", stopTicks, st.Vel.Len2D())
	}
	// Release the key after stopping and let friction settle; total return drift
	// from the furthest east point must stay below 30 u.
	runTicks(w, &st, 260, 40, func(i int) Input { return testInput(100+i, 90, 0, 0, 0) })
	drift := maxEast - st.Pos.X
	if drift < 0 {
		drift = 0
	}
	if drift > 30 {
		t.Errorf("reverse drift after counter-strafe = %.2f u, want < 30", drift)
	}
	if st.Vel.Len2D() > 0.1 {
		t.Errorf("still sliding after release: speed %.3f", st.Vel.Len2D())
	}
}

func TestJumpApexAndAirStrafe(t *testing.T) {
	_, w := flatCourse()
	// Standing jump apex. Faithful CS:GO ordering (StartGravity, jump,
	// FinishGravity in CheckJumpButton, move, FinishGravity) gives ~54.65 u.
	st := MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	apex := 0.0
	landed := false
	var jumpEvents, landEvents int
	for i := 0; i < 120; i++ {
		ev := StepMovement(w, &st, testInput(i, yawEast, 0, 0, BtnJump), 260, uint32(i), TickDT)
		if st.Pos.Y > apex {
			apex = st.Pos.Y
		}
		for _, e := range ev {
			switch e.Type {
			case MoveJumped:
				jumpEvents++
			case MoveLanded:
				landEvents++
				landed = true
			}
		}
	}
	if !landed {
		t.Fatal("jump never landed")
	}
	if jumpEvents != 1 {
		t.Errorf("jump events = %d, want 1 (holding jump must not pogo)", jumpEvents)
	}
	if landEvents != 1 {
		t.Errorf("land events = %d, want 1", landEvents)
	}
	if apex < 53.0 || apex > 56.0 {
		t.Errorf("standing jump apex = %.3f u, want CS:GO discrete apex ~54.65 (53..56)", apex)
	}

	// Forward only in air must not add horizontal speed beyond run speed.
	st = MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	for i := 0; i < 64; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 1, 0, 0), 260, uint32(i), TickDT)
	}
	maxAirFwd := 0.0
	leftGround := false
	for i := 64; i < 140; i++ {
		b := uint32(0)
		if i == 64 {
			b = BtnJump
		}
		StepMovement(w, &st, testInput(i, yawEast, 1, 0, b), 260, uint32(i), TickDT)
		if !st.OnGround {
			leftGround = true
		}
		if leftGround && !st.OnGround && st.Vel.Len2D() > maxAirFwd {
			maxAirFwd = st.Vel.Len2D()
		}
	}
	if !leftGround {
		t.Fatal("jump did not leave ground")
	}
	if maxAirFwd > 260.5 {
		t.Errorf("forward-only air speed = %.3f, want <= 260", maxAirFwd)
	}

	// Forward+right plus a leftward yaw turn while airborne (air-strafing):
	// start moving east, jump, face north, hold forward+right and turn left.
	st = MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	for i := 0; i < 40; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 1, 0, 0), 260, uint32(i), TickDT)
	}
	maxAirStrafe := 0.0
	crossedYaw := false
	for i := 40; i < 140; i++ {
		in := testInput(i, yawEast, 1, 0, 0)
		switch {
		case i < 42:
			in.Buttons = BtnJump
		case i < 110:
			in.Yaw = float32((i - 42) * 2.0)
			in.Side = 1
		case i == 110:
			in.Forward, in.Side, in.Yaw = 0, 0, 0
		default:
			in.Forward, in.Side, in.Yaw = 0, 0, 0
		}
		StepMovement(w, &st, in, 260, uint32(i), TickDT)
		if i >= 42 && !st.OnGround {
			sp := st.Vel.Len2D()
			if sp > maxAirStrafe {
				maxAirStrafe = sp
			}
			if in.Yaw > 45 {
				crossedYaw = true
			}
		}
	}
	if !crossedYaw {
		t.Fatal("air-strafe turn did not run")
	}
	if maxAirStrafe < 280 {
		t.Errorf("air-strafe max speed = %.2f, want > 280 (speed gain over 260 run)", maxAirStrafe)
	}
}

func TestPreventBunnyJumpingAndDuckJump(t *testing.T) {
	_, w := flatCourse()
	// PreventBunnyJumping: jumping above 1.1x run speed crops to 286 (Source
	// BUNNYJUMP_MAX_SPEED_FACTOR * player->m_flMaxspeed), not 1.0x run speed.
	capSpeed := RunSpeed * BunnyJumpMaxSpeedFactor
	st := MoveState{Pos: Vec3{0, 0, 1000}, Vel: Vec3{capSpeed + 40, 0, 0}, OnGround: true}
	StepMovement(w, &st, testInput(0, yawEast, 0, 0, BtnJump), 260, 0, TickDT)
	got := st.Vel.Len2D()
	// StartGravity has already subtracted 0.5*g*dt from vel.Y, and Source crops
	// the full 3D velocity length, so horizontal speed lands a hair under 286.
	if math.Abs(got-capSpeed) > 0.2 {
		t.Errorf("bunny-jump crop = %.3f, want ~%.1f (1.1x run speed)", got, capSpeed)
	}
	if math.Abs(got-RunSpeed) < 10 {
		t.Errorf("bunny-jump crop = %.3f looks like 1.0x run speed (%.0f), want 1.1x", got, RunSpeed)
	}
	if got > MaxSpeed {
		t.Errorf("bunny-jump crop = %.3f exceeds MaxSpeed %.0f", got, MaxSpeed)
	}
	// Below the cap the crop must not change (boost) speed.
	st = MoveState{Pos: Vec3{0, 0, 1000}, Vel: Vec3{RunSpeed + 10, 0, 0}, OnGround: true}
	StepMovement(w, &st, testInput(0, yawEast, 0, 0, BtnJump), 260, 0, TickDT)
	if got := st.Vel.Len2D(); math.Abs(got-(RunSpeed+10)) > 0.05 {
		t.Errorf("jump below bunny cap changed speed to %.3f, want %.1f", got, RunSpeed+10)
	}

	// Duck-jump: Source allows jumping while in the unduck transition
	// (CheckJumpButton has no duck-transition block).
	st = MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	tick := 0
	for ; tick < 30; tick++ {
		StepMovement(w, &st, testInput(tick, yawEast, 0, 0, BtnDuck), 260, uint32(tick), TickDT)
	}
	if st.DuckFrac != 1 {
		t.Fatalf("setup: DuckFrac = %.3f, want 1", st.DuckFrac)
	}
	StepMovement(w, &st, testInput(tick, yawEast, 0, 0, 0), 260, uint32(tick), TickDT)
	tick++
	if st.DuckFrac <= 0.75 {
		t.Fatalf("setup: expected to still be in early unduck, DuckFrac = %.3f", st.DuckFrac)
	}
	ev := StepMovement(w, &st, testInput(tick, yawEast, 0, 0, BtnJump), 260, uint32(tick), TickDT)
	jumped := false
	for _, e := range ev {
		if e.Type == MoveJumped {
			jumped = true
		}
	}
	if !jumped || st.OnGround || st.Vel.Y <= 0 {
		t.Errorf("jump during unduck transition was refused (jumped=%v onGround=%v vy=%.2f)", jumped, st.OnGround, st.Vel.Y)
	}
}

func TestCrouchHeadroomAndTransition(t *testing.T) {
	_, w := flatCourse()
	st := MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	for i := 0; i < 5; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 0, 0, BtnDuck), 260, uint32(i), TickDT)
	}
	if st.DuckFrac <= 0.2 || st.DuckFrac >= 0.9 {
		t.Errorf("DuckFrac after 5 ticks = %.3f, want partial crouch", st.DuckFrac)
	}
	if h := HullHeight(st.DuckFrac); math.Abs(h-(StandHeight-(StandHeight-CrouchHeight)*st.DuckFrac)) > 1e-9 || h >= StandHeight || h <= CrouchHeight {
		t.Errorf("HullHeight(%.3f) = %.2f, want interpolated between 54 and 72", st.DuckFrac, h)
	}
	if e := EyeHeight(st.DuckFrac); math.Abs(e-(StandEye-(StandEye-CrouchEye)*st.DuckFrac)) > 1e-9 || e >= StandEye || e <= CrouchEye {
		t.Errorf("EyeHeight(%.3f) = %.2f, want interpolated between 46 and 64", st.DuckFrac, e)
	}
	for i := 5; i < 13; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 0, 0, BtnDuck), 260, uint32(i), TickDT)
	}
	if st.DuckFrac != 1 || HullHeight(1) != CrouchHeight || EyeHeight(1) != CrouchEye {
		t.Errorf("crouch not complete by 0.2 s: DuckFrac=%.3f hull=%.2f eye=%.2f", st.DuckFrac, HullHeight(st.DuckFrac), EyeHeight(st.DuckFrac))
	}
	for i := 13; i < 26; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 0, 0, 0), 260, uint32(i), TickDT)
	}
	if st.DuckFrac != 0 || HullHeight(0) != StandHeight || EyeHeight(0) != StandEye {
		t.Errorf("uncrouch not complete: DuckFrac=%.3f hull=%.2f eye=%.2f", st.DuckFrac, HullHeight(st.DuckFrac), EyeHeight(st.DuckFrac))
	}

	// Under the 60 u ceiling (x 0..400, z -700..-500) a standing hull cannot fit.
	under := Vec3{100, 0, -600}
	if !w.OverlapHull(under, PlayerHalfWidth, StandHeight) {
		t.Fatal("test setup: standing hull should not fit under 60 u ceiling")
	}
	st = MoveState{Pos: Vec3{360, 0, -600}, OnGround: true, DuckFrac: 1}
	// Releasing duck under the ceiling is blocked.
	for i := 0; i < 60; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 0, 0, 0), 260, uint32(i), TickDT)
	}
	if st.DuckFrac != 1 {
		t.Fatalf("uncrouched under 60 u ceiling: DuckFrac=%.3f", st.DuckFrac)
	}
	// Walking east out from under the ceiling: still crouched while blocked,
	// then uncrouches once the hull clears it.
	uncrouchTick := -1
	for i := 60; i < 200; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 1, 0, 0), 260, uint32(i), TickDT)
		if st.Pos.X-PlayerHalfWidth < 400 && st.DuckFrac != 1 {
			t.Fatalf("tick %d: uncrouched while still under ceiling (x=%.2f DuckFrac=%.3f)", i, st.Pos.X, st.DuckFrac)
		}
		if uncrouchTick < 0 && st.DuckFrac < 1 {
			uncrouchTick = i
		}
		if uncrouchTick >= 0 && i-uncrouchTick > 10 && st.DuckFrac != 0 {
			t.Fatalf("tick %d: uncrouch did not finish after leaving ceiling (DuckFrac=%.3f)", i, st.DuckFrac)
		}
	}
	if uncrouchTick < 0 {
		t.Fatal("never uncrouched after walking out")
	}
	if st.DuckFrac != 0 || HullHeight(st.DuckFrac) != StandHeight {
		t.Errorf("final DuckFrac = %.3f, want 0", st.DuckFrac)
	}
}

func TestStepUpRampAndBlockedStep(t *testing.T) {
	_, w := flatCourse()
	// 18 u step climbs without jumping, then the 24 u block stops the player.
	st := MoveState{Pos: Vec3{0, 0, 0}, OnGround: true}
	reachedStepTop := false
	for i := 0; i < 220; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 1, 0, 0), 260, uint32(i), TickDT)
		if st.Pos.X > 330 && st.Pos.X < 430 {
			if math.Abs(st.Pos.Y-18) > 0.01 {
				t.Fatalf("on step top at x=%.2f: y=%.3f, want 18", st.Pos.X, st.Pos.Y)
			}
			reachedStepTop = true
		}
		if !st.OnGround {
			t.Fatalf("left ground while walking over step at x=%.2f y=%.2f", st.Pos.X, st.Pos.Y)
		}
	}
	if !reachedStepTop {
		t.Error("never stepped onto the 18 u box")
	}
	if st.Pos.Y > 0.01 {
		t.Errorf("after step, y=%.2f, want back on grade 0", st.Pos.Y)
	}
	if st.Pos.X > 600-PlayerHalfWidth+0.5 {
		t.Errorf("walked into/past the 24 u block: x=%.2f, want <= %.1f", st.Pos.X, 600-PlayerHalfWidth)
	}
	if st.Pos.X < 600-PlayerHalfWidth-2 {
		t.Errorf("stopped short of the 24 u block: x=%.2f", st.Pos.X)
	}

	// Ramp up to the 36 u platform: stays grounded, raises smoothly.
	st = MoveState{Pos: Vec3{850, 0, -300}, OnGround: true}
	prevY := st.Pos.Y
	reachedTop := false
	for i := 0; i < 200; i++ {
		StepMovement(w, &st, testInput(i, yawEast, 1, 0, 0), 260, uint32(i), TickDT)
		if !st.OnGround {
			t.Fatalf("ramp tick %d: left ground at x=%.2f y=%.3f", i, st.Pos.X, st.Pos.Y)
		}
		if st.Pos.X > 900 && st.Pos.X < 1300 {
			if st.Pos.Y < prevY-1e-6 {
				t.Fatalf("ramp tick %d: y decreased %.3f -> %.3f", i, prevY, st.Pos.Y)
			}
			if st.Pos.Y-prevY > StepHeight {
				t.Fatalf("ramp tick %d: y jumped %.3f -> %.3f", i, prevY, st.Pos.Y)
			}
		}
		prevY = st.Pos.Y
		if st.Pos.X > 1320 {
			reachedTop = true
			break
		}
	}
	if !reachedTop {
		t.Fatalf("did not reach ramp top: x=%.2f", st.Pos.X)
	}
	if math.Abs(st.Pos.Y-36) > 0.01 {
		t.Errorf("ramp top y = %.3f, want 36", st.Pos.Y)
	}

	// No tunneling through a 24 u obstacle at max velocity (airborne sweep).
	_, w2 := flatCourse()
	st = MoveState{Pos: Vec3{500, 1, 0}, Vel: Vec3{3500, 0, 0}, OnGround: false}
	for i := 0; i < 8; i++ {
		StepMovement(w2, &st, testInput(i, yawEast, 0, 0, 0), 260, uint32(i), TickDT)
	}
	if st.Pos.X > 600-PlayerHalfWidth+0.5 {
		t.Errorf("tunneled through 24 u block at 3500 u/s: x=%.2f", st.Pos.X)
	}
}

func TestStaminaAndDuckRepeatWindow(t *testing.T) {
	_, w := flatCourse()
	// Recovery 60/s and clamp to [0, 80].
	st := MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true, Stamina: 80}
	runTicks(w, &st, 260, 64, func(i int) Input { return testInput(i, yawEast, 0, 0, 0) })
	if math.Abs(st.Stamina-20) > 0.5 {
		t.Errorf("stamina after 1 s = %.2f, want ~20", st.Stamina)
	}
	runTicks(w, &st, 260, 64, func(i int) Input { return testInput(i+64, yawEast, 0, 0, 0) })
	if st.Stamina != 0 {
		t.Errorf("stamina after 2 s = %.2f, want 0", st.Stamina)
	}
	st = MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true, Stamina: 500}
	StepMovement(w, &st, testInput(0, yawEast, 0, 0, 0), 260, 0, TickDT)
	if st.Stamina > 80 || st.Stamina < 79 {
		t.Errorf("stamina not clamped to <= 80: %.2f", st.Stamina)
	}

	// Repeated jumps: apex drops as stamina grows; stamina stays clamped.
	st = MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	tick := 0
	var apexes [3]float64
	for j := 0; j < 3; j++ {
		// press and hold jump until landed
		pressed := false
		for {
			b := uint32(0)
			if !pressed {
				b = BtnJump
				pressed = true
			}
			StepMovement(w, &st, testInput(tick, yawEast, 0, 0, b), 260, uint32(tick), TickDT)
			if st.Pos.Y > apexes[j] {
				apexes[j] = st.Pos.Y
			}
			tick++
			if st.OnGround && tick > 5 {
				if st.Stamina < 0 || st.Stamina > 80 {
					t.Fatalf("stamina out of range: %.2f", st.Stamina)
				}
				// release jump for one tick so the next tick can jump again
				StepMovement(w, &st, testInput(tick, yawEast, 0, 0, 0), 260, uint32(tick), TickDT)
				tick++
				break
			}
		}
	}
	if apexes[0] < 53 || apexes[0] > 56 {
		t.Errorf("first jump apex = %.2f, want ~54.65", apexes[0])
	}
	if apexes[1] > apexes[0]-5 {
		t.Errorf("second jump apex = %.2f, want at least 5 u below first (%.2f)", apexes[1], apexes[0])
	}
	if apexes[2] > apexes[0]-5 {
		t.Errorf("third jump apex = %.2f, want at least 5 u below first (%.2f)", apexes[2], apexes[0])
	}

	// Duck repeat window: a press within 0.4 s of release is ignored (the
	// player finishes uncrouching) until the window elapses while held.
	st = MoveState{Pos: Vec3{0, 0, 1000}, OnGround: true}
	tick = 0
	for ; tick < 30; tick++ {
		StepMovement(w, &st, testInput(tick, yawEast, 0, 0, BtnDuck), 260, uint32(tick), TickDT)
	}
	if st.DuckFrac != 1 {
		t.Fatalf("setup: not fully ducked (DuckFrac=%.3f)", st.DuckFrac)
	}
	releaseTick := tick
	for ; tick < releaseTick+6; tick++ {
		StepMovement(w, &st, testInput(tick, yawEast, 0, 0, 0), 260, uint32(tick), TickDT)
	}
	// Press again well inside the 0.4 s window and keep holding.
	seenZero := false
	for ; tick < releaseTick+60; tick++ {
		StepMovement(w, &st, testInput(tick, yawEast, 0, 0, BtnDuck), 260, uint32(tick), TickDT)
		sinceRelease := float64(tick-releaseTick) * TickDT
		if sinceRelease < DuckRepeatWindow-2*TickDT && st.DuckFrac > 0.75 {
			t.Fatalf("tick %d (%.3f s after release): suppressed duck press treated as fresh (DuckFrac=%.3f)", tick, sinceRelease, st.DuckFrac)
		}
		if st.DuckFrac == 0 {
			seenZero = true
		}
	}
	if !seenZero {
		t.Error("duck press inside the 0.4 s window restarted crouching instead of letting the player stand")
	}
	if st.DuckFrac != 1 {
		t.Errorf("held duck was not recognized after the 0.4 s window: DuckFrac=%.3f", st.DuckFrac)
	}
}

func TestMovementVectors(t *testing.T) {
	const rel = "../../shared/testdata/movement_vectors.json"
	if os.Getenv("UPDATE_VECTORS") == "1" {
		m, _ := flatCourse()
		fx := vectorFile{Map: *m, Cases: vectorCases()}
		for i := range fx.Cases {
			w, err := buildWorld(&fx.Map)
			if err != nil {
				t.Fatal(err)
			}
			fx.Cases[i].Expect = runVectorCase(w, fx.Cases[i])
		}
		b, err := json.MarshalIndent(fx, "", " ")
		if err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Dir(rel), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(rel, append(b, '\n'), 0o644); err != nil {
			t.Fatal(err)
		}
		t.Logf("wrote %s (%d cases, %d bytes)", rel, len(fx.Cases), len(b))
		return
	}
	b, err := os.ReadFile(rel)
	if err != nil {
		t.Fatalf("read fixture: %v", err)
	}
	var fx vectorFile
	if err := json.Unmarshal(b, &fx); err != nil {
		t.Fatalf("parse fixture: %v", err)
	}
	w, err := buildWorld(&fx.Map)
	if err != nil {
		t.Fatalf("fixture map: %v", err)
	}
	if len(fx.Cases) < 11 {
		t.Fatalf("fixture has %d cases, want >= 11", len(fx.Cases))
	}
	for _, c := range fx.Cases {
		got := runVectorCase(w, c)
		exp := c.Expect
		if got.Pos.Distance(exp.Pos) > 1e-3 {
			t.Errorf("%s: pos = %+v, want %+v", c.Name, got.Pos, exp.Pos)
		}
		if got.Vel.Distance(exp.Vel) > 1e-3 {
			t.Errorf("%s: vel = %+v, want %+v", c.Name, got.Vel, exp.Vel)
		}
		if got.OnGround != exp.OnGround {
			t.Errorf("%s: onGround = %v, want %v", c.Name, got.OnGround, exp.OnGround)
		}
		if math.Abs(got.DuckFrac-exp.DuckFrac) > 1e-6 {
			t.Errorf("%s: duckFrac = %v, want %v", c.Name, got.DuckFrac, exp.DuckFrac)
		}
		if math.Abs(got.Stamina-exp.Stamina) > 1e-5 {
			t.Errorf("%s: stamina = %v, want %v", c.Name, got.Stamina, exp.Stamina)
		}
		for _, ev := range []string{"footstep", "landed", "jumped"} {
			gotCount, okGot := got.Events[ev]
			wantCount, okWant := exp.Events[ev]
			if !okGot || !okWant {
				t.Errorf("%s: event key %q missing from fixture (got present=%v, want present=%v)", c.Name, ev, okGot, okWant)
				continue
			}
			if gotCount != wantCount {
				t.Errorf("%s: %s events = %d, want %d", c.Name, ev, gotCount, wantCount)
			}
		}
	}
}

type vectorSpan struct {
	From    int     `json:"from"`
	To      int     `json:"to"`
	Forward int8    `json:"forward"`
	Side    int8    `json:"side"`
	Yaw     float32 `json:"yaw"`
	Pitch   float32 `json:"pitch"`
	Buttons uint32  `json:"buttons"`
}

type vectorCase struct {
	Name        string       `json:"name"`
	Spawn       Vec3         `json:"spawn"`
	OnGround    bool         `json:"onGround"`
	DuckFrac    float64      `json:"duckFrac"`
	Yaw         float32      `json:"yaw"`
	WeaponSpeed float64      `json:"weaponSpeed"`
	Ticks       int          `json:"ticks"`
	Inputs      []vectorSpan `json:"inputs"`
	Expect      vectorExpect `json:"expect"`
}

type vectorExpect struct {
	Pos      Vec3           `json:"pos"`
	Vel      Vec3           `json:"vel"`
	OnGround bool           `json:"onGround"`
	DuckFrac float64        `json:"duckFrac"`
	Stamina  float64        `json:"stamina"`
	Events   map[string]int `json:"events"`
}

type vectorFile struct {
	Map   MapData      `json:"map"`
	Cases []vectorCase `json:"cases"`
}

func runVectorCase(w *World, c vectorCase) vectorExpect {
	st := MoveState{Pos: c.Spawn, OnGround: c.OnGround, DuckFrac: c.DuckFrac}
	counts := map[string]int{"footstep": 0, "landed": 0, "jumped": 0}
	for i := 0; i < c.Ticks; i++ {
		in := Input{Seq: uint32(i), Tick: uint32(i), Yaw: c.Yaw}
		for _, s := range c.Inputs {
			if i >= s.From && i < s.To {
				in.Forward, in.Side, in.Yaw, in.Pitch, in.Buttons = s.Forward, s.Side, s.Yaw, s.Pitch, s.Buttons
			}
		}
		for _, e := range StepMovement(w, &st, in, c.WeaponSpeed, uint32(i), TickDT) {
			switch e.Type {
			case MoveFootstep:
				counts["footstep"]++
			case MoveLanded:
				counts["landed"]++
			case MoveJumped:
				counts["jumped"]++
			}
		}
	}
	return vectorExpect{
		Pos: st.Pos, Vel: st.Vel, OnGround: st.OnGround, DuckFrac: st.DuckFrac, Stamina: st.Stamina, Events: counts,
	}
}

func vectorCases() []vectorCase {
	east := float32(yawEast)
	sp := func(from, to int, fwd, side int8, yaw float32, buttons uint32) vectorSpan {
		return vectorSpan{From: from, To: to, Forward: fwd, Side: side, Yaw: yaw, Buttons: buttons}
	}
	cases := []vectorCase{
		{Name: "run", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 150,
			Inputs: []vectorSpan{sp(0, 150, 1, 0, east, 0)}},
		{Name: "walk", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 150,
			Inputs: []vectorSpan{sp(0, 150, 1, 0, east, BtnWalk)}},
		{Name: "walk_from_run", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 200,
			Inputs: []vectorSpan{
				sp(0, 64, 1, 0, east, 0),
				sp(64, 200, 1, 0, east, BtnWalk),
			}},
		{Name: "crouch", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 150,
			Inputs: []vectorSpan{sp(0, 150, 1, 0, east, BtnDuck)}},
		{Name: "weapon_215", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 215, Ticks: 150,
			Inputs: []vectorSpan{sp(0, 150, 1, 0, east, 0)}},
		{Name: "weapon_200", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 200, Ticks: 150,
			Inputs: []vectorSpan{sp(0, 150, 1, 0, east, 0)}},
		{Name: "counter_strafe", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 140,
			Inputs: []vectorSpan{
				sp(0, 64, 1, 0, east, 0),
				sp(64, 76, 1, 0, 90, 0),
				sp(76, 140, 0, 0, 90, 0),
			}},
		{Name: "jump", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 110,
			Inputs: []vectorSpan{
				sp(0, 10, 1, 0, east, 0),
				sp(10, 12, 1, 0, east, BtnJump),
				sp(12, 110, 1, 0, east, 0),
			}},
		{Name: "air_strafe", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 140,
			Inputs: airStrafeInputs(east)},
		{Name: "step_up", Spawn: Vec3{0, 0, 0}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 200,
			Inputs: []vectorSpan{sp(0, 200, 1, 0, east, 0)}},
		{Name: "ramp", Spawn: Vec3{850, 0, -300}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 170,
			Inputs: []vectorSpan{sp(0, 170, 1, 0, east, 0)}},
		{Name: "low_ceiling", Spawn: Vec3{360, 0, -600}, OnGround: true, DuckFrac: 1, Yaw: east, WeaponSpeed: 260, Ticks: 200,
			Inputs: []vectorSpan{
				sp(0, 30, 0, 0, east, 0),
				sp(30, 200, 1, 0, east, 0),
			}},
		{Name: "duck_repeat", Spawn: Vec3{0, 0, 1000}, OnGround: true, Yaw: east, WeaponSpeed: 260, Ticks: 90,
			Inputs: []vectorSpan{
				sp(0, 30, 0, 0, east, BtnDuck),
				sp(30, 35, 0, 0, east, 0),
				sp(35, 90, 0, 0, east, BtnDuck),
			}},
	}
	return cases
}

// airStrafeInputs runs east, jumps, then faces north and holds forward+right
// while smoothly turning left: classic air-strafing increases speed.
func airStrafeInputs(east float32) []vectorSpan {
	spans := []vectorSpan{
		{From: 0, To: 40, Forward: 1, Side: 0, Yaw: east},
		{From: 40, To: 42, Forward: 1, Side: 0, Yaw: east, Buttons: BtnJump},
	}
	for t := 42; t < 110; t += 2 {
		yaw := float32((t - 42) * 2.0)
		spans = append(spans, vectorSpan{From: t, To: min(t+2, 110), Forward: 1, Side: 1, Yaw: yaw})
	}
	spans = append(spans, vectorSpan{From: 110, To: 140, Yaw: 0})
	return spans
}
