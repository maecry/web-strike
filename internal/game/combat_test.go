package game

import (
	"math"
	"testing"
)

// ---- synthetic open arena for weapon/combat tests ----

func arenaWorld(extra ...Solid) *World {
	solids := []Solid{
		{ID: "floor", Kind: "box", Min: Vec3{X: -3000, Y: -16, Z: -3000}, Max: Vec3{X: 3000, Y: 0, Z: 3000}, Material: "concrete"},
		{ID: "wall", Kind: "box", Min: Vec3{X: 1000, Y: 0, Z: -400}, Max: Vec3{X: 1160, Y: 400, Z: 400}, Material: "concrete", Thickness: 160},
	}
	solids = append(solids, extra...)
	w, err := buildWorld(&MapData{Version: 1, Name: "arena", Solids: solids})
	if err != nil {
		panic(err)
	}
	return w
}

func newArenaSimWorld(t *testing.T, w *World, mut func(*MatchConfig)) (*Sim, MatchConfig) {
	t.Helper()
	cfg := testConfig(func(c *MatchConfig) {
		c.Round = 3600
		if mut != nil {
			mut(c)
		}
	})
	return NewSim(w, testData(t), cfg), cfg
}

func newArenaSim(t *testing.T, mut func(*MatchConfig)) (*Sim, MatchConfig) {
	t.Helper()
	return newArenaSimWorld(t, arenaWorld(), mut)
}

func eyePos(p *Player) Vec3 {
	return p.Move.Pos.Add(Vec3{Y: EyeHeight(p.Move.DuckFrac)})
}

func aimAngles(from, to Vec3) (yaw, pitch float64) {
	d := to.Sub(from)
	yaw = math.Atan2(-d.X, -d.Z) * 180 / math.Pi
	pitch = math.Atan2(d.Y, math.Hypot(d.X, d.Z)) * 180 / math.Pi
	return
}

func chestPoint(feet Vec3, duck float64) Vec3 {
	return feet.Add(Vec3{Y: HullHeight(duck) * 0.66})
}

func headPoint(feet Vec3, duck float64) Vec3 {
	h := HullHeight(duck)
	return feet.Add(Vec3{Y: h - h*0.17/2})
}

func TestComputeDamage(t *testing.T) {
	def := testData(t).Weapons["marauder"]
	cases := []struct {
		name       string
		group      HitGroup
		dist       float64
		armor      int
		helmet     bool
		wantHealth int
		wantArmor  int
	}{
		{"unarmored chest", HitChest, 0, 0, false, 36, 0},
		{"armored chest no helmet", HitChest, 0, 100, false, 28, 4},
		{"armored helmeted headshot", HitHead, 0, 100, true, 112, 16},
		{"unhelmeted headshot", HitHead, 0, 100, false, 144, 0},
		{"legs", HitLeg, 0, 0, false, 27, 0},
		{"stomach", HitStomach, 0, 0, false, 45, 0},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h, a := ComputeDamage(def, tc.group, tc.dist, tc.armor, tc.helmet)
			if h != tc.wantHealth || a != tc.wantArmor {
				t.Errorf("ComputeDamage = %d/%d, want %d/%d", h, a, tc.wantHealth, tc.wantArmor)
			}
		})
	}
	if rm := RangeModified(def, 500); math.Abs(rm-36*math.Pow(0.98, 500.0/500.0)) > 1e-9 {
		t.Errorf("RangeModified(500) = %v, want %v", rm, 36*math.Pow(0.98, 1))
	}
	if rm := RangeModified(def, 0); rm != 36 {
		t.Errorf("RangeModified(0) = %v, want 36", rm)
	}
}

func TestHitGroupAt(t *testing.T) {
	stances := []struct {
		name    string
		duck    float64
		heights map[HitGroup]float64
	}{
		{"standing", 0, map[HitGroup]float64{HitHead: 66, HitChest: 48, HitStomach: 30, HitLeg: 12}},
		{"crouched", 1, map[HitGroup]float64{HitHead: 50, HitChest: 36, HitStomach: 23, HitLeg: 9}},
	}
	for _, st := range stances {
		for group, y := range st.heights {
			origin := Vec3{X: 0, Y: y, Z: -80}
			got, ok := HitGroupAt(origin, Vec3{Z: 1}, Vec3{}, st.duck)
			if !ok || got != group {
				t.Errorf("%s y=%v: HitGroupAt = %v/%v, want %v/true", st.name, y, got, ok, group)
			}
		}
	}
	// A ray passing above the standing head and the same ray low misses / hits legs.
	if _, ok := HitGroupAt(Vec3{X: 0, Y: 90, Z: -80}, Vec3{Z: 1}, Vec3{}, 0); ok {
		t.Errorf("ray above head reported a hit")
	}
}

func TestLagCompensation(t *testing.T) {
	s, _ := newArenaSim(t, nil)
	r, w := startLive(t, s, 1, 1)
	shooter, target := s.Player(r[0]), s.Player(w[0])
	s.equipWeapon(shooter, "marauder")
	placePlayer(shooter, Vec3{X: -200})

	// Record the target at the old position, then move it 64 u over 6 ticks.
	oldFeet := Vec3{}
	placePlayer(target, oldFeet)
	s.Step(nil)
	for i := 1; i <= 6; i++ {
		placePlayer(target, Vec3{Z: 64 * float64(i) / 6})
		s.Step(nil)
	}
	now := s.Tick()
	if target.Move.Pos.Z != 64 {
		t.Fatalf("target z = %v, want 64", target.Move.Pos.Z)
	}
	yaw, pitch := aimAngles(eyePos(shooter), chestPoint(oldFeet, 0))
	evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: float32(yaw), Pitch: float32(pitch), Buttons: BtnFire, Tick: now - 6}})
	ev, ok := findEvent(evs, EvShot)
	if !ok {
		t.Fatalf("no EvShot")
	}
	if ev.Target != w[0] {
		t.Fatalf("lag-compensated shot target = %d, want %d (events %+v)", ev.Target, w[0], evs)
	}
	if target.Health >= 100 {
		t.Errorf("target health = %d, want damage from rewound hit", target.Health)
	}

	// Older than 13 ticks (200 ms) clamps to now-13.
	placePlayer(target, Vec3{})
	s.Step(nil)
	for i := 1; i <= 20; i++ {
		placePlayer(target, Vec3{Z: 10 * float64(i)})
		s.Step(nil)
	}
	now2 := s.Tick()
	pOld := s.RewindPos(w[0], now2-30, now2)
	pCap := s.RewindPos(w[0], now2-13, now2)
	pRecent := s.RewindPos(w[0], now2-2, now2)
	if pOld != pCap {
		t.Errorf("RewindPos older than 13 ticks = %+v, want clamped %+v", pOld, pCap)
	}
	if math.Abs(pCap.Z-70) > 1e-6 {
		t.Errorf("clamped rewind z = %v, want 70 (now-13)", pCap.Z)
	}
	if math.Abs(pRecent.Z-180) > 1e-6 {
		t.Errorf("recent rewind z = %v, want 180 (now-2)", pRecent.Z)
	}
	if pOld == pRecent {
		t.Errorf("old rewind unexpectedly equals recent position")
	}
}

func TestWallPenetration(t *testing.T) {
	crate := func(id string, x float64) Solid {
		return Solid{ID: id, Kind: "box", Min: Vec3{X: x, Y: 0, Z: -100}, Max: Vec3{X: x + 32, Y: 120, Z: 100}, Material: "wood", Penetrable: true, Thickness: 32}
	}
	run := func(t *testing.T, crates []Solid, targetX float64) (victim *Player, evs []Event) {
		t.Helper()
		s, _ := newArenaSimWorld(t, arenaWorld(crates...), nil)
		r, w := startLive(t, s, 1, 1)
		shooter, target := s.Player(r[0]), s.Player(w[0])
		s.equipWeapon(shooter, "marauder")
		placePlayer(shooter, Vec3{X: -100})
		placePlayer(target, Vec3{X: targetX})
		yaw, pitch := aimAngles(eyePos(shooter), chestPoint(target.Move.Pos, 0))
		evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: float32(yaw), Pitch: float32(pitch), Buttons: BtnFire}})
		return target, evs
	}

	t.Run("penetrable crate reduces damage and hits", func(t *testing.T) {
		victim, evs := run(t, []Solid{crate("crate1", 100)}, 300)
		lost := 100 - victim.Health
		if lost <= 0 || lost >= 35 {
			t.Fatalf("damage through crate = %d, want reduced but > 0 (health %d)", lost, victim.Health)
		}
		ev, ok := findEvent(evs, EvShot)
		if !ok || ev.Target != victim.ID || ev.Flags&FlagHeadshot != 0 {
			t.Errorf("EvShot = %+v (ok=%v), want target %d", ev, ok, victim.ID)
		}
		if !hasEvent(evs, EvHitConfirm) || !hasEvent(evs, EvImpact) {
			t.Errorf("missing EvHitConfirm/EvImpact through crate: %+v", evs)
		}
	})

	t.Run("two penetrable layers hit with less damage", func(t *testing.T) {
		victim, _ := run(t, []Solid{crate("crate1", 100), crate("crate2", 200)}, 400)
		lost := 100 - victim.Health
		if lost <= 0 || lost >= 18 {
			t.Fatalf("damage through two layers = %d, want reduced below one-layer damage", lost)
		}
	})

	t.Run("three penetrable layers stop after two", func(t *testing.T) {
		victim, evs := run(t, []Solid{crate("crate1", 100), crate("crate2", 200), crate("crate3", 300)}, 500)
		if victim.Health != 100 {
			t.Errorf("victim health = %d, want 100 after three penetrable layers", victim.Health)
		}
		if hasEvent(evs, EvHitConfirm) {
			t.Errorf("unexpected EvHitConfirm")
		}
		if ev, _ := findEvent(evs, EvShot); ev.Target != 0 {
			t.Errorf("EvShot target = %d, want 0", ev.Target)
		}
		if n := countEvents(evs, EvImpact); n != 3 {
			t.Errorf("EvImpact count = %d, want 3 (two passed layers + blocking layer)", n)
		}
	})

	t.Run("non-penetrable 160u wall blocks", func(t *testing.T) {
		block := Solid{ID: "block", Kind: "box", Min: Vec3{X: 100, Y: 0, Z: -100}, Max: Vec3{X: 260, Y: 200, Z: 100}, Material: "metal", Thickness: 160}
		victim, evs := run(t, []Solid{block}, 500)
		if victim.Health != 100 {
			t.Errorf("victim health = %d, want 100 behind solid wall", victim.Health)
		}
		if hasEvent(evs, EvHitConfirm) {
			t.Errorf("unexpected EvHitConfirm behind wall")
		}
		if ev, _ := findEvent(evs, EvShot); ev.Target != 0 {
			t.Errorf("EvShot target = %d, want 0", ev.Target)
		}
		if ev, ok := findEvent(evs, EvImpact); !ok || ev.Flags != 1 {
			t.Errorf("EvImpact = %+v (ok=%v), want metal surface flag 1", ev, ok)
		}
	})
}

func TestImpactSurfaceFlags(t *testing.T) {
	cases := map[string]uint8{
		"metal": 1, "shutter": 1,
		"wood_door": 2, "wood_crate": 2, "awning": 2,
		"concrete": 0, "plaster_wall": 0, "": 0,
	}
	for mat, want := range cases {
		if got := impactSurface(mat); got != want {
			t.Errorf("impactSurface(%q) = %d, want %d", mat, got, want)
		}
	}
}

func TestWeaponSwitchDropPickup(t *testing.T) {
	s, _ := newArenaSim(t, nil)
	r, w := startLive(t, s, 2, 1)
	picker, victim, killer := s.Player(r[0]), s.Player(r[1]), s.Player(w[0])
	placePlayer(picker, Vec3{X: -200, Z: 40})
	placePlayer(victim, Vec3{X: -200})
	placePlayer(killer, Vec3{X: 500, Z: 500})
	marauder := s.equipWeapon(victim, "marauder")

	// Fire two real shots so the drop carries a used magazine.
	for i := 0; i < 8; i++ {
		s.Step(map[PlayerID]Input{victim.ID: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
	}
	if marauder.Ammo != 28 || marauder.ShotsFired != 2 {
		t.Fatalf("victim marauder ammo=%d shots=%d, want 28/2", marauder.Ammo, marauder.ShotsFired)
	}

	// Kill the victim: primary drops at their feet with carried ammo.
	killEvs := s.ApplyDamage(victim, 500, 0, killer.ID, "hush", false)
	if !hasEvent(killEvs, EvDrop) {
		t.Errorf("no EvDrop on primary-carrying death")
	}
	if victim.Loadout.Primary != "" {
		t.Errorf("victim still owns primary %q after death", victim.Loadout.Primary)
	}
	if len(s.Drops) != 1 {
		t.Fatalf("drops = %d, want 1", len(s.Drops))
	}
	drop := s.Drops[0]
	if drop.Instance.ID != "marauder" || drop.Instance.Ammo != 28 || drop.Instance.Reserve != 90 {
		t.Fatalf("drop = %+v, want marauder 28/90", drop)
	}

	// Nearby living player holding Use picks it up with ammo carried over.
	evs := s.Step(map[PlayerID]Input{picker.ID: {Yaw: float32(picker.Yaw), Buttons: BtnUse}})
	if ev, ok := findEvent(evs, EvPickup); !ok || ev.Weapon != "marauder" || ev.Actor != picker.ID {
		t.Fatalf("EvPickup = %+v (ok=%v), want marauder pickup by %d", ev, ok, picker.ID)
	}
	if picker.Loadout.Primary != "marauder" || picker.ActiveSlot != SlotPrimary {
		t.Fatalf("picker primary=%q slot=%d, want marauder/primary", picker.Loadout.Primary, picker.ActiveSlot)
	}
	aw := s.ActiveWeapon(picker)
	if aw == nil || aw.ID != "marauder" || aw.Ammo != 28 || aw.Reserve != 90 {
		t.Fatalf("picked-up weapon = %+v, want marauder 28/90", aw)
	}
	if len(s.Drops) != 0 {
		t.Errorf("drops after pickup = %d, want 0", len(s.Drops))
	}

	// Dropping the active primary swaps to the pistol.
	evs = s.Step(map[PlayerID]Input{picker.ID: {Yaw: float32(picker.Yaw), Buttons: BtnDrop}})
	if ev, ok := findEvent(evs, EvDrop); !ok || ev.Weapon != "marauder" {
		t.Errorf("EvDrop = %+v (ok=%v), want marauder", ev, ok)
	}
	if picker.Loadout.Primary != "" || picker.ActiveSlot != SlotSecondary {
		t.Errorf("after dropping primary: primary=%q slot=%d, want empty/secondary", picker.Loadout.Primary, picker.ActiveSlot)
	}
	if aw := s.ActiveWeapon(picker); aw == nil || aw.ID != "sparrow" {
		t.Errorf("active after primary drop = %+v, want sparrow", aw)
	}
	if len(s.Drops) != 1 {
		t.Fatalf("drops after BtnDrop = %d, want 1", len(s.Drops))
	}
	// Dropping the active pistol swaps to the blade.
	s.Step(nil)
	evs = s.Step(map[PlayerID]Input{picker.ID: {Yaw: float32(picker.Yaw), Buttons: BtnDrop}})
	if ev, ok := findEvent(evs, EvDrop); !ok || ev.Weapon != "sparrow" {
		t.Errorf("second EvDrop = %+v (ok=%v), want sparrow", ev, ok)
	}
	if picker.Loadout.Secondary != "" || picker.ActiveSlot != SlotBlade {
		t.Errorf("after dropping pistol: secondary=%q slot=%d, want empty/blade", picker.Loadout.Secondary, picker.ActiveSlot)
	}
	if aw := s.ActiveWeapon(picker); aw == nil || aw.ID != "blade" {
		t.Errorf("active after pistol drop = %+v, want blade", aw)
	}
}

func TestAllGunsFireAndReload(t *testing.T) {
	ids := make([]string, 0, len(testData(t).Weapons))
	for id := range testData(t).Weapons {
		ids = append(ids, id)
	}
	// Deterministic order.
	for i := 0; i < len(ids); i++ {
		for j := i + 1; j < len(ids); j++ {
			if ids[j] < ids[i] {
				ids[i], ids[j] = ids[j], ids[i]
			}
		}
	}
	for _, id := range ids {
		t.Run(id, func(t *testing.T) {
			s, _ := newArenaSim(t, nil)
			r, w := startLive(t, s, 1, 1)
			shooter, other := s.Player(r[0]), s.Player(w[0])
			placePlayer(other, Vec3{X: 0, Z: 2500})
			def := s.Data().Weapons[id]
			inst := s.equipWeapon(shooter, id)
			placePlayer(shooter, Vec3{X: -100})
			shooter.Yaw, shooter.Pitch = -90, 0
			if inst.Ammo != def.MagSize || inst.Reserve != def.ReserveMax {
				t.Fatalf("initial ammo = %d/%d, want %d/%d", inst.Ammo, inst.Reserve, def.MagSize, def.ReserveMax)
			}
			if got := s.weaponMaxSpeed(shooter); got != def.MaxSpeed {
				t.Errorf("weapon max speed = %v, want %v (data)", got, def.MaxSpeed)
			}

			evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnFire}})
			ev, ok := findEvent(evs, EvShot)
			if !ok || ev.Weapon != id || ev.Actor != r[0] {
				t.Fatalf("EvShot = %+v (ok=%v), want weapon %s by %d", ev, ok, id, r[0])
			}

			if id == "blade" {
				if inst.Ammo != 0 || inst.ShotsFired != 1 {
					t.Errorf("blade ammo=%d shots=%d, want 0/1", inst.Ammo, inst.ShotsFired)
				}
				stepTicks(s, 1, nil)
				evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnReload}})
				if inst.Reloading || hasEvent(evs, EvReloadStart) || hasEvent(evs, EvReloadEnd) {
					t.Errorf("blade must skip reload: %+v", evs)
				}
				return
			}
			if inst.Ammo != def.MagSize-1 || inst.ShotsFired != 1 {
				t.Fatalf("after shot ammo=%d shots=%d, want %d/1", inst.Ammo, inst.ShotsFired, def.MagSize-1)
			}
			if inst.NextFireTick != s.Tick()+uint32(ticksFor(def.CycleTime)) {
				t.Errorf("NextFireTick = %d, want %d", inst.NextFireTick, s.Tick()+uint32(ticksFor(def.CycleTime)))
			}

			// Reload completes exactly at reloadTime from the press tick.
			stepTicks(s, 1, nil)
			evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: -90, Pitch: 0, Buttons: BtnReload}})
			if !hasEvent(evs, EvReloadStart) || !inst.Reloading {
				t.Fatalf("reload did not start: reloading=%v events=%+v", inst.Reloading, evs)
			}
			startTick := s.Tick()
			rt := ticksFor(def.ReloadTime)
			if inst.ReloadEndTick != startTick+uint32(rt) {
				t.Fatalf("ReloadEndTick = %d, want %d", inst.ReloadEndTick, startTick+uint32(rt))
			}
			if early := stepTicks(s, rt-1, nil); hasEvent(early, EvReloadEnd) || !inst.Reloading {
				t.Fatalf("reload ended early at tick %d (reloading=%v)", s.Tick(), inst.Reloading)
			}
			evs = stepTicks(s, 1, nil)
			if !hasEvent(evs, EvReloadEnd) || inst.Reloading {
				t.Fatalf("reload did not end at reloadTime: reloading=%v events=%+v", inst.Reloading, evs)
			}
			if inst.Ammo != def.MagSize || inst.Reserve != def.ReserveMax-1 {
				t.Errorf("ammo after reload = %d/%d, want %d/%d", inst.Ammo, inst.Reserve, def.MagSize, def.ReserveMax-1)
			}
			if inst.ReloadEndTick != 0 {
				t.Errorf("ReloadEndTick = %d after reload, want 0", inst.ReloadEndTick)
			}
		})
	}
}

func TestFriendlyFireOff(t *testing.T) {
	s, _ := newArenaSim(t, nil)
	r, w := startLive(t, s, 2, 1)
	shooter, friend, enemy := s.Player(r[0]), s.Player(r[1]), s.Player(w[0])
	s.equipWeapon(shooter, "marauder")
	placePlayer(shooter, Vec3{X: -100})
	placePlayer(friend, Vec3{X: 200})
	placePlayer(enemy, Vec3{X: 0, Z: 2500})
	friend.Armor = 100

	// Raider shoots Raider: no health or armor damage.
	yaw, pitch := aimAngles(eyePos(shooter), chestPoint(friend.Move.Pos, 0))
	evs := s.Step(map[PlayerID]Input{r[0]: {Yaw: float32(yaw), Pitch: float32(pitch), Buttons: BtnFire}})
	if !hasEvent(evs, EvShot) {
		t.Fatalf("friendly shot emitted no EvShot")
	}
	if hasEvent(evs, EvDamage) || hasEvent(evs, EvKill) || hasEvent(evs, EvHitConfirm) {
		t.Errorf("friendly fire produced damage events: %+v", evs)
	}
	if friend.Health != 100 || friend.Armor != 100 {
		t.Errorf("friendly target health/armor = %d/%d, want 100/100", friend.Health, friend.Armor)
	}

	// Raider shoots Warden: armored chest takes 28 health / 4 armor at ~300 u.
	placePlayer(enemy, Vec3{X: 200})
	enemy.Armor = 100
	stepTicks(s, 40, nil) // let recoil/fire inaccuracy settle
	yaw, pitch = aimAngles(eyePos(shooter), chestPoint(enemy.Move.Pos, 0))
	evs = s.Step(map[PlayerID]Input{r[0]: {Yaw: float32(yaw), Pitch: float32(pitch), Buttons: BtnFire}})
	if !hasEvent(evs, EvHitConfirm) || !hasEvent(evs, EvDamage) {
		t.Fatalf("enemy shot missing EvHitConfirm/EvDamage: %+v", evs)
	}
	if enemy.Health != 72 || enemy.Armor != 96 {
		t.Errorf("armored enemy health/armor = %d/%d, want 72/96", enemy.Health, enemy.Armor)
	}
}
