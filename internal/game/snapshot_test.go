package game

import (
	"errors"
	"testing"
)

func snapshotPlayer(t *testing.T, snap Snapshot, id PlayerID) PlayerState {
	t.Helper()
	for _, ps := range snap.Players {
		if ps.ID == id {
			return ps
		}
	}
	t.Fatalf("snapshot has no player %d (players: %d)", id, len(snap.Players))
	return PlayerState{}
}

func TestBuildSnapshotPlayerStateAndSpotted(t *testing.T) {
	s, cfg := newArenaSim(t, nil)
	r, w := startLive(t, s, 1, 1)
	raider, warden := s.Player(r[0]), s.Player(w[0])

	s.equipWeapon(raider, "marauder")
	placePlayer(raider, Vec3{X: 0, Z: 0})
	placePlayer(warden, Vec3{X: 0, Z: -300})
	raider.Yaw, raider.Pitch = 0, 2.5 // faces north (-Z) at the Warden
	warden.Yaw = 0                    // faces away from the Raider
	raider.Move.Vel = Vec3{X: 12.5, Z: -4.5}
	raider.Move.DuckFrac = 0.5
	raider.Move.DuckHeld = true
	raider.Move.Stamina = 33.5
	raider.Health, raider.Armor, raider.Helmet = 86, 92, true
	raider.Money = 3250
	raider.Loadout.Grenades = map[string]int{"frag": 1, "flashbang": 2, "smoke": 1, "firebomb": 0, "incendiary": 3}
	s.spottedUntil = nil // drop any lingering spawn-time spots
	s.ComputeSpotted()

	snap := s.BuildSnapshot(r[0])
	if snap.Tick != s.Tick() || snap.Self != r[0] || snap.Phase != PhaseLive {
		t.Errorf("header = tick %d self %d phase %v, want %d %d live", snap.Tick, snap.Self, snap.Phase, s.Tick(), r[0])
	}
	if snap.Round != 1 || snap.FirstTo != cfg.FirstTo || snap.ScoreRaiders != 0 || snap.ScoreWardens != 0 {
		t.Errorf("round/scores = r%d firstTo %d %d-%d", snap.Round, snap.FirstTo, snap.ScoreRaiders, snap.ScoreWardens)
	}
	wantEnds := float64(s.Tick()+uint32(ticksFor(cfg.Round)-s.PhaseTicks())) / TickRate
	if snap.PhaseEndsAt != wantEnds {
		t.Errorf("phaseEndsAt = %v, want %v", snap.PhaseEndsAt, wantEnds)
	}
	wantYou := PlayerPrivate{
		Money: 3250, Primary: "marauder", Secondary: "sparrow",
		Grenades:   [5]uint8{1, 2, 1, 0, 3},
		HasBomb:    true,
		OwnedSlots: OwnedSlotPrimary | OwnedSlotSecondary | OwnedSlotBlade | OwnedSlotGrenade | OwnedSlotCharge,
	}
	if snap.You != wantYou {
		t.Errorf("you = %+v, want %+v", snap.You, wantYou)
	}
	if len(snap.Players) != 2 {
		t.Fatalf("players = %d, want 2", len(snap.Players))
	}

	rs := snapshotPlayer(t, snap, r[0])
	wantAmmo := uint16(s.Data().Weapons["marauder"].MagSize)
	wantReserve := uint16(s.Data().Weapons["marauder"].ReserveMax)
	if rs.Team != TeamRaiders || rs.Pos != (Vec3{X: 0, Z: 0}) || rs.Vel != (Vec3{X: 12.5, Z: -4.5}) || !rs.OnGround {
		t.Errorf("raider transform = %+v", rs)
	}
	if rs.DuckFrac != 0.5 || rs.Stamina != 33.5 || rs.Yaw != 0 || rs.Pitch != 2.5 {
		t.Errorf("raider move = duck %v stamina %v yaw %v pitch %v", rs.DuckFrac, rs.Stamina, rs.Yaw, rs.Pitch)
	}
	if rs.Flags != PlayerFlagAlive|PlayerFlagOnGround|PlayerFlagDucking {
		t.Errorf("raider flags = %08b, want alive|onGround|ducking", rs.Flags)
	}
	if rs.Health != 86 || rs.Armor != 92 || !rs.Helmet || rs.ActiveSlot != SlotPrimary || rs.WeaponID != "marauder" || rs.Ammo != wantAmmo || rs.Reserve != wantReserve || rs.ZoomLevel != 0 {
		t.Errorf("raider kit = %+v", rs)
	}

	// Warden holds the silenced default pistol; scoped state comes from the
	// active weapon runtime.
	ws := snapshotPlayer(t, snap, w[0])
	wh := s.Data().Weapons["hush"]
	if ws.Team != TeamWardens || ws.WeaponID != "hush" || ws.ActiveSlot != SlotSecondary || ws.Ammo != uint16(wh.MagSize) {
		t.Errorf("warden kit = %+v", ws)
	}
	if ws.Flags&PlayerFlagSilenced == 0 || ws.Flags&PlayerFlagScoped != 0 {
		t.Errorf("warden flags = %08b, want silenced and not scoped", ws.Flags)
	}
	s.equipWeapon(warden, "kestrel")
	kw := s.ActiveWeapon(warden)
	kw.Scoped, kw.ZoomLevel = true, 1
	snap = s.BuildSnapshot(r[0])
	ws = snapshotPlayer(t, snap, w[0])
	if ws.Flags&PlayerFlagScoped == 0 || ws.WeaponID != "kestrel" || ws.ZoomLevel != 1 {
		t.Errorf("scoped warden = weapon %q zoom %d flags %08b", ws.WeaponID, ws.ZoomLevel, ws.Flags)
	}

	// Per-recipient spotted: Raider sees Warden; Warden (facing away) sees nobody.
	if got := s.BuildSnapshot(r[0]).Spotted; len(got) != 1 || got[0] != w[0] {
		t.Errorf("raider spotted = %v, want [%d]", got, w[0])
	}
	if got := s.BuildSnapshot(w[0]).Spotted; len(got) != 0 {
		t.Errorf("warden spotted = %v, want empty", got)
	}

	// Dead players stay in the snapshot with the alive flag cleared, and
	// carry no spot.
	killPlayer(t, s, w[0], r[0])
	snap = s.BuildSnapshot(r[0])
	if len(snap.Players) != 2 {
		t.Fatalf("players after kill = %d, want 2", len(snap.Players))
	}
	ws = snapshotPlayer(t, snap, w[0])
	if ws.Flags&PlayerFlagAlive != 0 || ws.Health != 0 {
		t.Errorf("dead warden flags %08b health %d, want not alive / 0", ws.Flags, ws.Health)
	}
	if len(snap.Spotted) != 0 {
		t.Errorf("spotted after kill = %v, want empty", snap.Spotted)
	}
}

func TestBuildSnapshotTimersBombAndUtility(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.Freeze = 0.5
		c.Round = 10
		c.Bomb = 2
		c.Plant = 0.5
		c.Defuse = 1
		c.DefuseKit = 0.5
		c.RoundEndDelay = 0.5
	})
	r, w := setupTeams(t, s, 1, 1)
	stepTicks(s, 1, nil) // lobby -> freeze
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase = %v, want freeze", s.Phase())
	}
	freezeEnds := float64(s.Tick()+uint32(ticksFor(cfg.Freeze))) / TickRate
	snap := s.BuildSnapshot(r[0])
	if snap.Phase != PhaseFreeze || snap.PhaseEndsAt != freezeEnds {
		t.Errorf("freeze phaseEndsAt = %v, want %v", snap.PhaseEndsAt, freezeEnds)
	}
	stepTicks(s, 3, nil)
	if got := s.BuildSnapshot(r[0]).PhaseEndsAt; got != freezeEnds {
		t.Errorf("freeze phaseEndsAt after 3 ticks = %v, want %v", got, freezeEnds)
	}

	advanceTo(t, s, PhaseLive, 1000)
	liveEnds := float64(s.Tick()+uint32(ticksFor(cfg.Round))) / TickRate
	snap = s.BuildSnapshot(r[0])
	if snap.Phase != PhaseLive || snap.PhaseEndsAt != liveEnds {
		t.Errorf("live phaseEndsAt = %v, want %v", snap.PhaseEndsAt, liveEnds)
	}

	// Planting in progress is visible as PlantProgress.
	carrier := bombCarrier(s)
	if carrier == 0 {
		t.Fatal("no bomb carrier")
	}
	placePlayer(s.Player(carrier), testSiteB)
	stepTicks(s, 2, map[PlayerID]Input{carrier: {Buttons: BtnUse}})
	snap = s.BuildSnapshot(carrier)
	plantTicks := ticksFor(cfg.Plant)
	if snap.Bomb.Planted || snap.Bomb.Carrier != carrier || snap.Bomb.PlantProgress != float32(2)/float32(plantTicks) || snap.Bomb.PlantTick != 0 || snap.Bomb.ExplodeTick != 0 {
		t.Errorf("planting bomb = %+v, want carrier %d progress %v", snap.Bomb, carrier, float32(2)/float32(plantTicks))
	}

	stepTicks(s, plantTicks-2, map[PlayerID]Input{carrier: {Buttons: BtnUse}})
	if s.Bomb.Phase != BombPlanted {
		t.Fatalf("bomb phase = %v, want planted", s.Bomb.Phase)
	}
	plantTick := s.Tick()
	bombTicks := ticksFor(cfg.Bomb)
	snap = s.BuildSnapshot(carrier)
	if !snap.Bomb.Planted || snap.Bomb.Carrier != 0 || snap.Bomb.Pos != testSiteB || snap.Bomb.PlantTick != plantTick || snap.Bomb.ExplodeTick != plantTick+uint32(bombTicks) || snap.Bomb.PlantProgress != 0 {
		t.Errorf("planted bomb = %+v, want plantTick %d explode %d", snap.Bomb, plantTick, plantTick+uint32(bombTicks))
	}
	if want := float64(plantTick+uint32(bombTicks)) / TickRate; snap.PhaseEndsAt != want {
		t.Errorf("phaseEndsAt with planted charge = %v, want %v", snap.PhaseEndsAt, want)
	}

	// Defusing in progress exposes Defuser/DefuseEndTick/DefuseProgress.
	defuser := w[0]
	placePlayer(s.Player(defuser), testSiteB)
	stepTicks(s, 10, map[PlayerID]Input{defuser: {Buttons: BtnUse}})
	defuseTicks := ticksFor(cfg.Defuse)
	snap = s.BuildSnapshot(carrier)
	if snap.Bomb.Defuser != defuser || snap.Bomb.DefuseEndTick != s.Tick()+uint32(defuseTicks-10) || snap.Bomb.DefuseProgress != float32(10)/float32(defuseTicks) || snap.Bomb.Defuser == 0 {
		t.Errorf("defusing bomb = %+v, want defuser %d end %d progress %v", snap.Bomb, defuser, s.Tick()+uint32(defuseTicks-10), float32(10)/float32(defuseTicks))
	}

	// Late joiners see absolute end ticks for utilities and the same phase end.
	spawnTestProjectile(s, "frag", Vec3{X: 10, Y: 20, Z: 30}, Vec3{X: 1, Y: 2, Z: 3}, carrier, s.Tick()+40)
	s.smokes = append(s.smokes, SmokeState{ID: 7, Pos: Vec3{X: 1, Y: 2, Z: 3}, Radius: 144, Owner: defuser, StartTick: s.Tick() - 5, EndTick: s.Tick() + 500})
	s.fires = append(s.fires, FireState{ID: 9, Kind: "incendiary", Pos: Vec3{X: 4, Y: 0, Z: 5}, Radius: 150, Owner: defuser, StartTick: s.Tick() - 3, EndTick: s.Tick() + 300, NextDamageTick: s.Tick() + 13})

	late := s.AddJoiningPlayer("late")
	if late == 0 {
		t.Fatal("AddJoiningPlayer returned 0")
	}
	ls := s.BuildSnapshot(late)
	if len(ls.Projectiles) != 1 || ls.Projectiles[0].EndTick != s.Tick()+40 || len(ls.Smokes) != 1 || ls.Smokes[0].EndTick != s.Tick()+500 || len(ls.Fires) != 1 || ls.Fires[0].EndTick != s.Tick()+300 || ls.Fires[0].NextDamageTick != s.Tick()+13 {
		t.Errorf("late joiner utility = %+v %+v %+v", ls.Projectiles, ls.Smokes, ls.Fires)
	}
	if ls.PhaseEndsAt != s.BuildSnapshot(carrier).PhaseEndsAt || ls.Tick != s.Tick() {
		t.Errorf("late joiner phaseEndsAt %v tick %d mismatch", ls.PhaseEndsAt, ls.Tick)
	}
	if len(ls.Players) != 3 {
		t.Errorf("late joiner snapshot players = %d, want 3 (all players included)", len(ls.Players))
	}
}

func TestAddJoiningPlayerSpectatesUntilNextRound(t *testing.T) {
	// Lobby: joins normally.
	lobbySim, _ := newTestSim(t, nil)
	lid := lobbySim.AddJoiningPlayer("lobby-join")
	if lid == 0 || !lobbySim.Player(lid).Alive || lobbySim.Player(lid).Health != 100 {
		t.Fatalf("lobby join = %+v, want alive 100hp", lobbySim.Player(lid))
	}

	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.Round = 10
		c.RoundEndDelay = 0.25
	})
	r, w := startLive(t, s, 1, 1)
	late := s.AddJoiningPlayer("late")
	if late == 0 {
		t.Fatal("AddJoiningPlayer returned 0 mid-match")
	}
	p := s.Player(late)
	if p.Team != TeamRaiders {
		t.Errorf("late joiner team = %v, want raiders (tie -> raiders)", p.Team)
	}
	if p.Alive || p.Health != 0 || p.Loadout.HasBomb {
		t.Errorf("late joiner mid-round = alive %v health %d bomb %v, want spectator", p.Alive, p.Health, p.Loadout.HasBomb)
	}
	ps := snapshotPlayer(t, s.BuildSnapshot(late), late)
	if ps.Flags&PlayerFlagAlive != 0 || ps.Health != 0 {
		t.Errorf("spectator state flags %08b health %d, want not alive / 0", ps.Flags, ps.Health)
	}
	if err := s.Buy(late, "vest"); !errors.Is(err, ErrBuyClosed) {
		t.Errorf("spectator Buy err = %v, want ErrBuyClosed", err)
	}

	// The spectator is revived with a fresh loadout at the next round.
	winRound(t, s, TeamRaiders)
	if s.Phase() != PhaseRoundEnd {
		t.Fatalf("phase after winRound = %v, want round-end", s.Phase())
	}
	stepTicks(s, ticksFor(cfg.RoundEndDelay), nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase = %v, want freeze", s.Phase())
	}
	if !p.Alive || p.Health != 100 || p.Loadout.HasBomb {
		t.Errorf("late joiner next round = alive %v health %d bomb %v", p.Alive, p.Health, p.Loadout.HasBomb)
	}
	ps = snapshotPlayer(t, s.BuildSnapshot(late), late)
	if ps.Flags&PlayerFlagAlive == 0 || ps.Health != 100 {
		t.Errorf("next-round state flags %08b health %d", ps.Flags, ps.Health)
	}
	if len(r) != 1 || len(w) != 1 {
		t.Fatalf("unexpected team setup")
	}
}
