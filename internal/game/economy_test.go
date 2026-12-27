package game

import "testing"

func TestEconomyRewards(t *testing.T) {
	shortCfg := func(c *MatchConfig) { c.FirstTo = 13; c.Freeze = 0.1; c.RoundEndDelay = 0.1 }

	t.Run("win and loss rewards", func(t *testing.T) {
		s, _ := newTestSim(t, shortCfg)
		r, w := startLive(t, s, 1, 1)
		raider, warden := s.Player(r[0]), s.Player(w[0])
		if raider.Money != 800 || warden.Money != 800 {
			t.Fatalf("start money = %d/%d, want 800", raider.Money, warden.Money)
		}
		evs := killPlayer(t, s, w[0], r[0])
		e, ok := findEvent(evs, EvKill)
		if !ok || e.Value != 300 || e.Actor != r[0] || e.Target != w[0] {
			t.Errorf("EvKill = %+v (%v), want actor %d target %d value 300", e, ok, r[0], w[0])
		}
		if raider.Money != 800+300+3250 {
			t.Errorf("winner money = %d, want %d", raider.Money, 800+300+3250)
		}
		if warden.Money != 800+1400 {
			t.Errorf("loser money = %d, want %d", warden.Money, 800+1400)
		}
	})

	t.Run("loss ladder and reset on win", func(t *testing.T) {
		s, _ := newTestSim(t, shortCfg)
		r, w := startLive(t, s, 1, 1)
		raider, warden := s.Player(r[0]), s.Player(w[0])
		ladder := []int{1400, 1900, 2400, 2900, 3400, 3400}
		for i, want := range ladder {
			advanceTo(t, s, PhaseFreeze, 100000)
			advanceTo(t, s, PhaseLive, 100000)
			raider.Money, warden.Money = 0, 0
			winRound(t, s, TeamRaiders) // Wardens lose again
			if warden.Money != want {
				t.Errorf("loss %d: Wardens money = %d, want %d", i+1, warden.Money, want)
			}
			if raider.Money != 3250 {
				t.Errorf("loss %d: Raiders win money = %d, want 3250", i+1, raider.Money)
			}
			advanceTo(t, s, PhaseFreeze, 100000)
		}
		// Wardens win: streak resets, and Raiders start their own streak at 1400.
		advanceTo(t, s, PhaseLive, 100000)
		raider.Money, warden.Money = 0, 0
		winRound(t, s, TeamWardens)
		if warden.Money != 3250 {
			t.Errorf("Wardens win money = %d, want 3250", warden.Money)
		}
		if raider.Money != 1400 {
			t.Errorf("Raiders first loss = %d, want 1400", raider.Money)
		}
		advanceTo(t, s, PhaseFreeze, 100000)
		advanceTo(t, s, PhaseLive, 100000)
		raider.Money, warden.Money = 0, 0
		winRound(t, s, TeamRaiders)
		if warden.Money != 1400 {
			t.Errorf("Wardens after win then loss = %d, want 1400 (streak reset)", warden.Money)
		}
		if raider.Money != 3250 {
			t.Errorf("Raiders second win = %d, want 3250", raider.Money)
		}
	})

	t.Run("plant bonus when lost", func(t *testing.T) {
		s, cfg := newTestSim(t, func(c *MatchConfig) {
			c.FirstTo = 13
			c.Freeze = 0.1
			c.RoundEndDelay = 0.1
			c.Plant = 0.1
			c.Defuse = 0.1
			c.DefuseKit = 0.1
			c.Bomb = 2
		})
		r, w := startLive(t, s, 2, 2)
		plantAt(t, s, cfg, bombCarrier(s), testSiteB)
		// Kill one Raider so the bonus is checked for dead Raiders too.
		killPlayer(t, s, r[1], w[0])
		for _, p := range s.Players() {
			p.Money = 0
		}
		placePlayer(s.Player(w[0]), testSiteB.Add(Vec3{X: 10}))
		evs := stepTicks(s, ticksFor(cfg.Defuse), map[PlayerID]Input{w[0]: {Buttons: BtnUse}})
		if !hasEvent(evs, EvDefused) {
			t.Fatalf("no EvDefused")
		}
		if s.RoundWinner() != TeamWardens {
			t.Fatalf("winner = %v, want Wardens", s.RoundWinner())
		}
		for _, id := range teamIDs(s, TeamRaiders) {
			if m := s.Player(id).Money; m != 1400+800 {
				t.Errorf("Raider %d money = %d, want 1400 loss + 800 plant = 2200", id, m)
			}
		}
		for _, id := range teamIDs(s, TeamWardens) {
			if m := s.Player(id).Money; m != 3250 {
				t.Errorf("Warden %d money = %d, want 3250", id, m)
			}
		}
	})

	t.Run("plant bonus when won", func(t *testing.T) {
		s, cfg := newTestSim(t, func(c *MatchConfig) {
			c.FirstTo = 13
			c.Freeze = 0.1
			c.RoundEndDelay = 0.1
			c.Plant = 0.1
			c.Defuse = 1
			c.Bomb = 0.1
		})
		_, _ = startLive(t, s, 2, 2)
		plantAt(t, s, cfg, bombCarrier(s), testSiteB)
		for _, p := range s.Players() {
			p.Money = 0
		}
		evs := stepTicks(s, ticksFor(cfg.Bomb), nil)
		if !hasEvent(evs, EvExplosion) {
			t.Fatalf("no EvExplosion")
		}
		if s.RoundWinner() != TeamRaiders {
			t.Fatalf("winner = %v, want Raiders", s.RoundWinner())
		}
		for _, id := range teamIDs(s, TeamRaiders) {
			if m := s.Player(id).Money; m != 3250+800 {
				t.Errorf("Raider %d money = %d, want 3250 win + 800 plant = 4050", id, m)
			}
		}
		for _, id := range teamIDs(s, TeamWardens) {
			if m := s.Player(id).Money; m != 1400 {
				t.Errorf("Warden %d money = %d, want 1400", id, m)
			}
		}
	})

	t.Run("no plant bonus without plant", func(t *testing.T) {
		s, _ := newTestSim(t, shortCfg)
		startLive(t, s, 2, 2)
		for _, p := range s.Players() {
			p.Money = 0
		}
		winRound(t, s, TeamWardens)
		for _, id := range teamIDs(s, TeamRaiders) {
			if m := s.Player(id).Money; m != 1400 {
				t.Errorf("Raider %d money = %d, want 1400 (no plant bonus)", id, m)
			}
		}
	})

	t.Run("kill rewards follow weapon data", func(t *testing.T) {
		cases := []struct {
			weapon string
			reward int
		}{
			{"blade", 1500},
			{"wasp", 600},
			{"marauder", 300},
			{"titan", 100},
			{"", 300},             // default
			{"not_a_weapon", 300}, // fallback
			{"frag", 300},         // grenade data
		}
		for _, tc := range cases {
			name := tc.weapon
			if name == "" {
				name = "empty"
			}
			t.Run(name, func(t *testing.T) {
				s, _ := newTestSim(t, shortCfg)
				r, w := startLive(t, s, 1, 1)
				raider := s.Player(r[0])
				evs := s.ApplyDamage(s.Player(w[0]), 500, 0, r[0], tc.weapon, false)
				e, ok := findEvent(evs, EvKill)
				if !ok || e.Value != int32(tc.reward) {
					t.Errorf("EvKill value = %d (%v), want %d", e.Value, ok, tc.reward)
				}
				if raider.Money != 800+tc.reward+3250 {
					t.Errorf("money = %d, want %d", raider.Money, 800+tc.reward+3250)
				}
			})
		}
	})

	t.Run("money cap", func(t *testing.T) {
		s, _ := newTestSim(t, shortCfg)
		r, w := startLive(t, s, 1, 1)
		s.Player(r[0]).Money = 15900
		s.Player(w[0]).Money = 15000
		killPlayer(t, s, w[0], r[0]) // blade-like reward not used here: marauder 300 -> capped
		if m := s.Player(r[0]).Money; m != 16000 {
			t.Errorf("winner money = %d, want capped 16000", m)
		}
		if m := s.Player(w[0]).Money; m != 16000 {
			t.Errorf("loser money = %d, want capped 16000", m)
		}
		// Win reward alone also caps.
		s2, _ := newTestSim(t, shortCfg)
		r2, _ := startLive(t, s2, 1, 1)
		s2.Player(r2[0]).Money = 14000
		winRound(t, s2, TeamRaiders)
		if m := s2.Player(r2[0]).Money; m != 16000 {
			t.Errorf("win reward money = %d, want capped 16000", m)
		}
		// Blade kill reward (1500) caps too.
		s3, _ := newTestSim(t, shortCfg)
		r3, w3 := startLive(t, s3, 1, 1)
		s3.Player(r3[0]).Money = 15000
		evs := s3.ApplyDamage(s3.Player(w3[0]), 500, 0, r3[0], "blade", false)
		if e, ok := findEvent(evs, EvKill); !ok || e.Value != 1500 {
			t.Errorf("blade EvKill = %+v (%v)", e, ok)
		}
		if m := s3.Player(r3[0]).Money; m != 16000 {
			t.Errorf("blade kill money = %d, want capped 16000", m)
		}
	})
}
