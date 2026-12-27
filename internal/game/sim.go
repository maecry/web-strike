package game

import (
	"errors"
	"fmt"
	"math"
	"sort"
)

// Team identifies a side. Values match the data team keys.
type Team uint8

const (
	TeamRaiders Team = 1
	TeamWardens Team = 2
)

func (t Team) String() string {
	switch t {
	case TeamRaiders:
		return "raiders"
	case TeamWardens:
		return "wardens"
	}
	return "none"
}

func teamKey(t Team) string { return t.String() }

// Phase is the match state machine phase.
type Phase uint8

const (
	PhaseLobby Phase = iota
	PhaseFreeze
	PhaseLive
	PhaseRoundEnd
	PhaseHalftime
	PhaseMatchEnd
)

func (p Phase) String() string {
	switch p {
	case PhaseLobby:
		return "lobby"
	case PhaseFreeze:
		return "freeze"
	case PhaseLive:
		return "live"
	case PhaseRoundEnd:
		return "round-end"
	case PhaseHalftime:
		return "halftime"
	case PhaseMatchEnd:
		return "match-end"
	}
	return "unknown"
}

type PlayerID uint32

const (
	maxTeamSize = 5
	maxPlayers  = 10
)

// Weapon/loadout slot numbers (client keys 1..5).
const (
	SlotPrimary   uint8 = 1
	SlotSecondary uint8 = 2
	SlotBlade     uint8 = 3
	SlotGrenade   uint8 = 4
	SlotCharge    uint8 = 5
)

// MatchConfig holds timings in seconds (converted to whole ticks at 64 Hz).
type MatchConfig struct {
	FirstTo                                       int
	Freeze, Round, Bomb, Plant, Defuse, DefuseKit float64
	BuyWindow, RoundEndDelay                      float64
	Seed                                          int64
}

func DefaultMatchConfig() MatchConfig {
	return MatchConfig{
		FirstTo: 8, Freeze: 5, Round: 105, Bomb: 40, Plant: 3.2,
		Defuse: 10, DefuseKit: 5, BuyWindow: 20, RoundEndDelay: 5, Seed: 1,
	}
}

// Loadout is the carried equipment. HasBomb mirrors the Charge carrier flag.
type Loadout struct {
	Primary   string
	Secondary string
	HasBlade  bool
	DefuseKit bool
	HasBomb   bool
	Grenades  map[string]int
}

// Player is the authoritative per-player state.
type Player struct {
	ID         PlayerID
	Name       string
	Team       Team
	Knife      string // cosmetic blade choice: "blade" or a data.Knives id
	Slot       int
	Connected  bool
	Ready      bool
	Host       bool
	Alive      bool
	Move       MoveState
	Yaw        float64
	Pitch      float64
	Health     int
	Armor      int
	Helmet     bool
	Money      int
	Loadout    Loadout
	ActiveSlot uint8
	// ActiveGrenade is the owned grenade id selected while ActiveSlot is
	// SlotGrenade; PrevSlot is the weapon slot restored after a throw.
	ActiveGrenade string
	PrevSlot      uint8
	Weapons       map[string]*WeaponInstance
	prevButtons   uint32
	Kills         uint16
	Deaths        uint16
	Assists       uint16
}

type damageRecord struct {
	attacker PlayerID
	tick     uint32
}

type EventType uint8

const (
	EvShot EventType = iota
	EvImpact
	EvDryFire
	EvReloadStart
	EvReloadEnd
	EvSwitch
	EvZoom
	EvHitConfirm
	EvDamage
	EvKill
	EvFootstep
	EvLanded
	EvJumped
	EvGrenadeThrown
	EvGrenadeBounce
	EvExplosion
	EvFlash
	EvSmokeBloom
	EvSmokeEnd
	EvFireStart
	EvFireEnd
	EvPlantStart
	EvPlanted
	EvDefuseStart
	EvDefused
	EvBombPickup
	EvBombDrop
	EvRoundStart
	EvRoundEnd
	EvMatchEnd
	EvBuy
	EvSell
	EvPickup
	EvDrop
)

// Event flags. Bit 0 = headshot (FlagHeadshot); bits 1 and 2 are FlagSilenced
// and FlagUnderhand in combat.go.
const FlagHeadshot uint8 = 1 << 0

// Event is one discrete simulation event. Value carries the team for
// round/match events, the money amount for buy/sell/kill, damage for hits,
// zoom level for EvZoom, 1/0 for the burst toggle on EvSwitch, the projectile
// / smoke / fire ID for utility events and blind ticks for EvFlash. Dir is the
// aim/throw direction of EvShot/EvGrenadeThrown and the post-bounce velocity
// on EvGrenadeBounce; Group is the body region of a player hit; Radius is the
// effect radius on EvExplosion/EvFlash/EvSmoke*/EvFire* (0 elsewhere).
type Event struct {
	Type   EventType
	Actor  PlayerID
	Target PlayerID
	Pos    Vec3
	Pos2   Vec3
	Weapon string
	Value  int32
	Flags  uint8
	Dir    Vec3
	Group  HitGroup
	Radius float64
}

var (
	ErrNotEnoughMoney = errors.New("not enough money")
	ErrBuyClosed      = errors.New("buy window closed")
	ErrNotInBuyZone   = errors.New("not in own buy zone")
	ErrNotAllowed     = errors.New("not allowed")
	ErrAlreadyOwned   = errors.New("already owned")
	ErrGrenadeLimit   = errors.New("grenade limit reached")
	ErrNotOwned       = errors.New("not owned")
	ErrTeamFull       = errors.New("team full")
	ErrLobbyOnly      = errors.New("lobby only")
	ErrNotHost        = errors.New("not host")
	ErrBadSetting     = errors.New("bad setting")
)

// BombPhase is the Charge lifecycle state.
type BombPhase uint8

const (
	BombNone BombPhase = iota
	BombCarried
	BombDropped
	BombPlanted
	BombDefused
	BombExploded
)

func (b BombPhase) String() string {
	switch b {
	case BombNone:
		return "none"
	case BombCarried:
		return "carried"
	case BombDropped:
		return "dropped"
	case BombPlanted:
		return "planted"
	case BombDefused:
		return "defused"
	case BombExploded:
		return "exploded"
	}
	return "unknown"
}

// BombInfo is the Charge state exposed for snapshots and tests.
type BombInfo struct {
	Phase       BombPhase
	Pos         Vec3
	Site        string
	Carrier     PlayerID
	Planter     PlayerID
	Defuser     PlayerID
	TicksLeft   int
	PlantTicks  int
	DefuseTicks int
}

// Sim is the authoritative fixed-step game simulation.
type Sim struct {
	world            *World
	data             *GameData
	cfg              MatchConfig
	tick             uint32
	phase            Phase
	phaseTicks       int
	players          map[PlayerID]*Player
	nextID           PlayerID
	scoreRaiders     int
	scoreWardens     int
	lossStreak       [3]int
	roundsPlayed     int
	swapped          bool
	roundWinner      Team
	exploding        bool
	Bomb             BombInfo
	bombPlanted      bool // Charge was planted during the current round
	pending          []Event
	lastEvents       []Event
	holdMatchEnd     bool // server owns the match-end -> lobby transition (multi-map vote)
	Drops            []DroppedWeapon
	history          [HistoryTicks]historyFrame
	projectiles      []ProjectileState
	smokes           []SmokeState
	fires            []FireState
	nextProjectileID uint32
	nextSmokeID      uint32
	nextFireID       uint32
	spottedUntil     map[PlayerID]map[Team]uint32
	lastDamage       map[PlayerID]damageRecord
}

func NewSim(w *World, data *GameData, cfg MatchConfig) *Sim {
	def := DefaultMatchConfig()
	if cfg.FirstTo != 5 && cfg.FirstTo != 8 && cfg.FirstTo != 13 {
		cfg.FirstTo = def.FirstTo
	}
	for _, f := range []struct {
		dst *float64
		def float64
	}{
		{&cfg.Freeze, def.Freeze}, {&cfg.Round, def.Round}, {&cfg.Bomb, def.Bomb},
		{&cfg.Plant, def.Plant}, {&cfg.Defuse, def.Defuse}, {&cfg.DefuseKit, def.DefuseKit},
		{&cfg.BuyWindow, def.BuyWindow}, {&cfg.RoundEndDelay, def.RoundEndDelay},
	} {
		if *f.dst <= 0 || math.IsNaN(*f.dst) {
			*f.dst = f.def
		}
	}
	return &Sim{
		world:      w,
		data:       data,
		cfg:        cfg,
		phase:      PhaseLobby,
		players:    map[PlayerID]*Player{},
		lastDamage: map[PlayerID]damageRecord{},
	}
}

// ticksFor converts seconds to a whole number of 64 Hz ticks (rounded up so a
// timer never fires early).
func ticksFor(seconds float64) int {
	if seconds <= 0 {
		return 0
	}
	return int(math.Ceil(seconds*TickRate - 1e-9))
}

func (s *Sim) World() *World       { return s.world }
func (s *Sim) Data() *GameData     { return s.data }
func (s *Sim) Config() MatchConfig { return s.cfg }
func (s *Sim) Phase() Phase        { return s.phase }
func (s *Sim) Tick() uint32        { return s.tick }
func (s *Sim) PhaseTicks() int     { return s.phaseTicks }
func (s *Sim) RoundWinner() Team   { return s.roundWinner }

// Round returns 0 in the lobby, otherwise the 1-based round number.
func (s *Sim) Round() int {
	if s.phase == PhaseLobby {
		return 0
	}
	return s.roundsPlayed + 1
}

func (s *Sim) Scores() (int, int) { return s.scoreRaiders, s.scoreWardens }

func (s *Sim) Player(id PlayerID) *Player { return s.players[id] }

// Players returns all players ordered by ID (deterministic for snapshots).
func (s *Sim) Players() []*Player {
	ids := s.sortedIDs()
	out := make([]*Player, 0, len(ids))
	for _, id := range ids {
		out = append(out, s.players[id])
	}
	return out
}

func (s *Sim) sortedIDs() []PlayerID {
	ids := make([]PlayerID, 0, len(s.players))
	for id := range s.players {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	return ids
}

func (s *Sim) teamCount(team Team) int {
	n := 0
	for _, p := range s.players {
		if p.Team == team {
			n++
		}
	}
	return n
}

func (s *Sim) teamCounts() (int, int) { return s.teamCount(TeamRaiders), s.teamCount(TeamWardens) }

func (s *Sim) push(evs ...Event) { s.pending = append(s.pending, evs...) }

// reindexTeams compacts Slot numbers per team (lobby ordering).
func (s *Sim) reindexTeams() {
	next := map[Team]int{}
	for _, id := range s.sortedIDs() {
		p := s.players[id]
		p.Slot = next[p.Team]
		next[p.Team]++
	}
}

func (s *Sim) freeSlot(team Team) int {
	used := [maxTeamSize]bool{}
	for _, p := range s.players {
		if p.Team == team && p.Slot >= 0 && p.Slot < maxTeamSize {
			used[p.Slot] = true
		}
	}
	for i, u := range used {
		if !u {
			return i
		}
	}
	return 0
}

func defaultPistol(team Team) string {
	if team == TeamRaiders {
		return "sparrow"
	}
	return "hush"
}

func (s *Sim) giveDefaultLoadout(p *Player) {
	p.Loadout = Loadout{
		Secondary: defaultPistol(p.Team),
		HasBlade:  true,
		Grenades:  map[string]int{},
	}
	s.rebuildWeapons(p)
}

func (s *Sim) placeAtSpawn(p *Player) {
	p.Move = MoveState{OnGround: true}
	if s.world == nil {
		return
	}
	spawns := s.world.Map().Spawns[teamKey(p.Team)]
	if len(spawns) == 0 {
		return
	}
	sp := spawns[p.Slot%len(spawns)]
	p.Move.Pos = sp.Pos
	p.Yaw = sp.Yaw
}

// resetPlayerFull puts a player back to the fresh-match default loadout,
// start money, full health and team spawn.
func (s *Sim) resetPlayerFull(p *Player) {
	s.giveDefaultLoadout(p)
	p.Alive = true
	p.Health = 100
	p.Armor = 0
	p.Helmet = false
	p.Money = s.data.Economy.StartMoney
	p.ActiveSlot = SlotSecondary
	p.ActiveGrenade = ""
	p.PrevSlot = 0
	p.Pitch = 0
	p.prevButtons = 0
	s.placeAtSpawn(p)
}

// AddPlayer adds a player in the lobby, auto-balancing onto the smaller team.
// A valid team is honoured on ties or when that team is the smaller one; team
// 0 picks Raiders on a tie. Returns 0 when both teams are full (10 players).
func (s *Sim) AddPlayer(name string, team Team) PlayerID {
	r, w := s.teamCounts()
	if r+w >= maxPlayers {
		return 0
	}
	var target Team
	switch team {
	case TeamRaiders:
		if r <= w && r < maxTeamSize {
			target = TeamRaiders
		} else if w < maxTeamSize {
			target = TeamWardens
		} else {
			return 0
		}
	case TeamWardens:
		if w <= r && w < maxTeamSize {
			target = TeamWardens
		} else if r < maxTeamSize {
			target = TeamRaiders
		} else {
			return 0
		}
	default:
		if r <= w {
			if r >= maxTeamSize {
				return 0
			}
			target = TeamRaiders
		} else {
			if w >= maxTeamSize {
				return 0
			}
			target = TeamWardens
		}
	}
	s.nextID++
	id := s.nextID
	host := true
	for _, q := range s.players {
		if q.Host {
			host = false
			break
		}
	}
	p := &Player{ID: id, Name: name, Team: target, Knife: "blade", Connected: true, Host: host}
	s.players[id] = p
	if s.phase == PhaseLobby {
		s.reindexTeams()
	} else {
		p.Slot = s.freeSlot(target)
	}
	s.resetPlayerFull(p)
	return id
}

// teamsPopulated reports whether both sides have at least one connected player.
func (s *Sim) teamsPopulated() bool {
	var raiders, wardens bool
	for _, p := range s.players {
		if !p.Connected {
			continue
		}
		switch p.Team {
		case TeamRaiders:
			raiders = true
		case TeamWardens:
			wardens = true
		}
	}
	return raiders && wardens
}

func (s *Sim) passHost(except PlayerID) {
	for _, id := range s.sortedIDs() {
		if id != except && s.players[id].Connected {
			s.players[id].Host = true
			return
		}
	}
}

// RemovePlayer removes a player immediately. A carried Charge drops at their
// feet, a host flag passes to the next player, and a live round re-checks
// elimination.
func (s *Sim) RemovePlayer(id PlayerID) {
	p, ok := s.players[id]
	if !ok {
		return
	}
	delete(s.players, id)
	if s.Bomb.Phase == BombCarried && s.Bomb.Carrier == id {
		p.Loadout.HasBomb = false
		s.push(s.dropBombAt(p.Move.Pos, id))
	}
	if s.Bomb.Defuser == id {
		s.Bomb.Defuser = 0
		s.Bomb.DefuseTicks = 0
	}
	if p.Host {
		p.Host = false
		s.passHost(id)
	}
	if s.phase == PhaseLobby {
		s.reindexTeams()
	}
	if s.phase == PhaseLive {
		s.push(s.checkElimination()...)
	}
}

func (s *Sim) SetTeam(id PlayerID, team Team) error {
	if s.phase != PhaseLobby {
		return ErrLobbyOnly
	}
	p := s.players[id]
	if p == nil {
		return ErrNotAllowed
	}
	if team != TeamRaiders && team != TeamWardens {
		return ErrBadSetting
	}
	if p.Team == team {
		p.Ready = false
		return nil
	}
	if s.teamCount(team) >= maxTeamSize {
		return ErrTeamFull
	}
	p.Team = team
	p.Ready = false
	s.reindexTeams()
	s.resetPlayerFull(p)
	return nil
}

func (s *Sim) SetReady(id PlayerID, ready bool) error {
	if s.phase != PhaseLobby {
		return ErrLobbyOnly
	}
	p := s.players[id]
	if p == nil {
		return ErrNotAllowed
	}
	p.Ready = ready
	return nil
}

// SetKnife selects the cosmetic knife shown for the player. It is a lobby-only
// choice and survives teams, rounds, halftime and rematch; "blade" is the
// implicit default and any id from data.Knives is also valid.
func (s *Sim) SetKnife(id PlayerID, knife string) error {
	if s.phase != PhaseLobby {
		return ErrLobbyOnly
	}
	p := s.players[id]
	if p == nil {
		return ErrNotAllowed
	}
	if knife != "blade" {
		if _, ok := s.data.KnifeDefFor(knife); !ok {
			return fmt.Errorf("%w: unknown knife %q", ErrBadSetting, knife)
		}
	}
	p.Knife = knife
	return nil
}

func (s *Sim) SetHost(id PlayerID) {
	p := s.players[id]
	if p == nil {
		return
	}
	for _, q := range s.players {
		q.Host = q == p
	}
}

func (s *Sim) SetFirstTo(id PlayerID, firstTo int) error {
	p := s.players[id]
	if p == nil || !p.Host {
		return ErrNotHost
	}
	if s.phase != PhaseLobby {
		return ErrLobbyOnly
	}
	if firstTo != 5 && firstTo != 8 && firstTo != 13 {
		return ErrBadSetting
	}
	s.cfg.FirstTo = firstTo
	return nil
}

func (s *Sim) canStart() bool {
	r, w := s.teamCounts()
	if r == 0 || w == 0 {
		return false
	}
	for _, p := range s.players {
		if p.Connected && !p.Ready {
			return false
		}
	}
	return true
}

// Step advances the simulation by one 64 Hz tick and returns the events it
// produced (plus events queued by Buy/Sell/RemovePlayer since the last Step).
func (s *Sim) Step(inputs map[PlayerID]Input) []Event {
	s.tick++
	evs := s.pending
	s.pending = nil
	switch s.phase {
	case PhaseLobby:
		if s.canStart() {
			evs = append(evs, s.startMatch()...)
		}
	case PhaseFreeze:
		// A team that emptied out pauses the match in freeze until both sides
		// have at least one connected player again (design waiting-for-players).
		if !s.teamsPopulated() {
			s.phaseTicks = 0
			break
		}
		s.phaseTicks++
		if s.phaseTicks >= ticksFor(s.cfg.Freeze) {
			s.phase = PhaseLive
			s.phaseTicks = 0
		}
	case PhaseLive:
		evs = append(evs, s.stepLive(inputs)...)
	case PhaseRoundEnd, PhaseHalftime:
		// PhaseHalftime is the round-end banner of the swap round; after the
		// delay the next round starts in PhaseFreeze.
		s.phaseTicks++
		if s.phaseTicks >= ticksFor(s.cfg.RoundEndDelay) {
			evs = append(evs, s.afterRoundEnd()...)
		}
	case PhaseMatchEnd:
		s.phaseTicks++
		if !s.holdMatchEnd && s.phaseTicks >= ticksFor(s.cfg.RoundEndDelay) {
			s.returnToLobby()
		}
	}
	if s.phase == PhaseLive {
		s.ComputeSpotted()
	}
	s.RecordHistory(s.tick)
	s.lastEvents = evs
	return evs
}

func (s *Sim) stepLive(inputs map[PlayerID]Input) []Event {
	s.phaseTicks++
	var evs []Event
	ids := s.sortedIDs()
	plantedThisTick := false

	for _, id := range ids {
		p := s.players[id]
		if p == nil || !p.Alive || !p.Connected {
			continue
		}
		in, hasInput := inputs[id]
		if hasInput {
			p.Yaw = float64(in.Yaw)
			p.Pitch = float64(in.Pitch)
		}
		held := in.Buttons&BtnUse != 0
		movingInput := in.Forward != 0 || in.Side != 0

		// Dropped Charge: any living Raider holding Use nearby picks it up.
		if s.Bomb.Phase == BombDropped && p.Team == TeamRaiders && held &&
			p.Move.Pos.Distance(s.Bomb.Pos) <= BombPickupRange {
			pos := s.Bomb.Pos
			s.Bomb.Phase = BombCarried
			s.Bomb.Carrier = p.ID
			s.Bomb.Pos = Vec3{}
			p.Loadout.HasBomb = true
			evs = append(evs, Event{Type: EvBombPickup, Actor: p.ID, Pos: pos})
			evs = append(evs, s.stepWeapon(p, in)...)
			evs = append(evs, s.movePlayer(p, in)...)
			p.prevButtons = in.Buttons
			continue
		}

		// Planting: carrier holding Use inside a bombsite; movement is locked.
		locked := false
		if s.Bomb.Phase == BombCarried && s.Bomb.Carrier == p.ID && p.Team == TeamRaiders {
			if held && s.bombsiteAt(p.Move.Pos) != "" {
				if s.Bomb.PlantTicks == 0 {
					s.Bomb.PlantTicks = 1
					evs = append(evs, Event{Type: EvPlantStart, Actor: p.ID, Pos: p.Move.Pos})
				} else {
					s.Bomb.PlantTicks++
				}
				locked = true
				if s.Bomb.PlantTicks >= ticksFor(s.cfg.Plant) {
					site := s.bombsiteAt(p.Move.Pos)
					s.Bomb.Phase = BombPlanted
					s.Bomb.Pos = p.Move.Pos
					s.Bomb.Site = site
					s.Bomb.Planter = p.ID
					s.Bomb.Carrier = 0
					s.Bomb.TicksLeft = ticksFor(s.cfg.Bomb)
					s.Bomb.PlantTicks = 0
					s.bombPlanted = true
					p.Loadout.HasBomb = false
					if p.ActiveSlot == SlotCharge {
						p.ActiveSlot = SlotSecondary
					}
					plantedThisTick = true
					evs = append(evs, Event{Type: EvPlanted, Actor: p.ID, Pos: p.Move.Pos, Weapon: site})
				}
			} else if s.Bomb.PlantTicks > 0 {
				s.Bomb.PlantTicks = 0
			}
		}

		// Defusing: Warden holding Use within DefuseRange of the planted Charge.
		defusing := false
		if !locked && s.Bomb.Phase == BombPlanted && p.Team == TeamWardens {
			if held && !movingInput && p.Move.Pos.Distance(s.Bomb.Pos) <= DefuseRange {
				if s.Bomb.Defuser == 0 || s.Bomb.Defuser == p.ID {
					if s.Bomb.Defuser == 0 {
						s.Bomb.Defuser = p.ID
						s.Bomb.DefuseTicks = 0
						evs = append(evs, Event{Type: EvDefuseStart, Actor: p.ID, Pos: s.Bomb.Pos})
					}
					s.Bomb.DefuseTicks++
					want := ticksFor(s.cfg.Defuse)
					if p.Loadout.DefuseKit {
						want = ticksFor(s.cfg.DefuseKit)
					}
					if s.Bomb.DefuseTicks >= want {
						s.Bomb.DefuseTicks = 0
						s.Bomb.Defuser = 0
						s.Bomb.Phase = BombDefused
						evs = append(evs, Event{Type: EvDefused, Actor: p.ID, Pos: s.Bomb.Pos})
						evs = append(evs, s.finishRound(TeamWardens)...)
						return evs
					}
				}
				defusing = true
			} else if s.Bomb.Defuser == p.ID {
				s.Bomb.Defuser = 0
				s.Bomb.DefuseTicks = 0
			}
		}

		if locked || defusing {
			p.prevButtons = in.Buttons
			continue
		}
		evs = append(evs, s.stepWeapon(p, in)...)
		evs = append(evs, s.movePlayer(p, in)...)
		p.prevButtons = in.Buttons
	}

	// Grenade projectiles, smokes and fire pools advance after player actions.
	evs = append(evs, s.stepUtility()...)

	// Planted Charge countdown and explosion.
	if s.Bomb.Phase == BombPlanted && !plantedThisTick {
		s.Bomb.TicksLeft--
		if s.Bomb.TicksLeft <= 0 {
			evs = append(evs, s.explodeBomb(ids)...)
			return evs
		}
	}

	evs = append(evs, s.checkElimination()...)
	if s.phase != PhaseLive {
		return evs
	}
	// Round timer only expires before a plant; once planted the Charge decides.
	if s.Bomb.Phase != BombPlanted && s.phaseTicks >= ticksFor(s.cfg.Round) {
		evs = append(evs, s.finishRound(TeamWardens)...)
	}
	return evs
}

func (s *Sim) weaponMaxSpeed(p *Player) float64 {
	var def *WeaponDef
	switch p.ActiveSlot {
	case SlotPrimary:
		if d, ok := s.data.Weapons[p.Loadout.Primary]; ok {
			def = &d
		}
	case SlotSecondary:
		if d, ok := s.data.Weapons[p.Loadout.Secondary]; ok {
			def = &d
		}
	case SlotBlade:
		if d, ok := s.data.Weapons["blade"]; ok {
			def = &d
		}
	}
	if def == nil {
		return RunSpeed
	}
	speed := def.MaxSpeed
	if w := s.ActiveWeapon(p); w != nil && w.Scoped {
		speed *= ScopedSpeedFactor
	}
	return speed
}

func (s *Sim) movePlayer(p *Player, in Input) []Event {
	var evs []Event
	me := StepMovement(s.world, &p.Move, in, s.weaponMaxSpeed(p), s.tick, TickDT)
	for _, m := range me {
		switch m.Type {
		case MoveFootstep:
			evs = append(evs, Event{Type: EvFootstep, Actor: p.ID, Pos: m.Pos})
		case MoveLanded:
			evs = append(evs, Event{Type: EvLanded, Actor: p.ID, Pos: m.Pos})
		case MoveJumped:
			evs = append(evs, Event{Type: EvJumped, Actor: p.ID, Pos: m.Pos})
		}
	}
	return evs
}

// ApplyDamage applies health/armor damage. Friendly fire between teammates is
// ignored; self-damage and attacker 0 (world, e.g. Charge explosion) apply.
// A kill emits EvKill, awards the attacker the weapon's data killReward, drops
// a carried Charge at the victim's feet and checks round elimination.
func (s *Sim) ApplyDamage(target *Player, healthDmg, armorDmg int, attacker PlayerID, weapon string, headshot bool) []Event {
	if target == nil || !target.Alive || target.Health <= 0 {
		return nil
	}
	if attacker != 0 && attacker != target.ID {
		if a, ok := s.players[attacker]; ok && a.Team == target.Team {
			return nil
		}
	}
	if healthDmg < 0 {
		healthDmg = 0
	}
	if armorDmg < 0 {
		armorDmg = 0
	}
	var flags uint8
	if headshot {
		flags = FlagHeadshot
	}
	var evs []Event
	if armorDmg > 0 && target.Armor > 0 {
		target.Armor -= min(armorDmg, target.Armor)
	}
	target.Health -= healthDmg
	evs = append(evs, Event{
		Type: EvDamage, Actor: attacker, Target: target.ID, Pos: target.Move.Pos,
		Weapon: weapon, Value: int32(healthDmg), Flags: flags,
	})
	if target.Health > 0 {
		if attacker != 0 && attacker != target.ID {
			s.lastDamage[target.ID] = damageRecord{attacker: attacker, tick: s.tick}
		}
		return evs
	}
	target.Health = 0
	target.Alive = false
	target.Deaths++
	reward := 0
	if attacker != 0 && attacker != target.ID {
		if killer, ok := s.players[attacker]; ok {
			killer.Kills++
			reward = s.killReward(weapon)
			s.addMoney(killer, reward)
			// An assist goes to a different last damager within the previous 640 ticks (10 s).
			if rec, ok := s.lastDamage[target.ID]; ok && rec.attacker != 0 && rec.attacker != target.ID &&
				rec.attacker != attacker && s.tick-rec.tick <= 640 {
				if asst, ok := s.players[rec.attacker]; ok && asst.Team != target.Team {
					asst.Assists++
				}
			}
		}
	}
	delete(s.lastDamage, target.ID)
	if s.Bomb.Phase == BombCarried && s.Bomb.Carrier == target.ID {
		target.Loadout.HasBomb = false
		evs = append(evs, s.dropBombAt(target.Move.Pos, target.ID))
	} else if target.Loadout.HasBomb {
		target.Loadout.HasBomb = false
	}
	if s.Bomb.Defuser == target.ID {
		s.Bomb.Defuser = 0
		s.Bomb.DefuseTicks = 0
	}
	evs = append(evs, Event{
		Type: EvKill, Actor: attacker, Target: target.ID, Pos: target.Move.Pos,
		Weapon: weapon, Value: int32(reward), Flags: flags,
	})
	evs = append(evs, s.dropPrimaryOnDeath(target)...)
	evs = append(evs, s.checkElimination()...)
	return evs
}
