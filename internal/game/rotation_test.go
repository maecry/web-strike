package game

import "testing"

func TestHoldMatchEndStaysInMatchEnd(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) { c.RoundEndDelay = 0.25 })
	startLive(t, s, 2, 2)
	s.HoldMatchEnd(true)
	s.ForceMatchEnd(TeamRaiders)
	if s.Phase() != PhaseRoundEnd {
		t.Fatalf("phase after ForceMatchEnd = %v, want PhaseRoundEnd", s.Phase())
	}
	stepTicks(s, 1, nil)
	if s.Phase() != PhaseMatchEnd {
		t.Fatalf("phase = %v, want PhaseMatchEnd", s.Phase())
	}
	stepTicks(s, ticksFor(cfg.RoundEndDelay)+50, nil)
	if s.Phase() != PhaseMatchEnd {
		t.Fatalf("held match end left PhaseMatchEnd: %v", s.Phase())
	}
	// Releasing the hold lets the normal delay return to lobby.
	s.HoldMatchEnd(false)
	stepTicks(s, ticksFor(cfg.RoundEndDelay), nil)
	if s.Phase() != PhaseLobby {
		t.Fatalf("phase after releasing hold = %v, want PhaseLobby", s.Phase())
	}
}

func TestRotateWorldPreservesIdentityAndResetsMatch(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) { c.RoundEndDelay = 0.25 })
	ids := make([]PlayerID, 0, 4)
	for i := 0; i < 4; i++ {
		ids = append(ids, s.AddPlayer("p"+string(rune('a'+i)), 0))
	}
	if err := s.SetKnife(ids[0], "blade_butterfly"); err != nil {
		t.Fatalf("SetKnife: %v", err)
	}
	for _, id := range ids {
		if err := s.SetReady(id, true); err != nil {
			t.Fatalf("SetReady: %v", err)
		}
	}
	advanceTo(t, s, PhaseLive, 100000)
	raider := s.Player(ids[0])
	raider.Money = 5000
	if err := s.Buy(ids[0], "marauder"); err != nil {
		t.Fatalf("Buy: %v", err)
	}
	before := map[PlayerID]struct {
		name  string
		team  Team
		knife string
		host  bool
		conn  bool
	}{}
	for _, p := range s.Players() {
		before[p.ID] = struct{ name string; team Team; knife string; host, conn bool }{p.Name, p.Team, p.Knife, p.Host, p.Connected}
	}
	s.HoldMatchEnd(true)
	s.ForceMatchEnd(TeamRaiders)
	stepTicks(s, 1, nil)
	if s.Phase() != PhaseMatchEnd {
		t.Fatalf("phase = %v, want PhaseMatchEnd", s.Phase())
	}
	if sr, sw := s.Scores(); sr != cfg.FirstTo || sw != 0 {
		t.Fatalf("match-end scores = %d-%d, want %d-0", sr, sw, cfg.FirstTo)
	}

	md, w := loadMapFile(t, "medina")
	s.RotateWorld(w)
	if s.World() != w || s.World().Map().Name != md.Name {
		t.Fatalf("world not rotated to medina (name %q)", s.World().Map().Name)
	}
	if s.Phase() != PhaseLobby || s.Round() != 0 {
		t.Fatalf("after rotate phase = %v round = %d, want lobby/0", s.Phase(), s.Round())
	}
	if sr, sw := s.Scores(); sr != 0 || sw != 0 {
		t.Fatalf("scores after rotate = %d-%d, want 0-0", sr, sw)
	}
	if s.Player(ids[0]).Knife != "blade_butterfly" {
		t.Errorf("knife lost on rotate: %q", s.Player(ids[0]).Knife)
	}
	for _, p := range s.Players() {
		b, ok := before[p.ID]
		if !ok {
			t.Fatalf("unexpected player %d after rotate", p.ID)
		}
		if p.Name != b.name || p.Team != b.team || p.Knife != b.knife || p.Host != b.host || p.Connected != b.conn {
			t.Errorf("player %d identity changed: %+v -> name=%q team=%v knife=%q host=%v conn=%v",
				p.ID, b, p.Name, p.Team, p.Knife, p.Host, p.Connected)
		}
		if p.Ready {
			t.Errorf("player %d still ready after rotate", p.ID)
		}
		if p.Loadout.Primary != "" || p.Loadout.HasBomb || p.Money != s.data.Economy.StartMoney {
			t.Errorf("player %d loadout not reset: primary=%q hasBomb=%v money=%d", p.ID, p.Loadout.Primary, p.Loadout.HasBomb, p.Money)
		}
		if _, ok := p.Weapons["marauder"]; ok {
			t.Errorf("player %d kept marauder after rotate", p.ID)
		}
		spawns := md.Spawns[teamKey(p.Team)]
		want := spawns[p.Slot%len(spawns)]
		if p.Move.Pos != want.Pos || p.Yaw != want.Yaw {
			t.Errorf("player %d at %+v yaw %v, want medina spawn %+v yaw %v", p.ID, p.Move.Pos, p.Yaw, want.Pos, want.Yaw)
		}
	}
	// The rotated world is playable: a new match starts on medina.
	for _, id := range ids {
		if err := s.SetReady(id, true); err != nil {
			t.Fatalf("SetReady after rotate: %v", err)
		}
	}
	stepTicks(s, 1, nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase after readying on new map = %v, want PhaseFreeze", s.Phase())
	}
	advanceTo(t, s, PhaseLive, 100000)
	for _, p := range s.Players() {
		if p.Move.Pos.Y < -64 {
			t.Errorf("player %d fell through medina world: y=%v", p.ID, p.Move.Pos.Y)
		}
	}
}

func TestForceMatchEndIgnoredInLobby(t *testing.T) {
	s := NewSim(mustWorld(t, "siesta"), testData(t), testConfig(nil))
	s.ForceMatchEnd(TeamRaiders)
	stepTicks(s, 5, nil)
	if s.Phase() != PhaseLobby {
		t.Fatalf("phase = %v, want PhaseLobby (ForceMatchEnd must be a no-op in lobby)", s.Phase())
	}
}

func mustWorld(t *testing.T, name string) *World {
	t.Helper()
	_, w := loadMapFile(t, name)
	return w
}
