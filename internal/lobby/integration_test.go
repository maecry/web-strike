package lobby

import (
	"net/http/httptest"
	"sort"
	"sync"
	"testing"
	"time"

	"webstrike/internal/game"
)

// ---- integration harness ----

// integShortConfig is the fast match config used by the headless full-match
// test: freeze 0.2 s, round 10 s, plant 0.5 s, defuse 0.5 s, bomb 2 s,
// round-end delay 0.2 s.
func integShortConfig(firstTo int) game.MatchConfig {
	cfg := game.DefaultMatchConfig()
	cfg.FirstTo = firstTo
	cfg.Freeze = 0.2
	cfg.Round = 10
	cfg.Bomb = 2
	cfg.Plant = 0.5
	cfg.Defuse = 0.5
	cfg.DefuseKit = 0.5
	cfg.RoundEndDelay = 0.2
	cfg.BuyWindow = 20
	return cfg
}

func startIntegServer(t *testing.T, cfg game.MatchConfig) (*Server, *httptest.Server) {
	t.Helper()
	mapJSON, weaponsJSON, manifestJSON := testData(t)
	srv, err := NewServer(Config{
		FS: testFS(), MapJSON: mapJSON, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON,
		FirstTo: cfg.FirstTo, Seed: 1,
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	srv.sim = game.NewSim(srv.sim.World(), srv.sim.Data(), cfg)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts
}

// integClient wraps testClient with a snapshot tracker goroutine that checks
// tick monotonicity and records what the match looked like to this player.
type integClient struct {
	*testClient
	id   game.PlayerID
	name string
	host bool
	seq  uint32 // test goroutine only

	mu           sync.Mutex
	seen         int
	lastTick     uint32
	haveSnap     bool
	nonMono      int
	matchEndSeen bool
	halftimeSeen bool
	maxRaiders   int
	maxWardens   int
	lastSnap     game.Snapshot
	done         chan struct{}
}

func newIntegClient(t *testing.T, ts *httptest.Server, name string) *integClient {
	t.Helper()
	c := &integClient{testClient: dialClient(t, ts), name: name, done: make(chan struct{})}
	go c.track()
	return c
}

func (c *integClient) track() {
	defer close(c.done)
	for {
		select {
		case s := <-c.snaps:
			c.record(s)
		case <-c.closed:
			for {
				select {
				case s := <-c.snaps:
					c.record(s)
				default:
					return
				}
			}
		}
	}
}

func (c *integClient) record(s game.Snapshot) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.haveSnap && s.Tick <= c.lastTick {
		c.nonMono++
	}
	c.lastTick = s.Tick
	c.haveSnap = true
	c.seen++
	c.lastSnap = s
	switch s.Phase {
	case game.PhaseMatchEnd:
		c.matchEndSeen = true
	case game.PhaseHalftime:
		c.halftimeSeen = true
	}
	if s.ScoreRaiders > c.maxRaiders {
		c.maxRaiders = s.ScoreRaiders
	}
	if s.ScoreWardens > c.maxWardens {
		c.maxWardens = s.ScoreWardens
	}
}

func (c *integClient) snapInfo() (seen int, nonMono int, lastTick uint32, matchEnd bool, halftime bool, maxR int, maxW int, last game.Snapshot) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.seen, c.nonMono, c.lastTick, c.matchEndSeen, c.halftimeSeen, c.maxRaiders, c.maxWardens, c.lastSnap
}

func (c *integClient) sendInputSeq(in game.Input) {
	c.seq++
	in.Seq = c.seq
	c.sendInput(in)
}

// sendAndStep sends in and waits until the server read loop has latched it as
// pending before stepping one tick (a tick without pending input would reset
// the Use hold and restart planting/defusing).
func (c *integClient) sendAndStep(t *testing.T, srv *Server, in game.Input) {
	t.Helper()
	c.sendInputSeq(in)
	waitFor(t, "pending input for "+c.name, func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		cl := srv.clients[c.id]
		return cl != nil && len(cl.pending) > 0
	})
	stepPaced(t, srv)
}

func simDo[T any](srv *Server, fn func(*game.Sim) T) T {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	return fn(srv.sim)
}

type simView struct {
	phase                   game.Phase
	round, raiders, wardens int
	firstTo                 int
	winner                  game.Team
	bomb                    game.BombPhase
}

func viewOf(srv *Server) simView {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	sr, sw := srv.sim.Scores()
	return simView{
		phase: srv.sim.Phase(), round: srv.sim.Round(), raiders: sr, wardens: sw,
		firstTo: srv.sim.Config().FirstTo, winner: srv.sim.RoundWinner(), bomb: srv.sim.Bomb.Phase,
	}
}

func stepUntilPhase(t *testing.T, srv *Server, want game.Phase, maxSteps int) {
	t.Helper()
	for i := 0; i < maxSteps; i++ {
		p := simPhase(srv)
		if p == want {
			return
		}
		if p == game.PhaseLobby {
			t.Fatalf("reached lobby while waiting for phase %v", want)
		}
		stepPaced(t, srv)
	}
	t.Fatalf("phase = %v after %d steps, want %v", simPhase(srv), maxSteps, want)
}

// currentTeam returns the player's live team from the authoritative sim.
func currentTeam(srv *Server, id game.PlayerID) game.Team {
	return simDo(srv, func(s *game.Sim) game.Team { return s.Player(id).Team })
}

// lowestByTeam returns the lowest-ID living player on team.
func lowestByTeam(srv *Server, team game.Team) game.PlayerID {
	return simDo(srv, func(s *game.Sim) game.PlayerID {
		for _, p := range s.Players() {
			if p.Team == team && p.Alive {
				return p.ID
			}
		}
		return 0
	})
}

func teleport(srv *Server, id game.PlayerID, pos game.Vec3) {
	simDo(srv, func(s *game.Sim) int {
		p := s.Player(id)
		p.Move.Pos = pos
		p.Move.Vel = game.Vec3{}
		p.Move.OnGround = true
		return 0
	})
}

// plantBy teleports the current lowest-ID Raider (the Charge carrier) onto
// bombsite a and drives Use inputs until the Charge is planted.
func plantBy(t *testing.T, srv *Server, clients map[game.PlayerID]*integClient) game.PlayerID {
	t.Helper()
	carrier := lowestByTeam(srv, game.TeamRaiders)
	if carrier == 0 {
		t.Fatal("no living Raider to carry the Charge")
	}
	teleport(srv, carrier, game.Vec3{X: 1150, Y: 96, Z: -1140})
	cc := clients[carrier]
	planted := false
	for i := 0; i < 60 && !planted; i++ {
		cc.sendAndStep(t, srv, game.Input{Buttons: game.BtnUse})
		planted = simDo(srv, func(s *game.Sim) bool { return s.Bomb.Phase == game.BombPlanted })
	}
	if !planted {
		t.Fatalf("Charge was not planted by player %d", carrier)
	}
	bomb := simDo(srv, func(s *game.Sim) game.BombInfo { return s.Bomb })
	if bomb.Planter != carrier || bomb.Site != "a" {
		t.Fatalf("planted bomb = %+v, want planter %d on site a", bomb, carrier)
	}
	return carrier
}

func awaitReady(t *testing.T, srv *Server) {
	t.Helper()
	waitFor(t, "all players ready in sim", func() bool {
		return simDo(srv, func(s *game.Sim) bool {
			if len(s.Players()) == 0 {
				return false
			}
			for _, p := range s.Players() {
				if !p.Ready {
					return false
				}
			}
			return true
		})
	})
}

func awaitMoney(t *testing.T, srv *Server, id game.PlayerID, money int) {
	t.Helper()
	waitFor(t, "money update", func() bool {
		return simDo(srv, func(s *game.Sim) bool { return s.Player(id).Money == money })
	})
}

func closeAndAwait(t *testing.T, srv *Server, cs []*integClient) {
	t.Helper()
	for _, c := range cs {
		c.conn.CloseNow()
	}
	for _, c := range cs {
		select {
		case <-c.done:
		case <-time.After(3 * time.Second):
			t.Fatalf("client %s snapshot tracker did not finish", c.name)
		}
	}
	waitFor(t, "server to drop every client", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		return len(srv.all) == 0 && len(srv.clients) == 0
	})
}

// ---- tests ----

// TestHeadlessFullMatchWithTenClients drives a whole first-to-5 match over
// real WebSocket connections: 10 clients join, the host picks firstTo 5, and
// the scripted rounds cover a buy during freeze, movement, a plant + defuse, a
// plant + explosion, a round-time expiry, the halftime swap after 4 rounds and
// the match ending at 5 followed by the return to the lobby.
func TestHeadlessFullMatchWithTenClients(t *testing.T) {
	srv, ts := startIntegServer(t, integShortConfig(5))
	const n = 10
	cs := make([]*integClient, 0, n)
	byID := make(map[game.PlayerID]*integClient, n)
	for i := 0; i < n; i++ {
		c := newIntegClient(t, ts, "P"+itoa(i+1))
		w := c.hello(c.name)
		if w.PlayerID == 0 {
			t.Fatalf("%s got zero player id", c.name)
		}
		c.id = w.PlayerID
		c.host = w.Host
		cs = append(cs, c)
		byID[c.id] = c
	}
	defer func() {
		// Only runs if the test failed before the explicit cleanup at the end.
		for _, c := range cs {
			c.conn.CloseNow()
		}
	}()

	// Host is the first client only; 5 players per team (auto-balanced).
	hosts := 0
	teamCount := map[game.Team]int{}
	for _, c := range cs {
		if c.host {
			hosts++
		}
		teamCount[currentTeam(srv, c.id)]++
	}
	if hosts != 1 || !cs[0].host {
		t.Fatalf("hosts = %d, first client host = %v, want exactly the first client", hosts, cs[0].host)
	}
	if teamCount[game.TeamRaiders] != 5 || teamCount[game.TeamWardens] != 5 {
		t.Fatalf("team split = %v, want 5 raiders / 5 wardens", teamCount)
	}

	// Host sets firstTo 5; everyone sees the refreshed lobby.
	cs[0].sendJSON(map[string]any{"type": "setting", "firstTo": 5})
	lob := cs[0].awaitLobby(func(l lobbyMsg) bool { return l.FirstTo == 5 && len(l.Players) == n })
	if lob.Host != cs[0].id || len(lob.Players) != n {
		t.Fatalf("lobby after setting = host %d players %d, want host %d players %d", lob.Host, len(lob.Players), cs[0].id, n)
	}
	for _, c := range cs {
		c.awaitLobby(func(l lobbyMsg) bool { return l.FirstTo == 5 && len(l.Players) == n })
	}
	for _, c := range cs {
		c.sendJSON(map[string]any{"type": "ready", "ready": true})
	}
	awaitReady(t, srv)
	stepPaced(t, srv) // lobby -> freeze starts the match
	if p := simPhase(srv); p != game.PhaseFreeze {
		t.Fatalf("phase after ready = %v, want freeze", p)
	}
	if got := simDo(srv, func(s *game.Sim) int { return s.Config().FirstTo }); got != 5 {
		t.Fatalf("FirstTo = %d, want 5", got)
	}

	// --- Round 1: buy during freeze, move, plant, defuse ---
	raiderID := lowestByTeam(srv, game.TeamRaiders)
	wardenID := lowestByTeam(srv, game.TeamWardens)
	byID[raiderID].sendJSON(map[string]any{"type": "buy", "item": "vest"})
	byID[wardenID].sendJSON(map[string]any{"type": "buy", "item": "defuse_kit"})
	awaitMoney(t, srv, raiderID, 800-650)
	awaitMoney(t, srv, wardenID, 800-400)
	simDo(srv, func(s *game.Sim) int {
		r, w := s.Player(raiderID), s.Player(wardenID)
		if r.Armor != 100 || !w.Loadout.DefuseKit {
			t.Fatalf("after freeze buys: raider armor %d, warden kit %v", r.Armor, w.Loadout.DefuseKit)
		}
		return 0
	})

	stepUntilPhase(t, srv, game.PhaseLive, 40)
	if v := viewOf(srv); v.phase != game.PhaseLive || v.round != 1 || v.raiders != 0 || v.wardens != 0 {
		t.Fatalf("start of round 1: phase %v round %d score %d-%d", v.phase, v.round, v.raiders, v.wardens)
	}

	// Movement: hold W for 20 ticks on every client.
	before := make(map[game.PlayerID]game.Vec3, n)
	for _, c := range cs {
		before[c.id] = simDo(srv, func(s *game.Sim) game.Vec3 { return s.Player(c.id).Move.Pos })
	}
	for i := 0; i < 20; i++ {
		for _, c := range cs {
			c.sendInputSeq(game.Input{Forward: 1})
		}
		// Wait until every client's tick input has been latched so one slow
		// read loop cannot skew the movement assertion under CPU load.
		waitFor(t, "pending inputs for all clients", func() bool {
			srv.mu.Lock()
			defer srv.mu.Unlock()
			for _, c := range cs {
				cl := srv.clients[c.id]
				if cl == nil || len(cl.pending) == 0 {
					return false
				}
			}
			return true
		})
		stepPaced(t, srv)
	}
	for _, c := range cs {
		after := simDo(srv, func(s *game.Sim) game.Vec3 { return s.Player(c.id).Move.Pos })
		if after.Distance(before[c.id]) < 10 {
			t.Fatalf("player %s did not move: %+v -> %+v", c.name, before[c.id], after)
		}
	}

	plantBy(t, srv, byID)
	// Warden with defuse kit holds Use next to the planted Charge.
	bombPos := simDo(srv, func(s *game.Sim) game.Vec3 { return s.Bomb.Pos })
	teleport(srv, wardenID, game.Vec3{X: bombPos.X + 20, Y: bombPos.Y, Z: bombPos.Z})
	defused := false
	for i := 0; i < 80 && !defused; i++ {
		byID[wardenID].sendAndStep(t, srv, game.Input{Buttons: game.BtnUse})
		if simPhase(srv) == game.PhaseRoundEnd {
			defused = true
		}
	}
	if !defused {
		t.Fatalf("Warden did not defuse; bomb phase %v", simDo(srv, func(s *game.Sim) game.BombPhase { return s.Bomb.Phase }))
	}
	if v := viewOf(srv); v.phase != game.PhaseRoundEnd || v.raiders != 0 || v.wardens != 1 || v.winner != game.TeamWardens {
		t.Fatalf("after defuse: phase %v score %d-%d winner %v", v.phase, v.raiders, v.wardens, v.winner)
	}
	if v := viewOf(srv); v.bomb != game.BombDefused || v.round != 2 {
		t.Fatalf("after defuse: bomb %v round %d, want defused and round 2", v.bomb, v.round)
	}
	stepUntilPhase(t, srv, game.PhaseFreeze, 40)
	assertRound(t, srv, 2)
	stepUntilPhase(t, srv, game.PhaseLive, 40)

	// --- Round 2: plant and let the Charge explode (Raiders win) ---
	plantBy(t, srv, byID)
	stepUntilPhase(t, srv, game.PhaseRoundEnd, 200)
	if v := viewOf(srv); v.phase != game.PhaseRoundEnd || v.raiders != 1 || v.wardens != 1 || v.winner != game.TeamRaiders {
		t.Fatalf("after explosion: phase %v score %d-%d winner %v", v.phase, v.raiders, v.wardens, v.winner)
	}
	stepUntilPhase(t, srv, game.PhaseFreeze, 40)
	assertRound(t, srv, 3)
	stepUntilPhase(t, srv, game.PhaseLive, 40)

	// --- Round 3: round timer expires (Wardens win) ---
	stepUntilPhase(t, srv, game.PhaseRoundEnd, 700)
	if v := viewOf(srv); v.raiders != 1 || v.wardens != 2 || v.winner != game.TeamWardens {
		t.Fatalf("after time expiry: score %d-%d winner %v", v.raiders, v.wardens, v.winner)
	}
	stepUntilPhase(t, srv, game.PhaseFreeze, 40)
	assertRound(t, srv, 4)
	stepUntilPhase(t, srv, game.PhaseLive, 40)

	// --- Round 4: time expiry -> halftime swap at 4 rounds ---
	raiderTeamBefore := currentTeam(srv, raiderID)
	wardenTeamBefore := currentTeam(srv, wardenID)
	stepUntilPhase(t, srv, game.PhaseHalftime, 700)
	if v := viewOf(srv); v.phase != game.PhaseHalftime || v.round != 5 || v.raiders != 3 || v.wardens != 1 {
		t.Fatalf("halftime: phase %v round %d score %d-%d, want halftime round 5 score 3-1", v.phase, v.round, v.raiders, v.wardens)
	}
	if currentTeam(srv, raiderID) != wardenTeamBefore || currentTeam(srv, wardenID) != raiderTeamBefore {
		t.Fatalf("teams not swapped at halftime: %d %v->%v, %d %v->%v",
			raiderID, raiderTeamBefore, currentTeam(srv, raiderID), wardenID, wardenTeamBefore, currentTeam(srv, wardenID))
	}
	stepUntilPhase(t, srv, game.PhaseFreeze, 40)
	assertRound(t, srv, 5)
	stepUntilPhase(t, srv, game.PhaseLive, 40)

	// --- Round 5: post-swap Raiders (old Wardens) plant and explode ---
	plantBy(t, srv, byID)
	stepUntilPhase(t, srv, game.PhaseRoundEnd, 200)
	if v := viewOf(srv); v.raiders != 4 || v.wardens != 1 || v.winner != game.TeamRaiders {
		t.Fatalf("after round 5: score %d-%d winner %v, want 4-1 raiders", v.raiders, v.wardens, v.winner)
	}
	stepUntilPhase(t, srv, game.PhaseFreeze, 40)
	assertRound(t, srv, 6)
	stepUntilPhase(t, srv, game.PhaseLive, 40)

	// --- Round 6: plant and explode again -> match ends at 5 ---
	plantBy(t, srv, byID)
	stepUntilPhase(t, srv, game.PhaseRoundEnd, 200)
	if v := viewOf(srv); v.raiders != 5 || v.wardens != 1 {
		t.Fatalf("after round 6: score %d-%d, want 5-1", v.raiders, v.wardens)
	}
	stepUntilPhase(t, srv, game.PhaseMatchEnd, 40)
	if v := viewOf(srv); v.phase != game.PhaseMatchEnd || v.raiders != 5 || v.wardens != 1 || v.firstTo != 5 {
		t.Fatalf("match end: phase %v score %d-%d firstTo %d", v.phase, v.raiders, v.wardens, v.firstTo)
	}
	stepUntilPhase(t, srv, game.PhaseLobby, 40)
	if v := viewOf(srv); v.round != 0 || v.raiders != 0 || v.wardens != 0 {
		t.Fatalf("back in lobby: round %d score %d-%d, want 0 and 0-0 (rematch ready)", v.round, v.raiders, v.wardens)
	}

	// Every client saw monotonic snapshots through to match end, with both
	// teams reaching their scripted high-water scores.
	for _, c := range cs {
		waitFor(t, c.name+" snapshot tracker to see match end", func() bool {
			seen, _, _, me, _, _, _, _ := c.snapInfo()
			return seen > 0 && me
		})
	}
	closeAndAwait(t, srv, cs)
	for _, c := range cs {
		seen, nonMono, lastTick, matchEnd, halftime, maxR, maxW, last := c.snapInfo()
		if nonMono != 0 {
			t.Errorf("%s: %d non-monotonic snapshot ticks", c.name, nonMono)
		}
		if seen < 10 || lastTick == 0 {
			t.Errorf("%s: only %d snapshots (last tick %d)", c.name, seen, lastTick)
		}
		if !matchEnd || !halftime {
			t.Errorf("%s: matchEnd %v halftime %v, want both", c.name, matchEnd, halftime)
		}
		// Halftime swaps scores atomically with the round-4 win, so snapshots
		// top out at Wardens 2 (rounds 1 and 3) before showing 3-1 at halftime.
		if maxR != 5 || maxW != 2 {
			t.Errorf("%s: max scores seen raiders %d wardens %d, want 5 and 2", c.name, maxR, maxW)
		}
		if last.Self != c.id || last.FirstTo != 5 || len(last.Players) != n {
			t.Errorf("%s: last snapshot self %d firstTo %d players %d", c.name, last.Self, last.FirstTo, len(last.Players))
		}
	}
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b [8]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	return string(b[i:])
}

func assertRound(t *testing.T, srv *Server, want int) {
	t.Helper()
	if v := viewOf(srv); v.round != want || v.phase != game.PhaseFreeze {
		t.Fatalf("round %d phase %v, want round %d freeze", v.round, v.phase, want)
	}
}

// TestTenClientTickBudget measures stepOnce with 10 connected clients: 1000
// ticks must never panic and the median tick must stay under 2 ms.
func TestTenClientTickBudget(t *testing.T) {
	cfg := integShortConfig(5)
	cfg.Round = 60 // long enough that the whole budget runs live
	srv, ts := startIntegServer(t, cfg)
	const n = 10
	cs := make([]*integClient, 0, n)
	for i := 0; i < n; i++ {
		c := newIntegClient(t, ts, "B"+itoa(i+1))
		w := c.hello(c.name)
		c.id = w.PlayerID
		cs = append(cs, c)
	}
	for _, c := range cs {
		c.sendJSON(map[string]any{"type": "ready", "ready": true})
	}
	awaitReady(t, srv)
	stepPaced(t, srv)
	stepUntilPhase(t, srv, game.PhaseLive, 40)

	queueRoom := func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		for _, c := range srv.clients {
			if len(c.out) > outQueueSize/2 {
				return false
			}
		}
		return true
	}
	const ticks = 1000
	durs := make([]time.Duration, 0, ticks)
	for i := 0; i < ticks; i++ {
		// Pacing (waiting for the write loops) is outside the measured tick.
		for deadline := time.Now().Add(2 * time.Second); !queueRoom(); {
			if time.Now().After(deadline) {
				t.Fatal("client write queues did not drain")
			}
			time.Sleep(200 * time.Microsecond)
		}
		for _, c := range cs {
			c.sendInputSeq(game.Input{Forward: int8(1 - 2*(i%2)), Side: int8((i % 3) - 1)})
		}
		start := time.Now()
		srv.stepOnce()
		durs = append(durs, time.Since(start))
	}
	sort.Slice(durs, func(i, j int) bool { return durs[i] < durs[j] })
	median := durs[len(durs)/2]
	p95 := durs[len(durs)*95/100]
	maxDur := durs[len(durs)-1]
	var total time.Duration
	for _, d := range durs {
		total += d
	}
	t.Logf("10-client tick budget: median %v, mean %v, p95 %v, max %v over %d ticks", median, total/ticks, p95, maxDur, ticks)
	if median >= 2*time.Millisecond {
		t.Fatalf("median tick %v >= 2 ms budget", median)
	}
	srv.mu.Lock()
	joined := len(srv.clients)
	srv.mu.Unlock()
	if joined != n {
		t.Fatalf("joined clients after %d ticks = %d, want %d (slow-client drops)", ticks, joined, n)
	}
	closeAndAwait(t, srv, cs)
}
