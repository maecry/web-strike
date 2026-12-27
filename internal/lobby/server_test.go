package lobby

import (
	"context"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"

	"webstrike/internal/game"
	proto "webstrike/internal/net"
)

// ---- fixtures & helpers ----

func testData(t *testing.T) (mapJSON, weaponsJSON, manifestJSON []byte) {
	t.Helper()
	var err error
	if mapJSON, err = os.ReadFile("../../shared/map/siesta.json"); err != nil {
		t.Fatalf("read map: %v", err)
	}
	if weaponsJSON, err = os.ReadFile("../game/testdata/weapons.json"); err != nil {
		t.Fatalf("read weapons: %v", err)
	}
	return mapJSON, weaponsJSON, []byte(`{"version":1,"assets":{}}`)
}

func testFS() fstest.MapFS {
	return fstest.MapFS{
		"index.html":       &fstest.MapFile{Data: []byte("<!doctype html><html><body>web-strike-test-index</body></html>")},
		"static/app.js":    &fstest.MapFile{Data: []byte("console.log('web-strike');")},
		"static/app.css":   &fstest.MapFile{Data: []byte("body{color:red}")},
		"nested/page.html": &fstest.MapFile{Data: []byte("<p>nested</p>")},
	}
}

func newTestLobby(t *testing.T, firstTo int) *Server {
	t.Helper()
	mapJSON, weaponsJSON, manifestJSON := testData(t)
	srv, err := NewServer(Config{FS: testFS(), MapJSON: mapJSON, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON, FirstTo: firstTo, Seed: 1})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	return srv
}

func startTestServer(t *testing.T, firstTo int) (*Server, *httptest.Server) {
	t.Helper()
	srv := newTestLobby(t, firstTo)
	ts := httptest.NewServer(srv.Handler())
	t.Cleanup(ts.Close)
	return srv, ts
}

func simPhase(srv *Server) game.Phase {
	srv.mu.Lock()
	defer srv.mu.Unlock()
	return srv.sim.Phase()
}

func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

// stepPaced advances one tick after waiting for the per-client write queues to
// drain, mirroring the real ticker's pacing so tight test loops do not trip
// the slow-client drop.
func stepPaced(t *testing.T, srv *Server) {
	t.Helper()
	waitFor(t, "client write queues to drain", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		for _, c := range srv.clients {
			if len(c.out) > outQueueSize/2 {
				return false
			}
		}
		return true
	})
	srv.stepOnce()
}

func advanceToPhase(t *testing.T, srv *Server, want game.Phase, maxSteps int) {
	t.Helper()
	for i := 0; i < maxSteps; i++ {
		if simPhase(srv) == want {
			return
		}
		stepPaced(t, srv)
	}
	t.Fatalf("phase = %v after %d steps, want %v", simPhase(srv), maxSteps, want)
}

// ---- fake websocket client ----

type testClient struct {
	t      *testing.T
	conn   *websocket.Conn
	msgs   chan []byte
	snaps  chan game.Snapshot
	closed chan struct{}
	mu     sync.Mutex
	err    error
}

func dialClient(t *testing.T, ts *httptest.Server) *testClient {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	url := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	conn, _, err := websocket.Dial(ctx, url, nil)
	if err != nil {
		t.Fatalf("dial %s: %v", url, err)
	}
	c := &testClient{
		t: t, conn: conn,
		msgs:   make(chan []byte, 512),
		snaps:  make(chan game.Snapshot, 1024),
		closed: make(chan struct{}),
	}
	go c.readLoop()
	t.Cleanup(func() { conn.CloseNow() })
	return c
}

func (c *testClient) readLoop() {
	defer close(c.closed)
	for {
		typ, data, err := c.conn.Read(context.Background())
		if err != nil {
			c.mu.Lock()
			c.err = err
			c.mu.Unlock()
			return
		}
		switch typ {
		case websocket.MessageText:
			c.msgs <- append([]byte(nil), data...)
		case websocket.MessageBinary:
			snap, derr := proto.DecodeSnapshot(data)
			if derr != nil {
				c.mu.Lock()
				c.err = derr
				c.mu.Unlock()
				return
			}
			select {
			case c.snaps <- snap:
			default:
				// keep only the newest snapshots so the reader never blocks
				select {
				case <-c.snaps:
				default:
				}
				c.snaps <- snap
			}
		}
	}
}

func (c *testClient) closeErr() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.err
}

func (c *testClient) write(typ websocket.MessageType, data []byte) {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := c.conn.Write(ctx, typ, data); err != nil {
		c.t.Fatalf("ws write: %v", err)
	}
}

func (c *testClient) sendText(s string)   { c.write(websocket.MessageText, []byte(s)) }
func (c *testClient) sendBinary(b []byte) { c.write(websocket.MessageBinary, b) }
func (c *testClient) sendInput(in game.Input) {
	c.write(websocket.MessageBinary, proto.EncodeInput(in))
}

func (c *testClient) sendJSON(v any) {
	c.t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		c.t.Fatalf("marshal: %v", err)
	}
	c.sendText(string(b))
}

func jsonType(data []byte) string {
	var head struct {
		Type string `json:"type"`
	}
	_ = json.Unmarshal(data, &head)
	return head.Type
}

// awaitRaw waits for the next JSON message of type want that satisfies match
// (skipping other JSON messages).
func (c *testClient) awaitRaw(want string, match func([]byte) bool, timeout time.Duration) []byte {
	c.t.Helper()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	var skipped []string
	for {
		select {
		case data := <-c.msgs:
			if jsonType(data) == want && (match == nil || match(data)) {
				return data
			}
			skipped = append(skipped, jsonType(data)+":"+string(data))
		case <-c.closed:
			for {
				select {
				case data := <-c.msgs:
					if jsonType(data) == want && (match == nil || match(data)) {
						return data
					}
				default:
					c.t.Fatalf("connection closed (err=%v) while waiting for %q (skipped %v)", c.closeErr(), want, skipped)
				}
			}
		case <-timer.C:
			if len(skipped) > 4 {
				skipped = skipped[len(skipped)-4:]
			}
			c.t.Fatalf("timed out waiting for %q JSON message (skipped %d, last %v)", want, len(skipped), skipped)
		}
	}
}

func (c *testClient) awaitWelcome() welcomeMsg {
	c.t.Helper()
	var m welcomeMsg
	if err := json.Unmarshal(c.awaitRaw("welcome", nil, 3*time.Second), &m); err != nil {
		c.t.Fatalf("decode welcome: %v", err)
	}
	return m
}

func (c *testClient) awaitLobby(pred func(lobbyMsg) bool) lobbyMsg {
	c.t.Helper()
	raw := c.awaitRaw("lobby", func(b []byte) bool {
		if pred == nil {
			return true
		}
		var l lobbyMsg
		return json.Unmarshal(b, &l) == nil && pred(l)
	}, 3*time.Second)
	var l lobbyMsg
	if err := json.Unmarshal(raw, &l); err != nil {
		c.t.Fatalf("decode lobby: %v", err)
	}
	return l
}

func (c *testClient) awaitNotice(code string) noticeMsg {
	c.t.Helper()
	raw := c.awaitRaw("notice", func(b []byte) bool {
		var n noticeMsg
		return json.Unmarshal(b, &n) == nil && (code == "" || n.Code == code)
	}, 3*time.Second)
	var n noticeMsg
	if err := json.Unmarshal(raw, &n); err != nil {
		c.t.Fatalf("decode notice: %v", err)
	}
	return n
}

func (c *testClient) awaitError() errorMsg {
	c.t.Helper()
	var m errorMsg
	if err := json.Unmarshal(c.awaitRaw("error", nil, 3*time.Second), &m); err != nil {
		c.t.Fatalf("decode error: %v", err)
	}
	return m
}

// awaitSnap returns the next binary snapshot satisfying pred, discarding older
// queued ones.
func (c *testClient) awaitSnap(pred func(game.Snapshot) bool) game.Snapshot {
	c.t.Helper()
	timer := time.NewTimer(3 * time.Second)
	defer timer.Stop()
	for {
		select {
		case s := <-c.snaps:
			if pred(s) {
				return s
			}
			continue
		default:
		}
		select {
		case s := <-c.snaps:
			if pred(s) {
				return s
			}
		case <-c.closed:
			for {
				select {
				case s := <-c.snaps:
					if pred(s) {
						return s
					}
				default:
					c.t.Fatalf("connection closed (err=%v) while waiting for snapshot", c.closeErr())
				}
			}
		case <-timer.C:
			c.t.Fatalf("timed out waiting for snapshot")
		}
	}
}

func (c *testClient) awaitClosed() error {
	c.t.Helper()
	select {
	case <-c.closed:
		return c.closeErr()
	case <-time.After(3 * time.Second):
		c.t.Fatal("timed out waiting for server to close the connection")
		return nil
	}
}

func (c *testClient) hello(name string) welcomeMsg {
	c.t.Helper()
	c.sendJSON(map[string]any{"type": "hello", "protocol": 1, "name": name})
	return c.awaitWelcome()
}

func hasLobbyPlayer(l lobbyMsg, id game.PlayerID) (lobbyPlayer, bool) {
	for _, p := range l.Players {
		if p.ID == id {
			return p, true
		}
	}
	return lobbyPlayer{}, false
}

func allReady(l lobbyMsg) bool {
	if len(l.Players) == 0 {
		return false
	}
	for _, p := range l.Players {
		if !p.Ready {
			return false
		}
	}
	return true
}

func snapPlayer(s game.Snapshot, id game.PlayerID) (game.PlayerState, bool) {
	for _, p := range s.Players {
		if p.ID == id {
			return p, true
		}
	}
	return game.PlayerState{}, false
}

func hasEvent(evs []game.Event, typ game.EventType) bool {
	for _, e := range evs {
		if e.Type == typ {
			return true
		}
	}
	return false
}

// ---- tests ----

func TestStaticAndAPIRoutes(t *testing.T) {
	_, ts := startTestServer(t, 0)
	mapJSON, weaponsJSON, manifestJSON := testData(t)

	get := func(path string) (int, http.Header, []byte) {
		t.Helper()
		resp, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		defer resp.Body.Close()
		body, err := io.ReadAll(resp.Body)
		if err != nil {
			t.Fatalf("read %s: %v", path, err)
		}
		return resp.StatusCode, resp.Header, body
	}

	if code, hdr, body := get("/api/health"); code != 200 || string(body) != `{"ok":true}` || !strings.Contains(hdr.Get("Content-Type"), "application/json") {
		t.Errorf("/api/health = %d %q (%s)", code, body, hdr.Get("Content-Type"))
	}
	for path, want := range map[string][]byte{"/api/map": mapJSON, "/api/weapons": weaponsJSON, "/api/manifest": manifestJSON} {
		code, hdr, body := get(path)
		if code != 200 || string(body) != string(want) || !strings.Contains(hdr.Get("Content-Type"), "application/json") {
			t.Errorf("%s = %d, %d bytes (want %d), content-type %q", path, code, len(body), len(want), hdr.Get("Content-Type"))
		}
	}
	if code, hdr, body := get("/"); code != 200 || !strings.Contains(string(body), "web-strike-test-index") || !strings.Contains(hdr.Get("Content-Type"), "text/html") {
		t.Errorf("GET / = %d %q (%s)", code, body, hdr.Get("Content-Type"))
	}
	if code, _, body := get("/static/app.js"); code != 200 || !strings.Contains(string(body), "web-strike") {
		t.Errorf("GET /static/app.js = %d %q", code, body)
	}
	if code, _, body := get("/nested/page.html"); code != 200 || string(body) != "<p>nested</p>" {
		t.Errorf("GET /nested/page.html = %d %q", code, body)
	}
	for _, path := range []string{"/api/nope", "/api/", "/../embed.go", "/%2e%2e/embed.go", "/static/../embed.go", "/static/", "/nested/", "/missing.html", "/ws/extra"} {
		code, hdr, body := get(path)
		if code != 404 {
			t.Errorf("GET %s = %d, want 404", path, code)
			continue
		}
		if strings.HasPrefix(path, "/api/") && !strings.Contains(hdr.Get("Content-Type"), "application/json") {
			t.Errorf("GET %s 404 content-type = %q, want JSON", path, hdr.Get("Content-Type"))
		}
		if strings.Contains(path, "embed.go") && len(body) > 200 {
			t.Errorf("GET %s leaked body (%d bytes)", path, len(body))
		}
	}
	// Unknown /api/* answers with a JSON error object.
	if _, _, body := get("/api/nope"); !json.Valid(body) || !strings.Contains(string(body), `"error"`) {
		t.Errorf("/api/nope body = %q, want JSON error", body)
	}
	// Only GET is routed.
	resp, err := http.Post(ts.URL+"/api/health", "text/plain", strings.NewReader("x"))
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Errorf("POST /api/health = %d, want 405", resp.StatusCode)
	}

	// NewServer validates its config.
	mapJSON, weaponsJSON, manifestJSON = testData(t)
	if _, err := NewServer(Config{MapJSON: mapJSON, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON}); err == nil {
		t.Error("NewServer without FS succeeded, want error")
	}
	if _, err := NewServer(Config{FS: fs.FS(testFS()), MapJSON: mapJSON, WeaponsJSON: []byte("{"), ManifestJSON: manifestJSON}); err == nil {
		t.Error("NewServer with bad weapons JSON succeeded, want error")
	}
	if _, err := NewServer(Config{FS: fs.FS(testFS()), MapJSON: []byte("{"), WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON}); err == nil {
		t.Error("NewServer with bad map JSON succeeded, want error")
	}
}

func TestLobbyFlowAndSettings(t *testing.T) {
	srv, ts := startTestServer(t, 0)
	a := dialClient(t, ts)
	wa := a.hello("Alice")
	if wa.Type != "welcome" || wa.PlayerID != 1 || wa.Protocol != 1 || wa.TickRate != 64 || !wa.Host {
		t.Errorf("welcome A = %+v, want player 1 protocol 1 tickRate 64 host true", wa)
	}
	la := a.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 1 })
	if la.Host != 1 || la.FirstTo != 8 || la.Phase != "lobby" || la.Round != 0 || la.ScoreRaiders != 0 || la.ScoreWardens != 0 {
		t.Errorf("lobby after A = %+v", la)
	}
	if p := la.Players[0]; p.ID != 1 || p.Name != "Alice" || p.Team != "raiders" || p.Ready || !p.Connected {
		t.Errorf("lobby player A = %+v", p)
	}

	b := dialClient(t, ts)
	wb := b.hello("Bob")
	if wb.PlayerID != 2 || wb.Host {
		t.Errorf("welcome B = %+v, want player 2 host false", wb)
	}
	for _, c := range []*testClient{a, b} {
		l := c.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 2 })
		pa, _ := hasLobbyPlayer(l, 1)
		pb, _ := hasLobbyPlayer(l, 2)
		if pa.Team != "raiders" || pb.Team != "wardens" || l.Host != 1 {
			t.Errorf("auto teams = A %q B %q host %d, want raiders/wardens host 1", pa.Team, pb.Team, l.Host)
		}
	}

	// Lobby-only settings: non-host may not change them; the host may.
	b.sendJSON(map[string]any{"type": "setting", "firstTo": 5})
	if n := b.awaitNotice("not_host"); n.Type != "notice" || n.Message == "" {
		t.Errorf("non-host setting notice = %+v", n)
	}
	a.sendJSON(map[string]any{"type": "setting", "firstTo": 5})
	for _, c := range []*testClient{a, b} {
		if l := c.awaitLobby(func(l lobbyMsg) bool { return l.FirstTo == 5 }); l.FirstTo != 5 {
			t.Errorf("firstTo = %d, want 5", l.FirstTo)
		}
	}
	if got := srv.sim.Config().FirstTo; got != 5 {
		t.Errorf("sim firstTo = %d, want 5", got)
	}
	b.sendJSON(map[string]any{"type": "setting", "firstTo": 13})
	b.awaitNotice("not_host")

	// Both ready -> lobby broadcast with both ready, then the next tick starts freeze.
	a.sendJSON(map[string]any{"type": "ready", "ready": true})
	b.sendJSON(map[string]any{"type": "ready", "ready": true})
	a.awaitLobby(allReady)
	b.awaitLobby(allReady)
	srv.stepOnce()
	lf := a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "freeze" })
	if lf.Round != 1 || lf.FirstTo != 5 {
		t.Errorf("freeze lobby = %+v, want round 1 firstTo 5", lf)
	}
	b.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "freeze" })
	// Settings are lobby-only once the match has started.
	a.sendJSON(map[string]any{"type": "setting", "firstTo": 13})
	a.awaitNotice("lobby_only")

	// Invalid buy -> notice; valid buy during freeze deducts money.
	a.sendJSON(map[string]any{"type": "buy", "item": "laser"})
	if n := a.awaitNotice("not_allowed"); !strings.Contains(n.Message, "laser") {
		t.Errorf("invalid buy notice = %+v", n)
	}
	a.sendJSON(map[string]any{"type": "buy", "item": "vest"})
	// Same-tick feedback may take a few steps to drain; stepOnce drives the sim.
	waitFor(t, "vest purchase", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		p := srv.sim.Player(1)
		return p != nil && p.Armor == 100
	})
	srv.stepOnce()
	snap := a.awaitSnap(func(s game.Snapshot) bool { return s.You.Money == 150 })
	if snap.You.Money != 150 {
		t.Errorf("money after vest = %d, want 150", snap.You.Money)
	}
	ps, _ := snapPlayer(snap, 1)
	if ps.Armor != 100 {
		t.Errorf("armor after vest = %d, want 100", ps.Armor)
	}
	var buyEv *game.Event
	for i := range snap.Events {
		if snap.Events[i].Type == game.EvBuy {
			buyEv = &snap.Events[i]
		}
	}
	if buyEv == nil || buyEv.Actor != 1 || buyEv.Weapon != "vest" || buyEv.Value != 650 {
		t.Errorf("buy event = %+v, want actor 1 vest 650", buyEv)
	}
	// Team switches and ready toggles only work in the lobby.
	a.sendJSON(map[string]any{"type": "team", "team": "wardens"})
	a.awaitNotice("lobby_only")
	a.sendJSON(map[string]any{"type": "buy", "item": "vest"})
	a.awaitNotice("already_owned")
}

func TestKnifeSelection(t *testing.T) {
	srv, ts := startTestServer(t, 0)
	a := dialClient(t, ts)
	wa := a.hello("Alice")
	if wa.Knife != "blade" {
		t.Errorf("welcome knife = %q, want blade", wa.Knife)
	}
	la := a.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 1 })
	if p, _ := hasLobbyPlayer(la, wa.PlayerID); p.Knife != "blade" {
		t.Errorf("lobby knife = %q, want blade", p.Knife)
	}

	a.sendJSON(map[string]any{"type": "knife", "knife": "blade_butterfly"})
	lb := a.awaitLobby(func(l lobbyMsg) bool {
		p, ok := hasLobbyPlayer(l, wa.PlayerID)
		return ok && p.Knife == "blade_butterfly"
	})
	if p, _ := hasLobbyPlayer(lb, wa.PlayerID); p.Knife != "blade_butterfly" {
		t.Errorf("lobby knife after select = %q, want blade_butterfly", p.Knife)
	}

	// Invalid knife -> notice naming it; the stored choice is unchanged.
	a.sendJSON(map[string]any{"type": "knife", "knife": "laser"})
	if n := a.awaitNotice("bad_setting"); !strings.Contains(n.Message, "laser") {
		t.Errorf("invalid knife notice = %+v, want bad_setting naming laser", n)
	}
	srv.mu.Lock()
	got := srv.sim.Player(wa.PlayerID)
	srv.mu.Unlock()
	if got == nil || got.Knife != "blade_butterfly" {
		t.Errorf("player after invalid knife = %+v, want knife blade_butterfly", got)
	}

	// Knife survives match start; changing it in-match -> lobby_only notice.
	b := dialClient(t, ts)
	wb := b.hello("Bob")
	if wb.Knife != "blade" {
		t.Errorf("welcome B knife = %q, want blade", wb.Knife)
	}
	for _, c := range []*testClient{a, b} {
		l := c.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 2 && l.Phase == "lobby" })
		if p, _ := hasLobbyPlayer(l, wa.PlayerID); p.Knife != "blade_butterfly" {
			t.Errorf("lobby A knife = %q, want blade_butterfly", p.Knife)
		}
	}
	a.sendJSON(map[string]any{"type": "ready", "ready": true})
	b.sendJSON(map[string]any{"type": "ready", "ready": true})
	a.awaitLobby(allReady)
	b.awaitLobby(allReady)
	srv.stepOnce()
	a.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "freeze" })
	b.awaitLobby(func(l lobbyMsg) bool { return l.Phase == "freeze" })
	a.sendJSON(map[string]any{"type": "knife", "knife": "blade_karambit"})
	a.awaitNotice("lobby_only")
	srv.mu.Lock()
	got = srv.sim.Player(wa.PlayerID)
	srv.mu.Unlock()
	if got == nil || got.Knife != "blade_butterfly" {
		t.Errorf("player after in-match knife = %+v, want knife blade_butterfly", got)
	}
}

func TestSnapshotsAndPredictionAck(t *testing.T) {
	srv, ts := startTestServer(t, 0)
	a := dialClient(t, ts)
	b := dialClient(t, ts)
	a.hello("A")
	b.hello("B")
	a.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 2 && l.Phase == "lobby" })
	b.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 2 && l.Phase == "lobby" })
	a.sendJSON(map[string]any{"type": "ready", "ready": true})
	b.sendJSON(map[string]any{"type": "ready", "ready": true})
	a.awaitLobby(allReady)
	b.awaitLobby(allReady)

	srv.stepOnce()
	freeze := a.awaitSnap(func(s game.Snapshot) bool { return s.Phase == game.PhaseFreeze })
	if !hasEvent(freeze.Events, game.EvRoundStart) {
		t.Errorf("freeze snapshot events = %+v, want EvRoundStart", freeze.Events)
	}
	if freeze.Self != 1 || freeze.Round != 1 || freeze.Tick == 0 {
		t.Errorf("freeze snapshot header = %+v", freeze)
	}
	advanceToPhase(t, srv, game.PhaseLive, 1000)
	live := a.awaitSnap(func(s game.Snapshot) bool { return s.Phase == game.PhaseLive })
	if live.Self != 1 || live.Round != 1 || live.PhaseEndsAt <= float64(live.Tick)/game.TickRate {
		t.Errorf("live snapshot = tick %d self %d phaseEndsAt %v", live.Tick, live.Self, live.PhaseEndsAt)
	}
	remote, ok := snapPlayer(live, 2)
	if !ok || len(live.Players) != 2 || remote.Team != game.TeamWardens {
		t.Errorf("remote players = %+v", live.Players)
	}
	selfBefore, _ := snapPlayer(live, 1)

	a.sendInput(game.Input{Seq: 1, Tick: 1, Forward: 1, Yaw: 0})
	a.sendInput(game.Input{Seq: 2, Tick: 2, Forward: 1, Yaw: 0})
	a.sendInput(game.Input{Seq: 3, Tick: 3, Forward: 1, Yaw: 0})
	waitFor(t, "input seqs 1-3 queued", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		c := srv.clients[1]
		return c != nil && len(c.pending) == 3 && c.pending[2].Seq == 3
	})
	// FIFO: each tick consumes the oldest queued input, acking one at a time.
	srv.stepOnce()
	first := a.awaitSnap(func(s game.Snapshot) bool { return s.AckSeq == 1 && s.Phase == game.PhaseLive })
	selfFirst, _ := snapPlayer(first, 1)
	if selfFirst.Pos.Z >= selfBefore.Pos.Z {
		t.Errorf("predicted move not applied: z before %v after %v (forward at yaw 0 must decrease z)", selfBefore.Pos.Z, selfFirst.Pos.Z)
	}
	srv.stepOnce()
	srv.stepOnce()
	snap := a.awaitSnap(func(s game.Snapshot) bool { return s.AckSeq == 3 && s.Phase == game.PhaseLive })
	if snap.AckSeq != 3 {
		t.Fatalf("AckSeq = %d, want 3", snap.AckSeq)
	}
	selfAfter, _ := snapPlayer(snap, 1)
	if selfAfter.Pos.Z >= selfFirst.Pos.Z {
		t.Errorf("queued inputs not applied in order: z after seq1 %v after seq3 %v", selfFirst.Pos.Z, selfAfter.Pos.Z)
	}
	if remote, ok := snapPlayer(snap, 2); !ok || remote.WeaponID != "hush" {
		t.Errorf("remote player after input = %+v", remote)
	}
	bsnap := b.awaitSnap(func(s game.Snapshot) bool { return s.AckSeq == 0 && s.Phase == game.PhaseLive && s.Tick == snap.Tick })
	if bsnap.Self != 2 {
		t.Errorf("B snapshot self = %d, want 2", bsnap.Self)
	}

	// Jumping emits EvJumped, delivered in the same tick's snapshot.
	a.sendInput(game.Input{Seq: 4, Tick: 4, Yaw: 0, Buttons: game.BtnJump})
	waitFor(t, "input seq 4 queued", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		c := srv.clients[1]
		return c != nil && len(c.pending) == 1 && c.pending[0].Seq == 4
	})
	srv.stepOnce()
	jump := a.awaitSnap(func(s game.Snapshot) bool { return s.AckSeq == 4 })
	if !hasEvent(jump.Events, game.EvJumped) {
		t.Errorf("jump snapshot events = %+v, want EvJumped", jump.Events)
	}
	selfJump, _ := snapPlayer(jump, 1)
	if selfJump.Vel.Y <= 0 || selfJump.OnGround || selfJump.Flags&game.PlayerFlagOnGround != 0 {
		t.Errorf("jump state = vel %+v onGround %v flags %08b", selfJump.Vel, selfJump.OnGround, selfJump.Flags)
	}
}

func TestMalformedAndRateLimit(t *testing.T) {
	srv, ts := startTestServer(t, 0)
	c := dialClient(t, ts)
	// Name is trimmed, control chars stripped, and XSS characters stay inert data.
	rawName := "  \u0001\u0007 <b>Alice</b>\u001b  "
	c.sendJSON(map[string]any{"type": "hello", "protocol": 1, "name": rawName})
	w := c.awaitWelcome()
	if w.PlayerID != 1 {
		t.Fatalf("welcome = %+v", w)
	}
	l := c.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 1 })
	if l.Players[0].Name != "<b>Alice</b>" {
		t.Errorf("sanitized name = %q, want %q", l.Players[0].Name, "<b>Alice</b>")
	}

	// 10 KB JSON is rejected with a notice and does not join or disconnect.
	big := dialClient(t, ts)
	big.sendJSON(map[string]any{"type": "hello", "protocol": 1, "name": strings.Repeat("x", 10000)})
	if n := big.awaitNotice("message_too_large"); n.Type != "notice" {
		t.Errorf("oversized hello notice = %+v", n)
	}
	wb := big.hello("Bob")
	if wb.PlayerID != 2 || wb.Host {
		t.Errorf("B after oversized hello = %+v", wb)
	}
	// Duplicate names get numeric suffixes; long names are cut to 24 runes.
	c3 := dialClient(t, ts)
	w3 := c3.hello("Bob")
	l3 := c3.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 3 })
	if p, _ := hasLobbyPlayer(l3, w3.PlayerID); p.Name != "Bob (2)" {
		t.Errorf("duplicate name = %q, want %q", p.Name, "Bob (2)")
	}
	c4 := dialClient(t, ts)
	w4 := c4.hello(strings.Repeat("y", 40))
	l4 := c4.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 4 })
	if p, _ := hasLobbyPlayer(l4, w4.PlayerID); p.Name != strings.Repeat("y", 24) {
		t.Errorf("long name = %q, want 24 runes", p.Name)
	}
	// Three players share a 24-rune base: the duplicate suffix keeps 24 runes.
	c5 := dialClient(t, ts)
	w5 := c5.hello(strings.Repeat("z", 24))
	c5.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 5 })
	c6 := dialClient(t, ts)
	w6 := c6.hello(strings.Repeat("z", 24))
	l6 := c6.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 6 })
	if p, _ := hasLobbyPlayer(l6, w6.PlayerID); p.Name != strings.Repeat("z", 20)+" (2)" || len([]rune(p.Name)) != 24 {
		t.Errorf("duplicate long name = %q", p.Name)
	}
	if _, _ = w5, w6; w5.PlayerID == w6.PlayerID {
		t.Fatal("unexpected duplicate player ids")
	}

	// Malformed frames: wrong-size binary, garbage JSON, unknown type, bad team
	// and oversized JSON -> ignored or notice, never a disconnect.
	c.sendBinary(make([]byte, 23))
	c.sendBinary(make([]byte, 25))
	c.sendText("{not json")
	c.sendText(`{"type":"nope"}`)
	c.sendJSON(map[string]any{"type": "team", "team": "pirates"})
	c.sendText(`{"type":"buy","item":"` + strings.Repeat("a", 2000) + `"}`)
	if n := c.awaitNotice("bad_json"); n.Code != "bad_json" {
		t.Errorf("garbage JSON notice = %+v", n)
	}
	if n := c.awaitNotice("unknown_type"); n.Code != "unknown_type" {
		t.Errorf("unknown type notice = %+v", n)
	}
	if n := c.awaitNotice("bad_team"); n.Code != "bad_team" {
		t.Errorf("bad team notice = %+v", n)
	}
	if n := c.awaitNotice("message_too_large"); n.Code != "message_too_large" {
		t.Errorf("oversized JSON notice = %+v", n)
	}

	// Spam 200 frames instantly: frames beyond 128/s are dropped, including the
	// ready request that follows them in the same window. Sleep first so the
	// 1 s rate window restarts on the first spam frame.
	time.Sleep(1100 * time.Millisecond)
	for i := 1; i <= 200; i++ {
		c.sendInput(game.Input{Seq: uint32(i), Tick: uint32(i), Forward: 1})
	}
	c.sendJSON(map[string]any{"type": "ready", "ready": true})
	// Wait until the spam has been consumed by the server's read loop.
	waitFor(t, "spam drained", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		cl := srv.clients[1]
		return cl != nil && len(cl.pending) == maxQueuedInputs && cl.pending[len(cl.pending)-1].Seq == 128
	})
	srv.mu.Lock()
	readyAfterSpam := srv.sim.Player(1).Ready
	firstSeq := srv.clients[1].pending[0].Seq
	lastSeq := srv.clients[1].pending[len(srv.clients[1].pending)-1].Seq
	srv.mu.Unlock()
	if readyAfterSpam {
		t.Errorf("ready message inside the spam window was not rate limited")
	}
	if firstSeq != 121 || lastSeq != 128 {
		t.Errorf("queued spam seqs = %d..%d, want 121..128 (oldest dropped, latest kept)", firstSeq, lastSeq)
	}
	// Overflow kept the newest maxQueuedInputs inputs; drain them FIFO.
	for i := 0; i < maxQueuedInputs; i++ {
		srv.stepOnce()
	}
	c.awaitSnap(func(s game.Snapshot) bool { return s.AckSeq == 128 })

	// After the 1 s window resets the connection still works.
	time.Sleep(1100 * time.Millisecond)
	c.sendInput(game.Input{Seq: 999, Tick: 300, Forward: 1})
	big.sendInput(game.Input{Seq: 5, Tick: 300, Forward: 1})
	waitFor(t, "post-spam inputs", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		cl, bl := srv.clients[1], srv.clients[2]
		return cl != nil && len(cl.pending) == 1 && cl.pending[0].Seq == 999 &&
			bl != nil && len(bl.pending) == 1 && bl.pending[0].Seq == 5
	})
	srv.stepOnce()
	snap := c.awaitSnap(func(s game.Snapshot) bool { return s.AckSeq == 999 })
	if snap.Phase != game.PhaseLobby {
		t.Errorf("phase = %v, want lobby (server still alive)", snap.Phase)
	}
	bb := big.awaitSnap(func(s game.Snapshot) bool { return s.AckSeq == 5 })
	if bb.Self != 2 {
		t.Errorf("B snapshot self = %d, want 2", bb.Self)
	}
}

func TestFullServerHostPassAndDisconnect(t *testing.T) {
	srv, ts := startTestServer(t, 0)
	clients := make([]*testClient, 0, 10)
	byID := map[game.PlayerID]*testClient{}
	for i := 1; i <= 10; i++ {
		c := dialClient(t, ts)
		w := c.hello("P" + string(rune('0'+i/10)) + string(rune('0'+i%10)))
		if int(w.PlayerID) != i || w.Host != (i == 1) {
			t.Fatalf("welcome %d = %+v, want playerId %d host %v", i, w, i, i == 1)
		}
		clients = append(clients, c)
		byID[w.PlayerID] = c
	}
	// First joined player is host; teams alternate starting with Raiders.
	for _, c := range []*testClient{clients[0], clients[9]} {
		l := c.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 10 })
		if l.Host != 1 {
			t.Errorf("host = %d, want 1", l.Host)
		}
		teams := map[string]int{}
		for _, p := range l.Players {
			teams[p.Team]++
		}
		if teams["raiders"] != 5 || teams["wardens"] != 5 {
			t.Errorf("auto-balanced teams = %v, want 5/5", teams)
		}
		if p, _ := hasLobbyPlayer(l, 1); p.Team != "raiders" {
			t.Errorf("first player team = %q, want raiders", p.Team)
		}
		if p, _ := hasLobbyPlayer(l, 2); p.Team != "wardens" {
			t.Errorf("second player team = %q, want wardens", p.Team)
		}
	}

	// 11th player: error then close 1008.
	extra := dialClient(t, ts)
	extra.sendJSON(map[string]any{"type": "hello", "protocol": 1, "name": "Eleventh"})
	if e := extra.awaitError(); e.Type != "error" || !strings.Contains(strings.ToLower(e.Message), "full") {
		t.Errorf("11th player error = %+v, want server full", e)
	}
	if err := extra.awaitClosed(); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Errorf("11th player close = %v (status %v), want 1008", err, websocket.CloseStatus(err))
	}

	// Host leaves: host passes to the lowest-ID connected player (id 2).
	p1 := clients[0]
	if err := p1.conn.Close(websocket.StatusNormalClosure, "bye"); err != nil {
		t.Fatalf("close host: %v", err)
	}
	for _, c := range clients[1:] {
		l := c.awaitLobby(func(l lobbyMsg) bool { return l.Host == 2 && len(l.Players) == 9 })
		if l.Host != 2 {
			t.Errorf("host after pass = %d, want 2", l.Host)
		}
	}

	// A new client may join the freed slot (teams 4 raiders / 5 wardens -> raiders).
	joined := dialClient(t, ts)
	wj := joined.hello("Joined")
	if wj.PlayerID != 11 || wj.Host {
		t.Fatalf("joined welcome = %+v, want player 11 host false", wj)
	}
	lj := joined.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 10 })
	if p, _ := hasLobbyPlayer(lj, 11); p.Team != "raiders" {
		t.Errorf("rejoin team = %q, want raiders (smaller team)", p.Team)
	}
	byID[wj.PlayerID] = joined

	// Everyone readies up and the match starts.
	for _, p := range lj.Players {
		byID[p.ID].sendJSON(map[string]any{"type": "ready", "ready": true})
	}
	joined.awaitLobby(allReady)
	advanceToPhase(t, srv, game.PhaseLive, 1000)

	// Disconnect the bomb carrier during the live round: the Charge drops.
	srv.mu.Lock()
	carrier := srv.sim.Bomb.Carrier
	if carrier == 0 || srv.sim.Bomb.Phase != game.BombCarried {
		srv.mu.Unlock()
		t.Fatalf("live bomb state = %+v, want carried", srv.sim.Bomb)
	}
	carrierPos := srv.sim.Player(carrier).Move.Pos
	srv.mu.Unlock()
	carrierClient := byID[carrier]
	if err := carrierClient.conn.Close(websocket.StatusNormalClosure, "gone"); err != nil {
		t.Fatalf("close carrier: %v", err)
	}
	waitFor(t, "carrier removed and bomb dropped", func() bool {
		srv.mu.Lock()
		defer srv.mu.Unlock()
		return srv.sim.Player(carrier) == nil && srv.sim.Bomb.Phase == game.BombDropped
	})
	srv.stepOnce()
	observer := joined
	if observer == carrierClient {
		t.Fatalf("joined client was the carrier")
	}
	snap := observer.awaitSnap(func(s game.Snapshot) bool {
		return len(s.Events) > 0 && hasEvent(s.Events, game.EvBombDrop)
	})
	if snap.Bomb.Carrier != 0 || snap.Bomb.Planted || snap.Bomb.Pos.X != float64(float32(carrierPos.X)) || snap.Bomb.Pos.Y != float64(float32(carrierPos.Y)) || snap.Bomb.Pos.Z != float64(float32(carrierPos.Z)) {
		t.Errorf("bomb after carrier disconnect = %+v, want dropped at %+v", snap.Bomb, carrierPos)
	}
	for _, e := range snap.Events {
		if e.Type == game.EvBombDrop && (e.Actor != carrier || e.Pos != carrierPos) {
			t.Errorf("bomb drop event = %+v, want actor %d at %+v", e, carrier, carrierPos)
		}
	}
	if _, ok := snapPlayer(snap, carrier); ok {
		t.Errorf("disconnected carrier %d still present in snapshot", carrier)
	}

	// Reconnect mid-round: placed on the smaller team as a spectator.
	re := dialClient(t, ts)
	wr := re.hello("Reconnect")
	if wr.Host {
		t.Errorf("reconnect got host")
	}
	lr := re.awaitLobby(func(l lobbyMsg) bool { return len(l.Players) == 10 })
	rp, _ := hasLobbyPlayer(lr, wr.PlayerID)
	if rp.Team != "raiders" {
		t.Errorf("reconnect team = %q, want raiders (smaller team)", rp.Team)
	}
	srv.stepOnce()
	spect := re.awaitSnap(func(s game.Snapshot) bool { return s.Self == wr.PlayerID && s.Phase == game.PhaseLive })
	sp, ok := snapPlayer(spect, wr.PlayerID)
	if !ok || sp.Flags&game.PlayerFlagAlive != 0 || sp.Health != 0 || sp.Team != game.TeamRaiders {
		t.Errorf("reconnect mid-round state = %+v (ok=%v), want dead spectator on raiders", sp, ok)
	}

	// Next round: the spectator is revived with full health.
	srv.mu.Lock()
	for _, p := range srv.sim.Players() {
		if p.Team == game.TeamWardens && p.Alive {
			srv.sim.ApplyDamage(p, 500, 0, 0, "marauder", false)
		}
	}
	srv.mu.Unlock()
	if simPhase(srv) != game.PhaseRoundEnd {
		t.Fatalf("phase after wiping wardens = %v, want round-end", simPhase(srv))
	}
	advanceToPhase(t, srv, game.PhaseFreeze, 1000)
	next := re.awaitSnap(func(s game.Snapshot) bool {
		p, ok := snapPlayer(s, wr.PlayerID)
		return ok && s.Phase == game.PhaseFreeze && p.Flags&game.PlayerFlagAlive != 0
	})
	if p, _ := snapPlayer(next, wr.PlayerID); p.Health != 100 {
		t.Errorf("revived spectator health = %d, want 100", p.Health)
	}
}

func TestTickLoopRuns64Hz(t *testing.T) {
	srv, ts := startTestServer(t, 0)
	c := dialClient(t, ts)
	c.hello("Ticker")

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- srv.Run(ctx) }()

	start := time.Now()
	var ticks []uint32
	deadline := time.After(2 * time.Second)
	for len(ticks) < 20 {
		select {
		case s := <-c.snaps:
			ticks = append(ticks, s.Tick)
		case <-deadline:
			cancel()
			t.Fatalf("only %d snapshots in 2 s, want >= 20", len(ticks))
		}
	}
	elapsed := time.Since(start)
	for i := 1; i < len(ticks); i++ {
		if ticks[i] <= ticks[i-1] {
			t.Errorf("tick not strictly increasing: %v", ticks)
			break
		}
	}
	// 64 Hz -> 20 snapshots take ~312 ms; allow generous scheduling slack.
	if elapsed > 1200*time.Millisecond {
		t.Errorf("20 snapshots took %v, want ~312 ms at 64 Hz", elapsed)
	}
	if simPhase(srv) != game.PhaseLobby {
		t.Errorf("phase = %v, want lobby", simPhase(srv))
	}

	cancel()
	select {
	case err := <-done:
		if err != nil {
			t.Errorf("Run returned %v, want nil on cancel", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("Run did not return after cancel")
	}
	// The lobby tick loop keeps ticking the simulation.
	srv.mu.Lock()
	tick := srv.sim.Tick()
	srv.mu.Unlock()
	if tick < 20 {
		t.Errorf("sim tick = %d, want >= 20", tick)
	}
}
