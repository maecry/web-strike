package game

import (
	"errors"
	"strings"
	"testing"
)

func TestKnifeSelection(t *testing.T) {
	s, _ := newTestSim(t, nil)
	a := s.AddPlayer("alice", TeamRaiders)
	b := s.AddPlayer("bob", TeamWardens)
	for _, id := range []PlayerID{a, b} {
		if got := s.Player(id).Knife; got != "blade" {
			t.Errorf("default knife = %q, want blade", got)
		}
	}

	if err := s.SetKnife(a, "blade_butterfly"); err != nil {
		t.Fatalf("SetKnife(blade_butterfly): %v", err)
	}
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife = %q, want blade_butterfly", got)
	}
	for _, kn := range s.Data().Knives {
		if err := s.SetKnife(a, kn.ID); err != nil {
			t.Errorf("SetKnife(%q): %v", kn.ID, err)
		}
	}
	if err := s.SetKnife(a, "blade"); err != nil {
		t.Errorf("SetKnife(blade): %v", err)
	}
	if err := s.SetKnife(a, "blade_butterfly"); err != nil {
		t.Fatalf("SetKnife(blade_butterfly): %v", err)
	}

	// Invalid choices wrap ErrBadSetting, name the knife, and leave the choice unchanged.
	for _, bad := range []string{"", "knife_butterfly", "blade_", "BLADE_BUTTERFLY", "laser"} {
		err := s.SetKnife(b, bad)
		if !errors.Is(err, ErrBadSetting) {
			t.Errorf("SetKnife(%q) err = %v, want ErrBadSetting", bad, err)
		}
		if bad != "" && !strings.Contains(err.Error(), bad) {
			t.Errorf("SetKnife(%q) err = %v, want error naming %q", bad, err, bad)
		}
		if got := s.Player(b).Knife; got != "blade" {
			t.Errorf("knife after invalid %q = %q, want blade", bad, got)
		}
	}
	if err := s.SetKnife(999, "blade_butterfly"); err == nil {
		t.Errorf("SetKnife(unknown player) err = nil, want error")
	}

	// Ready up and start the match: knife survives the match-start reset.
	if err := s.SetReady(a, true); err != nil {
		t.Fatal(err)
	}
	if err := s.SetReady(b, true); err != nil {
		t.Fatal(err)
	}
	stepTicks(s, 1, nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase = %v, want PhaseFreeze", s.Phase())
	}
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife after match start = %q, want blade_butterfly", got)
	}
	if err := s.SetKnife(a, "blade_karambit"); !errors.Is(err, ErrLobbyOnly) {
		t.Errorf("SetKnife in match err = %v, want ErrLobbyOnly", err)
	}
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife changed during match: %q", got)
	}

	// Round reset keeps the knife.
	advanceTo(t, s, PhaseLive, 10000)
	winRound(t, s, TeamRaiders)
	if s.Phase() != PhaseRoundEnd {
		t.Fatalf("phase after round 1 = %v, want PhaseRoundEnd", s.Phase())
	}
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife after round end = %q, want blade_butterfly", got)
	}
	advanceTo(t, s, PhaseFreeze, 1000)
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife after resetRound = %q, want blade_butterfly", got)
	}

	// Halftime swaps teams after FirstTo-1 rounds and resets everyone; knife stays.
	for round := 2; round <= 12 && s.Phase() != PhaseHalftime; round++ {
		advanceTo(t, s, PhaseLive, 100000)
		winRound(t, s, TeamRaiders)
		if s.Phase() == PhaseHalftime {
			break
		}
		advanceTo(t, s, PhaseFreeze, 1000)
	}
	if s.Phase() != PhaseHalftime {
		t.Fatalf("never reached PhaseHalftime (phase %v)", s.Phase())
	}
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife after halftime = %q, want blade_butterfly", got)
	}
	if got := s.Player(a).Team; got != TeamWardens {
		t.Errorf("team after halftime = %v, want TeamWardens", got)
	}
	advanceTo(t, s, PhaseFreeze, 1000)
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife in round after halftime = %q, want blade_butterfly", got)
	}

	// Play out the match, return to lobby, and verify the knife persists there.
	for round := 0; round < 12 && s.Phase() != PhaseMatchEnd; round++ {
		advanceTo(t, s, PhaseLive, 100000)
		winRound(t, s, TeamRaiders)
		for i := 0; i < 1000 && s.Phase() != PhaseFreeze && s.Phase() != PhaseMatchEnd; i++ {
			s.Step(nil)
		}
	}
	if s.Phase() != PhaseMatchEnd {
		t.Fatalf("never reached PhaseMatchEnd (phase %v)", s.Phase())
	}
	advanceTo(t, s, PhaseLobby, 1000)
	if got := s.Player(a).Knife; got != "blade_butterfly" {
		t.Errorf("knife after rematch lobby = %q, want blade_butterfly", got)
	}
	if err := s.SetKnife(a, "blade_karambit"); err != nil {
		t.Errorf("SetKnife(blade_karambit) in rematch lobby: %v", err)
	}
	if got := s.Player(a).Knife; got != "blade_karambit" {
		t.Errorf("knife after lobby change = %q, want blade_karambit", got)
	}
	// Team switch resets the loadout but keeps the cosmetic knife.
	if err := s.SetTeam(a, TeamRaiders); err != nil {
		t.Fatalf("SetTeam: %v", err)
	}
	if got := s.Player(a).Knife; got != "blade_karambit" {
		t.Errorf("knife after team switch = %q, want blade_karambit", got)
	}
}
