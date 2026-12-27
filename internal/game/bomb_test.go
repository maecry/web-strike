package game

import "testing"

func bombTestConfig(mut func(*MatchConfig)) func(*MatchConfig) {
	return func(c *MatchConfig) {
		c.Freeze = 0.25
		c.Round = 105
		c.Bomb = 40
		c.Plant = 3.2
		c.Defuse = 10
		c.DefuseKit = 5
		c.BuyWindow = 2
		c.RoundEndDelay = 0.25
		c.FirstTo = 5
		if mut != nil {
			mut(c)
		}
	}
}

func countEvents(evs []Event, typ EventType) int {
	n := 0
	for _, e := range evs {
		if e.Type == typ {
			n++
		}
	}
	return n
}

func TestBombPlantDefuseAndExplode(t *testing.T) {
	t.Run("plant locks movement and emits EvPlanted", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(nil))
		r, _ := startLive(t, s, 1, 1)
		carrier := bombCarrier(s)
		if carrier != r[0] {
			t.Fatalf("carrier = %d, want %d", carrier, r[0])
		}
		p := s.Player(carrier)
		placePlayer(p, testSiteB)
		if s.Bomb.Phase != BombCarried {
			t.Fatalf("bomb phase = %v, want carried", s.Bomb.Phase)
		}
		in := map[PlayerID]Input{carrier: {Buttons: BtnUse, Forward: 1}}
		plantTicks := ticksFor(cfg.Plant)
		if plantTicks != 205 {
			t.Fatalf("plant ticks = %d, want 205", plantTicks)
		}
		evs := stepTicks(s, plantTicks-1, in)
		if hasEvent(evs, EvPlanted) {
			t.Fatalf("planted early at %d ticks", plantTicks-1)
		}
		if !hasEvent(evs, EvPlantStart) {
			t.Errorf("no EvPlantStart while planting")
		}
		if s.Bomb.Phase != BombCarried {
			t.Fatalf("bomb phase = %v before plant finished", s.Bomb.Phase)
		}
		if p.Move.Pos != testSiteB {
			t.Errorf("movement not locked during plant: pos %+v -> %+v", testSiteB, p.Move.Pos)
		}
		evs = stepTicks(s, 1, in)
		if !hasEvent(evs, EvPlanted) {
			t.Fatalf("no EvPlanted after %d ticks", plantTicks)
		}
		if s.Bomb.Phase != BombPlanted || s.Bomb.Site != "b" || s.Bomb.Pos != testSiteB {
			t.Fatalf("planted bomb = %+v, want planted at site b %+v", s.Bomb, testSiteB)
		}
		if s.Bomb.TicksLeft != ticksFor(cfg.Bomb) {
			t.Errorf("bomb TicksLeft = %d, want %d", s.Bomb.TicksLeft, ticksFor(cfg.Bomb))
		}
		if p.Loadout.HasBomb {
			t.Errorf("carrier still has Charge after plant")
		}
		if p.Move.Pos != testSiteB {
			t.Errorf("planter moved on plant tick")
		}
		// After planting, movement is unlocked again.
		stepTicks(s, 2, in)
		if p.Move.Pos == testSiteB {
			t.Errorf("movement still locked after plant")
		}
	})

	t.Run("releasing early cancels plant", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(nil))
		startLive(t, s, 1, 1)
		carrier := bombCarrier(s)
		p := s.Player(carrier)
		placePlayer(p, testSiteB)
		hold := map[PlayerID]Input{carrier: {Buttons: BtnUse}}
		plantTicks := ticksFor(cfg.Plant)
		half := plantTicks / 2
		evs := stepTicks(s, half, hold)
		if hasEvent(evs, EvPlanted) {
			t.Fatalf("planted halfway")
		}
		if s.Bomb.PlantTicks != half {
			t.Errorf("PlantTicks = %d after %d held ticks, want %d", s.Bomb.PlantTicks, half, half)
		}
		if countEvents(evs, EvPlantStart) != 1 {
			t.Errorf("EvPlantStart count = %d, want 1", countEvents(evs, EvPlantStart))
		}
		// Release for one tick: progress is lost.
		stepTicks(s, 1, nil)
		if s.Bomb.PlantTicks != 0 {
			t.Errorf("PlantTicks = %d after release, want 0", s.Bomb.PlantTicks)
		}
		evs = stepTicks(s, plantTicks-1, hold)
		if hasEvent(evs, EvPlanted) {
			t.Fatalf("planted without holding a full duration after cancel")
		}
		evs = stepTicks(s, 1, hold)
		if !hasEvent(evs, EvPlanted) {
			t.Fatalf("no EvPlanted after full hold")
		}
	})

	t.Run("BtnUse outside bombsite does nothing", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(nil))
		startLive(t, s, 1, 1)
		carrier := bombCarrier(s)
		p := s.Player(carrier)
		placePlayer(p, Vec3{X: 0, Y: 0, Z: 0})
		evs := stepTicks(s, ticksFor(cfg.Plant)+20, map[PlayerID]Input{carrier: {Buttons: BtnUse}})
		if hasEvent(evs, EvPlantStart) || hasEvent(evs, EvPlanted) {
			t.Errorf("plant events emitted outside bombsite")
		}
		if s.Bomb.Phase != BombCarried || !p.Loadout.HasBomb || s.Bomb.PlantTicks != 0 {
			t.Errorf("bomb state changed outside site: %+v hasBomb=%v", s.Bomb, p.Loadout.HasBomb)
		}
		if p.Move.Pos != (Vec3{X: 0, Y: 0, Z: 0}) {
			t.Errorf("player moved without move input: %+v", p.Move.Pos)
		}
	})

	t.Run("warden defuse takes 10 s; release and moving cancel", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(nil))
		r, w := startLive(t, s, 1, 1)
		plantAt(t, s, cfg, r[0], testSiteB)
		warden := s.Player(w[0])
		// Beyond 64 u: no progress.
		placePlayer(warden, testSiteB.Add(Vec3{X: 70}))
		stepTicks(s, 10, map[PlayerID]Input{w[0]: {Buttons: BtnUse}})
		if s.Bomb.DefuseTicks != 0 || s.Bomb.Defuser != 0 {
			t.Errorf("defuse progressed from 70 u: %+v", s.Bomb)
		}
		// Within 64 u: holds for 10 s.
		placePlayer(warden, testSiteB.Add(Vec3{X: 32}))
		hold := map[PlayerID]Input{w[0]: {Buttons: BtnUse}}
		defTicks := ticksFor(cfg.Defuse)
		if defTicks != 640 || ticksFor(cfg.DefuseKit) != 320 {
			t.Fatalf("defuse ticks = %d/%d, want 640/320", defTicks, ticksFor(cfg.DefuseKit))
		}
		evs := stepTicks(s, defTicks-1, hold)
		if hasEvent(evs, EvDefused) {
			t.Fatalf("defused early at %d ticks", defTicks-1)
		}
		if s.Bomb.Phase != BombPlanted || s.Bomb.DefuseTicks != defTicks-1 {
			t.Fatalf("bomb after %d defuse ticks: %+v", defTicks-1, s.Bomb)
		}
		// Release resets progress.
		stepTicks(s, 1, nil)
		if s.Bomb.DefuseTicks != 0 || s.Bomb.Defuser != 0 {
			t.Fatalf("release did not reset defuse: %+v", s.Bomb)
		}
		// Full duration again, then one more tick completes it.
		evs = stepTicks(s, defTicks-1, hold)
		if hasEvent(evs, EvDefused) {
			t.Fatalf("defused before full duration after reset")
		}
		evs = stepTicks(s, 1, hold)
		if !hasEvent(evs, EvDefused) {
			t.Fatalf("no EvDefused after %d ticks", defTicks)
		}
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamWardens {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Wardens", s.Phase(), s.RoundWinner())
		}
	})

	t.Run("moving cancels defuse", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(nil))
		_, w := startLive(t, s, 1, 1)
		plantAt(t, s, cfg, bombCarrier(s), testSiteB)
		warden := s.Player(w[0])
		placePlayer(warden, testSiteB.Add(Vec3{X: 20}))
		stepTicks(s, 30, map[PlayerID]Input{w[0]: {Buttons: BtnUse}})
		if s.Bomb.DefuseTicks != 30 {
			t.Fatalf("DefuseTicks = %d, want 30", s.Bomb.DefuseTicks)
		}
		stepTicks(s, 1, map[PlayerID]Input{w[0]: {Buttons: BtnUse, Forward: 1}})
		if s.Bomb.DefuseTicks != 0 || s.Bomb.Defuser != 0 {
			t.Errorf("moving did not cancel defuse: %+v", s.Bomb)
		}
		if warden.Move.Pos == testSiteB.Add(Vec3{X: 20}) {
			t.Errorf("warden did not move while cancelling defuse")
		}
		if s.Bomb.Phase != BombPlanted {
			t.Errorf("bomb phase changed: %v", s.Bomb.Phase)
		}
	})

	t.Run("defuse with kit takes 5 s", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(nil))
		r, w := startFreeze(t, s, 1, 1)
		s.Player(w[0]).Money = 5000
		if err := s.Buy(w[0], "defuse_kit"); err != nil {
			t.Fatalf("Buy defuse_kit: %v", err)
		}
		if !s.Player(w[0]).Loadout.DefuseKit {
			t.Fatalf("kit not equipped")
		}
		advanceTo(t, s, PhaseLive, 100000)
		plantAt(t, s, cfg, r[0], testSiteB)
		placePlayer(s.Player(w[0]), testSiteB.Add(Vec3{X: 20}))
		hold := map[PlayerID]Input{w[0]: {Buttons: BtnUse}}
		kitTicks := ticksFor(cfg.DefuseKit)
		evs := stepTicks(s, kitTicks-1, hold)
		if hasEvent(evs, EvDefused) {
			t.Fatalf("kit defuse finished early at %d ticks", kitTicks-1)
		}
		evs = stepTicks(s, 1, hold)
		if !hasEvent(evs, EvDefused) {
			t.Fatalf("no EvDefused after %d ticks with kit", kitTicks)
		}
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamWardens {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Wardens", s.Phase(), s.RoundWinner())
		}
	})

	t.Run("explodes at 40 s, damages nearby players and ends round for Raiders", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(nil))
		r, w := startLive(t, s, 2, 2)
		carrier := bombCarrier(s)
		plantAt(t, s, cfg, carrier, testSiteB)
		placePlayer(s.Player(w[0]), testSiteB.Add(Vec3{X: 100})) // inside 350 u blast radius
		// Riders/Wardens at spawns are > 1000 u away.
		bombTicks := ticksFor(cfg.Bomb)
		if bombTicks != 2560 {
			t.Fatalf("bomb ticks = %d, want 2560", bombTicks)
		}
		evs := stepTicks(s, bombTicks-1, nil)
		if hasEvent(evs, EvExplosion) {
			t.Fatalf("exploded early at %d ticks", bombTicks-1)
		}
		if s.Bomb.Phase != BombPlanted || s.Bomb.TicksLeft != 1 {
			t.Fatalf("bomb before explosion = %+v", s.Bomb)
		}
		evs = stepTicks(s, 1, nil)
		e, ok := findEvent(evs, EvExplosion)
		if !ok || e.Pos != testSiteB {
			t.Fatalf("EvExplosion = %+v (%v), want pos %+v", e, ok, testSiteB)
		}
		if s.Bomb.Phase != BombExploded {
			t.Errorf("bomb phase = %v, want exploded", s.Bomb.Phase)
		}
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamRaiders {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Raiders", s.Phase(), s.RoundWinner())
		}
		// Planter (0 u) and warden at 100 u die; far players are unharmed.
		if s.Player(carrier).Alive {
			t.Errorf("planter at bomb survived explosion")
		}
		if s.Player(w[0]).Alive || s.Player(w[0]).Health != 0 {
			t.Errorf("warden 100 u from bomb survived: alive=%v hp=%d", s.Player(w[0]).Alive, s.Player(w[0]).Health)
		}
		if !s.Player(r[1]).Alive || s.Player(r[1]).Health != 100 {
			t.Errorf("far Raider hurt: alive=%v hp=%d", s.Player(r[1]).Alive, s.Player(r[1]).Health)
		}
		if !s.Player(w[1]).Alive || s.Player(w[1]).Health != 100 {
			t.Errorf("far Warden hurt: alive=%v hp=%d", s.Player(w[1]).Alive, s.Player(w[1]).Health)
		}
		if countEvents(evs, EvKill) < 2 {
			t.Errorf("explosion kills = %d, want >= 2", countEvents(evs, EvKill))
		}
	})

	t.Run("planted timer survives carrier death", func(t *testing.T) {
		s, cfg := newTestSim(t, bombTestConfig(func(c *MatchConfig) { c.Bomb = 2 }))
		_, w := startLive(t, s, 1, 1)
		carrier := bombCarrier(s)
		plantAt(t, s, cfg, carrier, testSiteB)
		tsBefore := s.Bomb.TicksLeft
		killPlayer(t, s, carrier, w[0])
		if s.Phase() != PhaseLive {
			t.Fatalf("round ended when carrier died after plant: %v", s.Phase())
		}
		if s.Bomb.Phase != BombPlanted {
			t.Fatalf("bomb phase after carrier death = %v, want planted", s.Bomb.Phase)
		}
		evs := stepTicks(s, ticksFor(cfg.Bomb)-1, nil)
		if hasEvent(evs, EvExplosion) {
			t.Fatalf("exploded early")
		}
		if s.Phase() != PhaseLive || s.Bomb.Phase != BombPlanted {
			t.Fatalf("timer did not survive carrier death: phase=%v bomb=%+v", s.Phase(), s.Bomb)
		}
		if s.Bomb.TicksLeft != 1 {
			t.Errorf("TicksLeft = %d, want 1 (planted with %d)", s.Bomb.TicksLeft, tsBefore)
		}
		evs = stepTicks(s, 1, nil)
		if !hasEvent(evs, EvExplosion) {
			t.Fatalf("no EvExplosion")
		}
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamRaiders {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Raiders", s.Phase(), s.RoundWinner())
		}
	})
}
