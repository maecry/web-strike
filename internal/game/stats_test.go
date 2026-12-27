package game

import "testing"

func newStatsSim(t *testing.T) (*Sim, PlayerID, PlayerID, PlayerID) {
	t.Helper()
	s, _ := newArenaSim(t, nil)
	r, w := startLive(t, s, 2, 1)
	return s, r[0], r[1], w[0]
}

func TestAssistsAndScoreboardStats(t *testing.T) {
	t.Run("assist to last damager within 10 seconds", func(t *testing.T) {
		s, a, b, victim := newStatsSim(t)
		s.ApplyDamage(s.Player(victim), 40, 0, a, "marauder", false)
		s.ApplyDamage(s.Player(victim), 60, 0, b, "marauder", false)
		pa, pb, pv := s.Player(a), s.Player(b), s.Player(victim)
		if pb.Kills != 1 || pv.Deaths != 1 || pa.Assists != 1 {
			t.Fatalf("stats: A=%+v B=%+v V=%+v, want B kills 1, V deaths 1, A assists 1", *pa, *pb, *pv)
		}
		// Snapshot carries the scoreboard counters.
		snap := s.BuildSnapshot(a)
		pa2 := snapshotPlayer(t, snap, a)
		pb2 := snapshotPlayer(t, snap, b)
		pv2 := snapshotPlayer(t, snap, victim)
		if pa2.Kills != 0 || pa2.Deaths != 0 || pa2.Assists != 1 ||
			pb2.Kills != 1 || pb2.Deaths != 0 || pb2.Assists != 0 ||
			pv2.Kills != 0 || pv2.Deaths != 1 || pv2.Assists != 0 {
			t.Fatalf("snapshot stats = A(%d/%d/%d) B(%d/%d/%d) V(%d/%d/%d)", pa2.Kills, pa2.Deaths, pa2.Assists, pb2.Kills, pb2.Deaths, pb2.Assists, pv2.Kills, pv2.Deaths, pv2.Assists)
		}
	})

	t.Run("assist window boundary is 640 ticks", func(t *testing.T) {
		s, a, b, victim := newStatsSim(t)
		s.ApplyDamage(s.Player(victim), 40, 0, a, "marauder", false)
		stepTicks(s, 640, nil)
		s.ApplyDamage(s.Player(victim), 60, 0, b, "marauder", false)
		if s.Player(a).Assists != 1 || s.Player(b).Kills != 1 || s.Player(victim).Deaths != 1 {
			t.Fatalf("640 ticks: A assists %d, B kills %d, V deaths %d, want 1/1/1", s.Player(a).Assists, s.Player(b).Kills, s.Player(victim).Deaths)
		}
	})

	t.Run("damage older than 10 seconds gives no assist", func(t *testing.T) {
		s, a, b, victim := newStatsSim(t)
		s.ApplyDamage(s.Player(victim), 40, 0, a, "marauder", false)
		stepTicks(s, 641, nil)
		s.ApplyDamage(s.Player(victim), 60, 0, b, "marauder", false)
		if s.Player(a).Assists != 0 || s.Player(b).Kills != 1 || s.Player(victim).Deaths != 1 {
			t.Fatalf("stale: A assists %d, B kills %d, V deaths %d, want 0/1/1", s.Player(a).Assists, s.Player(b).Kills, s.Player(victim).Deaths)
		}
	})

	t.Run("killer gets no assist for finishing their own damage", func(t *testing.T) {
		s, a, _, victim := newStatsSim(t)
		s.ApplyDamage(s.Player(victim), 40, 0, a, "marauder", false)
		s.ApplyDamage(s.Player(victim), 60, 0, a, "marauder", false)
		if s.Player(a).Kills != 1 || s.Player(a).Assists != 0 || s.Player(victim).Deaths != 1 {
			t.Fatalf("killer self-assist: A kills %d assists %d, V deaths %d", s.Player(a).Kills, s.Player(a).Assists, s.Player(victim).Deaths)
		}
	})

	t.Run("self kill gives no kill and no assist", func(t *testing.T) {
		s, a, _, victim := newStatsSim(t)
		s.ApplyDamage(s.Player(victim), 200, 0, a, "marauder", false) // make sure A is not involved
		// Fresh victim on another sim for a clean death count.
		s2, a2, _, v2 := newStatsSim(t)
		v := s2.Player(v2)
		s2.ApplyDamage(v, 500, 0, v2, "charge", false)
		if v.Deaths != 1 || v.Kills != 0 || s2.Player(a2).Assists != 0 {
			t.Fatalf("self kill: V kills %d deaths %d assists %d, A assists %d", v.Kills, v.Deaths, v.Assists, s2.Player(a2).Assists)
		}
		_ = s
	})

	t.Run("team damage does not count as assist damage", func(t *testing.T) {
		s, a, b, victim := newStatsSim(t)
		// A shoots teammate B: friendly fire is ignored and must not be stored.
		if evs := s.ApplyDamage(s.Player(b), 50, 0, a, "marauder", false); len(evs) != 0 {
			t.Fatalf("friendly fire produced events: %+v", evs)
		}
		// Enemy victim kills B; A must not get an assist.
		s.ApplyDamage(s.Player(b), 500, 0, victim, "marauder", false)
		if s.Player(a).Assists != 0 || s.Player(victim).Kills != 1 || s.Player(b).Deaths != 1 {
			t.Fatalf("team damage: A assists %d, V kills %d, B deaths %d, want 0/1/1", s.Player(a).Assists, s.Player(victim).Kills, s.Player(b).Deaths)
		}
	})

	t.Run("round reset keeps stats and new match clears them", func(t *testing.T) {
		s, a, b, victim := newStatsSim(t)
		s.ApplyDamage(s.Player(victim), 40, 0, a, "marauder", false)
		s.ApplyDamage(s.Player(victim), 60, 0, b, "marauder", false)
		advanceTo(t, s, PhaseFreeze, 100) // round-end delay elapses -> next freeze
		if s.Phase() != PhaseFreeze {
			t.Fatalf("phase = %v, want freeze", s.Phase())
		}
		if s.Player(b).Kills != 1 || s.Player(victim).Deaths != 1 || s.Player(a).Assists != 1 {
			t.Fatalf("stats lost across round reset: A=%+v B=%+v V=%+v", *s.Player(a), *s.Player(b), *s.Player(victim))
		}
		// Starting a fresh match resets the scoreboard counters.
		s.startMatch()
		for _, p := range s.Players() {
			if p.Kills != 0 || p.Deaths != 0 || p.Assists != 0 {
				t.Fatalf("player %d stats not reset by startMatch: %d/%d/%d", p.ID, p.Kills, p.Deaths, p.Assists)
			}
		}
	})
}
