package main

import (
	"math"
	"sort"
	"sync"
	"time"

	"webstrike/internal/game"
)

// Violation is one invariant or QA failure found during a scenario.
type Violation struct {
	Kind     string        `json:"kind"`
	Map      string        `json:"map"`
	Round    int           `json:"round,omitempty"`
	Tick     uint32        `json:"tick"`
	PlayerID game.PlayerID `json:"playerId,omitempty"`
	Name     string        `json:"name,omitempty"`
	Pos      game.Vec3     `json:"pos"`
	Callout  string        `json:"callout,omitempty"`
	Detail   string        `json:"detail"`
}

// StuckLog records one transient stuck episode (recovered or not).
type StuckLog struct {
	Map         string        `json:"map"`
	Round       int           `json:"round"`
	Name        string        `json:"name"`
	PlayerID    game.PlayerID `json:"playerId"`
	Pos         game.Vec3     `json:"pos"`
	Target      game.Vec3     `json:"target"`
	Callout     string        `json:"callout"`
	DurationSec float64       `json:"durationSec"`
	Recovered   bool          `json:"recovered"`
	Attempts    int           `json:"attempts"`
}

// RoundResult is the outcome of one live round.
type RoundResult struct {
	Round    int     `json:"round"`
	Winner   string  `json:"winner"`
	Reason   string  `json:"reason"`
	Planted  bool    `json:"planted"`
	Site     string  `json:"site,omitempty"`
	Kills    int     `json:"kills"`
	LiveSec  float64 `json:"liveSec"`
	TotalSec float64 `json:"totalSec"`
}

// VoteReport is the post-match map vote of one match.
type VoteReport struct {
	LastMap               string         `json:"lastMap"`
	Options               []string       `json:"options"`
	ZeroVotes             bool           `json:"zeroVotes"`
	Votes                 map[string]int `json:"votes"`
	TotalVotes            int            `json:"totalVotes"`
	Winner                string         `json:"winner"`
	WinnerExcludedLastMap bool           `json:"winnerExcludedLastMap"`
	WinnerWasTop          bool           `json:"winnerWasTop"`
	Tied                  bool           `json:"tied"`
	Checks                []string       `json:"checks,omitempty"`
	OpenWallMs            int64          `json:"openWindowMs"`
}

// RotationReport tracks a closed vote through the lobby rotation and the next
// match start (when played).
type RotationReport struct {
	FromMap           string `json:"fromMap"`
	Winner            string `json:"winner"`
	ZeroVotes         bool   `json:"zeroVotes"`
	LobbyBroadcastMap string `json:"lobbyBroadcastMap"`
	LobbyMapMatched   bool   `json:"lobbyMapMatched"`
	LobbySpawnOK      bool   `json:"lobbySpawnOK"`
	SpawnDetail       string `json:"spawnDetail,omitempty"`
	NextMatchStarted  bool   `json:"nextMatchStarted"`
	NextMatchMap      string `json:"nextMatchMap,omitempty"`
	NextMatchSpawnOK  bool   `json:"nextMatchSpawnOK"`
}

// MatchReport aggregates one played match.
type MatchReport struct {
	Index          int            `json:"index"`
	Map            string         `json:"map"`
	StartTick      uint32         `json:"startTick"`
	DurationSec    float64        `json:"durationSec"`
	RoundsPlayed   int            `json:"roundsPlayed"`
	ScoreRaiders   int            `json:"scoreRaiders"`
	ScoreWardens   int            `json:"scoreWardens"`
	Winner         string         `json:"winner"`
	Ended          bool           `json:"ended"`
	SpawnOK        bool           `json:"spawnOK"`
	SpawnDetail    string         `json:"spawnDetail,omitempty"`
	Rounds         []RoundResult  `json:"rounds"`
	Kills          int            `json:"kills"`
	Plants         int            `json:"plants"`
	Defuses        int            `json:"defuses"`
	Detonations    int            `json:"detonations"`
	Buys           int            `json:"buys"`
	BuySpend       int            `json:"buySpend"`
	NadeThrown     map[string]int `json:"nadeThrown"`
	UtilityThrows  int            `json:"utilityThrows"`
	Smokes         int            `json:"smokes"`
	Flashes        int            `json:"flashes"`
	FragExplosions int            `json:"fragExplosions"`
	Fires          int            `json:"fires"`
	Vote           *VoteReport    `json:"vote,omitempty"`
	NextMap        string         `json:"nextMap,omitempty"`
}

// Counts holds invariant violation counters.
type Counts struct {
	Void            int `json:"void"`
	OutOfBounds     int `json:"outOfBounds"`
	LongFall        int `json:"longFall"`
	Clipping        int `json:"clipping"`
	Jump            int `json:"jump"`
	StuckViolations int `json:"stuckViolations"`
	StuckRecovered  int `json:"stuckRecovered"`
	NonFinite       int `json:"nonFinite"`
	Velocity        int `json:"velocity"`
	SnapshotOrder   int `json:"snapshotOrder"`
	Vote            int `json:"vote"`
	Rotation        int `json:"rotation"`
	BuyMoney        int `json:"buyMoney"`
	NoPath          int `json:"noPath"`
	BadSpawn        int `json:"badSpawn"`
	Other           int `json:"other"`
}

// BotNotice counts a notice code received by bots.
type BotNotice struct {
	Code  string `json:"code"`
	Count int    `json:"count"`
}

type playerPrev struct {
	pos   game.Vec3
	round int
	phase game.Phase
	alive bool
}

type lobbyObs struct {
	tick   uint32
	ok     bool
	detail string
}

type fallState struct {
	active bool
	startY float64
	hit    bool
}

// Monitor observes one scenario through the bots: snapshot invariants, event
// aggregation, votes, rotations and metrics.
type Monitor struct {
	mu      sync.Mutex
	maps    map[string]*MapInfo
	started time.Time
	names   map[game.PlayerID]string

	// snapshot processing state (first snapshot of each tick)
	lastTick   uint32
	firstTick  uint32
	lastWall   time.Time
	firstWall  time.Time
	tickCount  int
	seenTicks  map[uint32]bool
	prev       map[game.PlayerID]playerPrev
	falls      map[game.PlayerID]*fallState
	clipActive map[game.PlayerID]bool
	voidActive map[game.PlayerID]bool
	oobActive  map[game.PlayerID]bool
	nonFinite  map[game.PlayerID]bool
	velFlag    map[game.PlayerID]bool
	lastPhase  game.Phase
	lastRound  int

	// per-round / per-match tracking
	matchStarts    int
	curMatch       *MatchReport
	matches        []*MatchReport
	roundStartTick uint32
	matchEndTick   uint32
	liveStartTick  uint32
	liveStarted    bool
	roundKills     int
	roundPlanted   bool
	roundSite      string
	roundDefused   bool
	roundDetonated bool
	lastKillTick   uint32

	// votes & rotations
	votes        []*VoteReport
	curVote      *VoteReport
	voteOpen     bool
	voteClosed   bool
	pendingRot   *RotationReport
	rotations    []*RotationReport
	lobbyMap     string
	lobbySeenMap map[string]bool
	lobbyChecks  map[string]lobbyObs

	violations []Violation
	stuckLogs  []StuckLog
	counts     Counts
	notices    map[string]int

	// metrics
	rttSamples []float64
	aiSamples  []float64

	// event dedupe per tick
	processedTicks map[uint32]bool
}

// NewMonitor creates an empty monitor for the scenario maps.
func NewMonitor(maps map[string]*MapInfo) *Monitor {
	return &Monitor{
		maps: maps, started: time.Now(),
		names:     map[game.PlayerID]string{},
		seenTicks: map[uint32]bool{}, prev: map[game.PlayerID]playerPrev{},
		falls: map[game.PlayerID]*fallState{}, clipActive: map[game.PlayerID]bool{},
		voidActive: map[game.PlayerID]bool{}, oobActive: map[game.PlayerID]bool{},
		nonFinite: map[game.PlayerID]bool{}, velFlag: map[game.PlayerID]bool{},
		notices: map[string]int{}, processedTicks: map[uint32]bool{},
		lobbySeenMap: map[string]bool{}, lobbyChecks: map[string]lobbyObs{},
	}
}

// KnownPlayers returns how many bot names have been registered (welcomed).
func (m *Monitor) KnownPlayers() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return len(m.names)
}

// Done reports whether the scenario has reached its stop condition: the
// target number of matches finished, each followed by a vote, and the final
// rotation's lobby broadcast observed on the winning map.
func (m *Monitor) Done(target int) bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	if target <= 0 || m.matchStarts < target || len(m.matches) < target || len(m.rotations) < target {
		return false
	}
	for i := 0; i < target; i++ {
		if !m.matches[i].Ended || m.matches[i].Vote == nil {
			return false
		}
	}
	if m.pendingRot != nil || !m.rotations[target-1].LobbyMapMatched {
		return false
	}
	for i := 0; i < target-1; i++ {
		if !m.rotations[i].NextMatchStarted {
			return false
		}
	}
	return true
}

// RegisterName records one player ID to bot name after welcome.
func (m *Monitor) RegisterName(id game.PlayerID, name string) {
	m.mu.Lock()
	m.names[id] = name
	m.mu.Unlock()
}

// SetNames records player ID to bot name (after welcome messages).
func (m *Monitor) SetNames(names map[game.PlayerID]string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	for id, n := range names {
		m.names[id] = n
	}
}

func (m *Monitor) playerName(id game.PlayerID) string {
	if n, ok := m.names[id]; ok {
		return n
	}
	return ""
}

func teamName(t game.Team) string {
	switch t {
	case game.TeamRaiders:
		return "raiders"
	case game.TeamWardens:
		return "wardens"
	}
	return "none"
}

// AddViolation records an externally detected violation (bot-side checks).
func (m *Monitor) AddViolation(kind, mapID string, round int, tick uint32, pid game.PlayerID, pos game.Vec3, detail string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.addViolationLocked(kind, mapID, round, tick, pid, pos, detail)
}

func (m *Monitor) addViolationLocked(kind, mapID string, round int, tick uint32, pid game.PlayerID, pos game.Vec3, detail string) {
	callout := ""
	if mi := m.maps[mapID]; mi != nil {
		callout = mi.Callout(pos)
	}
	v := Violation{Kind: kind, Map: mapID, Round: round, Tick: tick, PlayerID: pid, Name: m.playerName(pid), Pos: pos, Callout: callout, Detail: detail}
	if len(m.violations) < 500 {
		m.violations = append(m.violations, v)
	}
	switch kind {
	case "void":
		m.counts.Void++
	case "out_of_bounds":
		m.counts.OutOfBounds++
	case "long_fall":
		m.counts.LongFall++
	case "clipping":
		m.counts.Clipping++
	case "jump":
		m.counts.Jump++
	case "stuck":
		m.counts.StuckViolations++
	case "non_finite":
		m.counts.NonFinite++
	case "velocity":
		m.counts.Velocity++
	case "snapshot_order":
		m.counts.SnapshotOrder++
	case "vote":
		m.counts.Vote++
	case "rotation", "rotation_spawn_mismatch":
		m.counts.Rotation++
	case "buy_money_mismatch":
		m.counts.BuyMoney++
	case "no_path":
		m.counts.NoPath++
	case "bad_spawn":
		m.counts.BadSpawn++
	default:
		m.counts.Other++
	}
}

// LogStuck appends a stuck episode report.
func (m *Monitor) LogStuck(l StuckLog) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if mi := m.maps[l.Map]; mi != nil && l.Callout == "" {
		l.Callout = mi.Callout(l.Pos)
	}
	if len(m.stuckLogs) < 500 {
		m.stuckLogs = append(m.stuckLogs, l)
	}
	if l.Recovered {
		m.counts.StuckRecovered++
	}
}

// AddRTT and AddAIStep collect performance samples from bots.
func (m *Monitor) AddRTT(ms float64) {
	m.mu.Lock()
	m.rttSamples = append(m.rttSamples, ms)
	m.mu.Unlock()
}

func (m *Monitor) AddAIStep(ms float64) {
	m.mu.Lock()
	m.aiSamples = append(m.aiSamples, ms)
	m.mu.Unlock()
}

// AddNotice counts a notice code.
func (m *Monitor) AddNotice(code string) {
	m.mu.Lock()
	m.notices[code]++
	m.mu.Unlock()
}

// NoteSnapshotOrder records a non-monotonic snapshot for one client.
func (m *Monitor) NoteSnapshotOrder(botName string, prev, cur uint32) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.addViolationLocked("snapshot_order", m.lobbyMap, 0, cur, 0, game.Vec3{}, botName+": snapshot tick went backwards from "+itoa(int(prev))+" to "+itoa(int(cur)))
}

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	neg := n < 0
	if neg {
		n = -n
	}
	var b [20]byte
	i := len(b)
	for n > 0 {
		i--
		b[i] = byte('0' + n%10)
		n /= 10
	}
	if neg {
		i--
		b[i] = '-'
	}
	return string(b[i:])
}

// MatchStarts returns how many matches have started (for ready gating).
func (m *Monitor) MatchStarts() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.matchStarts
}

// OnLobby receives lobby JSON messages mirrored by bots.
func (m *Monitor) OnLobby(msg LobbyMsg) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if msg.MapID != "" && msg.MapID != m.lobbyMap {
		m.lobbyMap = msg.MapID
	}
	if m.pendingRot != nil && msg.MapID == m.pendingRot.Winner {
		m.pendingRot.LobbyBroadcastMap = msg.MapID
		m.pendingRot.LobbyMapMatched = true
	}
}

// applyLobbyObsLocked records a verified lobby snapshot on rot (map id must
// equal the winner). Only snapshots newer than the finished match's EvMatchEnd
// qualify, so stale lobby observations of the same map from an earlier match
// are never reused.
func (m *Monitor) applyLobbyObsLocked(rot *RotationReport, mapID string, obs lobbyObs) bool {
	if obs.tick <= m.matchEndTick || mapID != rot.Winner {
		return false
	}
	rot.LobbyBroadcastMap = mapID
	rot.LobbyMapMatched = true
	rot.LobbySpawnOK = obs.ok
	rot.SpawnDetail = obs.detail
	if !obs.ok {
		m.addViolationLocked("rotation_spawn_mismatch", mapID, 0, obs.tick, 0, game.Vec3{}, "lobby after rotation: "+obs.detail)
	}
	return true
}

// --- geometry helpers ---

// OverlapSolids lists box solids that strictly overlap an alive player's hull
// (feet centre, half width hw, height h) with the given inset tolerance. Ramps
// are terrain and never count; boxes rising <= StepHeight above the feet are
// steps and do not count either (mirrors World.OverlapHull).
func OverlapSolids(w *game.World, pos game.Vec3, hw, h, tol float64) []string {
	hw -= tol
	h -= tol
	if hw <= 0 || h <= 0 {
		return nil
	}
	minX, maxX := pos.X-hw, pos.X+hw
	minZ, maxZ := pos.Z-hw, pos.Z+hw
	minY := pos.Y + 2 // ignore floor contact and small step clipping
	var out []string
	for i := range w.Map().Solids {
		s := &w.Map().Solids[i]
		if s.Kind != "box" {
			continue
		}
		if maxX <= s.Min.X || minX >= s.Max.X || maxZ <= s.Min.Z || minZ >= s.Max.Z {
			continue
		}
		if s.Max.Y <= pos.Y+game.StepHeight || s.Min.Y >= pos.Y+h {
			continue
		}
		if s.Max.Y > minY && s.Min.Y < pos.Y+h {
			out = append(out, s.ID)
		}
	}
	return out
}

func finiteVec(v game.Vec3) bool {
	return !math.IsNaN(v.X) && !math.IsInf(v.X, 0) && !math.IsNaN(v.Y) && !math.IsInf(v.Y, 0) && !math.IsNaN(v.Z) && !math.IsInf(v.Z, 0)
}

// ObserveSnapshot processes one snapshot for cross-bot tick dedupe. It runs
// invariants for every player and aggregates events once per tick.
func (m *Monitor) ObserveSnapshot(mapID string, snap game.Snapshot) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if snap.Tick == 0 {
		return
	}
	// Lobby observations are recorded before the per-tick dedupe and
	// independent of the vote-close message so the map/spawn check cannot be
	// missed when the closed voteState and the lobby snapshot race in.
	if snap.Phase == game.PhaseLobby {
		if alt := m.maps[mapID]; alt != nil {
			ok, detail := checkSpawns(alt, snap.Players)
			obs := lobbyObs{tick: snap.Tick, ok: ok, detail: detail}
			m.lobbyChecks[mapID] = obs
			if m.pendingRot != nil && m.applyLobbyObsLocked(m.pendingRot, mapID, obs) {
				m.pendingRot = nil
			}
		}
	}
	if m.seenTicks[snap.Tick] {
		// Another bot already delivered this tick.
		return
	}
	m.seenTicks[snap.Tick] = true
	now := time.Now()
	if m.firstTick == 0 || snap.Tick < m.firstTick {
		m.firstTick = snap.Tick
		m.firstWall = now
	}
	if snap.Tick > m.lastTick {
		m.lastTick = snap.Tick
		m.lastWall = now
	}
	m.tickCount++
	mi := m.maps[mapID]
	if mi == nil {
		return
	}
	// If the first snapshot for a tick arrived with a stale map id, prefer
	// the monitor's current lobby map while in lobby.
	if snap.Phase == game.PhaseLobby && m.lobbyMap != "" && m.lobbyMap != mapID {
		if alt := m.maps[m.lobbyMap]; alt != nil {
			mi = alt
			mapID = m.lobbyMap
		}
	}

	// Events are emitted once per tick and identical for every recipient.
	m.processEventsLocked(mapID, mi, snap)
	// Phase transitions: note when a round goes live.
	if snap.Phase == game.PhaseLive && m.lastPhase != game.PhaseLive && m.lastPhase == game.PhaseFreeze {
		m.liveStartTick = snap.Tick
		m.liveStarted = true
	}
	m.lastPhase = snap.Phase
	m.lastRound = snap.Round

	m.checkPlayersLocked(mapID, mi, snap)
}

func checkSpawns(mi *MapInfo, players []game.PlayerState) (bool, string) {
	ok := true
	detail := ""
	for _, p := range players {
		team := TeamKey(p.Team)
		if d, good := mi.SpawnError(team, p.Pos); !good {
			ok = false
			detail += "player " + itoa(int(p.ID)) + " " + team + " off spawn (d=" + ftoa(d) + "); "
		}
	}
	return ok, detail
}

func ftoa(f float64) string {
	// small fixed helper to avoid fmt in hot paths
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return "nan"
	}
	neg := f < 0
	if neg {
		f = -f
	}
	whole := int(f)
	frac := int((f - float64(whole)) * 100)
	s := itoa(whole)
	if frac < 10 {
		s += ".0" + itoa(frac)
	} else {
		s += "." + itoa(frac)
	}
	if neg {
		s = "-" + s
	}
	return s
}

func (m *Monitor) checkPlayersLocked(mapID string, mi *MapInfo, snap game.Snapshot) {
	dt := game.TickDT
	jumpThresh := game.MaxSpeed*dt*3 + 8
	teleThresh := game.MaxVelocity * dt * 2
	minFloor := mi.MinFloor - 32
	margin := 64.0
	for _, p := range snap.Players {
		alive := p.Flags&game.PlayerFlagAlive != 0
		pos := p.Pos
		name := m.playerName(p.ID)

		// Finite values.
		if !finiteVec(pos) || !finiteVec(p.Vel) || math.IsNaN(float64(p.Yaw)) || math.IsInf(float64(p.Yaw), 0) ||
			math.IsNaN(float64(p.Pitch)) || math.IsInf(float64(p.Pitch), 0) {
			if !m.nonFiniteActive(p.ID) {
				m.addViolationLocked("non_finite", mapID, snap.Round, snap.Tick, p.ID, pos, "non-finite player state "+name)
			}
			m.setNonFiniteActive(p.ID, true)
			continue
		}
		m.setNonFiniteActive(p.ID, false)

		// Bounds, void and long falls.
		oob := pos.X < mi.Bounds.MinX-margin || pos.X > mi.Bounds.MaxX+margin || pos.Z < mi.Bounds.MinZ-margin || pos.Z > mi.Bounds.MaxZ+margin
		if oob {
			if !m.oobActive[p.ID] {
				m.addViolationLocked("out_of_bounds", mapID, snap.Round, snap.Tick, p.ID, pos, "left map bounds")
			}
			m.oobActive[p.ID] = true
		} else {
			m.oobActive[p.ID] = false
		}
		if pos.Y < minFloor {
			if !m.voidActive[p.ID] {
				m.addViolationLocked("void", mapID, snap.Round, snap.Tick, p.ID, pos, "y="+ftoa(pos.Y)+" below floor limit "+ftoa(minFloor))
			}
			m.voidActive[p.ID] = true
		} else {
			m.voidActive[p.ID] = false
		}
		prev, hadPrev := m.prev[p.ID]
		sameRound := hadPrev && prev.round == snap.Round && prev.phase == snap.Phase
		fs := m.falls[p.ID]
		if fs == nil {
			fs = &fallState{}
			m.falls[p.ID] = fs
		}
		if !alive || !sameRound || prev.phase != game.PhaseLive {
			fs.active, fs.hit = false, false
		} else if p.OnGround {
			if fs.active && fs.startY-pos.Y > 200 && !fs.hit {
				m.addViolationLocked("long_fall", mapID, snap.Round, snap.Tick, p.ID, pos, "fell "+ftoa(fs.startY-pos.Y)+" u")
				fs.hit = true
			}
			fs.active = false
		} else if p.Vel.Y < 0 {
			if !fs.active {
				fs.active, fs.startY, fs.hit = true, pos.Y, false
			}
			if fs.startY-pos.Y > 200 && !fs.hit {
				m.addViolationLocked("long_fall", mapID, snap.Round, snap.Tick, p.ID, pos, "falling with drop "+ftoa(fs.startY-pos.Y)+" u")
				fs.hit = true
			}
		}

		// Hull clipping against solid boxes (alive players only).
		if alive {
			hull := game.HullHeight(float64(p.DuckFrac))
			ids := OverlapSolids(mi.World, pos, game.PlayerHalfWidth, hull, 1.5)
			if len(ids) > 0 {
				if !m.clipActive[p.ID] {
					d := "hull overlaps solid"
					for _, id := range ids {
						d += " " + id
					}
					m.addViolationLocked("clipping", mapID, snap.Round, snap.Tick, p.ID, pos, d)
				}
				m.clipActive[p.ID] = true
			} else {
				m.clipActive[p.ID] = false
			}
		} else {
			m.clipActive[p.ID] = false
		}

		// Velocity cap (the sim clamps to MaxVelocity).
		if p.Vel.Len() > game.MaxVelocity+1 {
			if !m.velActive(p.ID) {
				m.addViolationLocked("velocity", mapID, snap.Round, snap.Tick, p.ID, pos, "speed "+ftoa(p.Vel.Len()))
			}
			m.setVelActive(p.ID, true)
		} else {
			m.setVelActive(p.ID, false)
		}

		// Per-tick displacement: no teleports / rubber-banding once live.
		if alive && sameRound && prev.alive && prev.phase == game.PhaseLive {
			dist := pos.Distance(prev.pos)
			if dist > teleThresh {
				m.addViolationLocked("jump", mapID, snap.Round, snap.Tick, p.ID, pos, "teleport "+ftoa(dist)+" u in one tick (limit "+ftoa(teleThresh)+")")
			} else if dist > jumpThresh {
				m.addViolationLocked("jump", mapID, snap.Round, snap.Tick, p.ID, pos, "displacement "+ftoa(dist)+" u in one tick (limit "+ftoa(jumpThresh)+")")
			}
		}
		m.prev[p.ID] = playerPrev{pos: pos, round: snap.Round, phase: snap.Phase, alive: alive}
	}
}

func (m *Monitor) nonFiniteActive(id game.PlayerID) bool       { return m.nonFinite[id] }
func (m *Monitor) setNonFiniteActive(id game.PlayerID, v bool) { m.nonFinite[id] = v }
func (m *Monitor) velActive(id game.PlayerID) bool             { return m.velFlag[id] }
func (m *Monitor) setVelActive(id game.PlayerID, v bool)       { m.velFlag[id] = v }

func (m *Monitor) startMatchLocked(mapID string, mi *MapInfo, snap game.Snapshot) {
	m.matchStarts++
	mr := &MatchReport{
		Index: m.matchStarts, Map: mapID, StartTick: snap.Tick,
		NadeThrown: map[string]int{},
	}
	ok, detail := checkSpawns(mi, snap.Players)
	mr.SpawnOK, mr.SpawnDetail = ok, detail
	if !ok {
		m.addViolationLocked("bad_spawn", mapID, 1, snap.Tick, 0, game.Vec3{}, "match start: "+detail)
	}
	// Link the rotation that led here, if any.
	for i := len(m.rotations) - 1; i >= 0; i-- {
		rot := m.rotations[i]
		if !rot.NextMatchStarted {
			rot.NextMatchStarted = true
			rot.NextMatchMap = mapID
			rot.NextMatchSpawnOK = ok
			if !rot.LobbySpawnOK && ok {
				// Bots readied inside the same tick as the rotation broadcast, so
				// no lobby snapshot was ever sent; the spawn check is proven by
				// the first snapshot of the next match on the new map.
				rot.LobbySpawnOK = true
				rot.SpawnDetail = "verified at next match start (no lobby snapshot: all bots readied within the tick)"
			}
			if rot.Winner != mapID {
				m.addViolationLocked("rotation", mapID, 1, snap.Tick, 0, game.Vec3{}, "next match map "+mapID+" != vote winner "+rot.Winner)
			}
			if m.matches != nil && len(m.matches) > 0 {
				m.matches[len(m.matches)-1].NextMap = mapID
			}
			break
		}
	}
	m.matches = append(m.matches, mr)
	m.curMatch = mr
}

func (m *Monitor) processEventsLocked(mapID string, mi *MapInfo, snap game.Snapshot) {
	if m.processedTicks[snap.Tick] {
		return
	}
	m.processedTicks[snap.Tick] = true
	for _, ev := range snap.Events {
		switch ev.Type {
		case game.EvRoundStart:
			if snap.Round == 1 && snap.Phase == game.PhaseFreeze && (m.curMatch == nil || m.curMatch.Ended) {
				m.startMatchLocked(mapID, mi, snap)
			}
			if m.curMatch == nil && snap.Phase != game.PhaseLobby {
				// Mid-round join edge case: start a synthetic record.
				m.startMatchLocked(mapID, mi, snap)
			}
			m.roundStartTick = snap.Tick
			m.roundKills = 0
			m.roundPlanted, m.roundSite = false, ""
			m.roundDefused, m.roundDetonated = false, false
			m.lastKillTick = 0
			m.liveStarted = false
		case game.EvRoundEnd:
			mr := m.curMatch
			winner := teamName(game.Team(ev.Value))
			reason := "time"
			switch {
			case m.roundDefused:
				reason = "defuse"
			case m.roundDetonated:
				reason = "detonation"
			case m.roundPlanted:
				reason = "elimination_after_plant"
			case m.lastKillTick != 0 && snap.Tick-m.lastKillTick <= 3:
				reason = "elimination"
			}
			if mr != nil {
				live := 0.0
				if m.liveStarted && snap.Tick >= m.liveStartTick {
					live = float64(snap.Tick-m.liveStartTick) / game.TickRate
				}
				mr.Rounds = append(mr.Rounds, RoundResult{
					Round: len(mr.Rounds) + 1, Winner: winner, Reason: reason,
					Planted: m.roundPlanted, Site: m.roundSite, Kills: m.roundKills,
					LiveSec: live, TotalSec: float64(snap.Tick-m.roundStartTick) / game.TickRate,
				})
				mr.RoundsPlayed = len(mr.Rounds)
				mr.ScoreRaiders, mr.ScoreWardens = snap.ScoreRaiders, snap.ScoreWardens
			}
		case game.EvMatchEnd:
			m.matchEndTick = snap.Tick
			if mr := m.curMatch; mr != nil && !mr.Ended {
				mr.Ended = true
				mr.Winner = teamName(game.Team(ev.Value))
				mr.DurationSec = float64(snap.Tick-mr.StartTick) / game.TickRate
				mr.ScoreRaiders, mr.ScoreWardens = snap.ScoreRaiders, snap.ScoreWardens
			}
		case game.EvKill:
			if ev.Actor != 0 && ev.Target != 0 && m.curMatch != nil {
				m.curMatch.Kills++
				m.roundKills++
				m.lastKillTick = snap.Tick
			}
		case game.EvPlanted:
			if mr := m.curMatch; mr != nil {
				mr.Plants++
			}
			m.roundPlanted, m.roundSite = true, ev.Weapon
		case game.EvDefused:
			if mr := m.curMatch; mr != nil {
				mr.Defuses++
			}
			m.roundDefused = true
		case game.EvExplosion:
			if mr := m.curMatch; mr != nil {
				if ev.Actor == 0 && ev.Weapon == "" {
					mr.Detonations++
					m.roundDetonated = true
				} else {
					mr.FragExplosions++
				}
			}
		case game.EvBuy:
			if mr := m.curMatch; mr != nil {
				mr.Buys++
				mr.BuySpend += int(ev.Value)
			}
		case game.EvGrenadeThrown:
			if mr := m.curMatch; mr != nil {
				mr.NadeThrown[ev.Weapon]++
				mr.UtilityThrows++
			}
		case game.EvSmokeBloom:
			if mr := m.curMatch; mr != nil {
				mr.Smokes++
			}
		case game.EvFlash:
			if mr := m.curMatch; mr != nil {
				mr.Flashes++
			}
		case game.EvFireStart:
			if mr := m.curMatch; mr != nil {
				mr.Fires++
			}
		}
	}
}

// VoteStateMsg mirrors the lobby voteState JSON.
type VoteStateMsg struct {
	Type    string `json:"type"`
	Open    bool   `json:"open"`
	LastMap string `json:"lastMap"`
	Maps    []struct {
		ID   string `json:"id"`
		Name string `json:"name"`
	} `json:"maps"`
	Votes []struct {
		PlayerID game.PlayerID `json:"playerId"`
		Map      string        `json:"map"`
	} `json:"votes"`
	EndsInMs int    `json:"endsInMs"`
	Winner   string `json:"winner"`
}

// OnVoteState records vote open/closed states.
func (m *Monitor) OnVoteState(msg VoteStateMsg) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if msg.Open {
		if !m.voteOpen {
			opts := make([]string, 0, len(msg.Maps))
			for _, o := range msg.Maps {
				opts = append(opts, o.ID)
			}
			m.curVote = &VoteReport{LastMap: msg.LastMap, Options: opts, Votes: map[string]int{}, OpenWallMs: int64(msg.EndsInMs)}
			m.voteOpen = true
			m.voteClosed = false
		}
		if m.curVote != nil {
			tally := map[string]int{}
			for _, v := range msg.Votes {
				tally[v.Map]++
				valid := false
				for _, o := range m.curVote.Options {
					if o == v.Map {
						valid = true
					}
				}
				if !valid {
					m.addViolationLocked("vote", m.curVote.LastMap, 0, m.lastTick, v.PlayerID, game.Vec3{}, "vote for unknown map "+v.Map)
				}
			}
			m.curVote.Votes = tally
			m.curVote.TotalVotes = len(msg.Votes)
		}
		return
	}
	// Closed voteState (winner set).
	if m.voteClosed || m.curVote == nil || msg.Winner == "" {
		return
	}
	m.voteClosed = true
	m.voteOpen = false
	v := m.curVote
	v.Winner = msg.Winner
	v.ZeroVotes = v.TotalVotes == 0
	v.WinnerExcludedLastMap = v.Winner != v.LastMap
	top, tied := 0, false
	for _, n := range v.Votes {
		if n > top {
			top, tied = n, false
		} else if n == top && n > 0 {
			tied = true
		}
	}
	if v.ZeroVotes {
		v.WinnerWasTop = true
		if len(v.Options) > 1 && v.Winner == v.LastMap {
			v.Checks = append(v.Checks, "zero-vote fallback picked the last map")
		}
	} else {
		v.WinnerWasTop = v.Votes[v.Winner] == top && top > 0
		if !v.WinnerWasTop {
			v.Checks = append(v.Checks, "winner is not the top-voted map")
		}
	}
	valid := false
	for _, o := range v.Options {
		if o == msg.Winner {
			valid = true
		}
	}
	if !valid {
		v.Checks = append(v.Checks, "winner is not among the map options")
	}
	v.Tied = tied
	if len(v.Checks) > 0 {
		m.addViolationLocked("vote", v.LastMap, 0, m.lastTick, 0, game.Vec3{}, joinStrings(v.Checks, "; "))
	}
	m.votes = append(m.votes, v)
	if m.curMatch != nil {
		m.curMatch.Vote = v
	}
	rot := &RotationReport{FromMap: v.LastMap, Winner: v.Winner, ZeroVotes: v.ZeroVotes}
	m.rotations = append(m.rotations, rot)
	m.pendingRot = rot
	if obs, ok := m.lobbyChecks[v.Winner]; ok && m.applyLobbyObsLocked(rot, v.Winner, obs) {
		m.pendingRot = nil
	}
	m.curVote = nil
}

func joinStrings(parts []string, sep string) string {
	out := ""
	for i, p := range parts {
		if i > 0 {
			out += sep
		}
		out += p
	}
	return out
}

// --- final summary ---

// ScenarioResult is the JSON-serializable outcome of one scenario run.
type ScenarioResult struct {
	Name          string             `json:"name"`
	Seed          int64              `json:"seed"`
	Speed         float64            `json:"speed"`
	Timings       map[string]float64 `json:"timings"`
	FirstTo       int                `json:"firstTo"`
	VoteMode      string             `json:"voteMode"`
	TargetMatches int                `json:"targetMatches"`
	DurationSec   float64            `json:"durationSec"`
	SimTicks      uint32             `json:"simTicks"`
	Matches       []MatchReport      `json:"matches"`
	Votes         []VoteReport       `json:"votes"`
	Rotations     []RotationReport   `json:"rotations"`
	Counts        Counts             `json:"counts"`
	Violations    []Violation        `json:"violations"`
	StuckLogs     []StuckLog         `json:"stuckLogs"`
	Notices       []BotNotice        `json:"notices"`
	Metrics       PerfMetrics        `json:"metrics"`
	Bots          []BotMetrics       `json:"bots"`
	Errors        []string           `json:"errors,omitempty"`
}

// PerfMetrics summarizes throughput and latency.
type PerfMetrics struct {
	SnapshotTicks      int     `json:"snapshotTicks"`
	TickCoverage       float64 `json:"tickCoverage"`
	SimTicksPerSec     float64 `json:"simTicksPerSec"`
	ExpectedTicksSec   float64 `json:"expectedTicksPerSec"`
	SnapshotsDelivered int     `json:"snapshotsDelivered"`
	RTTMedianMs        float64 `json:"rttMedianMs"`
	RTTP95Ms           float64 `json:"rttP95Ms"`
	AIStepMedianMs     float64 `json:"aiStepMedianMs"`
	AIStepP95Ms        float64 `json:"aiStepP95Ms"`
}

// BotMetrics is one bot's client-side metrics.
type BotMetrics struct {
	Name           string  `json:"name"`
	Role           string  `json:"role"`
	Snapshots      int     `json:"snapshots"`
	InputsSent     int     `json:"inputsSent"`
	RTTMedianMs    float64 `json:"rttMedianMs"`
	RTTP95Ms       float64 `json:"rttP95Ms"`
	AIStepMedianMs float64 `json:"aiStepMedianMs"`
	AIStepP95Ms    float64 `json:"aiStepP95Ms"`
	DeathCount     int     `json:"deaths"`
}

func percentile(sorted []float64, p float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	idx := int(math.Ceil(p*float64(len(sorted)))) - 1
	if idx < 0 {
		idx = 0
	}
	if idx >= len(sorted) {
		idx = len(sorted) - 1
	}
	return sorted[idx]
}

// Finalize builds the ScenarioResult snapshot.
func (m *Monitor) Finalize(bots []BotMetrics, errs []string) *ScenarioResult {
	m.mu.Lock()
	defer m.mu.Unlock()
	res := &ScenarioResult{
		Counts: m.counts, Violations: append([]Violation(nil), m.violations...),
		StuckLogs: append([]StuckLog(nil), m.stuckLogs...), Errors: errs, Bots: bots,
	}
	for _, mr := range m.matches {
		cp := *mr
		cp.Rounds = append([]RoundResult(nil), mr.Rounds...)
		cp.NadeThrown = map[string]int{}
		for k, v := range mr.NadeThrown {
			cp.NadeThrown[k] = v
		}
		res.Matches = append(res.Matches, cp)
	}
	for _, v := range m.votes {
		res.Votes = append(res.Votes, *v)
	}
	for _, r := range m.rotations {
		res.Rotations = append(res.Rotations, *r)
	}
	for code, n := range m.notices {
		res.Notices = append(res.Notices, BotNotice{Code: code, Count: n})
	}
	sort.Slice(res.Notices, func(i, j int) bool { return res.Notices[i].Count > res.Notices[j].Count })
	if res.Violations == nil {
		res.Violations = []Violation{}
	}
	if res.StuckLogs == nil {
		res.StuckLogs = []StuckLog{}
	}
	if res.Matches == nil {
		res.Matches = []MatchReport{}
	}
	if res.Votes == nil {
		res.Votes = []VoteReport{}
	}
	if res.Rotations == nil {
		res.Rotations = []RotationReport{}
	}
	res.Metrics = PerfMetrics{}
	res.DurationSec = time.Since(m.started).Seconds()
	pm := PerfMetrics{SnapshotTicks: m.tickCount}
	if m.lastTick > m.firstTick {
		pm.TickCoverage = float64(m.tickCount) / float64(m.lastTick-m.firstTick+1)
		wall := m.lastWall.Sub(m.firstWall).Seconds()
		if wall > 0 {
			pm.SimTicksPerSec = float64(m.lastTick-m.firstTick) / wall
		}
	}
	rtt := append([]float64(nil), m.rttSamples...)
	sort.Float64s(rtt)
	pm.RTTMedianMs = percentile(rtt, 0.5)
	pm.RTTP95Ms = percentile(rtt, 0.95)
	ai := append([]float64(nil), m.aiSamples...)
	sort.Float64s(ai)
	pm.AIStepMedianMs = percentile(ai, 0.5)
	pm.AIStepP95Ms = percentile(ai, 0.95)
	for _, b := range bots {
		pm.SnapshotsDelivered += b.Snapshots
	}
	res.Metrics = pm
	return res
}
