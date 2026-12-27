// Package lobby implements the Web-Strike HTTP routes and WebSocket game
// server: one match room, 64 Hz tick loop, lobby JSON messages and binary
// snapshots.
package lobby

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log"
	"math"
	"net/http"
	"net/url"
	"path"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/coder/websocket"

	"webstrike/internal/game"
	proto "webstrike/internal/net"
)

const (
	// ProtocolVersion is the JSON protocol version required in hello.
	ProtocolVersion = 1
	// MaxPlayers is the hard cap on connected players.
	MaxPlayers = 10

	maxJSONBytes         = 1024
	maxWSMessage         = 1 << 20 // hard read limit; >1 KB JSON is rejected in-app
	outQueueSize         = 64
	writeTimeout         = 2 * time.Second
	maxMessagesPerSecond = 128
	maxNameRunes         = 24
)

// Config configures a lobby Server. FS is the webroot (built client).
type Config struct {
	FS           fs.FS
	MapJSON      []byte
	WeaponsJSON  []byte
	ManifestJSON []byte
	FirstTo      int
	Seed         int64
}

// Server is the single match room: HTTP handler, WebSocket hub and 64 Hz loop.
type Server struct {
	cfg  Config
	sim  *game.Sim
	mux  *http.ServeMux
	logf func(format string, args ...any)

	mu      sync.Mutex
	clients map[game.PlayerID]*client
	all     map[*client]struct{}
	closed  bool
}

// ---- JSON message shapes ----

type welcomeMsg struct {
	Type     string        `json:"type"`
	PlayerID game.PlayerID `json:"playerId"`
	Protocol int           `json:"protocol"`
	TickRate int           `json:"tickRate"`
	Host     bool          `json:"host"`
	Knife    string        `json:"knife"`
}

type lobbyPlayer struct {
	ID        game.PlayerID `json:"id"`
	Name      string        `json:"name"`
	Team      string        `json:"team"`
	Ready     bool          `json:"ready"`
	Connected bool          `json:"connected"`
	Knife     string        `json:"knife"`
}

type lobbyMsg struct {
	Type         string        `json:"type"`
	Host         game.PlayerID `json:"host"`
	FirstTo      int           `json:"firstTo"`
	Phase        string        `json:"phase"`
	Round        int           `json:"round"`
	ScoreRaiders int           `json:"scoreRaiders"`
	ScoreWardens int           `json:"scoreWardens"`
	Players      []lobbyPlayer `json:"players"`
}

type noticeMsg struct {
	Type    string `json:"type"`
	Code    string `json:"code"`
	Message string `json:"message"`
}

type errorMsg struct {
	Type    string `json:"type"`
	Message string `json:"message"`
}

// ---- construction & routes ----

// NewServer validates cfg, loads the map and weapon data and wires the HTTP
// routes. FirstTo values other than 5/8/13 fall back to the default 8.
func NewServer(cfg Config) (*Server, error) {
	if cfg.FS == nil {
		return nil, errors.New("lobby: Config.FS is required")
	}
	data, err := game.LoadGameData(cfg.WeaponsJSON)
	if err != nil {
		return nil, fmt.Errorf("lobby: weapons JSON: %w", err)
	}
	mapData, err := game.LoadMap(cfg.MapJSON)
	if err != nil {
		return nil, fmt.Errorf("lobby: map JSON: %w", err)
	}
	world, err := game.NewWorld(mapData)
	if err != nil {
		return nil, fmt.Errorf("lobby: world: %w", err)
	}
	mcfg := game.DefaultMatchConfig()
	if cfg.FirstTo == 5 || cfg.FirstTo == 8 || cfg.FirstTo == 13 {
		mcfg.FirstTo = cfg.FirstTo
	}
	mcfg.Seed = cfg.Seed

	srv := &Server{
		cfg:     cfg,
		sim:     game.NewSim(world, data, mcfg),
		logf:    log.Printf,
		clients: map[game.PlayerID]*client{},
		all:     map[*client]struct{}{},
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/health", func(w http.ResponseWriter, r *http.Request) {
		serveBytes(w, []byte(`{"ok":true}`))
	})
	mux.HandleFunc("GET /api/map", func(w http.ResponseWriter, r *http.Request) { serveBytes(w, cfg.MapJSON) })
	mux.HandleFunc("GET /api/weapons", func(w http.ResponseWriter, r *http.Request) { serveBytes(w, cfg.WeaponsJSON) })
	mux.HandleFunc("GET /api/manifest", func(w http.ResponseWriter, r *http.Request) { serveBytes(w, cfg.ManifestJSON) })
	mux.HandleFunc("GET /api/", apiNotFound)
	mux.HandleFunc("GET /ws", srv.handleWS)
	mux.Handle("GET /", staticHandler(cfg.FS))
	srv.mux = mux
	return srv, nil
}

func serveBytes(w http.ResponseWriter, data []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write(data)
}

func apiNotFound(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(http.StatusNotFound)
	_, _ = w.Write([]byte(`{"error":"not found"}`))
}

// uncleanPath rejects traversal attempts (dot-dot segments, backslashes, NUL)
// before the mux can clean or redirect them.
func uncleanPath(p string) bool {
	if p == "" {
		return false
	}
	if strings.ContainsAny(p, "\\\x00") {
		return true
	}
	for _, seg := range strings.Split(p, "/") {
		if seg == ".." {
			return true
		}
	}
	return false
}

// Handler returns the HTTP handler for all routes: /, /api/* and /ws.
func (srv *Server) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if uncleanPath(r.URL.Path) {
			if strings.HasPrefix(r.URL.Path, "/api/") {
				apiNotFound(w, r)
				return
			}
			http.NotFound(w, r)
			return
		}
		if raw, err := url.PathUnescape(r.URL.EscapedPath()); err == nil && uncleanPath(raw) {
			if strings.HasPrefix(raw, "/api/") {
				apiNotFound(w, r)
				return
			}
			http.NotFound(w, r)
			return
		}
		srv.mux.ServeHTTP(w, r)
	})
}

// staticHandler serves concrete files from fsys. "/" maps to index.html;
// directories and paths with trailing slashes are 404 (no directory listing).
func staticHandler(fsys fs.FS) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		name := strings.TrimPrefix(r.URL.Path, "/")
		if name == "" {
			name = "index.html"
		}
		if !fs.ValidPath(name) || strings.HasSuffix(name, "/") {
			http.NotFound(w, r)
			return
		}
		info, err := fs.Stat(fsys, name)
		if err != nil || info.IsDir() {
			http.NotFound(w, r)
			return
		}
		data, err := fs.ReadFile(fsys, name)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		http.ServeContent(w, r, path.Base(name), time.Time{}, bytes.NewReader(data))
	})
}

// ---- connection hub ----

type outFrame struct {
	typ         websocket.MessageType
	data        []byte
	closeAfter  bool
	closeCode   websocket.StatusCode
	closeReason string
}

type client struct {
	conn   *websocket.Conn
	ctx    context.Context
	cancel context.CancelFunc
	out    chan outFrame

	// guarded by srv.mu
	id      game.PlayerID
	joined  bool
	ackSeq  uint32
	maxSeq  uint32
	seenSeq bool
	pending *game.Input

	// read loop only
	rateStart time.Time
	rateCount int
}

func (c *client) allow(now time.Time) bool {
	if c.rateStart.IsZero() || now.Sub(c.rateStart) >= time.Second {
		c.rateStart = now
		c.rateCount = 0
	}
	c.rateCount++
	return c.rateCount <= maxMessagesPerSecond
}

func jsonFrame(v any) outFrame {
	b, err := json.Marshal(v)
	if err != nil {
		b = []byte(`{"type":"error","message":"internal encode error"}`)
	}
	return outFrame{typ: websocket.MessageText, data: b}
}

// errorFrame is a fatal rejection: the error JSON is written, then the socket
// is closed with code 1008 (policy violation).
func errorFrame(msg, reason string) outFrame {
	return outFrame{
		typ: websocket.MessageText, data: mustJSON(errorMsg{Type: "error", Message: msg}),
		closeAfter: true, closeCode: websocket.StatusPolicyViolation, closeReason: reason,
	}
}

func mustJSON(v any) []byte {
	b, err := json.Marshal(v)
	if err != nil {
		return []byte(`{"type":"error","message":"internal encode error"}`)
	}
	return b
}

func send(c *client, f outFrame) bool {
	select {
	case c.out <- f:
		return true
	default:
		return false
	}
}

func (srv *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	// Accept keeps coder/websocket's default origin check: requests without an
	// Origin header pass; browser pages must be same-origin with Host, which
	// holds for both localhost and LAN URLs served by this process.
	conn, err := websocket.Accept(w, r, nil)
	if err != nil {
		return
	}
	conn.SetReadLimit(maxWSMessage)
	ctx, cancel := context.WithCancel(context.Background())
	c := &client{conn: conn, ctx: ctx, cancel: cancel, out: make(chan outFrame, outQueueSize)}
	srv.mu.Lock()
	if srv.closed {
		srv.mu.Unlock()
		cancel()
		conn.CloseNow()
		return
	}
	srv.all[c] = struct{}{}
	srv.mu.Unlock()

	go srv.writeLoop(c)
	srv.readLoop(c)
}

func (srv *Server) readLoop(c *client) {
	defer srv.closeClient(c)
	for {
		typ, data, err := c.conn.Read(context.Background())
		if err != nil {
			return
		}
		if !c.allow(time.Now()) {
			continue // over 128 messages/s: drop the frame
		}
		switch typ {
		case websocket.MessageText:
			srv.handleText(c, data)
		case websocket.MessageBinary:
			srv.handleBinary(c, data)
		}
	}
}

func (srv *Server) writeLoop(c *client) {
	for {
		select {
		case <-c.ctx.Done():
			return
		case f := <-c.out:
			wctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
			err := c.conn.Write(wctx, f.typ, f.data)
			cancel()
			if err != nil {
				srv.closeClient(c)
				return
			}
			if f.closeAfter {
				_ = c.conn.Close(f.closeCode, f.closeReason)
				srv.closeClient(c)
				return
			}
		}
	}
}

func (srv *Server) closeClient(c *client) {
	srv.mu.Lock()
	srv.dropLocked(c)
	srv.mu.Unlock()
}

// dropLocked closes c and, if joined, removes its player from the simulation
// and broadcasts the lobby. Caller holds srv.mu.
func (srv *Server) dropLocked(c *client) { srv.dropListLocked([]*client{c}) }

func (srv *Server) dropListLocked(cs []*client) {
	srv.dropConns(cs)
	changed := false
	for _, c := range cs {
		if !c.joined {
			continue
		}
		c.joined = false
		delete(srv.clients, c.id)
		srv.sim.RemovePlayer(c.id)
		c.id = 0
		changed = true
	}
	if changed {
		srv.broadcastLobbyLocked()
	}
}

func (srv *Server) dropConns(cs []*client) {
	for _, c := range cs {
		c.cancel()
		c.conn.CloseNow()
		delete(srv.all, c)
	}
}

func (srv *Server) sortedClientsLocked() []*client {
	ids := make([]game.PlayerID, 0, len(srv.clients))
	for id := range srv.clients {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	out := make([]*client, 0, len(ids))
	for _, id := range ids {
		out = append(out, srv.clients[id])
	}
	return out
}

// sendLocked queues f for c, dropping c when its queue is full. Caller holds srv.mu.
func (srv *Server) sendLocked(c *client, f outFrame) {
	if !send(c, f) {
		srv.dropLocked(c)
	}
}

func (srv *Server) noticeLocked(c *client, code, message string) {
	srv.sendLocked(c, jsonFrame(noticeMsg{Type: "notice", Code: code, Message: message}))
}

func (srv *Server) notice(c *client, code, message string) {
	srv.mu.Lock()
	srv.noticeLocked(c, code, message)
	srv.mu.Unlock()
}

func noticeCode(err error) string {
	switch {
	case errors.Is(err, game.ErrNotHost):
		return "not_host"
	case errors.Is(err, game.ErrBadSetting):
		return "bad_setting"
	case errors.Is(err, game.ErrLobbyOnly):
		return "lobby_only"
	case errors.Is(err, game.ErrTeamFull):
		return "team_full"
	case errors.Is(err, game.ErrNotAllowed):
		return "not_allowed"
	case errors.Is(err, game.ErrNotEnoughMoney):
		return "not_enough_money"
	case errors.Is(err, game.ErrBuyClosed):
		return "buy_closed"
	case errors.Is(err, game.ErrNotInBuyZone):
		return "not_in_buy_zone"
	case errors.Is(err, game.ErrAlreadyOwned):
		return "already_owned"
	case errors.Is(err, game.ErrGrenadeLimit):
		return "grenade_limit"
	case errors.Is(err, game.ErrNotOwned):
		return "not_owned"
	}
	return "error"
}

func (srv *Server) noticeErrLocked(c *client, err error) {
	srv.noticeLocked(c, noticeCode(err), err.Error())
}

func (srv *Server) lobbyLocked() lobbyMsg {
	players := make([]lobbyPlayer, 0, MaxPlayers)
	var host game.PlayerID
	for _, p := range srv.sim.Players() {
		if p.Host {
			host = p.ID
		}
		players = append(players, lobbyPlayer{
			ID: p.ID, Name: p.Name, Team: p.Team.String(), Ready: p.Ready, Connected: p.Connected, Knife: p.Knife,
		})
	}
	raiders, wardens := srv.sim.Scores()
	return lobbyMsg{
		Type: "lobby", Host: host, FirstTo: srv.sim.Config().FirstTo,
		Phase: srv.sim.Phase().String(), Round: srv.sim.Round(),
		ScoreRaiders: raiders, ScoreWardens: wardens, Players: players,
	}
}

// broadcastLobbyLocked sends the lobby state to every joined client. Caller
// holds srv.mu.
func (srv *Server) broadcastLobbyLocked() {
	f := jsonFrame(srv.lobbyLocked())
	var failed []*client
	for _, c := range srv.sortedClientsLocked() {
		if !send(c, f) {
			failed = append(failed, c)
		}
	}
	if len(failed) > 0 {
		srv.dropListLocked(failed) // recursion shrinks srv.clients each wave
	}
}

// truncateRunes keeps at most n runes of s.
func truncateRunes(s string, n int) string {
	if n <= 0 {
		return ""
	}
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	r := []rune(s)
	return string(r[:n])
}

// sanitizeName trims, strips control characters, truncates to 24 runes,
// defaults empty names to "Player" and appends " (2)", " (3)"... to duplicates.
// Markup characters are kept as plain data; the client must escape on render.
func sanitizeName(raw string, taken func(string) bool) string {
	var b strings.Builder
	for _, r := range raw {
		if unicode.IsControl(r) {
			continue
		}
		b.WriteRune(r)
	}
	name := truncateRunes(strings.TrimSpace(b.String()), maxNameRunes)
	if name == "" {
		name = "Player"
	}
	if !taken(name) {
		return name
	}
	for n := 2; ; n++ {
		suffix := " (" + strconv.Itoa(n) + ")"
		cand := truncateRunes(name, maxNameRunes-utf8.RuneCountInString(suffix)) + suffix
		if !taken(cand) {
			return cand
		}
	}
}

// ---- client message handling ----

func (srv *Server) handleText(c *client, data []byte) {
	if len(data) > maxJSONBytes {
		srv.notice(c, "message_too_large", "JSON message exceeds 1024 bytes")
		return
	}
	var head struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(data, &head); err != nil {
		srv.notice(c, "bad_json", "invalid JSON message")
		return
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if !c.joined {
		if head.Type == "hello" {
			srv.handleHelloLocked(c, data)
		}
		return
	}
	switch head.Type {
	case "hello":
		// Already joined; ignore a repeated hello.
	case "team":
		var m struct {
			Team string `json:"team"`
		}
		if err := json.Unmarshal(data, &m); err != nil {
			srv.noticeLocked(c, "bad_json", "invalid JSON message")
			return
		}
		var team game.Team
		switch m.Team {
		case "raiders":
			team = game.TeamRaiders
		case "wardens":
			team = game.TeamWardens
		default:
			srv.noticeLocked(c, "bad_team", "team must be raiders or wardens")
			return
		}
		if err := srv.sim.SetTeam(c.id, team); err != nil {
			srv.noticeErrLocked(c, err)
			return
		}
		srv.broadcastLobbyLocked()
	case "ready":
		var m struct {
			Ready bool `json:"ready"`
		}
		if err := json.Unmarshal(data, &m); err != nil {
			srv.noticeLocked(c, "bad_json", "invalid JSON message")
			return
		}
		if err := srv.sim.SetReady(c.id, m.Ready); err != nil {
			srv.noticeErrLocked(c, err)
			return
		}
		srv.broadcastLobbyLocked()
	case "setting":
		var m struct {
			FirstTo int `json:"firstTo"`
		}
		if err := json.Unmarshal(data, &m); err != nil {
			srv.noticeLocked(c, "bad_json", "invalid JSON message")
			return
		}
		if err := srv.sim.SetFirstTo(c.id, m.FirstTo); err != nil {
			srv.noticeErrLocked(c, err)
			return
		}
		srv.broadcastLobbyLocked()
	case "buy":
		var m struct {
			Item string `json:"item"`
		}
		if err := json.Unmarshal(data, &m); err != nil {
			srv.noticeLocked(c, "bad_json", "invalid JSON message")
			return
		}
		if err := srv.sim.Buy(c.id, m.Item); err != nil {
			srv.noticeErrLocked(c, err)
		}
	case "sell":
		var m struct {
			Item string `json:"item"`
		}
		if err := json.Unmarshal(data, &m); err != nil {
			srv.noticeLocked(c, "bad_json", "invalid JSON message")
			return
		}
		if err := srv.sim.Sell(c.id, m.Item); err != nil {
			srv.noticeErrLocked(c, err)
		}
	case "knife":
		var m struct {
			Knife string `json:"knife"`
		}
		if err := json.Unmarshal(data, &m); err != nil {
			srv.noticeLocked(c, "bad_json", "invalid JSON message")
			return
		}
		if err := srv.sim.SetKnife(c.id, m.Knife); err != nil {
			srv.noticeErrLocked(c, err)
			return
		}
		srv.broadcastLobbyLocked()
	default:
		srv.noticeLocked(c, "unknown_type", "unknown message type")
	}
}

func (srv *Server) handleHelloLocked(c *client, data []byte) {
	var m struct {
		Type     string `json:"type"`
		Protocol int    `json:"protocol"`
		Name     string `json:"name"`
	}
	if err := json.Unmarshal(data, &m); err != nil {
		srv.noticeLocked(c, "bad_json", "invalid JSON message")
		return
	}
	if m.Protocol != ProtocolVersion {
		srv.sendLocked(c, errorFrame("protocol mismatch: server requires protocol 1; refresh the page or rebuild the client", "protocol mismatch"))
		return
	}
	if len(srv.sim.Players()) >= MaxPlayers {
		srv.sendLocked(c, errorFrame("server full (max 10 players)", "server full"))
		return
	}
	name := sanitizeName(m.Name, func(cand string) bool {
		for _, p := range srv.sim.Players() {
			if p.Name == cand {
				return true
			}
		}
		return false
	})
	id := srv.sim.AddJoiningPlayer(name)
	if id == 0 {
		srv.sendLocked(c, errorFrame("server full (max 10 players)", "server full"))
		return
	}
	c.id = id
	c.joined = true
	srv.clients[id] = c
	p := srv.sim.Player(id)
	knife := "blade"
	if p != nil && p.Knife != "" {
		knife = p.Knife
	}
	srv.sendLocked(c, jsonFrame(welcomeMsg{
		Type: "welcome", PlayerID: id, Protocol: ProtocolVersion, TickRate: game.TickRate, Host: p != nil && p.Host, Knife: knife,
	}))
	srv.broadcastLobbyLocked()
}

func (srv *Server) handleBinary(c *client, data []byte) {
	if len(data) != proto.InputSize {
		return // wrong-size binary frames are ignored
	}
	in, err := proto.DecodeInput(data)
	if err != nil {
		return
	}
	// Hostile binary frames must not inject NaN/Inf aim into snapshots.
	if math.IsNaN(float64(in.Yaw)) || math.IsInf(float64(in.Yaw), 0) ||
		math.IsNaN(float64(in.Pitch)) || math.IsInf(float64(in.Pitch), 0) {
		return
	}
	srv.mu.Lock()
	defer srv.mu.Unlock()
	if !c.joined {
		return
	}
	// Out-of-order / duplicate sequence numbers are ignored (wrap-safe compare).
	if in.Seq != 0 {
		if c.seenSeq && int32(in.Seq-c.maxSeq) <= 0 {
			return
		}
		c.seenSeq = true
		c.maxSeq = in.Seq
	}
	cp := in
	c.pending = &cp
}

// ---- 64 Hz loop ----

// stepOnce advances the simulation one tick: drains the latest queued input
// per client (at most one per client), steps the sim, broadcasts lobby changes
// on phase/host transitions and sends every client its own snapshot.
func (srv *Server) stepOnce() {
	srv.mu.Lock()
	defer srv.mu.Unlock() // deferred so a tick panic recovered by Run cannot leave the mutex locked
	if srv.closed {
		return
	}
	phaseBefore := srv.sim.Phase()
	hostBefore := srv.lobbyLocked().Host
	clients := srv.sortedClientsLocked()

	inputs := make(map[game.PlayerID]game.Input, len(clients))
	for _, c := range clients {
		if c.pending == nil {
			continue
		}
		in := *c.pending
		c.pending = nil
		c.ackSeq = in.Seq
		inputs[c.id] = in
	}
	srv.sim.Step(inputs)
	if srv.sim.Phase() != phaseBefore || srv.lobbyLocked().Host != hostBefore {
		srv.broadcastLobbyLocked()
	}

	var failed []*client
	for _, c := range clients {
		if !c.joined {
			continue
		}
		snap := srv.sim.BuildSnapshot(c.id)
		snap.AckSeq = c.ackSeq
		frame := outFrame{typ: websocket.MessageBinary, data: proto.EncodeSnapshot(snap)}
		if !send(c, frame) {
			failed = append(failed, c)
		}
	}
	if len(failed) > 0 {
		srv.dropListLocked(failed)
	}
}

// Run drives the 64 Hz tick loop until ctx is cancelled, then closes every
// connection and returns nil. Errors are logged only.
func (srv *Server) Run(ctx context.Context) error {
	ticker := time.NewTicker(time.Second / game.TickRate)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			srv.shutdown()
			return nil
		case <-ticker.C:
			func() {
				defer func() {
					if r := recover(); r != nil && srv.logf != nil {
						srv.logf("lobby: tick panic: %v", r)
					}
				}()
				srv.stepOnce()
			}()
		}
	}
}

// shutdown marks the server closed and closes every connection.
func (srv *Server) shutdown() {
	srv.mu.Lock()
	srv.closed = true
	all := make([]*client, 0, len(srv.all))
	for c := range srv.all {
		all = append(all, c)
		if c.joined {
			c.joined = false
			c.id = 0
		}
	}
	srv.all = map[*client]struct{}{}
	srv.clients = map[game.PlayerID]*client{}
	srv.mu.Unlock()
	for _, c := range all {
		c.cancel()
		c.conn.CloseNow()
	}
}
