package game

import (
	"math"
	"testing"
)

// spawnTestProjectile appends a projectile directly for controlled detonation tests.
func spawnTestProjectile(s *Sim, kind string, pos, vel Vec3, owner PlayerID, endTick uint32) ProjectileState {
	s.nextProjectileID++
	pr := ProjectileState{
		ID: s.nextProjectileID, Kind: kind, Pos: pos, Vel: vel, Owner: owner,
		StartTick: s.tick, EndTick: endTick, Radius: GrenadeRadius,
	}
	s.projectiles = append(s.projectiles, pr)
	return pr
}

func TestSmokeBlocksVisionAndExtinguishes(t *testing.T) {
	// Part 1: thrown smoke blooms 1.5 s after the throw, lasts 18 s, blocks
	// segments through it and not segments beside it.
	s, _ := newArenaSim(t, nil)
	r, _ := startLive(t, s, 1, 1)
	p := s.Player(r[0])
	p.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
	p.Yaw = 0 // north (-Z)
	p.Pitch = 0
	p.Loadout.Grenades = map[string]int{"smoke": 1}
	s.Step(map[PlayerID]Input{p.ID: {Yaw: 0, Slot: SlotGrenade}})
	evs := s.Step(map[PlayerID]Input{p.ID: {Yaw: 0, Buttons: BtnFire}})
	if _, ok := findEvent(evs, EvGrenadeThrown); !ok {
		t.Fatalf("no EvGrenadeThrown")
	}
	thrownTick := s.Tick()

	stepTicks(s, 95, nil)
	if n := len(s.Smokes()); n != 0 {
		t.Fatalf("smoke active before fuse: %d", n)
	}
	evs = stepTicks(s, 8, nil) // 103 ticks = 1.6 s after the throw
	smokes := s.Smokes()
	if len(smokes) != 1 {
		t.Fatalf("active smokes after 1.6 s = %d, want 1", len(smokes))
	}
	sm := smokes[0]
	if sm.StartTick != thrownTick+uint32(ticksFor(1.5)) {
		t.Errorf("smoke start tick = %d, want %d (throw + 96)", sm.StartTick, thrownTick+96)
	}
	if sm.EndTick-sm.StartTick != uint32(ticksFor(18)) {
		t.Errorf("smoke duration ticks = %d, want %d", sm.EndTick-sm.StartTick, ticksFor(18))
	}
	if sm.Radius != 144 {
		t.Errorf("smoke radius = %v, want 144", sm.Radius)
	}
	if bloom, ok := findEvent(evs, EvSmokeBloom); !ok || bloom.Value != int32(sm.ID) || bloom.Radius != 144 {
		t.Errorf("EvSmokeBloom = %+v/%v, want id %d radius 144", bloom, ok, sm.ID)
	}

	a := sm.Pos.Add(Vec3{X: -200, Y: 30})
	b := sm.Pos.Add(Vec3{X: 200, Y: 30})
	if !s.SmokeBlocks(a, b) {
		t.Errorf("SmokeBlocks false for segment crossing the sphere at %+v", sm.Pos)
	}
	off := sm.Radius + 30
	ba := sm.Pos.Add(Vec3{X: -200, Y: 30, Z: off})
	bb := sm.Pos.Add(Vec3{X: 200, Y: 30, Z: off})
	if s.SmokeBlocks(ba, bb) {
		t.Errorf("SmokeBlocks true for segment beside the sphere (offset %v)", off)
	}

	// Smoke expires exactly 18 s after blooming.
	left := int(sm.EndTick - s.Tick())
	if left <= 0 {
		t.Fatalf("smoke already expired, left=%d", left)
	}
	evs = stepTicks(s, left-1, nil)
	if len(s.Smokes()) != 1 {
		t.Errorf("smoke ended early: %d active with 1 tick left", len(s.Smokes()))
	}
	evs = stepTicks(s, 1, nil)
	if len(s.Smokes()) != 0 {
		t.Errorf("smoke still active after EndTick: %d", len(s.Smokes()))
	}
	if end, ok := findEvent(evs, EvSmokeEnd); !ok || end.Value != int32(sm.ID) {
		t.Errorf("EvSmokeEnd = %+v/%v, want id %d", end, ok, sm.ID)
	}

	// Part 2: a smoke bloom hides an enemy behind it and extinguishes the fire
	// inside its radius while a fire outside survives.
	s2, _ := newArenaSim(t, nil)
	r2, w2 := startLive(t, s2, 1, 1)
	obs := s2.Player(r2[0])
	obs.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
	obs.Yaw = 270 // +X
	tgt := s2.Player(w2[0])
	tgt.Move.Pos = Vec3{X: 500, Y: 0, Z: 0}
	tgt.Yaw = 270
	stepTicks(s2, 1, nil)
	if got := s2.SpottedFor(TeamRaiders); len(got) != 1 || got[0] != tgt.ID {
		t.Fatalf("before smoke: spotted = %v, want [%d]", got, tgt.ID)
	}

	// Firebombs dropped above the floor ignite on contact: one near the future
	// smoke center (300,4,0), one far away.
	spawnTestProjectile(s2, "firebomb", Vec3{X: 320, Y: 8, Z: 0}, Vec3{}, obs.ID, s2.tick+uint32(ticksFor(3)))
	spawnTestProjectile(s2, "firebomb", Vec3{X: 700, Y: 8, Z: 0}, Vec3{}, obs.ID, s2.tick+uint32(ticksFor(3)))
	evs = stepTicks(s2, 14, nil)
	if len(s2.Fires()) != 2 {
		t.Fatalf("fires after ignition = %d, want 2", len(s2.Fires()))
	}
	if !hasEvent(evs, EvFireStart) {
		t.Errorf("no EvFireStart on ground contact")
	}

	// Smoke detonates next tick at (300,4,0): covers the (320,0,0) fire but not
	// the (700,0,0) fire, and blocks the observer-to-enemy eye segment.
	spawnTestProjectile(s2, "smoke", Vec3{X: 300, Y: 4, Z: 0}, Vec3{}, obs.ID, s2.tick)
	evs = stepTicks(s2, 1, nil)
	if !hasEvent(evs, EvSmokeBloom) {
		t.Errorf("no EvSmokeBloom")
	}
	if fe, ok := findEvent(evs, EvFireEnd); !ok {
		t.Errorf("no EvFireEnd when smoke bloomed over a fire")
	} else if fe.Pos.Distance(Vec3{X: 320, Y: 0, Z: 0}) > 10 {
		t.Errorf("EvFireEnd pos = %+v, want near the inside fire (320,0,0)", fe.Pos)
	}
	fires := s2.Fires()
	if len(fires) != 1 {
		t.Fatalf("fires after smoke bloom = %d, want 1 (outside survives)", len(fires))
	}
	if fires[0].Pos.Distance(Vec3{X: 700, Y: 0, Z: 0}) > 10 {
		t.Errorf("surviving fire at %+v, want near (700,0,0)", fires[0].Pos)
	}
	if s2.SmokeBlocks(eyePos(obs), eyePos(tgt)) != true {
		t.Errorf("smoke does not block the enemy eye segment")
	}
	// Enemy behind smoke is no longer spotted once the 1 s linger has passed.
	stepTicks(s2, 65, nil)
	if got := s2.SpottedFor(TeamRaiders); len(got) != 0 {
		t.Errorf("enemy behind smoke still spotted: %v", got)
	}
}

func TestFlashScaling(t *testing.T) {
	s, _ := newArenaSim(t, nil)
	r, _ := startLive(t, s, 1, 1)
	v := s.Player(r[0])
	v.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
	v.Yaw = 270 // +X
	v.Pitch = 0
	eye := eyePos(v)

	full := s.FlashDurationFor(v, eye)
	if math.Abs(full-5.0) > 0.05 {
		t.Errorf("direct close flash = %v s, want ~5 s", full)
	}
	near := s.FlashDurationFor(v, Vec3{X: 20, Y: 64, Z: 0})
	if near <= 0 || near >= full || near < 4.7 {
		t.Errorf("near flash (20 u ahead) = %v s, want ~5 but below full %v", near, full)
	}
	// 45 degrees off the forward axis is inside the cone but shorter.
	ang := 45 * math.Pi / 180
	side := s.FlashDurationFor(v, Vec3{X: 100 * math.Cos(ang), Y: 64, Z: 100 * math.Sin(ang)})
	if side <= 0 || side >= near {
		t.Errorf("45-degree flash = %v s, want 0 < d < near (%v)", side, near)
	}
	// At/below flashMinDot (60 degrees off, dot 0.5) gives zero.
	edge := s.FlashDurationFor(v, Vec3{X: 100 * math.Cos(60*math.Pi/180), Y: 64, Z: 100 * math.Sin(60*math.Pi/180)})
	if edge != 0 {
		t.Errorf("cone-edge flash = %v s, want 0", edge)
	}
	// Facing more than 90 degrees away gives zero.
	if behind := s.FlashDurationFor(v, Vec3{X: -100, Y: 64, Z: 0}); behind != 0 {
		t.Errorf("facing-away flash = %v s, want 0", behind)
	}
	// Further distance inside the radius is shorter.
	nearer := s.FlashDurationFor(v, Vec3{X: 100, Y: 64, Z: 0})
	further := s.FlashDurationFor(v, Vec3{X: 600, Y: 64, Z: 0})
	if nearer <= 0 || further <= 0 || further >= nearer {
		t.Errorf("distance scaling: 100u=%v s, 600u=%v s, want 0 < 600u < 100u", nearer, further)
	}
	// Smoke between viewer and flash blocks it.
	sm := s.addSmoke(Vec3{X: 50, Y: 64, Z: 0}, 144, 0)
	if d := s.FlashDurationFor(v, Vec3{X: 100, Y: 64, Z: 0}); d != 0 {
		t.Errorf("flash through smoke = %v s, want 0", d)
	}
	s.smokes = nil
	_ = sm

	// Behind a non-penetrable wall gives zero; a flash in front does not.
	w2 := s.Player(s.Players()[1].ID)
	w2.Move.Pos = Vec3{X: 900, Y: 0, Z: 0}
	w2.Yaw = 270
	if d := s.FlashDurationFor(w2, Vec3{X: 1100, Y: 64, Z: 0}); d != 0 {
		t.Errorf("flash behind wall = %v s, want 0", d)
	}
	if d := s.FlashDurationFor(w2, Vec3{X: 950, Y: 64, Z: 0}); d <= 0 {
		t.Errorf("flash in front of wall = %v s, want > 0", d)
	}

	// Teammates are flashed too: detonating a flashbang next to two raiders
	// emits EvFlash for both (including the thrower).
	s2, _ := newArenaSim(t, nil)
	r3, _ := startLive(t, s2, 2, 1)
	r1, r2, wd := s2.Player(r3[0]), s2.Player(r3[1]), s2.Player(s2.Players()[2].ID)
	r1.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
	r1.Yaw = 270
	r2.Move.Pos = Vec3{X: 5, Y: 0, Z: 5}
	r2.Yaw = 270
	wd.Move.Pos = Vec3{X: 100, Y: 0, Z: 0}
	wd.Yaw = 270 // looking away from the flash at x=50
	proj := spawnTestProjectile(s2, "flashbang", Vec3{X: 50, Y: 64, Z: 0}, Vec3{}, r1.ID, s2.tick)
	evs := stepTicks(s2, 1, nil)
	got := map[PlayerID]int32{}
	for _, e := range evs {
		if e.Type == EvFlash {
			got[e.Target] = e.Value
			if e.Pos.X < 49 || e.Pos.X > 51 {
				t.Errorf("EvFlash pos = %+v, want near detonation", e.Pos)
			}
		}
	}
	if got[r1.ID] <= 0 {
		t.Errorf("thrower/teammate %d not flashed: %v", r1.ID, got)
	}
	if got[r2.ID] <= 0 {
		t.Errorf("teammate %d not flashed: %v", r2.ID, got)
	}
	if _, ok := got[wd.ID]; ok {
		t.Errorf("enemy facing away was flashed: %v", got)
	}
	if want := int32(math.Round(4.75 * TickRate)); got[r1.ID] < want-20 || got[r1.ID] > want+20 {
		t.Errorf("thrower flash ticks = %d, want near %d (ticks at 64 Hz)", got[r1.ID], want)
	}
	if _, ok := findEvent(evs, EvGrenadeThrown); ok {
		t.Errorf("directly spawned projectile emitted EvGrenadeThrown")
	}
	_ = proj
}

func TestFragGrenade(t *testing.T) {
	newCase := func(t *testing.T) (*Sim, []PlayerID, []PlayerID) {
		t.Helper()
		s, _ := newArenaSim(t, nil)
		r, w := startLive(t, s, 2, 1)
		s.Player(r[0]).Move.Pos = Vec3{X: -2000, Y: 0, Z: 0}
		s.Player(r[1]).Move.Pos = Vec3{X: -1800, Y: 0, Z: 0}
		s.Player(w[0]).Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		return s, r, w
	}
	blast := func(t *testing.T, s *Sim, pos Vec3, owner PlayerID) []Event {
		t.Helper()
		spawnTestProjectile(s, "frag", pos, Vec3{}, owner, s.tick)
		return stepTicks(s, 1, nil)
	}

	t.Run("zero distance unarmored", func(t *testing.T) {
		s, r, w := newCase(t)
		target := s.Player(w[0])
		bl := chestPoint(Vec3{}, 0)
		evs := blast(t, s, bl, r[0])
		boom, ok := findEvent(evs, EvExplosion)
		if !ok || boom.Weapon != "frag" || boom.Radius != 350 || boom.Actor != r[0] {
			t.Fatalf("EvExplosion = %+v/%v, want frag radius 350 actor %d", boom, ok, r[0])
		}
		dmg, ok := findEvent(evs, EvDamage)
		if !ok || dmg.Target != target.ID || dmg.Actor != r[0] || dmg.Value != 98 {
			t.Fatalf("EvDamage = %+v/%v, want 98 to target %d", dmg, ok, target.ID)
		}
		if target.Health != 2 {
			t.Errorf("unarmored health = %d, want 2 (98 damage)", target.Health)
		}
	})

	t.Run("zero distance armored", func(t *testing.T) {
		s, r, w := newCase(t)
		target := s.Player(w[0])
		target.Armor = 100
		evs := blast(t, s, chestPoint(Vec3{}, 0), r[0])
		dmg, _ := findEvent(evs, EvDamage)
		if dmg.Value != 49 {
			t.Errorf("armored EvDamage value = %d, want 49 (98 raw halved by armor)", dmg.Value)
		}
		if target.Health != 51 {
			t.Errorf("armored health = %d, want 51", target.Health)
		}
		// Exact 98 raw at ratio 1.0 leaves 75 armor; the sub-unit gravity drop
		// before detonation makes raw 97.97 -> 76 armor. Accept both.
		if target.Armor != 75 && target.Armor != 76 {
			t.Errorf("armored armor = %d, want 75 or 76", target.Armor)
		}
	})

	t.Run("half radius less damage", func(t *testing.T) {
		s, r, w := newCase(t)
		target := s.Player(w[0])
		target.Move.Pos = Vec3{X: 175, Y: 0, Z: 0}
		evs := blast(t, s, chestPoint(Vec3{}, 0), r[0])
		dmg, ok := findEvent(evs, EvDamage)
		if !ok || dmg.Target != target.ID {
			t.Fatalf("no EvDamage at half radius")
		}
		if dmg.Value <= 0 || dmg.Value >= 98 {
			t.Errorf("half-radius damage = %d, want 0 < d < 98", dmg.Value)
		}
		if target.Health != 100-int(dmg.Value) {
			t.Errorf("health = %d, want %d", target.Health, 100-int(dmg.Value))
		}
	})

	t.Run("at and outside radius zero", func(t *testing.T) {
		for _, x := range []float64{350, 351} {
			s, r, w := newCase(t)
			target := s.Player(w[0])
			target.Move.Pos = Vec3{X: x, Y: 0, Z: 0}
			evs := blast(t, s, chestPoint(Vec3{}, 0), r[0])
			if _, ok := findEvent(evs, EvDamage); ok {
				t.Errorf("x=%v: got EvDamage at/outside radius", x)
			}
			if target.Health != 100 {
				t.Errorf("x=%v: health = %d, want 100", x, target.Health)
			}
		}
	})

	t.Run("behind wall zero", func(t *testing.T) {
		s, r, w := newCase(t)
		target := s.Player(w[0])
		target.Move.Pos = Vec3{X: 1200, Y: 0, Z: 0}
		evs := blast(t, s, Vec3{X: 900, Y: 47.52, Z: 0}, r[0])
		if _, ok := findEvent(evs, EvDamage); ok {
			t.Errorf("got EvDamage through the wall")
		}
		if target.Health != 100 {
			t.Errorf("behind-wall health = %d, want 100", target.Health)
		}
	})

	t.Run("teammate immune thrower self-damage", func(t *testing.T) {
		s, r, w := newCase(t)
		owner, mate, enemy := s.Player(r[0]), s.Player(r[1]), s.Player(w[0])
		owner.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		mate.Move.Pos = Vec3{X: 5, Y: 0, Z: 0}
		enemy.Move.Pos = Vec3{X: -2000, Y: 0, Z: 0}
		evs := blast(t, s, chestPoint(Vec3{}, 0), owner.ID)
		if mate.Health != 100 {
			t.Errorf("teammate health = %d, want 100 (friendly fire off)", mate.Health)
		}
		for _, e := range evs {
			if e.Type == EvDamage && e.Target == mate.ID {
				t.Errorf("teammate received EvDamage: %+v", e)
			}
		}
		if own, ok := findEvent(evs, EvDamage); !ok || own.Target != owner.ID || own.Actor != owner.ID {
			t.Errorf("thrower self-damage event = %+v/%v, want self hit", own, ok)
		}
		if owner.Health >= 100 {
			t.Errorf("thrower health = %d, want self-damage", owner.Health)
		}
	})
}

func TestFirebombAndIncendiary(t *testing.T) {
	t.Run("firebomb pool damage duration and expiry", func(t *testing.T) {
		s, _ := newArenaSim(t, nil)
		r, w := startLive(t, s, 1, 2)
		owner := s.Player(r[0])
		owner.Move.Pos = Vec3{X: -2000, Y: 0, Z: 0}
		inside := s.Player(w[0])
		inside.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		inside.Armor = 100
		outside := s.Player(w[1])
		outside.Move.Pos = Vec3{X: 170, Y: 0, Z: 0}

		spawnTestProjectile(s, "firebomb", Vec3{X: 0, Y: 30, Z: 0}, Vec3{}, owner.ID, s.tick+uint32(ticksFor(3)))
		var evs []Event
		ignited := false
		for i := 0; i < 60 && !ignited; i++ {
			evs = stepTicks(s, 1, nil)
			ignited = hasEvent(evs, EvFireStart)
		}
		if !ignited {
			t.Fatalf("firebomb did not ignite on ground contact")
		}
		fs, ok := findEvent(evs, EvFireStart)
		if !ok || fs.Weapon != "firebomb" || fs.Radius != 150 || fs.Actor != owner.ID {
			t.Fatalf("EvFireStart = %+v/%v, want firebomb radius 150 actor %d", fs, ok, owner.ID)
		}
		fires := s.Fires()
		if len(fires) != 1 {
			t.Fatalf("fires = %d, want 1", len(fires))
		}
		fire := fires[0]
		if fire.Pos.Distance(Vec3{}) > 2 {
			t.Errorf("fire pos = %+v, want near (0,0,0)", fire.Pos)
		}
		if fire.Radius != 150 || fire.EndTick-fire.StartTick != uint32(ticksFor(7)) {
			t.Errorf("fire radius=%v duration=%d, want 150 and %d", fire.Radius, fire.EndTick-fire.StartTick, ticksFor(7))
		}
		if len(s.Projectiles()) != 0 {
			t.Errorf("firebomb projectile still alive after ignition")
		}

		// 4 damage ticks per second: every 16 ticks; first at +16.
		stepTicks(s, 15, nil)
		if inside.Health != 100 {
			t.Errorf("health changed before first 4 Hz tick: %d", inside.Health)
		}
		evs = stepTicks(s, 1, nil)
		dmg, ok := findEvent(evs, EvDamage)
		if !ok || dmg.Target != inside.ID || dmg.Actor != owner.ID || dmg.Weapon != "firebomb" {
			t.Fatalf("first fire tick EvDamage = %+v/%v", dmg, ok)
		}
		if inside.Health != 95 || inside.Armor != 97 {
			t.Errorf("after 1 tick armored health/armor = %d/%d, want 95/97", inside.Health, inside.Armor)
		}
		stepTicks(s, 48, nil) // 4 ticks total = 1 s
		if inside.Health != 80 || inside.Armor != 88 {
			t.Errorf("after 1 s armored health/armor = %d/%d, want 80/88", inside.Health, inside.Armor)
		}
		if outside.Health != 100 {
			t.Errorf("player just outside radius took damage: health=%d", outside.Health)
		}

		// Pool expires at EndTick (448 ticks after ignition = 7 s).
		left := int(fire.EndTick - s.Tick())
		evs = stepTicks(s, left, nil)
		if len(s.Fires()) != 0 {
			t.Errorf("fire still active after 7 s: %d", len(s.Fires()))
		}
		if fe, ok := findEvent(evs, EvFireEnd); !ok || fe.Value != int32(fire.ID) || fe.Weapon != "firebomb" {
			t.Errorf("EvFireEnd = %+v/%v, want firebomb id %d", fe, ok, fire.ID)
		}
		if outside.Health != 100 || !outside.Alive {
			t.Errorf("outside player harmed: health=%d alive=%v", outside.Health, outside.Alive)
		}
		if inside.Alive {
			t.Errorf("inside player should have burned to death over 7 s")
		}
	})

	t.Run("smoke bloom removes fire", func(t *testing.T) {
		s, _ := newArenaSim(t, nil)
		r, _ := startLive(t, s, 1, 1)
		owner := s.Player(r[0])
		owner.Move.Pos = Vec3{X: -2000, Y: 0, Z: 0}
		spawnTestProjectile(s, "firebomb", Vec3{X: 0, Y: 30, Z: 0}, Vec3{}, owner.ID, s.tick+uint32(ticksFor(3)))
		ignited := false
		for i := 0; i < 60 && !ignited; i++ {
			ignited = hasEvent(stepTicks(s, 1, nil), EvFireStart)
		}
		if !ignited || len(s.Fires()) != 1 {
			t.Fatalf("fire did not start: ignited=%v fires=%d", ignited, len(s.Fires()))
		}
		spawnTestProjectile(s, "smoke", Vec3{X: 10, Y: 4, Z: 0}, Vec3{}, owner.ID, s.tick)
		evs := stepTicks(s, 1, nil)
		if !hasEvent(evs, EvSmokeBloom) || !hasEvent(evs, EvFireEnd) {
			t.Errorf("bloom events missing: bloom=%v fireEnd=%v", hasEvent(evs, EvSmokeBloom), hasEvent(evs, EvFireEnd))
		}
		if len(s.Fires()) != 0 {
			t.Errorf("fire survived smoke bloom: %d", len(s.Fires()))
		}
	})

	t.Run("incendiary behaves identically for wardens", func(t *testing.T) {
		s, _ := newArenaSim(t, nil)
		r, w := startLive(t, s, 2, 2)
		owner := s.Player(w[0])
		owner.Move.Pos = Vec3{X: -2000, Y: 0, Z: 0}
		victim := s.Player(r[0])
		victim.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		victim.Armor = 100
		s.Player(r[1]).Move.Pos = Vec3{X: 600, Y: 0, Z: 0}
		s.Player(w[1]).Move.Pos = Vec3{X: -1800, Y: 0, Z: 0}

		spawnTestProjectile(s, "incendiary", Vec3{X: 0, Y: 30, Z: 0}, Vec3{}, owner.ID, s.tick+uint32(ticksFor(3)))
		var evs []Event
		ignited := false
		for i := 0; i < 60 && !ignited; i++ {
			evs = stepTicks(s, 1, nil)
			ignited = hasEvent(evs, EvFireStart)
		}
		if !ignited {
			t.Fatalf("incendiary did not ignite on ground contact")
		}
		fs, _ := findEvent(evs, EvFireStart)
		if fs.Weapon != "incendiary" || fs.Radius != 150 || fs.Actor != owner.ID {
			t.Fatalf("incendiary EvFireStart = %+v, want weapon incendiary radius 150 actor %d", fs, owner.ID)
		}
		fires := s.Fires()
		if len(fires) != 1 || fires[0].Kind != "incendiary" || fires[0].Radius != 150 ||
			fires[0].EndTick-fires[0].StartTick != uint32(ticksFor(7)) {
			t.Fatalf("incendiary fire state = %+v", fires)
		}
		fire := fires[0]
		stepTicks(s, 64, nil)
		if victim.Health != 80 || victim.Armor != 88 {
			t.Errorf("incendiary victim after 1 s health/armor = %d/%d, want 80/88", victim.Health, victim.Armor)
		}
		if s.Player(r[1]).Health != 100 {
			t.Errorf("raider outside pool took damage: %d", s.Player(r[1]).Health)
		}
		left := int(fire.EndTick - s.Tick())
		evs = stepTicks(s, left, nil)
		if len(s.Fires()) != 0 {
			t.Errorf("incendiary still active after 7 s: %d", len(s.Fires()))
		}
		if fe, ok := findEvent(evs, EvFireEnd); !ok || fe.Weapon != "incendiary" || fe.Value != int32(fire.ID) {
			t.Errorf("EvFireEnd = %+v/%v, want incendiary id %d", fe, ok, fire.ID)
		}
	})
}
