package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"sync"
	"time"

	"github.com/coder/websocket"

	"webstrike/internal/game"
	"webstrike/internal/lobby"
	proto "webstrike/internal/net"
)

// Planner shares IGL round plans (which site to hit / stack) between the bots
// of one side. It is the in-process "team voice chat" of the harness.
type Planner struct {
	mu    sync.Mutex
	plans map[game.Team]teamPlan
}

type teamPlan struct {
	match int
	round int
	site  string
}

func NewPlanner() *Planner { return &Planner{plans: map[game.Team]teamPlan{}} }

// Get returns the plan for one team in one match round. Plans are keyed by
// match as well as round so a later match never reuses an earlier call.
func (p *Planner) Get(team game.Team, match, round int) (string, bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	pl, ok := p.plans[team]
	if !ok || pl.round != round || pl.match != match {
		return "", false
	}
	return pl.site, true
}

func (p *Planner) Set(team game.Team, match, round int, site string) {
	p.mu.Lock()
	p.plans[team] = teamPlan{match: match, round: round, site: site}
	p.mu.Unlock()
}

func (p *Planner) SetIfAbsent(team game.Team, match, round int, site string) {
	p.mu.Lock()
	if pl, ok := p.plans[team]; !ok || pl.round != round || pl.match != match {
		p.plans[team] = teamPlan{match: match, round: round, site: site}
	}
	p.mu.Unlock()
}

// pickSite chooses the round's site for an IGL. Attack and defense use
// different salts so the two calls are independent across rounds and seeds.
func pickSite(seed int64, round int, team game.Team, defense bool) string {
	x := uint64(seed)*0x9E3779B97F4A7C15 + uint64(round)*0xBF58476D1CE4E5B9 + 0x2545F4914F6CDD1D
	if defense {
		x ^= 0x94D049BB133111EB + uint64(team)
	} else {
		x ^= 0xD6E8FEB86659FD93
	}
	x ^= x >> 30
	x *= 0xBF58476D1CE4E5B9
	x ^= x >> 27
	x *= 0x94D049BB133111EB
	x ^= x >> 31
	if x&1 == 0 {
		return "a"
	}
	return "b"
}

// LobbyMsg mirrors the lobby JSON broadcast.
type LobbyMsg struct {
	Type         string        `json:"type"`
	Host         game.PlayerID `json:"host"`
	FirstTo      int           `json:"firstTo"`
	Phase        string        `json:"phase"`
	Round        int           `json:"round"`
	ScoreRaiders int           `json:"scoreRaiders"`
	ScoreWardens int           `json:"scoreWardens"`
	Players      []struct {
		ID        game.PlayerID `json:"id"`
		Name      string        `json:"name"`
		Team      string        `json:"team"`
		Ready     bool          `json:"ready"`
		Connected bool          `json:"connected"`
		Knife     string        `json:"knife"`
	} `json:"players"`
	MapID   string `json:"mapId"`
	LastMap string `json:"lastMap"`
}

type welcomeMsg struct {
	Type     string        `json:"type"`
	PlayerID game.PlayerID `json:"playerId"`
	Protocol int           `json:"protocol"`
	TickRate int           `json:"tickRate"`
	Host     bool          `json:"host"`
	MapID    string        `json:"mapId"`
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

type buyCheck struct {
	dueTick     uint32
	moneyBefore int
	cost        int
}

type throwState struct {
	active bool
	kind   string
	target game.Vec3
	phase  int // 0 select slot, 1 cycle/confirm, 2 fire
	toggle bool
}

type roundState struct {
	round        int
	bought       bool
	check        *buyCheck
	primaryDry   bool
	secondaryDry bool

	path        []game.Vec3
	pathGoal    game.Vec3
	pathOk      bool
	pathTick    uint32
	wp          int
	blacklist   map[cellKey]uint32
	strafeUntil uint32
	strafeDir   int
	jumpTicks   int
	noPathTick  uint32

	stuckActive     bool
	stuckOrigin     game.Vec3
	stuckPrev       game.Vec3
	stuckTravel     float64
	stuckOriginTick uint32
	stuckAttempts   int
	stuckViolated   bool
	stuckGoal       game.Vec3

	targetID       game.PlayerID
	targetSeenTick uint32
	acquireTick    uint32
	fireOn         bool
	reloadOn       bool

	thr        throwState
	nadeDone   map[string]bool
	anchorPost map[string]game.Vec3
}

func newRoundState(round int) roundState {
	return roundState{
		round: round, blacklist: map[cellKey]uint32{}, nadeDone: map[string]bool{},
		anchorPost: map[string]game.Vec3{},
	}
}

// Bot is one WebSocket persona client.
type Bot struct {
	spec         BotSpec
	persona      Persona
	mon          *Monitor
	planner      *Planner
	maps         map[string]*MapInfo
	gd           *game.GameData
	seed         int64
	voteMode     string // "normal" or "abstain"
	allowReady   func() bool
	writeTimeout time.Duration

	conn  *websocket.Conn
	id    game.PlayerID
	host  bool
	mapID string
	mi    *MapInfo

	teamChosen      bool
	awaitingTeam    bool
	teamAttempts    int
	readySent       bool
	settingSent     bool
	voteOpen        bool
	votedThisWindow bool

	lastTick      uint32
	seq           uint32
	phase         game.Phase
	round         int
	hasPhase      bool
	self          game.PlayerState
	hasSelf       bool
	liveStartTick uint32
	rnd           roundState

	snapshots  int
	inputsSent int
	deaths     int
	wasAlive   bool
	sentAt     map[uint32]time.Time
	rtt        []float64
	aiMs       []float64
	notices    map[string]int
	fatalErr   error
}

// NewBot builds a persona bot.
func NewBot(spec BotSpec, mon *Monitor, planner *Planner, maps map[string]*MapInfo, gd *game.GameData, seed int64, voteMode string, allowReady func() bool, writeTimeout time.Duration) *Bot {
	return &Bot{
		spec: spec, persona: personas[spec.Role], mon: mon, planner: planner, maps: maps, gd: gd,
		seed: seed, voteMode: voteMode, allowReady: allowReady, writeTimeout: writeTimeout,
		sentAt: map[uint32]time.Time{}, notices: map[string]int{},
	}
}

func (b *Bot) run(ctx context.Context, wsURL string) error {
	dctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	conn, _, err := websocket.Dial(dctx, wsURL, nil)
	cancel()
	if err != nil {
		return fmt.Errorf("%s dial: %w", b.spec.Name, err)
	}
	b.conn = conn
	conn.SetReadLimit(1 << 20)
	defer conn.CloseNow()
	b.sendJSON(map[string]interface{}{"type": "hello", "protocol": lobby.ProtocolVersion, "name": b.spec.Name})
	for {
		typ, data, err := conn.Read(ctx)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			return fmt.Errorf("%s read: %w", b.spec.Name, err)
		}
		switch typ {
		case websocket.MessageText:
			b.handleJSON(data)
		case websocket.MessageBinary:
			b.handleBinary(data)
		}
	}
}

func (b *Bot) sendJSON(v interface{}) {
	data, err := json.Marshal(v)
	if err != nil {
		return
	}
	b.write(websocket.MessageText, data)
}

func (b *Bot) write(typ websocket.MessageType, data []byte) {
	if b.conn == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), b.writeTimeout)
	defer cancel()
	if err := b.conn.Write(ctx, typ, data); err != nil {
		if b.fatalErr == nil {
			b.fatalErr = err
		}
	}
}

func (b *Bot) enterMap(id string) {
	b.mapID = id
	b.mi = b.maps[id]
}

func (b *Bot) handleJSON(data []byte) {
	var head struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(data, &head); err != nil {
		return
	}
	switch head.Type {
	case "welcome":
		var m welcomeMsg
		if json.Unmarshal(data, &m) == nil {
			b.id = m.PlayerID
			b.host = m.Host
			b.mon.RegisterName(b.id, b.spec.Name)
			if m.MapID != "" {
				b.enterMap(m.MapID)
			}
		}
	case "lobby":
		var m LobbyMsg
		if json.Unmarshal(data, &m) == nil {
			b.handleLobby(m)
		}
	case "voteState":
		var m VoteStateMsg
		if json.Unmarshal(data, &m) == nil {
			b.handleVote(m)
		}
	case "notice":
		var m noticeMsg
		if json.Unmarshal(data, &m) == nil {
			b.notices[m.Code]++
			b.mon.AddNotice(m.Code)
		}
	case "error":
		var m errorMsg
		if json.Unmarshal(data, &m) == nil {
			b.mon.AddNotice("fatal_error")
			if b.fatalErr == nil {
				b.fatalErr = fmt.Errorf("%s: server error: %s", b.spec.Name, m.Message)
			}
		}
	}
}

func (b *Bot) handleLobby(m LobbyMsg) {
	if m.MapID != "" && m.MapID != b.mapID {
		b.enterMap(m.MapID)
	}
	b.mon.OnLobby(m)
	if b.id == 0 {
		return
	}
	b.host = m.Host == b.id
	teamKey := ""
	myReady := false
	for _, p := range m.Players {
		if p.ID == b.id {
			teamKey, myReady = p.Team, p.Ready
		}
	}
	if teamKey == "" {
		return
	}
	desired := TeamKey(b.spec.DesiredTeam)
	if !b.teamChosen {
		if b.awaitingTeam {
			if teamKey == desired || b.teamAttempts > 3 {
				b.awaitingTeam = false
				b.teamChosen = true
			}
		}
		if !b.teamChosen && !b.awaitingTeam {
			if teamKey != desired && b.teamAttempts <= 3 {
				b.teamAttempts++
				b.awaitingTeam = true
				b.sendJSON(map[string]interface{}{"type": "team", "team": desired})
				return
			}
			b.teamChosen = true
		}
	}
	if b.host && m.FirstTo != 5 && !b.settingSent {
		b.settingSent = true
		b.sendJSON(map[string]interface{}{"type": "setting", "firstTo": 5})
	}
	if m.Phase != "lobby" {
		return
	}
	if myReady {
		b.readySent = false
		return
	}
	if b.teamChosen && b.allowReady != nil && b.allowReady() && !b.readySent {
		b.readySent = true
		b.sendJSON(map[string]interface{}{"type": "ready", "ready": true})
	}
}

func (b *Bot) handleVote(m VoteStateMsg) {
	// One bot mirrors the vote stream into the shared monitor: every client
	// gets the same broadcasts, and interleaving ten copies would scramble
	// open/closed ordering.
	if b.spec.Index == 0 {
		b.mon.OnVoteState(m)
	}
	if !m.Open {
		b.voteOpen = false
		return
	}
	if !b.voteOpen {
		b.voteOpen = true
		b.votedThisWindow = false
	}
	if b.voteMode == "abstain" || b.votedThisWindow {
		return
	}
	opts := make([]string, 0, len(m.Maps))
	for _, o := range m.Maps {
		opts = append(opts, o.ID)
	}
	if choice, ok := PreferredVote(b.persona, m.LastMap, opts); ok {
		b.votedThisWindow = true
		b.sendJSON(map[string]interface{}{"type": "vote", "map": choice})
	}
}

func (b *Bot) handleBinary(data []byte) {
	snap, err := proto.DecodeSnapshot(data)
	if err != nil {
		b.mon.AddViolation("snapshot_decode", b.mapID, b.round, 0, b.id, game.Vec3{}, err.Error())
		return
	}
	b.snapshots++
	if b.lastTick != 0 && snap.Tick <= b.lastTick {
		b.mon.NoteSnapshotOrder(b.spec.Name, b.lastTick, snap.Tick)
	}
	b.lastTick = snap.Tick
	// Ack round-trip: input seq -> first snapshot whose AckSeq covers it.
	if snap.AckSeq != 0 {
		if t, ok := b.sentAt[snap.AckSeq]; ok {
			ms := float64(time.Since(t).Microseconds()) / 1000
			b.mon.AddRTT(ms)
			b.rtt = append(b.rtt, ms)
		}
		for s := range b.sentAt {
			if s <= snap.AckSeq {
				delete(b.sentAt, s)
			}
		}
	}
	b.mon.ObserveSnapshot(b.mapID, snap)
	idx := -1
	for i := range snap.Players {
		if snap.Players[i].ID == b.id {
			idx = i
			break
		}
	}
	if idx < 0 {
		return
	}
	b.self = snap.Players[idx]
	b.hasSelf = true
	alive := b.self.Flags&game.PlayerFlagAlive != 0
	if !alive && b.wasAlive {
		b.deaths++
	}
	b.wasAlive = alive

	enteredLive := false
	if !b.hasPhase || snap.Phase != b.phase || snap.Round != b.round {
		if snap.Phase == game.PhaseLive && b.hasPhase && b.phase == game.PhaseFreeze {
			enteredLive = true
		}
		b.phase = snap.Phase
		b.round = snap.Round
		b.hasPhase = true
		b.rnd = newRoundState(snap.Round)
		b.liveStartTick = 0
		if enteredLive {
			b.liveStartTick = snap.Tick
		}
	}
	if b.mi == nil {
		return
	}
	// Buy settlement check (freeze purchases must deduct exactly their price).
	if chk := b.rnd.check; chk != nil && snap.Tick >= chk.dueTick {
		b.rnd.check = nil
		if got, want := int(snap.You.Money), chk.moneyBefore-chk.cost; got != want {
			b.mon.AddViolation("buy_money_mismatch", b.mapID, snap.Round, snap.Tick, b.id, b.self.Pos,
				fmt.Sprintf("money=%d want %d (before %d, planned %d, notices %v)", got, want, chk.moneyBefore, chk.cost, b.notices))
		}
	}
	if b.persona.Role == RoleIGL && (snap.Phase == game.PhaseFreeze || snap.Phase == game.PhaseLive) {
		match, round, team := b.mon.MatchStarts(), snap.Round, b.self.Team
		if team == game.TeamWardens {
			// The defending IGL stacks the site the raider IGL called (once it
			// is published); the other two defenders post near that site to
			// retake before the short bomb timer expires.
			if atk, ok := b.planner.Get(game.TeamRaiders, match, round); ok {
				b.planner.Set(team, match, round, atk)
			} else {
				b.planner.SetIfAbsent(team, match, round, pickSite(b.seed, round, team, true))
			}
		} else {
			b.planner.SetIfAbsent(team, match, round, pickSite(b.seed, round, team, false))
		}
	}
	switch snap.Phase {
	case game.PhaseFreeze:
		if alive && !b.rnd.bought {
			b.doBuy(snap)
		}
	case game.PhaseLive:
		if alive {
			t0 := time.Now()
			b.aiLive(snap)
			ms := float64(time.Since(t0).Microseconds()) / 1000
			b.mon.AddAIStep(ms)
			b.aiMs = append(b.aiMs, ms)
		}
	}
}

func (b *Bot) doBuy(snap game.Snapshot) {
	b.rnd.bought = true
	st := BuyState{
		Money: int(snap.You.Money), Primary: snap.You.Primary, Secondary: snap.You.Secondary,
		Armor: int(b.self.Armor), Helmet: b.self.Helmet, DefuseKit: snap.You.DefuseKit,
	}
	for i := range game.GrenadeOrder {
		st.Grenades[i] = int(snap.You.Grenades[i])
	}
	plan := PlanBuys(b.persona.Role, b.self.Team, st, b.gd)
	if len(plan) == 0 {
		return
	}
	cost := 0
	for _, it := range plan {
		cost += it.Price
		b.sendJSON(map[string]interface{}{"type": "buy", "item": it.Item})
	}
	b.rnd.check = &buyCheck{dueTick: snap.Tick + 12, moneyBefore: st.Money, cost: cost}
}

// --- live AI ---

// botWpRadius is how close a bot must get to an intermediate nav cell centre
// before steering for the next one. Small enough that 240 u/s bots do not cut
// corners into walls.
const botWpRadius = 7.0

// botFinalRadius is the tighter arrival radius for the last waypoint so a
// holding bot stands on the cleared cell centre, not beside it.
const botFinalRadius = 3.0

type moveMode int

const (
	movePath moveMode = iota
	moveHold
	movePickup
	movePlant
	moveUse // defusing Charge (Use held, stationary)
)

func angleTo(from, to game.Vec3) float64 {
	return math.Atan2(-(to.X-from.X), -(to.Z-from.Z)) * 180 / math.Pi
}

func dist2D(a, b game.Vec3) float64 { return math.Hypot(a.X-b.X, a.Z-b.Z) }

func (b *Bot) aliveCount(snap game.Snapshot, team game.Team) int {
	n := 0
	for _, p := range snap.Players {
		if p.Team == team && p.Flags&game.PlayerFlagAlive != 0 {
			n++
		}
	}
	return n
}

func (b *Bot) nearestRaiderToBomb(snap game.Snapshot, bombPos game.Vec3) game.PlayerID {
	var best game.PlayerID
	bestD := math.Inf(1)
	for _, p := range snap.Players {
		if p.Team != game.TeamRaiders || p.Flags&game.PlayerFlagAlive == 0 {
			continue
		}
		d := dist2D(p.Pos, bombPos)
		if d < bestD-1e-9 || (math.Abs(d-bestD) <= 1e-9 && (best == 0 || p.ID < best)) {
			best, bestD = p.ID, d
		}
	}
	return best
}

// pickTarget finds the nearest visible enemy inside the persona's FOV cone
// (or the currently tracked target) with world line of sight from the eye.
func (b *Bot) pickTarget(snap game.Snapshot) (game.PlayerState, bool) {
	self := b.self
	mi := b.mi
	eye := self.Pos.Add(game.Vec3{Y: game.EyeHeight(float64(self.DuckFrac))})
	fwd := game.ForwardFromYaw(float64(self.Yaw))
	fovCos := math.Cos(b.persona.FOVHalf * math.Pi / 180)
	r := &b.rnd
	var best game.PlayerState
	bestD := math.Inf(1)
	found := false
	for _, p := range snap.Players {
		if p.ID == self.ID || p.Team == self.Team || p.Flags&game.PlayerFlagAlive == 0 {
			continue
		}
		hull := game.HullHeight(float64(p.DuckFrac))
		aim := p.Pos.Add(game.Vec3{Y: hull * 0.62})
		d := aim.Sub(eye)
		dist := d.Len()
		if dist < 1 || dist > 2600 {
			continue
		}
		dir := d.Mul(1 / dist)
		flat := game.Vec3{X: dir.X, Z: dir.Z}
		cosAng := 1.0
		if flat.Len2D() > 1e-6 {
			cosAng = fwd.Dot(flat.Normalize())
		}
		tracking := p.ID == r.targetID && r.targetSeenTick != 0 && snap.Tick >= r.targetSeenTick && snap.Tick-r.targetSeenTick <= 24
		if !tracking && cosAng < fovCos && dist > 150 {
			continue
		}
		if !LineOfSight(mi.World, eye, aim) {
			continue
		}
		if dist < bestD {
			best, bestD, found = p, dist, true
		}
	}
	return best, found
}

func (b *Bot) combatSlot(snap game.Snapshot) uint8 {
	r := &b.rnd
	if snap.You.Primary != "" && !r.primaryDry {
		return game.SlotPrimary
	}
	if snap.You.Secondary != "" && !r.secondaryDry {
		return game.SlotSecondary
	}
	return game.SlotBlade
}

func weaponHeldFullAuto(gd *game.GameData, id string) bool {
	def, ok := gd.Weapons[id]
	if !ok {
		return false
	}
	for _, m := range def.FireModes {
		if m == "burst" {
			continue
		}
		return m == "full-auto"
	}
	return false
}

func weaponMagSize(gd *game.GameData, id string) int {
	if def, ok := gd.Weapons[id]; ok {
		return def.MagSize
	}
	return 0
}

// pulse returns true every other tick so edge-triggered buttons press then
// release (server edges compare with the previous input's buttons).
func pulse(on *bool) bool {
	if !*on {
		*on = true
		return true
	}
	*on = false
	return false
}

func clampPitch(v float64) float64 {
	if v > 89 {
		return 89
	}
	if v < -89 {
		return -89
	}
	return v
}

// pickNadeKind returns the next grenade the bot wants to throw among the
// ones it still owns and has not thrown this round.
func (b *Bot) pickNadeKind(snap game.Snapshot) string {
	r := &b.rnd
	idx := map[string]int{"frag": 0, "flashbang": 1, "smoke": 2}
	for _, k := range []string{"smoke", "flashbang", "frag"} {
		if snap.You.Grenades[idx[k]] > 0 && !r.nadeDone[k] {
			return k
		}
	}
	return ""
}

func (b *Bot) anchorPost(site string, selfPos game.Vec3) game.Vec3 {
	r := &b.rnd
	if p, ok := r.anchorPost[site]; ok {
		return p
	}
	mi := b.mi
	target := mi.SiteCells[site]
	path, ok := mi.Nav.PathTo(selfPos, target, nil)
	if !ok || len(path) < 2 {
		r.anchorPost[site] = target
		return target
	}
	acc := 0.0
	post := path[len(path)-1]
	for i := len(path) - 1; i > 0; i-- {
		acc += path[i].Distance(path[i-1])
		post = path[i-1]
		if acc >= 450 {
			break
		}
	}
	r.anchorPost[site] = post
	return post
}

// chokeAim returns a point about 340 u from the site centre toward the enemy
// spawn, used by defending Support bots as a utility target.
func (b *Bot) chokeAim(site string, team game.Team) game.Vec3 {
	mi := b.mi
	center := mi.SiteCenter[site]
	spawn := mi.SpawnCentroids[TeamKey(EnemyTeam(team))]
	dx, dz := spawn.X-center.X, spawn.Z-center.Z
	l := math.Hypot(dx, dz)
	if l < 1e-6 {
		return center
	}
	return game.Vec3{X: center.X + dx/l*340, Y: center.Y, Z: center.Z + dz/l*340}
}

// throwAimPitch gives the launch pitch in degrees so a full-strength throw at
// speed v lands roughly d units away under gravity g.
func throwAimPitch(d, v, g float64) float64 {
	if v <= 0 {
		return 10
	}
	s := d * g / (v * v)
	if s > 1 {
		s = 1
	}
	return 0.5 * math.Asin(s) * 180 / math.Pi
}

func (b *Bot) grenadeSpeed(kind string) float64 {
	if b.gd != nil {
		if g, ok := b.gd.Grenades[kind]; ok && g.Spec.ThrowSpeed > 0 {
			return g.Spec.ThrowSpeed
		}
	}
	return 750
}

func (b *Bot) aiLive(snap game.Snapshot) {
	self := b.self
	mi := b.mi
	team := self.Team
	r := &b.rnd
	if b.liveStartTick == 0 {
		b.liveStartTick = snap.Tick
	}
	liveTicks := int(snap.Tick) - int(b.liveStartTick)
	if liveTicks < 0 {
		liveTicks = 0
	}
	pos := self.Pos

	// Per-tick input scratch.
	var buttons uint32
	var slot uint8
	var forward, side int8
	yaw := float64(self.Yaw)
	pitch := 0.0

	bomb := snap.Bomb
	hasBomb := snap.You.HasBomb
	site, ok := b.planner.Get(team, b.mon.MatchStarts(), snap.Round)
	if !ok {
		site = "a"
	}
	if _, exists := mi.SiteCells[site]; !exists {
		site = OtherSite(site)
	}
	otherSite := OtherSite(site)
	enemyKey := TeamKey(EnemyTeam(team))
	enemySpawn := mi.SpawnCentroids[enemyKey]
	siteCell := mi.SiteCells[site]
	siteRect := mi.SiteRects[site]
	bombPlanted := bomb.Planted
	bombDropped := !bomb.Planted && bomb.Carrier == 0 && bomb.Pos != (game.Vec3{})

	// ---- target acquisition / combat aim ----
	tgt, hasTarget := b.pickTarget(snap)
	if hasTarget {
		if tgt.ID != r.targetID || snap.Tick-r.targetSeenTick > 24 {
			r.acquireTick = snap.Tick
		}
		r.targetID = tgt.ID
		r.targetSeenTick = snap.Tick
	} else if r.targetID != 0 && snap.Tick-r.targetSeenTick > 24 {
		r.targetID = 0
	}
	var aimYaw, aimPitch float64
	if hasTarget {
		eye := pos.Add(game.Vec3{Y: game.EyeHeight(float64(self.DuckFrac))})
		aimPt := tgt.Pos.Add(game.Vec3{Y: game.HullHeight(float64(tgt.DuckFrac)) * 0.62})
		d := aimPt.Sub(eye)
		h := math.Hypot(d.X, d.Z)
		if h > 1e-6 {
			aimYaw = math.Atan2(-d.X, -d.Z) * 180 / math.Pi
			aimPitch = clampPitch(math.Atan2(d.Y, h) * 180 / math.Pi)
		}
	}

	// ---- movement objective ----
	mode := movePath
	goal := siteCell

	if team == game.TeamRaiders {
		switch {
		case bombPlanted:
			goal = bomb.Pos
			if dist2D(pos, bomb.Pos) <= 75 {
				mode = moveHold
			}
		case bombDropped:
			if b.nearestRaiderToBomb(snap, bomb.Pos) == self.ID {
				goal = bomb.Pos
				mode = movePickup
			} else {
				goal = siteCell
			}
		case hasBomb:
			goal = siteCell
		default:
			switch b.persona.Role {
			case RoleSupport:
				goal = siteCell
			case RoleAnchor:
				// Hold the long angle behind the entry until the site pack is
				// gone (or the round is old); then commit to the site.
				nearSite := false
				for _, p := range snap.Players {
					if p.ID != self.ID && p.Team == game.TeamRaiders && p.Flags&game.PlayerFlagAlive != 0 && dist2D(p.Pos, siteCell) < 700 {
						nearSite = true
						break
					}
				}
				if !nearSite || b.aliveCount(snap, game.TeamRaiders) <= 1 || liveTicks > 15*game.TickRate {
					goal = siteCell
				} else {
					goal = b.anchorPost(site, pos)
				}
			case RoleLurker:
				if liveTicks < 9*game.TickRate {
					goal = mi.SiteCells[otherSite]
				} else {
					goal = siteCell
				}
			default:
				goal = siteCell
			}
		}
	} else {
		switch {
		case bombPlanted:
			goal = bomb.Pos
			d := pos.Distance(bomb.Pos)
			if d <= game.DefuseRange-12 && self.OnGround && dist2D(pos, bomb.Pos) <= game.DefuseRange-12 {
				if bomb.Defuser == 0 || bomb.Defuser == self.ID {
					mode = moveUse
				} else {
					mode = moveHold
				}
			}
		default:
			switch b.persona.Role {
			case RoleAnchor:
				if site == "a" {
					goal = mi.SiteCells["a"] // AWPer anchors the called A site
				} else {
					goal = mi.RotatorCells[site] // flexes to the called B site
				}
			case RoleLurker:
				if site == "b" {
					goal = mi.SiteCells["b"] // lurker anchors the called B site
				} else {
					goal = mi.RotatorCells[site] // flexes to the called A site
				}
			case RoleEntry:
				goal = mi.RotatorCells[site] // rotator post toward the other site
			default:
				goal = siteCell // Support and IGL stack the called site
			}
		}
	}

	// Carrier inside the bombsite plants immediately, even under fire.
	planting := false
	if team == game.TeamRaiders && hasBomb && !bombPlanted && !bombDropped && siteRect.Contains(pos.X, pos.Z) {
		planting = true
		mode = movePlant
	}

	// ---- utility throwing (Support) ----
	// Defending Support throws at the choke once stationed; attacking Support
	// throws at the site on the way in. Both stop and hold fire while throwing
	// and abort if an enemy shows up.
	if !hasTarget && !planting && b.persona.Role == RoleSupport && !r.thr.active && mode != moveUse {
		if team == game.TeamRaiders && !bombPlanted && !hasBomb && liveTicks > 30 && dist2D(pos, siteCell) <= 540 {
			if kind := b.pickNadeKind(snap); kind != "" && dist2D(pos, siteCell) > 70 {
				r.thr = throwState{active: true, kind: kind, target: siteCell}
			}
		}
		if team == game.TeamWardens && !bombPlanted && dist2D(pos, goal) <= 45 && liveTicks > 2*game.TickRate {
			if kind := b.pickNadeKind(snap); kind != "" {
				r.thr = throwState{active: true, kind: kind, target: b.chokeAim(site, team)}
			}
		}
	}
	if r.thr.active && hasTarget {
		// Abort the throw, re-holster and fight next tick.
		r.thr = throwState{}
		slot = b.combatSlot(snap)
	}
	if r.thr.active {
		// aim at the throw target
		tp := r.thr.target
		eye := pos.Add(game.Vec3{Y: game.EyeHeight(float64(self.DuckFrac))})
		d := tp.Sub(eye)
		h := math.Hypot(d.X, d.Z)
		if h > 1e-6 {
			yaw = math.Atan2(-d.X, -d.Z) * 180 / math.Pi
			pitch = clampPitch(throwAimPitch(h, b.grenadeSpeed(r.thr.kind), game.Gravity))
		}
		side = 0
		if self.ActiveSlot != game.SlotGrenade {
			slot = game.SlotGrenade
			r.thr.phase = 0
			r.thr.toggle = false
		} else if self.WeaponID != r.thr.kind {
			if r.thr.phase != 1 {
				r.thr.phase = 1
				r.thr.toggle = false
			}
			if r.thr.toggle {
				buttons |= game.BtnCycleGrenade
			}
			r.thr.toggle = !r.thr.toggle
		} else {
			if r.thr.phase != 2 {
				r.thr.phase = 2 // one tick with no fire so the next press is an edge
			} else {
				buttons |= game.BtnFire
				r.nadeDone[r.thr.kind] = true
				r.thr = throwState{}
			}
		}
		b.sendInput(snap, yaw, pitch, 0, 0, slot, buttons)
		return
	}

	// ---- defuse / plant: stationary Use hold ----
	if mode == moveUse || mode == movePlant {
		buttons |= game.BtnUse
		if hasTarget {
			yaw, pitch = aimYaw, aimPitch
		} else if mode == moveUse {
			// face the Charge while defusing
			if dist2D(pos, bomb.Pos) > 1e-3 {
				yaw = angleTo(pos, bomb.Pos)
			}
			pitch = 0
		}
		b.resetStuck()
		b.sendInput(snap, yaw, pitch, 0, 0, 0, buttons)
		return
	}

	// ---- combat override (stop and shoot) ----
	if hasTarget {
		b.resetStuck()
		yaw, pitch = aimYaw, aimPitch
		cs := b.combatSlot(snap)
		if self.ActiveSlot != cs {
			slot = cs
			b.rnd.fireOn = false
		} else {
			wid := self.WeaponID
			fullAuto := weaponHeldFullAuto(b.gd, wid)
			melee := self.ActiveSlot == game.SlotBlade
			if !melee && self.Ammo == 0 {
				if self.Reserve > 0 {
					// Reload; stay on target while the magazine refills.
					if pulse(&r.reloadOn) {
						buttons |= game.BtnReload
					}
				} else if self.ActiveSlot == game.SlotPrimary {
					r.primaryDry = true
				} else if self.ActiveSlot == game.SlotSecondary {
					r.secondaryDry = true
				}
			} else if snap.Tick >= r.acquireTick+uint32(b.persona.ReactionTicks) {
				if fullAuto {
					buttons |= game.BtnFire
				} else if pulse(&r.fireOn) {
					buttons |= game.BtnFire
				}
			}
		}
		b.sendInput(snap, yaw, pitch, 0, 0, slot, buttons)
		return
	}

	// ---- no target: movement, pickup, weapon housekeeping ----
	pickup := false
	if mode == movePickup {
		if pos.Distance(bomb.Pos) <= 56 {
			pickup = true
		}
	}
	var holdMode bool
	if mode == moveHold {
		holdMode = true
	} else if mode != movePickup {
		// Site posts require reaching the chosen nav cell centre (cleared of
		// walls): stopping 20+ u short can leave the hull in a pocket that
		// cannot step back onto the grid when the objective changes.
		arrive := 5.0
		if team == game.TeamRaiders && bombPlanted {
			arrive = 60
		} else if goal == siteCell || goal == mi.SiteCells["a"] || goal == mi.SiteCells["b"] {
			arrive = 4.0
		}
		if dist2D(pos, goal) <= arrive && math.Abs(pos.Y-goal.Y) <= 40 {
			holdMode = true
		}
	}

	transit := false
	if !holdMode && !pickup {
		// Path follow toward goal.
		if !r.pathOk || r.pathGoal.Distance(goal) > 8 || snap.Tick-r.pathTick > 128 {
			b.repath(snap, pos, goal)
		}
		if len(r.path) == 0 {
			// No path: try opening a straight line (fallback; no_path already logged).
			yaw = angleTo(pos, goal)
			forward = 1
			transit = true
		} else {
			for r.wp < len(r.path)-1 && dist2D(pos, r.path[r.wp]) < botWpRadius {
				r.wp++
			}
			wp := r.path[r.wp]
			if dist2D(pos, wp) < botFinalRadius && r.wp == len(r.path)-1 {
				holdMode = true
			} else {
				yaw = angleTo(pos, wp)
				forward = 1
				transit = true
			}
		}
	}
	if holdMode && !pickup {
		// Scan the likely enemy approach.
		base := angleTo(pos, enemySpawn)
		yaw = base + 24*math.Sin(float64(snap.Tick)*0.02+float64(b.spec.Index)*0.9)
		pitch = 0
	}
	if pickup {
		buttons |= game.BtnUse
		// stand still on the Charge until it is picked up
	}
	if transit {
		// Stuck detection and recovery while transiting.
		if b.trackStuck(snap, goal) {
			if r.pathOk && len(r.path) > 0 && r.wp < len(r.path) {
				yaw = angleTo(pos, r.path[r.wp])
			}
		}
		if snap.Tick < r.strafeUntil {
			side = int8(r.strafeDir)
			forward = 1
			if r.jumpTicks > 0 {
				buttons |= game.BtnJump
				r.jumpTicks--
			}
		}
		if len(r.path) > 0 && r.wp < len(r.path) && slowForTurn(pos, r.path, r.wp) {
			buttons |= game.BtnWalk
			if nearSharpTurn(pos, r.path, r.wp) && self.Vel.Len2D() > 60 {
				forward = 0 // coast to a stop instead of sliding off a ledge on the turn
			}
		}
	} else {
		// Holding, planting, picking up or fighting are intentional stops:
		// any stuck episode ends here.
		b.resetStuck()
	}

	// Weapon housekeeping: keep the best weapon out, reload when idle.
	cs := b.combatSlot(snap)
	if cs == game.SlotPrimary && snap.You.Primary == "" {
		cs = game.SlotSecondary
	}
	if self.ActiveSlot == game.SlotPrimary && self.Ammo == 0 && self.Reserve == 0 {
		r.primaryDry = true
		cs = b.combatSlot(snap)
	}
	if self.ActiveSlot == game.SlotSecondary && self.Ammo == 0 && self.Reserve == 0 {
		r.secondaryDry = true
		cs = b.combatSlot(snap)
	}
	if self.ActiveSlot != cs {
		slot = cs
	} else if self.ActiveSlot != game.SlotBlade && self.Reserve > 0 {
		mag := weaponMagSize(b.gd, self.WeaponID)
		if self.Ammo == 0 || (mag > 0 && int(self.Ammo)*4 < mag) {
			if pulse(&r.reloadOn) {
				buttons |= game.BtnReload
			}
		}
	}

	b.sendInput(snap, yaw, pitch, forward, side, slot, buttons)
}

// slowForTurn reports whether the bot should walk (half speed) as it nears
// waypoint wp: the next leg turns sharply (>25 degrees) or wp is the end of
// the path, so inertia will not carry the hull into a corner wall or past the
// stopping point.
func slowForTurn(pos game.Vec3, path []game.Vec3, wp int) bool {
	if wp >= len(path) {
		return false
	}
	wpPos := path[wp]
	if dist2D(pos, wpPos) > 100 {
		return false
	}
	if wp == len(path)-1 {
		return true
	}
	next := path[wp+1]
	ax, az := wpPos.X-pos.X, wpPos.Z-pos.Z
	bx, bz := next.X-wpPos.X, next.Z-wpPos.Z
	la, lb := math.Hypot(ax, az), math.Hypot(bx, bz)
	if la < 1e-6 || lb < 1e-6 {
		return false
	}
	cos := (ax*bx + az*bz) / (la * lb)
	return cos < 0.906 // angle > ~25 degrees
}

// nearSharpTurn reports whether the bot is close enough to a turning waypoint
// that releasing forward lets friction stop it before the next leg.
func nearSharpTurn(pos game.Vec3, path []game.Vec3, wp int) bool {
	if wp >= len(path)-1 || dist2D(pos, path[wp]) > 16 {
		return false
	}
	next := path[wp+1]
	ax, az := path[wp].X-pos.X, path[wp].Z-pos.Z
	bx, bz := next.X-path[wp].X, next.Z-path[wp].Z
	la, lb := math.Hypot(ax, az), math.Hypot(bx, bz)
	if la < 1e-6 || lb < 1e-6 {
		return false
	}
	return (ax*bx+az*bz)/(la*lb) < 0.906
}

func (b *Bot) resetStuck() {
	r := &b.rnd
	if r.stuckActive {
		// Episode ended without tripping the >3 s violation: recovered.
		if !r.stuckViolated {
			// Only count as a logged stuck episode if a recovery was attempted.
			if r.stuckAttempts > 0 {
				b.mon.LogStuck(StuckLog{
					Map: b.mapID, Round: b.round, Name: b.spec.Name, PlayerID: b.id,
					Pos: r.stuckOrigin, Target: r.stuckGoal,
					DurationSec: float64(b.lastTick-r.stuckOriginTick) / game.TickRate,
					Recovered:   true, Attempts: r.stuckAttempts,
				})
			}
		}
	}
	r.stuckActive = false
	r.stuckAttempts = 0
	r.stuckViolated = false
}

// trackStuck watches a transiting bot's actual movement. After 1 s without
// 24 u of travel it logs/recovers (blacklist current cell, repath,
// strafe+jump). Past 3 s the episode is a violation. Travel (not straight-line
// displacement from the origin) is measured so zigzag corners on the BSP nav
// grid are not mistaken for being stuck.
func (b *Bot) trackStuck(snap game.Snapshot, goal game.Vec3) bool {
	r := &b.rnd
	now := snap.Tick
	pos := b.self.Pos
	if !r.stuckActive {
		r.stuckActive = true
		r.stuckOrigin = pos
		r.stuckPrev = pos
		r.stuckTravel = 0
		r.stuckOriginTick = now
		r.stuckAttempts = 0
		r.stuckViolated = false
		r.stuckGoal = goal
	}
	if snap.Tick >= r.stuckOriginTick {
		r.stuckTravel += dist2D(pos, r.stuckPrev)
	}
	r.stuckPrev = pos
	if r.stuckTravel > 24 || now < r.stuckOriginTick {
		// Made progress (or tick went backwards after a reset).
		if r.stuckAttempts > 0 && !r.stuckViolated {
			b.mon.LogStuck(StuckLog{
				Map: b.mapID, Round: b.round, Name: b.spec.Name, PlayerID: b.id,
				Pos: r.stuckOrigin, Target: r.stuckGoal,
				DurationSec: float64(now-r.stuckOriginTick) / game.TickRate,
				Recovered:   true, Attempts: r.stuckAttempts,
			})
		}
		r.stuckActive = true
		r.stuckOrigin = pos
		r.stuckPrev = pos
		r.stuckTravel = 0
		r.stuckOriginTick = now
		r.stuckAttempts = 0
		r.stuckViolated = false
		r.stuckGoal = goal
	}
	elapsed := now - r.stuckOriginTick
	nextAttempt := uint32((r.stuckAttempts + 1) * game.TickRate)
	if elapsed < nextAttempt {
		return false
	}
	r.stuckAttempts++
	if elapsed >= 3*game.TickRate && !r.stuckViolated {
		r.stuckViolated = true
		b.mon.AddViolation("stuck", b.mapID, b.round, now, b.id, pos,
			fmt.Sprintf("stuck %.2fs at %s target %s", float64(elapsed)/game.TickRate, b.mi.Callout(pos), b.mi.Callout(goal)))
	}
	// Recovery: blacklist the current nav cell, strafe + jump, repath.
	if idx, ok := b.mi.Nav.Nearest(pos, 2); ok {
		k := b.mi.Nav.Cells[idx].Key
		r.blacklist[k] = now + 6*game.TickRate
	}
	if r.stuckAttempts%2 == 1 {
		r.strafeDir = 1
	} else {
		r.strafeDir = -1
	}
	r.strafeUntil = now + 20
	r.jumpTicks = 2
	r.pathOk = false
	b.repath(snap, pos, goal)
	return true
}

func (b *Bot) repath(snap game.Snapshot, pos, goal game.Vec3) {
	r := &b.rnd
	now := snap.Tick
	blocked := func(k cellKey) bool {
		if until, ok := r.blacklist[k]; ok && until > now {
			return true
		}
		return false
	}
	path, ok := b.mi.Nav.PathTo(pos, goal, blocked)
	r.pathOk = true
	r.pathGoal = goal
	r.pathTick = now
	r.wp = 0
	if !ok {
		r.path = nil
		if now-r.noPathTick > game.TickRate {
			r.noPathTick = now
			b.mon.AddViolation("no_path", b.mapID, b.round, now, b.id, pos,
				fmt.Sprintf("no nav path from %s to %s (%.0f,%.0f,%.0f)", b.mi.Callout(pos), b.mi.Callout(goal), goal.X, goal.Y, goal.Z))
		}
		return
	}
	r.path = path
}

func (b *Bot) sendInput(snap game.Snapshot, yaw, pitch float64, forward, side int8, slot uint8, buttons uint32) {
	b.seq++
	in := game.Input{
		Seq: b.seq, Tick: snap.Tick, Buttons: buttons, Yaw: float32(yaw), Pitch: float32(pitch),
		Forward: forward, Side: side, Slot: slot,
	}
	b.sentAt[b.seq] = time.Now()
	b.inputsSent++
	b.write(websocket.MessageBinary, proto.EncodeInput(in))
}
