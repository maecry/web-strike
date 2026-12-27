package lobby

import (
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"webstrike/internal/game"
)

func multiMapConfig(t *testing.T, randFn func(int) int) Config {
	t.Helper()
	_, weaponsJSON, manifestJSON := testData(t)
	maps := make([]MapSource, 0, 3)
	for _, id := range []string{"siesta", "medina", "zoco"} {
		raw, err := os.ReadFile("../../shared/map/" + id + ".json")
		if err != nil {
			t.Fatalf("read map %s: %v", id, err)
		}
		maps = append(maps, MapSource{ID: id, JSON: raw})
	}
	return Config{
		FS: testFS(), Maps: maps, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON,
		FirstTo: 5, Seed: 1, Rand: randFn, TestHooks: true,
	}
}

func startMultiServer(t *testing.T, randFn func(int) int) (*Server, *httptest.Server) {
	t.Helper()
	srv, err := NewServer(multiMapConfig(t, randFn))
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts
}

func (c *testClient) awaitVote(pred func(voteStateMsg) bool) voteStateMsg {
	c.t.Helper()
	raw := c.awaitRaw("voteState", func(b []byte) bool {
		var v voteStateMsg
		return json.Unmarshal(b, &v) == nil && (pred == nil || pred(v))
	}, 3*time.Second)
	var v voteStateMsg
	if err := json.Unmarshal(raw, &v); err != nil {
		c.t.Fatalf("decode voteState: %v", err)
	}
	return v
}

// startMatchOn puts two ready clients (A raiders host, B wardens) into freeze.
func startTwoPlayerMatch(t *testing.T, srv *Server, ts *httptest.Server) (*testClient, *testClient, welcomeMsg, welcomeMsg) {
	t.Helper()
	a := dialClient(t, ts)
	b := dialClient(t, ts)
	wa := a.hello("Alice")
	wb := b.hello("Bob")
	a.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 2 && l.Phase == "lobby" })
	b.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 2 && l.Phase == "lobby" })
	a.sendJSON(map[string]any{"type": "knife", "knife": "blade_butterfly"})
	b.sendJSON(map[string]any{"type": "knife", "knife": "blade_karambit"})
	a.awaitLobby(func(l lobbyMsg) bool {
		p, ok := hasLobbyPlayer(l, wa.PlayerID)
		return ok && p.Knife == "blade_butterfly"
	})
	b.awaitLobby(func(l lobbyMsg) bool {
		p, ok := hasLobbyPlayer(l, wb.PlayerID)
		return ok && p.Knife == "blade_karambit"
	})
	a.sendJSON(map[string]any{"type": "ready", "ready": true})
	b.sendJSON(map[string]any{"type": "ready", "ready": true})
	a.awaitLobby(allReady)
	b.awaitLobby(allReady)
	advanceToPhase(t, srv, game.PhaseFreeze, 5)
	return a, b, wa, wb
}

// readyOnMap readies both clients and waits for the all-ready lobby on mapID
// so the next step starts the match without racing the websocket read loops.
func readyOnMap(t *testing.T, a, b *testClient, mapID string) {
	t.Helper()
	a.sendJSON(map[string]any{"type": "ready", "ready": true})
	b.sendJSON(map[string]any{"type": "ready", "ready": true})
	pred := func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == mapID && allReady(l) }
	a.awaitLobby(pred)
	b.awaitLobby(pred)
}

func finishMatchAs(t *testing.T, srv *Server, c *testClient, winner string) {
	t.Helper()
	c.sendJSON(map[string]any{"type": "testFinishMatch", "winner": winner})
	waitFor(t, "testFinishMatch to start the round-end banner", func() bool {
		return simPhase(srv) == game.PhaseRoundEnd
	})
	advanceToPhase(t, srv, game.PhaseMatchEnd, 10)
}

func TestMapRegistryAPIAndWelcome(t *testing.T) {
	sources := multiMapConfig(t, nil).Maps
	cfg := multiMapConfig(t, nil)
	cfg.TestHooks = false
	srv, err := NewServer(cfg)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)

	get := func(path string) (int, string, []byte) {
		t.Helper()
		resp, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, resp.Header.Get("Content-Type"), body
	}
	byID := map[string][]byte{}
	for _, s := range sources {
		byID[s.ID] = s.JSON
	}
	// /api/map serves the current map (siesta at startup); ?map= picks one.
	if code, ct, body := get("/api/map"); code != 200 || string(body) != string(byID["siesta"]) || !strings.Contains(ct, "application/json") {
		t.Errorf("/api/map = %d (%d bytes, %s), want current siesta", code, len(body), ct)
	}
	for _, id := range []string{"siesta", "medina", "zoco"} {
		if code, _, body := get("/api/map?map=" + id); code != 200 || string(body) != string(byID[id]) {
			t.Errorf("/api/map?map=%s = %d (%d bytes), want %d bytes", id, code, len(body), len(byID[id]))
		}
	}
	if code, ct, body := get("/api/map?map=atlantis"); code != 404 || !strings.Contains(ct, "application/json") || !json.Valid(body) {
		t.Errorf("/api/map?map=atlantis = %d %q, want 404 JSON", code, body)
	}

	a := dialClient(t, ts)
	wa := a.hello("Alice")
	if wa.MapID != "siesta" || wa.TestHooks {
		t.Errorf("welcome mapId=%q testHooks=%v, want siesta/false", wa.MapID, wa.TestHooks)
	}
	wantMaps := []mapOption{{"siesta", "Siesta"}, {"medina", "Medina"}, {"zoco", "Zoco"}}
	if len(wa.Maps) != 3 {
		t.Fatalf("welcome maps = %+v, want 3", wa.Maps)
	}
	for i, m := range wantMaps {
		if wa.Maps[i] != m {
			t.Errorf("welcome maps[%d] = %+v, want %+v", i, wa.Maps[i], m)
		}
	}
	la := a.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 1 })
	if la.MapID != "siesta" || len(la.Maps) != 3 || la.LastMap != "" {
		t.Errorf("lobby map fields = mapId %q maps %v lastMap %q", la.MapID, la.Maps, la.LastMap)
	}

	// HTTP /api/map tracks the server's current map after rotation.
	srv.mu.Lock()
	srv.rotateLocked("medina")
	srv.mu.Unlock()
	if code, _, body := get("/api/map"); code != 200 || string(body) != string(byID["medina"]) {
		t.Errorf("/api/map after rotate = %d (%d bytes), want medina", code, len(body))
	}

	// Registry validation.
	_, weaponsJSON, manifestJSON := testData(t)
	bad := []Config{
		{FS: fs.FS(testFS()), WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON},
		{FS: fs.FS(testFS()), Maps: []MapSource{{ID: "a", JSON: byID["siesta"]}, {ID: "a", JSON: byID["zoco"]}}, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON},
		{FS: fs.FS(testFS()), Maps: []MapSource{{ID: "", JSON: byID["siesta"]}}, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON},
		{FS: fs.FS(testFS()), Maps: []MapSource{{ID: "siesta", JSON: []byte("{")}}, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON},
	}
	for i, cfg := range bad {
		if _, err := NewServer(cfg); err == nil {
			t.Errorf("bad config %d accepted, want error", i)
		}
	}

	// Single-map fallback: MapJSON becomes a one-map registry named after the map.
	single, err := NewServer(Config{FS: fs.FS(testFS()), MapJSON: byID["siesta"], WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON})
	if err != nil {
		t.Fatalf("single-map NewServer: %v", err)
	}
	c := dialClient(t, httptest.NewServer(single.Handler()))
	_ = c
	if len(single.maps) != 1 || single.maps[0].id != "siesta" || single.maps[0].name != "Siesta" {
		t.Errorf("single-map registry = %+v", single.maps)
	}
}

func TestVoteFlowAndRotation(t *testing.T) {
	// Rand would pick index 0 if any tie/fallback happened; majority must win.
	srv, ts := startMultiServer(t, func(n int) int { return 0 })
	a, b, wa, wb := startTwoPlayerMatch(t, srv, ts)
	srv.mu.Lock()
	medina := srv.maps[1]
	srv.mu.Unlock()

	finishMatchAs(t, srv, a, "raiders")
	openA := a.awaitVote(func(v voteStateMsg) bool { return v.Open })
	openB := b.awaitVote(func(v voteStateMsg) bool { return v.Open })
	for _, v := range []voteStateMsg{openA, openB} {
		if v.LastMap != "siesta" || len(v.Maps) != 3 || v.EndsInMs <= 0 || v.EndsInMs > 15000 || v.Winner != "" || len(v.Votes) != 0 {
			t.Errorf("open voteState = %+v", v)
		}
	}
	lm := a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "match-end" })
	if lm.MapID != "siesta" || lm.ScoreRaiders != 5 {
		t.Errorf("match-end lobby = %+v", lm)
	}

	// The match-end state is held for the vote: well past RoundEndDelay.
	stepTicks := 5*game.TickRate + 10
	for i := 0; i < stepTicks; i++ {
		stepPaced(t, srv)
	}
	if simPhase(srv) != game.PhaseMatchEnd {
		t.Fatalf("phase = %v while vote open, want match-end", simPhase(srv))
	}

	// Invalid map -> notice, no vote recorded.
	a.sendJSON(map[string]any{"type": "vote", "map": "atlantis"})
	if n := a.awaitNotice("bad_vote"); !strings.Contains(n.Message, "atlantis") {
		t.Errorf("unknown map notice = %+v", n)
	}
	srv.mu.Lock()
	if len(srv.vote.votes) != 0 || !srv.vote.open {
		t.Errorf("votes after invalid vote = %v (open=%v)", srv.vote.votes, srv.vote.open)
	}
	deadlineLeft := int(srv.vote.deadline - srv.tick)
	srv.mu.Unlock()
	// A vote broadcasts a fresh countdown from the same deadline.
	a.sendJSON(map[string]any{"type": "vote", "map": "zoco"})
	v1 := a.awaitVote(func(v voteStateMsg) bool { return len(v.Votes) == 1 })
	if !v1.Open || v1.Votes[0].PlayerID != wa.PlayerID || v1.Votes[0].Map != "zoco" {
		t.Errorf("voteState after A votes zoco = %+v", v1)
	}
	if v1.EndsInMs <= 0 || v1.EndsInMs > deadlineLeft*1000/game.TickRate+1 {
		t.Errorf("endsInMs = %d, deadline remaining ~%d ms", v1.EndsInMs, deadlineLeft*1000/game.TickRate)
	}
	// A changes vote to medina while B has not voted yet: still open.
	a.sendJSON(map[string]any{"type": "vote", "map": "medina"})
	v2 := a.awaitVote(func(v voteStateMsg) bool { return len(v.Votes) == 1 && v.Votes[0].Map == "medina" })
	if !v2.Open {
		t.Errorf("vote closed early before everyone voted: %+v", v2)
	}
	b.awaitVote(func(v voteStateMsg) bool { return len(v.Votes) == 1 && v.Votes[0].Map == "medina" })
	// B votes medina -> everyone voted -> closes, medina wins 2-0.
	b.sendJSON(map[string]any{"type": "vote", "map": "medina"})
	closedA := a.awaitVote(func(v voteStateMsg) bool { return !v.Open })
	closedB := b.awaitVote(func(v voteStateMsg) bool { return !v.Open })
	for _, v := range []voteStateMsg{closedA, closedB} {
		if v.Winner != "medina" || v.Open || v.EndsInMs != 0 || len(v.Votes) != 2 || v.LastMap != "siesta" {
			t.Errorf("closed voteState = %+v", v)
		}
	}
	rotA := a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == "medina" })
	rotB := b.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == "medina" })
	if rotA.LastMap != "siesta" || rotB.LastMap != "siesta" {
		t.Errorf("rotated lobby lastMap = %q/%q, want siesta", rotA.LastMap, rotB.LastMap)
	}
	// Identity and knives survive; ready is cleared; scores reset.
	for id, wantName := range map[game.PlayerID]string{wa.PlayerID: "Alice", wb.PlayerID: "Bob"} {
		p, ok := hasLobbyPlayer(rotA, id)
		if !ok || p.Name != wantName || p.Ready || !p.Connected {
			t.Errorf("rotated player %d = %+v, want %s unready", id, p, wantName)
		}
	}
	if p, _ := hasLobbyPlayer(rotA, wa.PlayerID); p.Knife != "blade_butterfly" || p.Team != "raiders" {
		t.Errorf("A after rotate = %+v", p)
	}
	if p, _ := hasLobbyPlayer(rotA, wb.PlayerID); p.Knife != "blade_karambit" || p.Team != "wardens" {
		t.Errorf("B after rotate = %+v", p)
	}
	if rotA.Host != wa.PlayerID || rotB.Host != wa.PlayerID {
		t.Errorf("host after rotate = %d/%d, want %d", rotA.Host, rotB.Host, wa.PlayerID)
	}
	if rotA.ScoreRaiders != 0 || rotA.ScoreWardens != 0 || rotA.Round != 0 {
		t.Errorf("rotated lobby scores/round = %+v", rotA)
	}
	srv.mu.Lock()
	if srv.sim.Phase() != game.PhaseLobby || srv.sim.World() != medina.world || srv.currentMap != "medina" {
		t.Errorf("sim after rotate: phase %v currentMap %q", srv.sim.Phase(), srv.currentMap)
	}
	for _, id := range []game.PlayerID{wa.PlayerID, wb.PlayerID} {
		p := srv.sim.Player(id)
		md := medina.world.Map()
		spawns := md.Spawns[p.Team.String()]
		want := spawns[p.Slot%len(spawns)]
		if p.Move.Pos != want.Pos {
			t.Errorf("player %d pos %+v, want medina spawn %+v", id, p.Move.Pos, want.Pos)
		}
		if p.Loadout.Primary != "" || p.Money != srv.sim.Data().Economy.StartMoney {
			t.Errorf("player %d loadout/money not reset: %+v %d", id, p.Loadout, p.Money)
		}
	}
	srv.mu.Unlock()

	// Voting after close is rejected.
	b.sendJSON(map[string]any{"type": "vote", "map": "zoco"})
	if n := b.awaitNotice("bad_vote"); !strings.Contains(n.Message, "not open") {
		t.Errorf("closed vote notice = %+v", n)
	}

	// A new match starts on medina without reconnecting.
	readyOnMap(t, a, b, "medina")
	srv.mu.Lock()
	tickBefore := srv.sim.Tick()
	md := medina.world.Map()
	spawns := md.Spawns["raiders"]
	srv.mu.Unlock()
	advanceToPhase(t, srv, game.PhaseFreeze, 20)
	lf := a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "freeze" && l.MapID == "medina" })
	if lf.Round != 1 || lf.LastMap != "siesta" {
		t.Errorf("freeze lobby on medina = %+v", lf)
	}
	snap := a.awaitSnap(func(s game.Snapshot) bool { return s.Tick > tickBefore && s.Phase == game.PhaseFreeze && s.Round == 1 })
	srv.mu.Lock()
	p := srv.sim.Player(wa.PlayerID)
	srv.mu.Unlock()
	want := spawns[p.Slot%len(spawns)]
	st, ok := snapPlayer(snap, wa.PlayerID)
	if !ok || st.Team != game.TeamRaiders {
		t.Fatalf("snapshot missing player A: %+v", snap.Players)
	}
	dx, dy, dz := st.Pos.X-want.Pos.X, st.Pos.Y-want.Pos.Y, st.Pos.Z-want.Pos.Z
	if dx*dx+dy*dy+dz*dz > 1 {
		t.Errorf("A on medina at %+v, want spawn %+v", st.Pos, want.Pos)
	}
}

func TestPickWinnerTiesAndFallbackNeverRepeatsLastMap(t *testing.T) {
	srv, err := NewServer(multiMapConfig(t, nil))
	if err != nil {
		t.Fatal(err)
	}
	v := &voteState{lastMap: "siesta"}

	// Tie between medina and zoco breaks randomly among the tied maps only.
	for idx, want := range []string{"medina", "zoco"} {
		srv.randIntn = func(n int) int {
			if n != 2 {
				t.Errorf("tie rand n = %d, want 2", n)
			}
			return idx
		}
		tally := map[string]int{"medina": 1, "zoco": 1}
		if got := srv.pickWinnerLocked(tally, v); got != want {
			t.Errorf("tie idx %d -> %q, want %q", idx, got, want)
		}
	}
	// Explicit majority, including the last-played map, wins outright.
	srv.randIntn = func(n int) int { t.Errorf("rand called for clear majority"); return 0 }
	if got := srv.pickWinnerLocked(map[string]int{"siesta": 2, "medina": 1, "zoco": 1}, v); got != "siesta" {
		t.Errorf("explicit majority siesta -> %q", got)
	}
	if got := srv.pickWinnerLocked(map[string]int{"siesta": 3, "zoco": 1}, v); got != "siesta" {
		t.Errorf("explicit majority (last map) -> %q", got)
	}

	// Zero votes: uniform over every map except lastMap.
	for last, wantCands := range map[string][]string{
		"siesta": {"medina", "zoco"},
		"medina": {"siesta", "zoco"},
		"zoco":   {"siesta", "medina"},
	} {
		for idx, want := range wantCands {
			v.lastMap = last
			srv.randIntn = func(n int) int {
				if n != 2 {
					t.Errorf("fallback rand n = %d, want 2", n)
				}
				return idx
			}
			if got := srv.pickWinnerLocked(nil, v); got != want || got == last {
				t.Errorf("fallback last=%s idx=%d -> %q, want %q", last, idx, got, want)
			}
		}
	}
	// A single-map registry can only fall back to itself.
	one, err := NewServer(Config{FS: fs.FS(testFS()), MapJSON: multiMapConfig(t, nil).Maps[0].JSON, WeaponsJSON: multiMapConfig(t, nil).WeaponsJSON, ManifestJSON: multiMapConfig(t, nil).ManifestJSON})
	if err != nil {
		t.Fatal(err)
	}
	v.lastMap = "siesta"
	if got := one.pickWinnerLocked(nil, v); got != "siesta" {
		t.Errorf("single-map fallback = %q, want siesta", got)
	}
	// Injected randomness out of range is clamped, never panics.
	srv.randIntn = func(n int) int { return n + 7 }
	if got := srv.pickWinnerLocked(map[string]int{"medina": 1, "zoco": 1}, v); got != "zoco" {
		t.Errorf("out-of-range rand clamp -> %q, want zoco", got)
	}
}

func TestVoteDeadlineRandomFallback(t *testing.T) {
	// Fallback candidates exclude the last map: from siesta they are [medina, zoco].
	srv, ts := startMultiServer(t, func(n int) int {
		if n != 2 {
			t.Errorf("fallback rand n = %d, want 2", n)
		}
		return 1 // zoco
	})
	a, b, _, _ := startTwoPlayerMatch(t, srv, ts)
	finishMatchAs(t, srv, a, "wardens")
	a.awaitVote(func(v voteStateMsg) bool { return v.Open })
	b.awaitVote(func(v voteStateMsg) bool { return v.Open })

	// Nobody votes; deadline forces a close. Fallback candidates exclude siesta.
	srv.mu.Lock()
	if !srv.vote.open || len(srv.vote.votes) != 0 {
		t.Fatalf("vote state after match end: open=%v votes=%v", srv.vote.open, srv.vote.votes)
	}
	srv.vote.deadline = srv.tick + 1
	srv.mu.Unlock()
	stepPaced(t, srv)
	closed := a.awaitVote(func(v voteStateMsg) bool { return !v.Open })
	if closed.Winner != "zoco" || closed.Winner == closed.LastMap || len(closed.Votes) != 0 {
		t.Errorf("deadline fallback = %+v, want zoco (last siesta)", closed)
	}
	b.awaitVote(func(v voteStateMsg) bool { return !v.Open && v.Winner == "zoco" })
	a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == "zoco" })
	b.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == "zoco" })

	// Second match on zoco: no votes, fallback candidates [siesta, medina],
	// rand 0 -> siesta, never zoco back.
	srv.mu.Lock()
	srv.randIntn = func(n int) int {
		if n != 2 {
			t.Errorf("fallback rand n = %d, want 2", n)
		}
		return 0
	}
	srv.mu.Unlock()
	readyOnMap(t, a, b, "zoco")
	advanceToPhase(t, srv, game.PhaseFreeze, 20)
	finishMatchAs(t, srv, a, "raiders")
	opened := a.awaitVote(func(v voteStateMsg) bool { return v.Open })
	if opened.LastMap != "zoco" || len(opened.Votes) != 0 {
		t.Errorf("second vote = %+v, want open on zoco with no votes", opened)
	}
	b.awaitVote(func(v voteStateMsg) bool { return v.Open && v.LastMap == "zoco" })
	srv.mu.Lock()
	srv.vote.deadline = srv.tick + 1
	srv.mu.Unlock()
	stepPaced(t, srv)
	closed2 := a.awaitVote(func(v voteStateMsg) bool { return !v.Open })
	if closed2.Winner != "siesta" {
		t.Errorf("second zero-vote fallback = %q, want siesta (never zoco)", closed2.Winner)
	}
	a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == "siesta" && l.LastMap == "zoco" })

	// Third match on siesta: an explicit vote for the last map is allowed to win.
	readyOnMap(t, a, b, "siesta")
	advanceToPhase(t, srv, game.PhaseFreeze, 20)
	finishMatchAs(t, srv, a, "raiders")
	a.awaitVote(func(v voteStateMsg) bool { return v.Open && v.LastMap == "siesta" })
	b.awaitVote(func(v voteStateMsg) bool { return v.Open && v.LastMap == "siesta" })
	a.sendJSON(map[string]any{"type": "vote", "map": "siesta"})
	a.awaitVote(func(v voteStateMsg) bool { return v.Open && len(v.Votes) == 1 && v.Votes[0].Map == "siesta" })
	srv.mu.Lock()
	srv.vote.deadline = srv.tick + 1
	srv.mu.Unlock()
	stepPaced(t, srv)
	closed3 := a.awaitVote(func(v voteStateMsg) bool { return !v.Open })
	if closed3.Winner != "siesta" {
		t.Errorf("explicit last-map vote winner = %q, want siesta", closed3.Winner)
	}
	a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == "siesta" && l.LastMap == "siesta" })
}

func TestVoteEarlyCloseOnDisconnect(t *testing.T) {
	srv, ts := startMultiServer(t, func(n int) int { return 0 })
	a, b, wa, _ := startTwoPlayerMatch(t, srv, ts)
	finishMatchAs(t, srv, a, "raiders")
	a.awaitVote(func(v voteStateMsg) bool { return v.Open })
	b.awaitVote(func(v voteStateMsg) bool { return v.Open })
	a.sendJSON(map[string]any{"type": "vote", "map": "zoco"})
	a.awaitVote(func(v voteStateMsg) bool { return len(v.Votes) == 1 && v.Votes[0].PlayerID == wa.PlayerID })
	// B drops: A is the only connected joined player and has voted -> closes.
	b.conn.CloseNow()
	closed := a.awaitVote(func(v voteStateMsg) bool { return !v.Open })
	if closed.Winner != "zoco" {
		t.Errorf("winner after B left = %q, want zoco", closed.Winner)
	}
	l := a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "lobby" && l.MapID == "zoco" })
	if len(l.Players) != 1 || l.Players[0].ID != wa.PlayerID {
		t.Errorf("lobby after disconnect rotation = %+v", l.Players)
	}
}

func TestSingleMapKeepsAutoReturnWithoutVote(t *testing.T) {
	mapJSON, weaponsJSON, manifestJSON := testData(t)
	srv, err := NewServer(Config{
		FS: testFS(), MapJSON: mapJSON, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON,
		FirstTo: 5, Seed: 1, TestHooks: true,
	})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	a, _, _, _ := startTwoPlayerMatch(t, srv, ts)
	finishMatchAs(t, srv, a, "raiders")
	lobby := a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "match-end" })
	if len(lobby.Maps) != 1 || lobby.Maps[0].ID != "siesta" {
		t.Errorf("single-map lobby maps = %+v", lobby.Maps)
	}
	srv.mu.Lock()
	hasVote := srv.vote != nil
	srv.mu.Unlock()
	if hasVote {
		t.Errorf("single-map server opened a vote")
	}
	advanceToPhase(t, srv, game.PhaseLobby, 5*game.TickRate+10)
}
