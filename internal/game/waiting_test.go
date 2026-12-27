package game

import "testing"

// A team that empties after a round pauses the match in freeze instead of
// letting the remaining side collect free elimination rounds. Joining during
// that freeze spawns the newcomer for the upcoming round.
func TestWaitingForPlayersHoldsFreezeWhenTeamEmpty(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.Freeze = 0.5
		c.RoundEndDelay = 0.25
		c.Round = 10
	})
	r, w := startLive(t, s, 1, 1)
	winRound(t, s, TeamRaiders)
	if s.Phase() != PhaseRoundEnd {
		t.Fatalf("phase after winning round = %v, want round-end", s.Phase())
	}
	s.RemovePlayer(w[0])
	stepTicks(s, ticksFor(cfg.RoundEndDelay), nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase after round-end delay = %v, want freeze", s.Phase())
	}
	// With Wardens empty, freeze must hold and no more rounds are awarded.
	for i := 0; i < ticksFor(cfg.Freeze)*4+300; i++ {
		s.Step(nil)
	}
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase with empty team = %v, want freeze", s.Phase())
	}
	if s.scoreRaiders != 1 || s.scoreWardens != 0 {
		t.Fatalf("scores with empty team = %d-%d, want 1-0", s.scoreRaiders, s.scoreWardens)
	}

	// A newcomer fills the empty side alive for the upcoming round.
	joined := s.AddJoiningPlayer("late-warden")
	if joined == 0 {
		t.Fatal("AddJoiningPlayer returned 0")
	}
	p := s.Player(joined)
	if p.Team != TeamWardens || !p.Alive || p.Health != 100 {
		t.Fatalf("freeze joiner = team %v alive %v health %d, want wardens alive 100", p.Team, p.Alive, p.Health)
	}
	spawns := s.world.Map().Spawns["wardens"]
	if len(spawns) == 0 {
		t.Fatal("map has no warden spawns")
	}
	if p.Move.Pos != spawns[p.Slot%len(spawns)].Pos {
		t.Errorf("freeze joiner pos = %+v, want warden spawn", p.Move.Pos)
	}
	if ps := snapshotPlayer(t, s.BuildSnapshot(joined), joined); ps.Flags&PlayerFlagAlive == 0 || ps.Health != 100 {
		t.Errorf("freeze joiner snapshot flags %08b health %d, want alive 100", ps.Flags, ps.Health)
	}

	// Once both teams are populated the freeze countdown resumes and live starts.
	for i := 0; i < ticksFor(cfg.Freeze)-1; i++ {
		s.Step(nil)
	}
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase one tick before freeze end = %v, want freeze", s.Phase())
	}
	s.Step(nil)
	if s.Phase() != PhaseLive {
		t.Fatalf("phase after resumed freeze = %v, want live", s.Phase())
	}
	if !s.Player(r[0]).Alive || !p.Alive {
		t.Error("both players should be alive when live resumes")
	}
}

// Refilling an empty Raider side during a waiting freeze hands the newcomer
// the unplanted Charge, and the match resumes normally.
func TestWaitingForPlayersFreezeJoinGetsCharge(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.Freeze = 0.25
		c.RoundEndDelay = 0.25
		c.Round = 10
	})
	r, _ := startLive(t, s, 1, 1)
	winRound(t, s, TeamRaiders)
	s.RemovePlayer(r[0])
	stepTicks(s, ticksFor(cfg.RoundEndDelay), nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase = %v, want freeze", s.Phase())
	}
	joined := s.AddJoiningPlayer("late-raider")
	if joined == 0 {
		t.Fatal("AddJoiningPlayer returned 0")
	}
	p := s.Player(joined)
	if p.Team != TeamRaiders || !p.Alive || p.Health != 100 {
		t.Fatalf("freeze joiner = team %v alive %v health %d, want raiders alive 100", p.Team, p.Alive, p.Health)
	}
	if !p.Loadout.HasBomb || s.Bomb.Phase != BombCarried || s.Bomb.Carrier != joined {
		t.Errorf("charge after raider joins freeze = hasBomb %v phase %v carrier %d, want carried by %d",
			p.Loadout.HasBomb, s.Bomb.Phase, s.Bomb.Carrier, joined)
	}
	stepTicks(s, ticksFor(cfg.Freeze), nil)
	if s.Phase() != PhaseLive {
		t.Fatalf("phase after freeze = %v, want live", s.Phase())
	}
}
