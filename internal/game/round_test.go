package game

import (
	"errors"
	"fmt"
	"testing"
)

// testConfig returns a short-timed config so round tests run in few ticks.
// Individual tests override the timings they assert.
func testConfig(mut func(*MatchConfig)) MatchConfig {
	cfg := DefaultMatchConfig()
	cfg.FirstTo = 5
	cfg.Freeze = 0.25
	cfg.Round = 10
	cfg.Bomb = 1
	cfg.Plant = 0.25
	cfg.Defuse = 0.5
	cfg.DefuseKit = 0.25
	cfg.BuyWindow = 2
	cfg.RoundEndDelay = 0.25
	if mut != nil {
		mut(&cfg)
	}
	return cfg
}

func newTestSim(t *testing.T, mut func(*MatchConfig)) (*Sim, MatchConfig) {
	t.Helper()
	_, w := loadSiesta(t)
	cfg := testConfig(mut)
	return NewSim(w, testData(t), cfg), cfg
}

func stepTicks(s *Sim, n int, inputs map[PlayerID]Input) []Event {
	var all []Event
	for i := 0; i < n; i++ {
		all = append(all, s.Step(inputs)...)
	}
	return all
}

func hasEvent(evs []Event, typ EventType) bool {
	for _, e := range evs {
		if e.Type == typ {
			return true
		}
	}
	return false
}

func findEvent(evs []Event, typ EventType) (Event, bool) {
	for _, e := range evs {
		if e.Type == typ {
			return e, true
		}
	}
	return Event{}, false
}

func advanceTo(t *testing.T, s *Sim, phase Phase, maxTicks int) {
	t.Helper()
	for i := 0; i < maxTicks; i++ {
		if s.Phase() == phase {
			return
		}
		s.Step(nil)
	}
	t.Fatalf("phase = %v after %d ticks, want %v", s.Phase(), maxTicks, phase)
}

// setupTeams adds nR+nW players, arranges them onto the requested teams and
// marks everyone ready.
func setupTeams(t *testing.T, s *Sim, nR, nW int) (rIDs, wIDs []PlayerID) {
	t.Helper()
	var ids []PlayerID
	for i := 0; i < nR+nW; i++ {
		id := s.AddPlayer(fmt.Sprintf("p%d", i), 0)
		if id == 0 {
			t.Fatalf("AddPlayer returned 0 for player %d", i)
		}
		ids = append(ids, id)
	}
	for i, id := range ids {
		want := TeamWardens
		if i < nR {
			want = TeamRaiders
		}
		if s.Player(id).Team != want {
			if err := s.SetTeam(id, want); err != nil {
				t.Fatalf("SetTeam(%d, %v): %v", id, want, err)
			}
		}
		if err := s.SetReady(id, true); err != nil {
			t.Fatalf("SetReady(%d): %v", id, err)
		}
	}
	for _, id := range s.Players() {
		if id.Team == TeamRaiders {
			rIDs = append(rIDs, id.ID)
		} else {
			wIDs = append(wIDs, id.ID)
		}
	}
	if len(rIDs) != nR || len(wIDs) != nW {
		t.Fatalf("teams = %d/%d, want %d/%d", len(rIDs), len(wIDs), nR, nW)
	}
	return rIDs, wIDs
}

func startLive(t *testing.T, s *Sim, nR, nW int) (rIDs, wIDs []PlayerID) {
	t.Helper()
	rIDs, wIDs = setupTeams(t, s, nR, nW)
	advanceTo(t, s, PhaseLive, 100000)
	return rIDs, wIDs
}

func teamIDs(s *Sim, team Team) []PlayerID {
	var out []PlayerID
	for _, p := range s.Players() {
		if p.Team == team {
			out = append(out, p.ID)
		}
	}
	return out
}

func bombCarrier(s *Sim) PlayerID {
	for _, p := range s.Players() {
		if p.Loadout.HasBomb {
			return p.ID
		}
	}
	return 0
}

func killPlayer(t *testing.T, s *Sim, target, attacker PlayerID) []Event {
	t.Helper()
	p := s.Player(target)
	if p == nil || !p.Alive {
		t.Fatalf("killPlayer: player %d missing or dead", target)
	}
	return s.ApplyDamage(p, 500, 0, attacker, "marauder", false)
}

var (
	testSiteB = Vec3{X: -1300, Y: 40, Z: -1320} // open floor on B site, clear of the Well
	testSiteA = Vec3{X: 960, Y: 96, Z: -1340}
)

func placePlayer(p *Player, pos Vec3) {
	p.Move = MoveState{Pos: pos, OnGround: true}
	p.Move.Vel = Vec3{}
}

func plantAt(t *testing.T, s *Sim, cfg MatchConfig, carrier PlayerID, pos Vec3) []Event {
	t.Helper()
	p := s.Player(carrier)
	if p == nil || !p.Loadout.HasBomb {
		t.Fatalf("plantAt: player %d is not the carrier", carrier)
	}
	placePlayer(p, pos)
	evs := stepTicks(s, ticksFor(cfg.Plant), map[PlayerID]Input{carrier: {Buttons: BtnUse}})
	if !hasEvent(evs, EvPlanted) {
		t.Fatalf("plantAt: no EvPlanted in %d events (phase %v, bomb %v)", len(evs), s.Phase(), s.Bomb.Phase)
	}
	return evs
}

// winRound kills every player of the losing team with a member of the winning team.
func winRound(t *testing.T, s *Sim, winner Team) []Event {
	t.Helper()
	if s.Phase() != PhaseLive {
		advanceTo(t, s, PhaseLive, 100000)
	}
	loser := TeamWardens
	if winner == TeamWardens {
		loser = TeamRaiders
	}
	var evs []Event
	for _, id := range teamIDs(s, loser) {
		if p := s.Player(id); p != nil && p.Alive {
			// Attacker 0: no kill reward, isolating round economy from kill money.
			evs = append(evs, s.ApplyDamage(p, 500, 0, 0, "marauder", false)...)
		}
	}
	return evs
}

func TestLobbyStartConditions(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) { c.Freeze = 5 })
	if s.Phase() != PhaseLobby || s.Tick() != 0 {
		t.Fatalf("new sim phase=%v tick=%d, want lobby/0", s.Phase(), s.Tick())
	}
	if r, w := s.Scores(); r != 0 || w != 0 {
		t.Fatalf("scores = %d-%d, want 0-0", r, w)
	}
	a := s.AddPlayer("alice", TeamRaiders)
	if a == 0 || s.Player(a).Team != TeamRaiders {
		t.Fatalf("first player team = %v, want Raiders", s.Player(a))
	}
	if !s.Player(a).Host {
		t.Errorf("first player is not host")
	}
	// Requesting the larger team auto-balances to the smaller team.
	b := s.AddPlayer("bob", TeamRaiders)
	if b == 0 || s.Player(b).Team != TeamWardens {
		t.Fatalf("second player team = %v, want Wardens (auto-balance)", s.Player(b).Team)
	}
	// Ties honour a valid requested team; team 0 picks Raiders on a tie.
	s2, _ := newTestSim(t, nil)
	if p := s2.AddPlayer("w", TeamWardens); s2.Player(p).Team != TeamWardens {
		t.Errorf("tie with TeamWardens = %v, want Wardens", s2.Player(p).Team)
	}
	if p := s2.AddPlayer("auto", 0); s2.Player(p).Team != TeamRaiders {
		t.Errorf("tie with team 0 = %v, want Raiders", s2.Player(p).Team)
	}

	// Non-host cannot change firstTo.
	if err := s.SetFirstTo(b, 5); !errors.Is(err, ErrNotHost) {
		t.Errorf("non-host SetFirstTo err = %v, want ErrNotHost", err)
	}
	// Host accepts only 5, 8 or 13.
	for _, bad := range []int{-1, 0, 1, 4, 6, 7, 9, 12, 14, 16} {
		if err := s.SetFirstTo(a, bad); !errors.Is(err, ErrBadSetting) {
			t.Errorf("SetFirstTo(%d) err = %v, want ErrBadSetting", bad, err)
		}
	}
	for _, good := range []int{5, 8, 13} {
		if err := s.SetFirstTo(a, good); err != nil {
			t.Errorf("SetFirstTo(%d) err = %v, want nil", good, err)
		}
	}
	if err := s.SetFirstTo(a, 5); err != nil {
		t.Fatalf("SetFirstTo(5): %v", err)
	}

	// Needs everyone ready and at least one per team.
	stepTicks(s, 5, nil)
	if s.Phase() != PhaseLobby {
		t.Fatalf("started with nobody ready: phase %v", s.Phase())
	}
	if err := s.SetReady(a, true); err != nil {
		t.Fatalf("SetReady(a): %v", err)
	}
	stepTicks(s, 3, nil)
	if s.Phase() != PhaseLobby {
		t.Fatalf("started with only one ready: phase %v", s.Phase())
	}
	if err := s.SetReady(b, true); err != nil {
		t.Fatalf("SetReady(b): %v", err)
	}
	// Unreadying again blocks start.
	if err := s.SetReady(b, false); err != nil {
		t.Fatal(err)
	}
	stepTicks(s, 1, nil)
	if s.Phase() != PhaseLobby {
		t.Fatalf("started after unready: phase %v", s.Phase())
	}
	if err := s.SetReady(b, true); err != nil {
		t.Fatal(err)
	}
	evs := stepTicks(s, 1, nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase = %v after readying up, want PhaseFreeze", s.Phase())
	}
	if !hasEvent(evs, EvRoundStart) {
		t.Errorf("no EvRoundStart on match start")
	}
	if s.Player(a).Money != 800 || s.Player(b).Money != 800 {
		t.Errorf("start money = %d/%d, want 800", s.Player(a).Money, s.Player(b).Money)
	}
	// Freeze lasts exactly 5 s (320 ticks), no movement while frozen.
	freezeTicks := ticksFor(cfg.Freeze)
	stepTicks(s, freezeTicks-1, map[PlayerID]Input{a: {Forward: 1}})
	if s.Phase() != PhaseFreeze {
		t.Fatalf("freeze ended early at tick %d", freezeTicks-1)
	}
	stepTicks(s, 1, nil)
	if s.Phase() != PhaseLive {
		t.Fatalf("phase = %v after %d ticks, want PhaseLive", s.Phase(), freezeTicks)
	}

	// Not lobby-only operations are rejected in-match.
	if err := s.SetTeam(b, TeamRaiders); !errors.Is(err, ErrLobbyOnly) {
		t.Errorf("SetTeam in match err = %v, want ErrLobbyOnly", err)
	}
	if err := s.SetFirstTo(a, 8); !errors.Is(err, ErrLobbyOnly) {
		t.Errorf("SetFirstTo in match err = %v, want ErrLobbyOnly", err)
	}
	if err := s.SetReady(a, false); !errors.Is(err, ErrLobbyOnly) {
		t.Errorf("SetReady in match err = %v, want ErrLobbyOnly", err)
	}

	// SetTeam rejects a full team (5) and AddPlayer refuses an 11th player.
	full, _ := newTestSim(t, nil)
	var ids []PlayerID
	for i := 0; i < 10; i++ {
		id := full.AddPlayer(fmt.Sprintf("p%d", i), 0)
		if id == 0 {
			t.Fatalf("AddPlayer %d returned 0", i)
		}
		ids = append(ids, id)
	}
	for _, team := range []Team{TeamRaiders, TeamWardens} {
		if n := len(teamIDs(full, team)); n != 5 {
			t.Fatalf("team %v has %d players, want 5", team, n)
		}
	}
	if err := full.SetTeam(ids[1], TeamRaiders); !errors.Is(err, ErrTeamFull) {
		t.Errorf("SetTeam to full team err = %v, want ErrTeamFull", err)
	}
	if id := full.AddPlayer("eleventh", 0); id != 0 {
		t.Errorf("11th AddPlayer = %d, want 0", id)
	}
	// Moving between teams in lobby resets Ready and succeeds when there is room.
	moveSim, _ := newTestSim(t, nil)
	m1 := moveSim.AddPlayer("m1", TeamRaiders)
	m2 := moveSim.AddPlayer("m2", TeamWardens)
	if err := moveSim.SetReady(m2, true); err != nil {
		t.Fatal(err)
	}
	if err := moveSim.SetTeam(m2, TeamRaiders); err != nil {
		t.Fatalf("SetTeam to team with room: %v", err)
	}
	if moveSim.Player(m2).Team != TeamRaiders || moveSim.Player(m2).Ready {
		t.Errorf("SetTeam did not move/reset player: %+v", moveSim.Player(m2))
	}
	if err := moveSim.SetTeam(m1, TeamWardens); err != nil {
		t.Fatalf("SetTeam back: %v", err)
	}
	if moveSim.Player(m1).Team != TeamWardens {
		t.Errorf("SetTeam back left team %v", moveSim.Player(m1).Team)
	}

	// Host passes to the next player when the host is removed.
	hostSim, _ := newTestSim(t, nil)
	h1 := hostSim.AddPlayer("host", TeamRaiders)
	h2 := hostSim.AddPlayer("next", TeamWardens)
	hostSim.RemovePlayer(h1)
	if hostSim.Player(h1) != nil {
		t.Errorf("removed host still present")
	}
	if !hostSim.Player(h2).Host {
		t.Errorf("host did not pass to remaining player")
	}
}

func TestRoundWinConditions(t *testing.T) {
	t.Run("all Wardens dead", func(t *testing.T) {
		s, _ := newTestSim(t, nil)
		r, w := startLive(t, s, 2, 2)
		killPlayer(t, s, w[0], r[0])
		if s.Phase() != PhaseLive {
			t.Fatalf("round ended with a Warden still alive: %v", s.Phase())
		}
		evs := killPlayer(t, s, w[1], r[0])
		if s.Phase() != PhaseRoundEnd {
			t.Fatalf("phase = %v, want PhaseRoundEnd", s.Phase())
		}
		if s.RoundWinner() != TeamRaiders {
			t.Fatalf("winner = %v, want Raiders", s.RoundWinner())
		}
		if sr, sw := s.Scores(); sr != 1 || sw != 0 {
			t.Errorf("scores = %d-%d, want 1-0", sr, sw)
		}
		if !hasEvent(evs, EvKill) || !hasEvent(evs, EvRoundEnd) {
			t.Errorf("missing EvKill/EvRoundEnd: %+v", evs)
		}
		if e, ok := findEvent(evs, EvRoundEnd); !ok || Team(e.Value) != TeamRaiders {
			t.Errorf("EvRoundEnd = %+v, want Raiders", e)
		}
	})

	t.Run("all Raiders dead before plant", func(t *testing.T) {
		s, _ := newTestSim(t, nil)
		r, w := startLive(t, s, 2, 2)
		killPlayer(t, s, r[0], w[0])
		if s.Phase() != PhaseLive {
			t.Fatalf("round ended with a Raider still alive: %v", s.Phase())
		}
		evs := killPlayer(t, s, r[1], w[0])
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamWardens {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Wardens", s.Phase(), s.RoundWinner())
		}
		if e, ok := findEvent(evs, EvRoundEnd); !ok || Team(e.Value) != TeamWardens {
			t.Errorf("EvRoundEnd = %+v, want Wardens", e)
		}
	})

	t.Run("all Raiders dead after plant does not end round", func(t *testing.T) {
		s, cfg := newTestSim(t, func(c *MatchConfig) { c.Bomb = 0.5; c.Round = 10 })
		r, w := startLive(t, s, 2, 2)
		plantAt(t, s, cfg, r[0], testSiteB)
		killPlayer(t, s, r[0], w[0])
		killPlayer(t, s, r[1], w[0])
		if s.Phase() != PhaseLive {
			t.Fatalf("round ended after all Raiders died with bomb planted: %v", s.Phase())
		}
		if s.Bomb.Phase != BombPlanted {
			t.Fatalf("bomb phase = %v, want planted", s.Bomb.Phase)
		}
		evs := stepTicks(s, ticksFor(cfg.Bomb), nil)
		if !hasEvent(evs, EvExplosion) {
			t.Fatalf("no EvExplosion after bomb timer")
		}
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamRaiders {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Raiders", s.Phase(), s.RoundWinner())
		}
	})

	t.Run("defuse gives Wardens the round", func(t *testing.T) {
		s, cfg := newTestSim(t, nil)
		r, w := startLive(t, s, 1, 1)
		plantAt(t, s, cfg, r[0], testSiteB)
		placePlayer(s.Player(w[0]), testSiteB.Add(Vec3{X: 20}))
		evs := stepTicks(s, ticksFor(cfg.Defuse), map[PlayerID]Input{w[0]: {Buttons: BtnUse}})
		if !hasEvent(evs, EvDefused) {
			t.Fatalf("no EvDefused")
		}
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamWardens {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Wardens", s.Phase(), s.RoundWinner())
		}
	})

	t.Run("time expiry before plant", func(t *testing.T) {
		s, cfg := newTestSim(t, func(c *MatchConfig) { c.Round = 0.5 })
		startLive(t, s, 1, 1)
		rt := ticksFor(cfg.Round)
		stepTicks(s, rt-1, nil)
		if s.Phase() != PhaseLive {
			t.Fatalf("round expired early at tick %d", rt-1)
		}
		evs := stepTicks(s, 1, nil)
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamWardens {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Wardens", s.Phase(), s.RoundWinner())
		}
		if !hasEvent(evs, EvRoundEnd) {
			t.Errorf("no EvRoundEnd")
		}
	})

	t.Run("friendly fire off, self damage on", func(t *testing.T) {
		s, _ := newTestSim(t, nil)
		r, _ := startLive(t, s, 2, 2)
		a, b := s.Player(r[0]), s.Player(r[1])
		if evs := s.ApplyDamage(b, 50, 10, r[0], "marauder", false); len(evs) != 0 || b.Health != 100 || b.Armor != 0 {
			t.Errorf("teammate took damage: hp=%d armor=%d evs=%d", b.Health, b.Armor, len(evs))
		}
		evs := s.ApplyDamage(a, 10, 0, r[0], "frag", false)
		if a.Health != 90 || len(evs) == 0 {
			t.Errorf("self damage not applied: hp=%d evs=%d", a.Health, len(evs))
		}
	})

	t.Run("time never expires after plant", func(t *testing.T) {
		s, cfg := newTestSim(t, func(c *MatchConfig) { c.Round = 1.0; c.Bomb = 2.0 })
		r, _ := startLive(t, s, 1, 1)
		plantAt(t, s, cfg, r[0], testSiteB)
		afterPlant := ticksFor(cfg.Round) + ticksFor(cfg.Plant)
		stepTicks(s, afterPlant, nil)
		if s.Phase() != PhaseLive {
			t.Fatalf("round ended by time after plant: %v", s.Phase())
		}
		remaining := ticksFor(cfg.Bomb) - afterPlant
		stepTicks(s, remaining-1, nil)
		if s.Phase() != PhaseLive {
			t.Fatalf("exploded early")
		}
		stepTicks(s, 1, nil)
		if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamRaiders {
			t.Fatalf("phase=%v winner=%v, want RoundEnd/Raiders", s.Phase(), s.RoundWinner())
		}
	})
}

func TestHalftimeSwapAndReset(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.FirstTo = 5
		c.Freeze = 0.25
		c.RoundEndDelay = 0.25
	})
	rIDs, _ := startLive(t, s, 3, 3)
	before := map[PlayerID]Team{}
	for _, p := range s.Players() {
		before[p.ID] = p.Team
	}
	// Raiders win 3 of the first 4 rounds, Wardens 1.
	winners := []Team{TeamRaiders, TeamRaiders, TeamWardens, TeamRaiders}
	for i, winner := range winners {
		advanceTo(t, s, PhaseLive, 100000)
		if i == 3 {
			// Buy gear in the last first-half freeze to prove halftime clears it.
			raider := s.Player(rIDs[0])
			raider.Money = 5000
			if err := s.Buy(rIDs[0], "marauder"); err != nil {
				t.Fatalf("Buy marauder: %v", err)
			}
			if err := s.Buy(rIDs[0], "vest"); err != nil {
				t.Fatalf("Buy vest: %v", err)
			}
			if err := s.Buy(rIDs[0], "frag"); err != nil {
				t.Fatalf("Buy frag: %v", err)
			}
			if raider.Loadout.Primary != "marauder" || raider.Armor != 100 {
				t.Fatalf("purchase not applied: %+v", raider)
			}
		}
		winRound(t, s, winner)
		if i < 3 {
			advanceTo(t, s, PhaseFreeze, 100000)
		}
	}
	// After round 4 (FirstTo-1) the swap happens with the full halftime reset.
	if s.Phase() != PhaseHalftime {
		t.Fatalf("phase after round 4 = %v, want PhaseHalftime", s.Phase())
	}
	if sr, sw := s.Scores(); sr != 1 || sw != 3 {
		t.Fatalf("scores after swap = %d-%d, want 1-3", sr, sw)
	}
	carriers := 0
	for _, p := range s.Players() {
		if p.Team == before[p.ID] {
			t.Errorf("player %d team did not swap: %v", p.ID, p.Team)
		}
		if !p.Alive || p.Health != 100 {
			t.Errorf("player %d not respawned: alive=%v hp=%d", p.ID, p.Alive, p.Health)
		}
		if p.Money != 800 {
			t.Errorf("player %d money = %d, want 800", p.ID, p.Money)
		}
		if p.Armor != 0 || p.Helmet {
			t.Errorf("player %d armor=%d helmet=%v, want 0/false", p.ID, p.Armor, p.Helmet)
		}
		wantPistol := "sparrow"
		if p.Team == TeamWardens {
			wantPistol = "hush"
		}
		if p.Loadout.Primary != "" || p.Loadout.Secondary != wantPistol || !p.Loadout.HasBlade {
			t.Errorf("player %d loadout = %+v, want default pistol %s + blade", p.ID, p.Loadout, wantPistol)
		}
		if len(p.Loadout.Grenades) != 0 || p.Loadout.DefuseKit {
			t.Errorf("player %d kept grenades/kit: %+v", p.ID, p.Loadout)
		}
		if p.Loadout.HasBomb {
			carriers++
			if p.Team != TeamRaiders {
				t.Errorf("Charge carried by non-Raider %d", p.ID)
			}
			if s.Bomb.Phase != BombCarried || s.Bomb.Carrier != p.ID {
				t.Errorf("bomb state %+v not carried by %d", s.Bomb, p.ID)
			}
		}
	}
	if carriers != 1 {
		t.Errorf("Charge carriers = %d, want 1", carriers)
	}

	// Round 5: Wardens (leading 3-1) win; Raiders lose with a reset loss streak (1400).
	advanceTo(t, s, PhaseFreeze, 100000)
	advanceTo(t, s, PhaseLive, 100000)
	for _, p := range s.Players() {
		p.Money = 0
	}
	winRound(t, s, TeamWardens)
	for _, id := range teamIDs(s, TeamRaiders) {
		if m := s.Player(id).Money; m != 1400 {
			t.Errorf("Raider %d money after first loss of half = %d, want 1400", id, m)
		}
	}
	for _, id := range teamIDs(s, TeamWardens) {
		if m := s.Player(id).Money; m != 3250 {
			t.Errorf("Warden %d money after win = %d, want 3250", id, m)
		}
	}
	if sr, sw := s.Scores(); sr != 1 || sw != 4 {
		t.Fatalf("scores = %d-%d, want 1-4", sr, sw)
	}
	advanceTo(t, s, PhaseFreeze, 100000)
	advanceTo(t, s, PhaseLive, 100000)
	winRound(t, s, TeamWardens)
	if s.RoundWinner() != TeamWardens {
		t.Fatalf("round 6 winner = %v", s.RoundWinner())
	}
	if s.Phase() != PhaseRoundEnd {
		t.Fatalf("phase after winning round = %v, want PhaseRoundEnd before banner delay", s.Phase())
	}
	evs := stepTicks(s, ticksFor(cfg.RoundEndDelay), nil)
	if s.Phase() != PhaseMatchEnd {
		t.Fatalf("phase = %v, want PhaseMatchEnd", s.Phase())
	}
	if sr, sw := s.Scores(); sr != 1 || sw != 5 {
		t.Errorf("final scores = %d-%d, want 1-5", sr, sw)
	}
	if e, ok := findEvent(evs, EvMatchEnd); !ok || Team(e.Value) != TeamWardens {
		t.Errorf("EvMatchEnd = %+v, want Wardens", e)
	}
}

func TestRematchResetsToLobby(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.FirstTo = 5
		c.Freeze = 0.25
		c.RoundEndDelay = 0.25
	})
	startLive(t, s, 2, 2)
	host := s.Player(1)
	if host == nil || !host.Host {
		t.Fatalf("player 1 is not host")
	}
	// Play until match end: TeamRaiders wins every round it plays; Wardens
	// win the first four so the swap puts the 4 points on TeamRaiders.
	for round := 0; round < 4; round++ {
		advanceTo(t, s, PhaseLive, 100000)
		winRound(t, s, TeamWardens)
		if round < 3 {
			advanceTo(t, s, PhaseFreeze, 100000)
		}
	}
	if s.Phase() != PhaseHalftime {
		t.Fatalf("phase = %v, want PhaseHalftime", s.Phase())
	}
	// Before round 5 buy gear so match-end state differs from lobby reset.
	advanceTo(t, s, PhaseFreeze, 100000)
	advanceTo(t, s, PhaseLive, 100000)
	raider := s.Player(teamIDs(s, TeamRaiders)[0])
	raider.Money = 5000
	if err := s.Buy(raider.ID, "marauder"); err != nil {
		t.Fatalf("Buy: %v", err)
	}
	winRound(t, s, TeamRaiders)
	if s.Phase() != PhaseRoundEnd {
		t.Fatalf("phase = %v, want PhaseRoundEnd", s.Phase())
	}
	if raider.Loadout.Primary != "marauder" {
		t.Fatalf("primary lost before match end")
	}
	stepTicks(s, ticksFor(cfg.RoundEndDelay), nil)
	if s.Phase() != PhaseMatchEnd {
		t.Fatalf("phase = %v, want PhaseMatchEnd", s.Phase())
	}
	teamsAtEnd := map[PlayerID]Team{}
	for _, p := range s.Players() {
		teamsAtEnd[p.ID] = p.Team
	}
	// Match end lasts RoundEndDelay (5 s default) then returns to lobby.
	stepTicks(s, ticksFor(cfg.RoundEndDelay)-1, nil)
	if s.Phase() != PhaseMatchEnd {
		t.Fatalf("left PhaseMatchEnd early")
	}
	stepTicks(s, 1, nil)
	if s.Phase() != PhaseLobby {
		t.Fatalf("phase = %v, want PhaseLobby", s.Phase())
	}
	if sr, sw := s.Scores(); sr != 0 || sw != 0 {
		t.Errorf("lobby scores = %d-%d, want 0-0", sr, sw)
	}
	for _, p := range s.Players() {
		if p.Team != teamsAtEnd[p.ID] {
			t.Errorf("player %d team changed in lobby: %v -> %v", p.ID, teamsAtEnd[p.ID], p.Team)
		}
		if p.Ready || !p.Connected {
			t.Errorf("player %d ready=%v connected=%v, want false/true", p.ID, p.Ready, p.Connected)
		}
		wantPistol := "sparrow"
		if p.Team == TeamWardens {
			wantPistol = "hush"
		}
		if p.Money != 800 || p.Armor != 0 || p.Helmet || p.Loadout.Primary != "" ||
			p.Loadout.Secondary != wantPistol || !p.Loadout.HasBlade || len(p.Loadout.Grenades) != 0 ||
			p.Loadout.DefuseKit || p.Loadout.HasBomb || !p.Alive || p.Health != 100 {
			t.Errorf("player %d not reset in lobby: %+v", p.ID, p)
		}
	}
	if s.Bomb.Phase != BombNone {
		t.Errorf("bomb phase in lobby = %v, want none", s.Bomb.Phase)
	}
	if !s.Player(1).Host {
		t.Errorf("host lost on rematch")
	}
	if s.Round() != 0 {
		t.Errorf("round = %d in lobby, want 0", s.Round())
	}
	// Ready up again -> fresh match.
	for _, p := range s.Players() {
		if err := s.SetReady(p.ID, true); err != nil {
			t.Fatalf("SetReady: %v", err)
		}
	}
	evs := stepTicks(s, 1, nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase after readying again = %v, want PhaseFreeze", s.Phase())
	}
	if !hasEvent(evs, EvRoundStart) {
		t.Errorf("no EvRoundStart on rematch")
	}
	if sr, sw := s.Scores(); sr != 0 || sw != 0 {
		t.Errorf("rematch scores = %d-%d, want 0-0", sr, sw)
	}
	if c := bombCarrier(s); c == 0 || s.Player(c).Team != TeamRaiders {
		t.Errorf("Charge carrier = %d, want a Raider", c)
	}
	carriers := 0
	for _, p := range s.Players() {
		if p.Loadout.HasBomb {
			carriers++
		}
	}
	if carriers != 1 {
		t.Errorf("carriers = %d, want 1", carriers)
	}
	advanceTo(t, s, PhaseLive, 100000)
	if s.Phase() != PhaseLive {
		t.Fatalf("fresh match did not reach live")
	}
}

func TestPlayerDisconnectDropsBomb(t *testing.T) {
	s, _ := newTestSim(t, nil)
	startLive(t, s, 2, 2)
	carrier := bombCarrier(s)
	if carrier == 0 {
		t.Fatalf("no Charge carrier at round start")
	}
	dropPos := Vec3{X: -1300, Y: 40, Z: -1320}
	placePlayer(s.Player(carrier), dropPos)
	s.RemovePlayer(carrier)
	if s.Player(carrier) != nil {
		t.Fatalf("removed player still in sim")
	}
	if s.Bomb.Phase != BombDropped {
		t.Fatalf("bomb phase = %v, want dropped", s.Bomb.Phase)
	}
	if s.Bomb.Pos != dropPos {
		t.Errorf("dropped bomb pos = %+v, want %+v", s.Bomb.Pos, dropPos)
	}
	if s.Bomb.Carrier != 0 {
		t.Errorf("dropped bomb carrier = %d, want 0", s.Bomb.Carrier)
	}
	other := teamIDs(s, TeamRaiders)[0]
	placePlayer(s.Player(other), dropPos.Add(Vec3{X: 30}))
	evs := stepTicks(s, 1, map[PlayerID]Input{other: {Buttons: BtnUse}})
	if s.Bomb.Phase != BombCarried || s.Bomb.Carrier != other || !s.Player(other).Loadout.HasBomb {
		t.Fatalf("bomb not picked up: state=%+v hasBomb=%v", s.Bomb, s.Player(other).Loadout.HasBomb)
	}
	e, ok := findEvent(evs, EvBombPickup)
	if !ok || e.Actor != other {
		t.Errorf("EvBombPickup = %+v %v, want actor %d", e, ok, other)
	}
	if !hasEvent(evs, EvBombDrop) {
		t.Errorf("no EvBombDrop event")
	}
}
