package game

import (
	"errors"
	"math"
	"testing"
)

func TestThrowModesAndBounce(t *testing.T) {
	// Thin 8 u wall ahead of the thrower at x=1000: a fast grenade must not
	// tunnel through it.
	thin := Solid{ID: "thin", Kind: "box", Min: Vec3{X: 1000, Y: 0, Z: -100}, Max: Vec3{X: 1008, Y: 400, Z: 100}, Material: "concrete", Thickness: 8}
	s, _ := newArenaSimWorld(t, arenaWorld(thin), nil)
	r, _ := startLive(t, s, 1, 1)
	// Long fuse so the projectile can bounce and settle before detonating.
	d := s.data.Grenades["smoke"]
	d.Spec.FuseSeconds = 20
	s.data.Grenades["smoke"] = d
	p := s.Player(r[0])
	p.Move.Pos = Vec3{X: 900, Y: 0, Z: 0}
	p.Yaw = 270 // faces +X
	p.Pitch = 0
	p.Loadout.Grenades = map[string]int{"smoke": 2}

	// Full throw (BtnFire) inherits 50% of the thrower's velocity.
	s.Step(map[PlayerID]Input{p.ID: {Yaw: 270, Slot: SlotGrenade}})
	p.Move.Vel = Vec3{X: 100}
	evs := s.Step(map[PlayerID]Input{p.ID: {Yaw: 270, Buttons: BtnFire}})
	thrown, ok := findEvent(evs, EvGrenadeThrown)
	if !ok {
		t.Fatalf("full throw: no EvGrenadeThrown")
	}
	if thrown.Flags&FlagUnderhand != 0 {
		t.Errorf("full throw set FlagUnderhand")
	}
	if p.ActiveSlot != SlotSecondary || p.ActiveGrenade != "" {
		t.Errorf("after throw slot=%d grenade=%q, want secondary and empty", p.ActiveSlot, p.ActiveGrenade)
	}
	projs := s.Projectiles()
	if len(projs) != 1 || projs[0].Kind != "smoke" {
		t.Fatalf("projectiles = %+v, want one smoke", projs)
	}
	full := projs[0]
	wantFullVX := 750.0 + 50.0
	if math.Abs(full.Vel.X-wantFullVX) > 1e-6 {
		t.Errorf("full throw vx = %v, want %v (throwSpeed + 50%% player vel)", full.Vel.X, wantFullVX)
	}
	if full.Vel.Y > 0 {
		t.Errorf("full throw vy = %v, want <= 0 for level pitch after gravity", full.Vel.Y)
	}

	// Underhand throw (BtnAlt) uses underhandSpeed and sets FlagUnderhand.
	s.Step(map[PlayerID]Input{p.ID: {Yaw: 270, Slot: SlotGrenade}})
	p.Move.Vel = Vec3{X: 100}
	evs = s.Step(map[PlayerID]Input{p.ID: {Yaw: 270, Buttons: BtnAlt}})
	thrown, ok = findEvent(evs, EvGrenadeThrown)
	if !ok {
		t.Fatalf("underhand throw: no EvGrenadeThrown")
	}
	if thrown.Flags&FlagUnderhand == 0 {
		t.Errorf("underhand throw missing FlagUnderhand")
	}
	projs = s.Projectiles()
	if len(projs) != 2 {
		t.Fatalf("projectiles = %d, want 2", len(projs))
	}
	under := projs[1]
	wantUnderVX := 450.0 + 50.0
	if math.Abs(under.Vel.X-wantUnderVX) > 1e-6 {
		t.Errorf("underhand vx = %v, want %v", under.Vel.X, wantUnderVX)
	}
	if full.Vel.X <= under.Vel.X {
		t.Errorf("full throw speed %v not > underhand %v", full.Vel.X, under.Vel.X)
	}
	if p.ActiveSlot != SlotSecondary || p.ActiveGrenade != "" {
		t.Errorf("after underhand throw slot=%d grenade=%q, want secondary and empty", p.ActiveSlot, p.ActiveGrenade)
	}

	// Watch the full-throw projectile bounce off the thin wall and settle.
	const rest = 4.0
	bound := 1000.0 - rest + 0.5
	var bounce Event
	bounced := false
	rested := false
	for i := 0; i < 500; i++ {
		evs = s.Step(nil)
		for _, e := range evs {
			if e.Type == EvGrenadeBounce && e.Value == int32(full.ID) && !bounced {
				bounce, bounced = e, true
			}
		}
		var target *ProjectileState
		for _, pr := range s.Projectiles() {
			if pr.ID == full.ID {
				cp := pr
				target = &cp
			}
		}
		if target == nil {
			t.Fatalf("tick %d: full-throw projectile vanished before fuse", i)
		}
		if target.Pos.X > bound {
			t.Fatalf("tick %d: projectile tunneled to x=%v (wall face at 1000, radius 4)", i, target.Pos.X)
		}
		if target.Resting {
			rested = true
			if target.Vel.Len() > 1e-6 {
				t.Errorf("resting projectile still has velocity %+v", target.Vel)
			}
			break
		}
	}
	if !bounced {
		t.Fatalf("no EvGrenadeBounce for projectile %d", full.ID)
	}
	if math.Abs(bounce.Pos.X-(1000-rest)) > 1.0 {
		t.Errorf("bounce point x = %v, want ~%v", bounce.Pos.X, 1000-rest)
	}
	restitution := 0.55
	wantAfter := -wantFullVX * restitution
	if math.Abs(bounce.Dir.X-wantAfter) > 1.0 {
		t.Errorf("post-bounce vx = %v, want %v (restitution %v)", bounce.Dir.X, wantAfter, restitution)
	}
	if bounce.Pos2.X > -0.9 {
		t.Errorf("bounce normal = %+v, want -X wall normal", bounce.Pos2)
	}
	if !rested {
		t.Errorf("projectile did not come to rest within 500 ticks")
	}
}

func TestGrenadeRollsOnFloor(t *testing.T) {
	s, _ := newArenaSim(t, nil)
	r, _ := startLive(t, s, 1, 1)
	d := s.data.Grenades["smoke"]
	d.Spec.FuseSeconds = 20
	s.data.Grenades["smoke"] = d
	p := s.Player(r[0])
	p.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
	p.Yaw = 0 // north (-Z): clear floor, no walls in the path
	p.Pitch = 0
	p.Loadout.Grenades = map[string]int{"smoke": 1}
	s.Step(map[PlayerID]Input{p.ID: {Yaw: 0, Slot: SlotGrenade}})
	s.Step(map[PlayerID]Input{p.ID: {Yaw: 0, Buttons: BtnFire}})
	projs := s.Projectiles()
	if len(projs) != 1 {
		t.Fatalf("projectiles = %d, want 1", len(projs))
	}
	id := projs[0].ID
	const floorTop = 0.0
	const restY = floorTop + GrenadeRadius

	floorBounces := 0
	rollingTicks := 0
	rested := false
	prevH := 0.0
	for i := 0; i < 400; i++ {
		evs := s.Step(nil)
		for _, e := range evs {
			if e.Type == EvGrenadeBounce && e.Value == int32(id) && e.Pos2.Y > 0.5 {
				floorBounces++
			}
		}
		var pr *ProjectileState
		for _, q := range s.Projectiles() {
			if q.ID == id {
				cp := q
				pr = &cp
			}
		}
		if pr == nil {
			t.Fatalf("tick %d: projectile vanished before its fuse", i)
		}
		if pr.Pos.Y < restY-1e-6 {
			t.Fatalf("tick %d: projectile sank into the floor: y=%v < %v", i, pr.Pos.Y, restY)
		}
		if (pr.Grounded || pr.Resting) && math.Abs(pr.Pos.Y-restY) > 0.05 {
			t.Fatalf("tick %d: grounded projectile y=%v, want %v", i, pr.Pos.Y, restY)
		}
		h := pr.Vel.Len2D()
		if i > 0 && h > prevH+1e-9 {
			t.Fatalf("tick %d: horizontal speed increased %v -> %v", i, prevH, h)
		}
		if pr.Grounded && !pr.Resting && h > 0 {
			rollingTicks++
			if rollingTicks > 1 && h >= prevH {
				t.Fatalf("tick %d: rolling friction did not decrease speed (%v -> %v)", i, prevH, h)
			}
		}
		prevH = h
		if pr.Resting {
			rested = true
			if pr.Pos.Distance(Vec3{X: pr.Pos.X, Y: restY, Z: pr.Pos.Z}) > 1e-9 {
				t.Errorf("resting position y = %v, want %v", pr.Pos.Y, restY)
			}
			break
		}
	}
	if !rested {
		t.Fatalf("projectile did not come to rest within 400 ticks")
	}
	if floorBounces != 1 {
		t.Errorf("floor bounce events = %d, want exactly 1", floorBounces)
	}
	if rollingTicks < 5 {
		t.Errorf("rolling ticks = %d, want >= 5 (rolling friction engaged)", rollingTicks)
	}
}

func TestGrenadeBouncesOffCeiling(t *testing.T) {
	ceiling := Solid{ID: "ceiling", Kind: "box", Min: Vec3{X: -300, Y: 200, Z: -300}, Max: Vec3{X: 300, Y: 240, Z: 300}, Material: "concrete"}
	s, _ := newArenaSimWorld(t, arenaWorld(ceiling), nil)
	r, _ := startLive(t, s, 1, 1)
	d := s.data.Grenades["smoke"]
	d.Spec.FuseSeconds = 20
	s.data.Grenades["smoke"] = d
	p := s.Player(r[0])
	p.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
	p.Loadout.Grenades = map[string]int{"smoke": 1}
	s.Step(map[PlayerID]Input{p.ID: {Yaw: 0, Pitch: 85, Slot: SlotGrenade}})
	evs := s.Step(map[PlayerID]Input{p.ID: {Yaw: 0, Pitch: 85, Buttons: BtnFire}})
	if _, ok := findEvent(evs, EvGrenadeThrown); !ok {
		t.Fatalf("no EvGrenadeThrown")
	}
	projs := s.Projectiles()
	if len(projs) != 1 {
		t.Fatalf("projectiles = %d, want 1", len(projs))
	}
	id := projs[0].ID
	const centerMaxY = 200.0 - GrenadeRadius // ceiling underside 200 minus sphere radius
	var ceilingBounce Event
	bounced := false
	maxY := projs[0].Pos.Y
	for i := 0; i < 120; i++ {
		evs = s.Step(nil)
		for _, e := range evs {
			if e.Type == EvGrenadeBounce && e.Value == int32(id) && e.Pos2.Y < -0.5 {
				ceilingBounce = e
				bounced = true
			}
		}
		projs = s.Projectiles()
		if len(projs) != 1 {
			t.Fatalf("tick %d: projectile vanished before fuse", i)
		}
		pr := projs[0]
		if pr.Pos.Y > maxY {
			maxY = pr.Pos.Y
		}
		if pr.Pos.Y > centerMaxY+0.05 {
			t.Fatalf("tick %d: projectile tunneled into ceiling: y=%v > %v", i, pr.Pos.Y, centerMaxY)
		}
		if bounced && pr.Pos.Y < centerMaxY-30 {
			break
		}
	}
	if !bounced {
		t.Fatalf("no ceiling EvGrenadeBounce with downward normal")
	}
	if math.Abs(ceilingBounce.Pos.Y-centerMaxY) > 0.05 {
		t.Errorf("ceiling bounce y = %v, want ~%v", ceilingBounce.Pos.Y, centerMaxY)
	}
	if ceilingBounce.Dir.Y >= 0 {
		t.Errorf("post-bounce vy = %v, want downward", ceilingBounce.Dir.Y)
	}
	// Post-tick positions already include the downward motion after the bounce
	// inside the same tick; the exact contact point is checked on the event.
	if maxY < centerMaxY-2.0 {
		t.Errorf("projectile never reached the ceiling: max y = %v, want near %v", maxY, centerMaxY)
	}
}

func TestGrenadeFallsOffLedge(t *testing.T) {
	ledge := Solid{ID: "ledge", Kind: "box", Min: Vec3{X: 200, Y: 0, Z: -100}, Max: Vec3{X: 600, Y: 100, Z: 100}, Material: "concrete"}
	s, _ := newArenaSimWorld(t, arenaWorld(ledge), nil)
	startLive(t, s, 1, 1)
	spawnTestProjectile(s, "smoke", Vec3{X: 598, Y: 100 + GrenadeRadius, Z: 0}, Vec3{X: 100}, 0, s.tick+uint32(ticksFor(20)))
	groundedOnce := false
	fell := false
	for i := 0; i < 60; i++ {
		stepTicks(s, 1, nil)
		projs := s.Projectiles()
		if len(projs) != 1 {
			t.Fatalf("tick %d: projectile vanished", i)
		}
		pr := projs[0]
		if pr.Grounded {
			groundedOnce = true
			if math.Abs(pr.Pos.Y-(100+GrenadeRadius)) > 0.05 {
				t.Errorf("tick %d: grounded on ledge y=%v, want %v", i, pr.Pos.Y, 100+GrenadeRadius)
			}
			continue
		}
		if !groundedOnce || pr.Pos.X <= 600 {
			continue
		}
		// Rolled off the ledge: must be falling with no rolling friction.
		if pr.Pos.Y >= 100+GrenadeRadius {
			t.Errorf("tick %d: off-ledge projectile not falling: y=%v", i, pr.Pos.Y)
		}
		h0 := pr.Vel.Len2D()
		y0 := pr.Pos.Y
		stepTicks(s, 1, nil)
		pr = s.Projectiles()[0]
		if pr.Grounded {
			t.Fatalf("tick %d: off-ledge projectile re-grounded mid-air", i)
		}
		if pr.Pos.Y >= y0 {
			t.Errorf("off-ledge projectile did not fall: y %v -> %v", y0, pr.Pos.Y)
		}
		if math.Abs(pr.Vel.Len2D()-h0) > 1e-9 {
			t.Errorf("rolling friction applied mid-air: horizontal speed %v -> %v", h0, pr.Vel.Len2D())
		}
		fell = true
		break
	}
	if !fell {
		t.Fatalf("projectile never rolled off the ledge into free fall")
	}
}

func TestGrenadeInventoryAndCap(t *testing.T) {
	s, _ := newArenaSim(t, nil)
	r, _ := startLive(t, s, 1, 1)
	p := s.Player(r[0])
	p.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
	p.Loadout.Grenades = map[string]int{"frag": 2, "smoke": 1, "flashbang": 1}

	// Slot 4 selects the first owned grenade type (sorted: flashbang).
	evs := s.Step(map[PlayerID]Input{p.ID: {Slot: SlotGrenade}})
	if p.ActiveSlot != SlotGrenade || p.ActiveGrenade != "flashbang" {
		t.Fatalf("slot 4: slot=%d grenade=%q, want grenade flashbang", p.ActiveSlot, p.ActiveGrenade)
	}
	if sw, ok := findEvent(evs, EvSwitch); !ok || sw.Weapon != "flashbang" {
		t.Errorf("slot 4 EvSwitch = %+v/%v, want flashbang", sw, ok)
	}

	// Re-sending Slot=SlotGrenade is idempotent: it never cycles grenade types.
	for i := 0; i < 3; i++ {
		evs = s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Slot: SlotGrenade}})
		if p.ActiveGrenade != "flashbang" {
			t.Fatalf("repeated slot 4 #%d: grenade=%q, want flashbang", i, p.ActiveGrenade)
		}
		if hasEvent(evs, EvSwitch) {
			t.Errorf("repeated slot 4 #%d emitted EvSwitch", i)
		}
	}

	// BtnCycleGrenade cycles through owned types in sorted order and wraps.
	wantOrder := []string{"frag", "smoke", "flashbang"}
	for _, want := range wantOrder {
		s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw)}})
		evs = s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Buttons: BtnCycleGrenade}})
		if p.ActiveGrenade != want {
			t.Fatalf("cycle: grenade=%q, want %q", p.ActiveGrenade, want)
		}
		if sw, ok := findEvent(evs, EvSwitch); !ok || sw.Weapon != want {
			t.Errorf("cycle EvSwitch = %+v/%v, want %s", sw, ok, want)
		}
	}

	// Throw the active flashbang: count 1 -> removed, back to previous slot.
	evs = s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Buttons: BtnFire}})
	if _, ok := findEvent(evs, EvGrenadeThrown); !ok {
		t.Fatalf("throw: no EvGrenadeThrown")
	}
	if _, ok := p.Loadout.Grenades["flashbang"]; ok {
		t.Errorf("flashbang count should be removed at zero, got %v", p.Loadout.Grenades)
	}
	if p.ActiveSlot != SlotSecondary || p.ActiveGrenade != "" {
		t.Errorf("after throw slot=%d grenade=%q, want secondary/empty", p.ActiveSlot, p.ActiveGrenade)
	}

	// Select slot 4 again -> frag (first sorted), throw one of two -> count 1.
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Slot: SlotGrenade}})
	if p.ActiveGrenade != "frag" {
		t.Fatalf("reselect: grenade=%q, want frag", p.ActiveGrenade)
	}
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw)}})
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Buttons: BtnFire}})
	if p.Loadout.Grenades["frag"] != 1 {
		t.Errorf("frag count = %d, want 1", p.Loadout.Grenades["frag"])
	}
	if p.ActiveSlot != SlotSecondary || p.ActiveGrenade != "" {
		t.Errorf("after frag throw slot=%d grenade=%q, want secondary/empty", p.ActiveSlot, p.ActiveGrenade)
	}
	// Second frag throw removes the type.
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Slot: SlotGrenade}})
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw)}})
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Buttons: BtnFire}})
	if _, ok := p.Loadout.Grenades["frag"]; ok {
		t.Errorf("frag should be removed after last throw, got %v", p.Loadout.Grenades)
	}
	// Slot 4 now picks smoke.
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Slot: SlotGrenade}})
	if p.ActiveSlot != SlotGrenade || p.ActiveGrenade != "smoke" {
		t.Errorf("reselect after frag exhausted: slot=%d grenade=%q, want smoke", p.ActiveSlot, p.ActiveGrenade)
	}

	// Cannot throw without a grenade: slot 4 is a no-op and BtnFire throws none.
	p.Loadout.Grenades = map[string]int{}
	p.ActiveGrenade = ""
	s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Slot: SlotSecondary}})
	before := len(s.Projectiles())
	evs = s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Slot: SlotGrenade, Buttons: BtnFire}})
	if hasEvent(evs, EvGrenadeThrown) {
		t.Errorf("threw a grenade with an empty inventory")
	}
	if len(s.Projectiles()) != before {
		t.Errorf("projectiles changed from %d to %d with empty inventory", before, len(s.Projectiles()))
	}
	if p.ActiveSlot == SlotGrenade {
		t.Errorf("empty inventory still selected grenade slot")
	}

	// Cart cap: max 4 grenades total, max 2 flashbangs (buy window, siesta).
	bs, _ := newTestSim(t, nil)
	br, _ := startFreeze(t, bs, 1, 1)
	bp := bs.Player(br[0])
	bp.Money = 16000
	for _, item := range []string{"flashbang", "flashbang", "frag", "smoke"} {
		if err := bs.Buy(br[0], item); err != nil {
			t.Fatalf("Buy %s: %v", item, err)
		}
	}
	if err := bs.Buy(br[0], "smoke"); !errors.Is(err, ErrGrenadeLimit) {
		t.Errorf("5th grenade err = %v, want ErrGrenadeLimit", err)
	}
	if err := bs.Buy(br[0], "flashbang"); !errors.Is(err, ErrGrenadeLimit) {
		t.Errorf("3rd flashbang err = %v, want ErrGrenadeLimit", err)
	}
}
