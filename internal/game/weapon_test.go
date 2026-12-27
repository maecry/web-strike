package game

import (
	"math"
	"sort"
	"testing"
)

func TestFireRateAmmoAndReload(t *testing.T) {
	t.Run("marauder auto rate ammo dry fire reload and cancel", func(t *testing.T) {
		s, _ := newArenaSim(t, nil)
		r, w := startLive(t, s, 1, 1)
		shooter, other := s.Player(r[0]), s.Player(w[0])
		placePlayer(other, Vec3{X: 0, Z: 2500})
		def := s.Data().Weapons["marauder"]
		inst := s.equipWeapon(shooter, "marauder")
		placePlayer(shooter, Vec3{X: -100})
		shooter.Yaw, shooter.Pitch = -90, 0
		cyc := uint32(ticksFor(def.CycleTime))

		// Hold fire for 1 s: shots spaced by the fire cycle, at most 10.
		var shotTicks []uint32
		for i := 0; i < TickRate; i++ {
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			for _, e := range evs {
				if e.Type == EvShot {
					shotTicks = append(shotTicks, s.Tick())
				}
			}
		}
		if len(shotTicks) > 10 || len(shotTicks) < 9 {
			t.Fatalf("shots in 1 s = %d, want 9 or 10", len(shotTicks))
		}
		if cyc < uint32(ticksFor(0.1)) {
			t.Fatalf("cycle ticks = %d, want >= %d (0.1 s)", cyc, ticksFor(0.1))
		}
		for i := 1; i < len(shotTicks); i++ {
			if d := shotTicks[i] - shotTicks[i-1]; d != cyc {
				t.Errorf("shot spacing = %d ticks, want %d", d, cyc)
			}
		}
		if inst.Ammo != def.MagSize-len(shotTicks) {
			t.Errorf("ammo after 1 s = %d, want %d", inst.Ammo, def.MagSize-len(shotTicks))
		}

		// Keep holding until the magazine is empty, then expect EvDryFire.
		totalShots := len(shotTicks)
		drySeen := false
		for i := 0; i < 400 && !drySeen; i++ {
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			for _, e := range evs {
				switch e.Type {
				case EvShot:
					totalShots++
				case EvDryFire:
					drySeen = true
				}
			}
		}
		if totalShots != def.MagSize || !drySeen || inst.Ammo != 0 || inst.ShotsFired != def.MagSize {
			t.Fatalf("drain: shots=%d dry=%v ammo=%d fired=%d, want %d/true/0/%d",
				totalShots, drySeen, inst.Ammo, inst.ShotsFired, def.MagSize, def.MagSize)
		}
		for i := 0; i < 20; i++ {
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			if hasEvent(evs, EvShot) {
				t.Fatalf("fired with an empty magazine")
			}
		}

		// R starts reload; firing is blocked while reloading; completes at reloadTime.
		stepTicks(s, 1, nil)
		evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnReload}})
		if !hasEvent(evs, EvReloadStart) || !inst.Reloading {
			t.Fatalf("reload did not start: %+v", evs)
		}
		reloadTick := s.Tick()
		rt := ticksFor(def.ReloadTime)
		if inst.ReloadEndTick != reloadTick+uint32(rt) {
			t.Fatalf("ReloadEndTick = %d, want %d", inst.ReloadEndTick, reloadTick+uint32(rt))
		}
		for i := 0; i < 100; i++ {
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			if hasEvent(evs, EvShot) {
				t.Fatalf("fired during reload at tick %d", s.Tick())
			}
		}
		if !inst.Reloading || inst.Ammo != 0 {
			t.Fatalf("mid-reload state reloading=%v ammo=%d", inst.Reloading, inst.Ammo)
		}
		remainingEarly := rt - 100 - 1
		if evs := stepTicks(s, remainingEarly, nil); hasEvent(evs, EvReloadEnd) || !inst.Reloading {
			t.Fatalf("reload ended early at tick %d (reloading=%v)", s.Tick(), inst.Reloading)
		}
		evs = stepTicks(s, 1, nil)
		if !hasEvent(evs, EvReloadEnd) || inst.Reloading {
			t.Fatalf("reload did not end at reloadTime: %+v", evs)
		}
		if inst.Ammo != def.MagSize || inst.Reserve != def.ReserveMax-def.MagSize {
			t.Errorf("after reload ammo=%d reserve=%d, want %d/%d", inst.Ammo, inst.Reserve, def.MagSize, def.ReserveMax-def.MagSize)
		}

		// Reload cancels on slot switch.
		for i := 0; i < 8; i++ {
			s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
		}
		if inst.Ammo != def.MagSize-2 {
			t.Fatalf("ammo after 2 shots = %d, want %d", inst.Ammo, def.MagSize-2)
		}
		stepTicks(s, 1, nil)
		evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnReload}})
		if !hasEvent(evs, EvReloadStart) || !inst.Reloading {
			t.Fatalf("second reload did not start")
		}
		stepTicks(s, 10, nil)
		evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Slot: SlotSecondary}})
		if ev, ok := findEvent(evs, EvSwitch); !ok || ev.Weapon != "sparrow" {
			t.Fatalf("slot switch event = %+v (ok=%v), want sparrow", ev, ok)
		}
		if shooter.ActiveSlot != SlotSecondary {
			t.Errorf("active slot = %d, want secondary", shooter.ActiveSlot)
		}
		if inst.Reloading || inst.ReloadEndTick != 0 {
			t.Errorf("reload not cancelled on switch: reloading=%v end=%d", inst.Reloading, inst.ReloadEndTick)
		}
		if evs := stepTicks(s, 200, nil); hasEvent(evs, EvReloadEnd) {
			t.Errorf("EvReloadEnd after cancelled reload")
		}
		if inst.Ammo != def.MagSize-2 {
			t.Errorf("cancelled reload changed ammo to %d, want %d", inst.Ammo, def.MagSize-2)
		}
		if aw := s.ActiveWeapon(shooter); aw == nil || aw.ID != "sparrow" || aw.Ammo != 20 {
			t.Errorf("active weapon after switch = %+v, want fresh sparrow 20", aw)
		}
	})

	t.Run("semi-auto fires at most once per press", func(t *testing.T) {
		for _, id := range []string{"sparrow", "rook", "hammer"} {
			s, _ := newArenaSim(t, nil)
			r, w := startLive(t, s, 1, 1)
			shooter, other := s.Player(r[0]), s.Player(w[0])
			placePlayer(other, Vec3{X: 0, Z: 2500})
			def := s.Data().Weapons[id]
			inst := s.equipWeapon(shooter, id)
			placePlayer(shooter, Vec3{X: -100})
			shooter.Yaw, shooter.Pitch = -90, 0
			hold := 3*ticksFor(def.CycleTime) + 5
			shots := 0
			for i := 0; i < hold; i++ {
				evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
				shots += countEvents(evs, EvShot)
			}
			if shots != 1 {
				t.Errorf("%s: shots while holding = %d, want 1", id, shots)
			}
			if inst.Ammo != def.MagSize-1 {
				t.Errorf("%s: ammo = %d, want %d", id, inst.Ammo, def.MagSize-1)
			}
			stepTicks(s, 1, nil)
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			if !hasEvent(evs, EvShot) {
				t.Errorf("%s: no shot on second press", id)
			}
			if inst.Ammo != def.MagSize-2 {
				t.Errorf("%s: ammo after second press = %d, want %d", id, inst.Ammo, def.MagSize-2)
			}
		}
	})

	t.Run("bolt action cycle blocks next shot and un-scopes briefly", func(t *testing.T) {
		for _, id := range []string{"titan", "kestrel"} {
			s, _ := newArenaSim(t, nil)
			r, w := startLive(t, s, 1, 1)
			shooter, other := s.Player(r[0]), s.Player(w[0])
			placePlayer(other, Vec3{X: 0, Z: 2500})
			def := s.Data().Weapons[id]
			inst := s.equipWeapon(shooter, id)
			placePlayer(shooter, Vec3{X: -100})
			shooter.Yaw, shooter.Pitch = -90, 0
			cyc := uint32(ticksFor(def.CycleTime))

			// Scope in, then fire: shot un-scopes.
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
			if !inst.Scoped || inst.ZoomLevel != 1 {
				t.Fatalf("%s: Alt did not scope in: %+v", id, inst)
			}
			stepTicks(s, 1, nil)
			evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			if !hasEvent(evs, EvShot) {
				t.Fatalf("%s: no shot while scoped: %+v", id, evs)
			}
			fireTick := s.Tick()
			if inst.Scoped || inst.ZoomLevel != 0 || !hasEvent(evs, EvZoom) {
				t.Errorf("%s: firing while scoped did not un-scope: scoped=%v zoom=%d evs=%+v", id, inst.Scoped, inst.ZoomLevel, evs)
			}
			if inst.NextFireTick != fireTick+cyc {
				t.Errorf("%s: NextFireTick = %d, want %d", id, inst.NextFireTick, fireTick+cyc)
			}
			// Cannot re-scope or fire during the bolt cycle.
			stepTicks(s, 1, nil)
			s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
			if inst.Scoped {
				t.Errorf("%s: re-scoped during bolt cycle", id)
			}
			stepTicks(s, 1, nil)
			evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			if hasEvent(evs, EvShot) {
				t.Errorf("%s: fired before bolt cycle elapsed", id)
			}
			// After the cycle, a fresh press fires.
			stepTicks(s, 1, nil)
			for s.Tick() < inst.NextFireTick {
				stepTicks(s, 1, nil)
			}
			evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			if !hasEvent(evs, EvShot) {
				t.Errorf("%s: did not fire after bolt cycle: %+v", id, evs)
			}
			if inst.NextFireTick != s.Tick()+cyc {
				t.Errorf("%s: second NextFireTick = %d, want %d", id, inst.NextFireTick, s.Tick()+cyc)
			}
		}
	})

	t.Run("burst toggle fires three round bursts", func(t *testing.T) {
		for _, id := range []string{"sparrow", "lynx"} {
			s, _ := newArenaSim(t, nil)
			r, w := startLive(t, s, 1, 1)
			shooter, other := s.Player(r[0]), s.Player(w[0])
			placePlayer(other, Vec3{X: 0, Z: 2500})
			def := s.Data().Weapons[id]
			inst := s.equipWeapon(shooter, id)
			placePlayer(shooter, Vec3{X: -100})
			shooter.Yaw, shooter.Pitch = -90, 0
			cyc := uint32(ticksFor(def.CycleTime))

			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
			if ev, ok := findEvent(evs, EvSwitch); !ok || ev.Value != 1 || !inst.Burst {
				t.Fatalf("%s: Alt did not enable burst: burst=%v evs=%+v", id, inst.Burst, evs)
			}
			stepTicks(s, 1, nil)
			var shotTicks []uint32
			steps := int(5*cyc) + 5
			for i := 0; i < steps; i++ {
				evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
				for _, e := range evs {
					if e.Type == EvShot {
						shotTicks = append(shotTicks, s.Tick())
					}
				}
			}
			if len(shotTicks) != 3 {
				t.Fatalf("%s: burst shots = %d, want 3 (ticks %v)", id, len(shotTicks), shotTicks)
			}
			for i := 1; i < len(shotTicks); i++ {
				if d := shotTicks[i] - shotTicks[i-1]; d != cyc {
					t.Errorf("%s: burst spacing = %d, want %d", id, d, cyc)
				}
			}
			if inst.Ammo != def.MagSize-3 {
				t.Errorf("%s: ammo after burst = %d, want %d", id, inst.Ammo, def.MagSize-3)
			}
			// Holding fire does not start another burst.
			for i := 0; i < int(2*cyc); i++ {
				evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
				if hasEvent(evs, EvShot) {
					t.Errorf("%s: extra shot while still holding after burst", id)
				}
			}
			// Release and press again: another 3-round burst.
			stepTicks(s, 1, nil)
			more := 0
			for i := 0; i < steps; i++ {
				evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
				more += countEvents(evs, EvShot)
			}
			if more != 3 {
				t.Errorf("%s: second burst shots = %d, want 3", id, more)
			}
		}
	})

	t.Run("silencer toggle changes fire event flag", func(t *testing.T) {
		for _, id := range []string{"wraith", "hush"} {
			s, _ := newArenaSim(t, nil)
			r, w := startLive(t, s, 1, 1)
			shooter, other := s.Player(r[0]), s.Player(w[0])
			placePlayer(other, Vec3{X: 0, Z: 2500})
			def := s.Data().Weapons[id]
			inst := s.equipWeapon(shooter, id)
			placePlayer(shooter, Vec3{X: -100})
			shooter.Yaw, shooter.Pitch = -90, 0
			if !def.Silencer || !inst.Silencer {
				t.Fatalf("%s: silencer not initially on (def=%v inst=%v)", id, def.Silencer, inst.Silencer)
			}
			fire := func() Event {
				t.Helper()
				for s.Tick() < inst.NextFireTick {
					stepTicks(s, 1, nil)
				}
				evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
				ev, ok := findEvent(evs, EvShot)
				if !ok {
					t.Fatalf("%s: no EvShot: %+v", id, evs)
				}
				return ev
			}
			ev := fire()
			if ev.Flags&FlagSilenced == 0 {
				t.Errorf("%s: silenced shot missing FlagSilenced (flags %b)", id, ev.Flags)
			}
			stepTicks(s, 1, nil)
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
			if inst.Silencer || !hasEvent(evs, EvSwitch) {
				t.Fatalf("%s: Alt did not toggle silencer off: silencer=%v evs=%+v", id, inst.Silencer, evs)
			}
			stepTicks(s, 1, nil)
			ev = fire()
			if ev.Flags&FlagSilenced != 0 {
				t.Errorf("%s: unsilenced shot set FlagSilenced (flags %b)", id, ev.Flags)
			}
			stepTicks(s, 1, nil)
			s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
			if !inst.Silencer {
				t.Fatalf("%s: Alt did not toggle silencer back on", id)
			}
			stepTicks(s, 1, nil)
			ev = fire()
			if ev.Flags&FlagSilenced == 0 {
				t.Errorf("%s: re-silenced shot missing FlagSilenced", id)
			}
		}
	})
}

func TestSpreadAndRecoil(t *testing.T) {
	def := testData(t).Weapons["marauder"]
	standSt := &MoveState{OnGround: true}
	crouch := CurrentInaccuracy(def, standSt, 1, nil, 0)
	stand := CurrentInaccuracy(def, standSt, 0, nil, 0)
	moving := CurrentInaccuracy(def, &MoveState{OnGround: true, Vel: Vec3{X: def.MaxSpeed}}, 0, nil, 0)
	air := CurrentInaccuracy(def, &MoveState{OnGround: false}, 0, nil, 0)
	if !(crouch < stand && stand < moving) {
		t.Errorf("inaccuracy crouch/stand/moving = %v/%v/%v, want crouch < stand < moving", crouch, stand, moving)
	}
	if air <= stand || math.Abs(air-(stand+def.Inaccuracy.Jump)) > 1e-9 {
		t.Errorf("air inaccuracy = %v, want stand+jump = %v", air, stand+def.Inaccuracy.Jump)
	}
	hotW := &WeaponInstance{ID: "marauder", FireInaccuracy: def.Inaccuracy.Fire}
	hot0 := CurrentInaccuracy(def, standSt, 0, hotW, 0)
	hotLater := CurrentInaccuracy(def, standSt, 0, hotW, 200)
	if !(hot0 > stand && hotLater < hot0 && hotLater > stand) {
		t.Errorf("fire inaccuracy decay: fresh=%v later=%v stand=%v", hot0, hotLater, stand)
	}

	const shots = 500
	measure := func(t *testing.T, crouched bool) (rms, maxAng float64) {
		t.Helper()
		s, _ := newArenaSim(t, nil)
		r, w := startLive(t, s, 1, 1)
		shooter, other := s.Player(r[0]), s.Player(w[0])
		placePlayer(other, Vec3{X: 0, Z: 2500})
		s.equipWeapon(shooter, "marauder")
		inst := s.ActiveWeapon(shooter)
		placePlayer(shooter, Vec3{X: -100})
		if crouched {
			shooter.Move.DuckFrac = 1
			shooter.Move.DuckHeld = true
		}
		var sumSq float64
		for i := 0; i < shots; i++ {
			if inst.Ammo == 0 {
				inst.Ammo = def.MagSize // measurement harness: keep firing
			}
			btn := BtnFire
			if crouched {
				btn |= BtnDuck
			}
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: btn}})
			ev, ok := findEvent(evs, EvShot)
			if !ok {
				t.Fatalf("shot %d: no EvShot", i)
			}
			a := math.Acos(clampF(ev.Dir.X, -1, 1))
			if a > maxAng {
				maxAng = a
			}
			sumSq += a * a
			for k := 0; k < 40; k++ {
				if crouched {
					s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnDuck}})
				} else {
					s.Step(nil)
				}
			}
		}
		return math.Sqrt(sumSq / shots), maxAng
	}
	rmsStand, maxStand := measure(t, false)
	rmsCrouch, maxCrouch := measure(t, true)
	standCone := inaccuracyToRadians(def.Inaccuracy.Stand)
	crouchCone := inaccuracyToRadians(def.Inaccuracy.Crouch)
	if maxStand > 3*standCone {
		t.Errorf("standing max deviation = %v rad, outside 3x cone %v", maxStand, 3*standCone)
	}
	if maxCrouch > 3*crouchCone {
		t.Errorf("crouching max deviation = %v rad, outside 3x cone %v", maxCrouch, 3*crouchCone)
	}
	if maxStand > 1.05*standCone {
		t.Errorf("standing max deviation = %v rad exceeds the seeded cone %v", maxStand, standCone)
	}
	if !(rmsCrouch < rmsStand) {
		t.Errorf("crouch spread RMS %v not smaller than standing %v", rmsCrouch, rmsStand)
	}

	// 10-shot spray: climbs upward > 2 deg, drifts sideways later, recovers.
	s, _ := newArenaSim(t, nil)
	r, w := startLive(t, s, 1, 1)
	shooter, other := s.Player(r[0]), s.Player(w[0])
	placePlayer(other, Vec3{X: 0, Z: 2500})
	inst := s.equipWeapon(shooter, "marauder")
	placePlayer(shooter, Vec3{X: -100})
	shotsDone := 0
	var yawAfter5 float64
	for shotsDone < 10 {
		evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
		if hasEvent(evs, EvShot) {
			shotsDone++
			if shotsDone == 5 {
				yawAfter5 = inst.RecoilYaw
			}
		}
	}
	peakPitch, yawAfter10 := inst.RecoilPitch, inst.RecoilYaw
	if peakPitch <= 2.0 {
		t.Errorf("recoil pitch after 10-shot spray = %v deg, want > 2 (upward)", peakPitch)
	}
	if math.Abs(yawAfter5) > 0.05 {
		t.Errorf("recoil yaw after 5 shots = %v, want ~0 before horizontal drift", yawAfter5)
	}
	if math.Abs(yawAfter10) < 0.2 {
		t.Errorf("recoil yaw after 10 shots = %v, want horizontal drift later in spray", yawAfter10)
	}
	stepTicks(s, 64, nil)
	if inst.RecoilPitch >= peakPitch-0.5 {
		t.Errorf("recoil pitch after 1 s recovery = %v, want < %v", inst.RecoilPitch, peakPitch-0.5)
	}
	stepTicks(s, 400, nil)
	if math.Abs(inst.RecoilPitch) > 0.1 || math.Abs(inst.RecoilYaw) > 0.1 {
		t.Errorf("recoil did not recover: pitch=%v yaw=%v", inst.RecoilPitch, inst.RecoilYaw)
	}

	// Deterministic sequence with the same seed.
	spray := func(seed int64) ([]Vec3, float64, float64) {
		s, _ := newArenaSim(t, func(c *MatchConfig) { c.Seed = seed })
		r, w := startLive(t, s, 1, 1)
		shooter, other := s.Player(r[0]), s.Player(w[0])
		placePlayer(other, Vec3{X: 0, Z: 2500})
		inst := s.equipWeapon(shooter, "marauder")
		placePlayer(shooter, Vec3{X: -100})
		var dirs []Vec3
		for len(dirs) < 10 {
			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			for _, e := range evs {
				if e.Type == EvShot {
					dirs = append(dirs, e.Dir)
				}
			}
		}
		return dirs, inst.RecoilPitch, inst.RecoilYaw
	}
	d1, p1, y1 := spray(7)
	d2, p2, y2 := spray(7)
	if p1 != p2 || y1 != y2 {
		t.Errorf("same seed recoil differs: %v/%v vs %v/%v", p1, y1, p2, y2)
	}
	for i := range d1 {
		if d1[i] != d2[i] {
			t.Errorf("same seed shot %d dir differs: %+v vs %+v", i, d1[i], d2[i])
		}
	}
	if d1[0] == (Vec3{X: 1}) {
		t.Errorf("first shot has no spread at all")
	}
}

func TestZoom(t *testing.T) {
	s, _ := newArenaSim(t, nil)
	r, w := startLive(t, s, 1, 1)
	shooter, other := s.Player(r[0]), s.Player(w[0])
	placePlayer(other, Vec3{X: 0, Z: 2500})
	def := s.Data().Weapons["titan"]
	if len(def.Zoom) != 2 || def.Zoom[0].FOV != 40 || def.Zoom[1].FOV != 10 {
		t.Fatalf("titan zoom fixture = %+v, want fov 40 then 10", def.Zoom)
	}
	inst := s.equipWeapon(shooter, "titan")
	placePlayer(shooter, Vec3{X: -2000})
	shooter.Yaw, shooter.Pitch = -90, 0
	if got := s.weaponMaxSpeed(shooter); got != def.MaxSpeed {
		t.Errorf("unscoped speed = %v, want %v", got, def.MaxSpeed)
	}

	// Alt -> first zoom level with its zoom time.
	evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
	if ev, ok := findEvent(evs, EvZoom); !ok || ev.Value != 1 || ev.Weapon != "titan" {
		t.Fatalf("first EvZoom = %+v (ok=%v), want level 1 titan", ev, ok)
	}
	if inst.ZoomLevel != 1 || !inst.Scoped || inst.ZoomEndTick != s.Tick()+uint32(ticksFor(def.Zoom[0].Time)) {
		t.Fatalf("zoom 1 state = %+v, want level 1 scoped until %d", inst, s.Tick()+uint32(ticksFor(def.Zoom[0].Time)))
	}
	stepTicks(s, ticksFor(def.Zoom[0].Time), nil)
	if inst.ZoomLevel != 1 || !inst.Scoped {
		t.Errorf("after zoom time: level=%d scoped=%v", inst.ZoomLevel, inst.Scoped)
	}
	stepTicks(s, 1, nil)

	// Alt again -> second zoom level with its zoom time.
	evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
	if ev, ok := findEvent(evs, EvZoom); !ok || ev.Value != 2 {
		t.Fatalf("second EvZoom = %+v (ok=%v), want level 2", ev, ok)
	}
	if inst.ZoomLevel != 2 || !inst.Scoped || inst.ZoomEndTick != s.Tick()+uint32(ticksFor(def.Zoom[1].Time)) {
		t.Errorf("zoom 2 state = %+v", inst)
	}
	stepTicks(s, 1, nil)

	// Alt again -> back to unscoped.
	evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
	if ev, ok := findEvent(evs, EvZoom); !ok || ev.Value != 0 {
		t.Fatalf("third EvZoom = %+v (ok=%v), want level 0", ev, ok)
	}
	if inst.ZoomLevel != 0 || inst.Scoped || inst.ZoomEndTick != 0 {
		t.Errorf("unzoom state = %+v", inst)
	}
	stepTicks(s, 1, nil)

	// Re-scope for the movement and fire checks.
	evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnAlt}})
	if inst.ZoomLevel != 1 || !inst.Scoped {
		t.Fatalf("re-scope failed: %+v", inst)
	}
	scopedSpeed := s.weaponMaxSpeed(shooter)
	if scopedSpeed >= def.MaxSpeed || scopedSpeed != def.MaxSpeed*ScopedSpeedFactor {
		t.Errorf("scoped speed = %v, want lower than %v (maxSpeed*ScopedSpeedFactor=%v)", scopedSpeed, def.MaxSpeed, def.MaxSpeed*ScopedSpeedFactor)
	}
	placePlayer(shooter, Vec3{X: -2000})
	peak := 0.0
	for i := 0; i < 120; i++ {
		s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Forward: 1}})
		if v := shooter.Move.Vel.Len2D(); v > peak {
			peak = v
		}
	}
	if peak > scopedSpeed+0.5 || peak < scopedSpeed-1.0 {
		t.Errorf("scoped movement peak speed = %v, want ~%v", peak, scopedSpeed)
	}
	if !inst.Scoped || inst.ZoomLevel != 1 {
		t.Errorf("scoped state lost during movement: %+v", inst)
	}

	// Firing while scoped un-scopes.
	evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
	if !hasEvent(evs, EvShot) {
		t.Fatalf("no EvShot from scoped titan: %+v", evs)
	}
	if ev, ok := findEvent(evs, EvZoom); !ok || ev.Value != 0 {
		t.Errorf("un-scope EvZoom = %+v (ok=%v), want level 0", ev, ok)
	}
	if inst.Scoped || inst.ZoomLevel != 0 {
		t.Errorf("firing while scoped did not un-scope: %+v", inst)
	}
	if inst.NextFireTick != s.Tick()+uint32(ticksFor(def.CycleTime)) {
		t.Errorf("NextFireTick = %d, want %d", inst.NextFireTick, s.Tick()+uint32(ticksFor(def.CycleTime)))
	}
}

func TestPlayerMoveSpeedByWeapon(t *testing.T) {
	data := testData(t)
	cases := []struct {
		id     string
		pinned float64
	}{
		{"blade", 250},
		{"marauder", 215},
		{"titan", 200},
		{"sentinel", 0}, // expected comes from the imported fixture
	}
	for _, tc := range cases {
		t.Run(tc.id, func(t *testing.T) {
			want := tc.pinned
			if want == 0 {
				want = data.Weapons[tc.id].MaxSpeed
			}
			if got := data.Weapons[tc.id].MaxSpeed; got != want {
				t.Fatalf("fixture maxSpeed = %v, want %v", got, want)
			}
			s, _ := newArenaSim(t, nil)
			r, w := startLive(t, s, 1, 1)
			shooter, other := s.Player(r[0]), s.Player(w[0])
			placePlayer(other, Vec3{X: 0, Z: 2500})
			s.equipWeapon(shooter, tc.id)
			placePlayer(shooter, Vec3{X: -2000})
			if got := s.weaponMaxSpeed(shooter); got != want {
				t.Fatalf("weaponMaxSpeed = %v, want %v", got, want)
			}
			peak := 0.0
			for i := 0; i < 120; i++ {
				s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Forward: 1}})
				if v := shooter.Move.Vel.Len2D(); v > peak {
					peak = v
				}
			}
			if peak > want+0.5 || peak < want-1.0 {
				t.Errorf("applied move speed peak = %v, want ~%v", peak, want)
			}
		})
	}
	// Every gun in the fixture uses its data maxSpeed.
	ids := make([]string, 0, len(data.Weapons))
	for id := range data.Weapons {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		if id == "blade" {
			continue
		}
		s := NewSim(arenaWorld(), data, testConfig(nil))
		p := s.Player(s.AddPlayer("p", TeamRaiders))
		s.equipWeapon(p, id)
		if got := s.weaponMaxSpeed(p); got != data.Weapons[id].MaxSpeed {
			t.Errorf("%s: weaponMaxSpeed = %v, want data %v", id, got, data.Weapons[id].MaxSpeed)
		}
	}
}
