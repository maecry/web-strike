package game

import "math"

// Snapshot wire flags on PlayerState.Flags.
const (
	PlayerFlagAlive    uint8 = 1 << 0
	PlayerFlagOnGround uint8 = 1 << 1
	PlayerFlagDucking  uint8 = 1 << 2
	PlayerFlagScoped   uint8 = 1 << 3
	PlayerFlagSilenced uint8 = 1 << 4
)

// PlayerPrivate.OwnedSlots bits (1 << (slot-1) for the owned loadout items).
const (
	OwnedSlotPrimary   uint8 = 1 << 0
	OwnedSlotSecondary uint8 = 1 << 1
	OwnedSlotBlade     uint8 = 1 << 2
	OwnedSlotGrenade   uint8 = 1 << 3
	OwnedSlotCharge    uint8 = 1 << 4
)

// GrenadeOrder is the fixed order of PlayerPrivate.Grenades and the binary
// wire format.
var GrenadeOrder = [5]string{"frag", "flashbang", "smoke", "firebomb", "incendiary"}

// PlayerState is the public per-player state in a snapshot (all players,
// living and dead), including match scoreboard counters.
type PlayerState struct {
	ID         PlayerID
	Team       Team
	Pos        Vec3
	Vel        Vec3
	OnGround   bool
	DuckFrac   float32
	Stamina    float32
	Yaw        float32 // degrees
	Pitch      float32 // degrees
	Flags      uint8   // PlayerFlag* bits
	Health     uint16
	Armor      uint16
	Helmet     bool
	ActiveSlot uint8
	WeaponID   string // active weapon, grenade id in slot 4, or "charge" in slot 5
	Ammo       uint16
	Reserve    uint16
	ZoomLevel  uint8
	Kills      uint16
	Deaths     uint16
	Assists    uint16
}

// PlayerPrivate is the per-recipient private state of Snapshot.You.
type PlayerPrivate struct {
	Money      int32
	Primary    string
	Secondary  string
	Grenades   [5]uint8 // GrenadeOrder: frag, flashbang, smoke, firebomb, incendiary
	HasBomb    bool
	DefuseKit  bool
	OwnedSlots uint8 // OwnedSlot* bits
}

// BombState is the Charge state in a snapshot. A dropped Charge has
// Planted == false, Carrier == 0 and Pos at the drop point.
type BombState struct {
	Carrier        PlayerID
	Planted        bool
	Pos            Vec3
	PlantTick      uint32
	ExplodeTick    uint32
	Defuser        PlayerID
	DefuseEndTick  uint32
	PlantProgress  float32 // 0..1 while planting, else 0
	DefuseProgress float32 // 0..1 while defusing, else 0
}

// Snapshot is one recipient's complete view of the simulation at a tick.
type Snapshot struct {
	Tick         uint32
	AckSeq       uint32
	Self         PlayerID
	Phase        Phase
	PhaseEndsAt  float64 // simulation clock seconds (tick/64); 0 in lobby
	Round        int
	ScoreRaiders int
	ScoreWardens int
	FirstTo      int
	You          PlayerPrivate
	Players      []PlayerState
	Projectiles  []ProjectileState
	Smokes       []SmokeState
	Fires        []FireState
	Bomb         BombState
	Spotted      []PlayerID // enemy IDs spotted for Self's team
	Events       []Event    // events of the latest Step
}

// phaseEndsAtTicks returns the absolute tick at which the current timed phase
// ends, or 0 when the phase has no timer (lobby).
func (s *Sim) phaseEndsAtTicks() uint32 {
	var rem int
	switch s.phase {
	case PhaseFreeze:
		rem = ticksFor(s.cfg.Freeze) - s.phaseTicks
	case PhaseLive:
		if s.Bomb.Phase == BombPlanted {
			rem = s.Bomb.TicksLeft
		} else {
			rem = ticksFor(s.cfg.Round) - s.phaseTicks
		}
	case PhaseRoundEnd, PhaseHalftime, PhaseMatchEnd:
		rem = ticksFor(s.cfg.RoundEndDelay) - s.phaseTicks
	default:
		return 0
	}
	if rem < 0 {
		rem = 0
	}
	return s.tick + uint32(rem)
}

// AddJoiningPlayer adds a player with AddPlayer (auto-balanced to the smaller
// team). During an in-progress match the player joins as a dead spectator and
// is revived by the next round reset.
func (s *Sim) AddJoiningPlayer(name string) PlayerID {
	id := s.AddPlayer(name, 0)
	if id == 0 {
		return 0
	}
	if s.phase == PhaseFreeze {
		// Joining during freeze spawns for the upcoming round; if this refills
		// an empty Raider side it also picks up the Charge assignment.
		s.assignCharge()
	} else if s.phase != PhaseLobby {
		p := s.players[id]
		p.Alive = false
		p.Health = 0
		p.Loadout.HasBomb = false
	}
	return id
}

func clampU16(v int) uint16 {
	if v <= 0 {
		return 0
	}
	if v > math.MaxUint16 {
		return math.MaxUint16
	}
	return uint16(v)
}

func clampU8(v int) uint8 {
	if v <= 0 {
		return 0
	}
	if v > math.MaxUint8 {
		return math.MaxUint8
	}
	return uint8(v)
}

func playerStateOf(s *Sim, p *Player) PlayerState {
	ps := PlayerState{
		ID:         p.ID,
		Team:       p.Team,
		Pos:        p.Move.Pos,
		Vel:        p.Move.Vel,
		OnGround:   p.Move.OnGround,
		DuckFrac:   float32(p.Move.DuckFrac),
		Stamina:    float32(p.Move.Stamina),
		Yaw:        float32(p.Yaw),
		Pitch:      float32(p.Pitch),
		Health:     clampU16(p.Health),
		Armor:      clampU16(p.Armor),
		Helmet:     p.Helmet,
		ActiveSlot: p.ActiveSlot,
		Kills:      p.Kills,
		Deaths:     p.Deaths,
		Assists:    p.Assists,
	}
	if p.Alive {
		ps.Flags |= PlayerFlagAlive
	}
	if p.Move.OnGround {
		ps.Flags |= PlayerFlagOnGround
	}
	if p.Move.DuckHeld || p.Move.DuckFrac > 0 {
		ps.Flags |= PlayerFlagDucking
	}
	switch p.ActiveSlot {
	case SlotGrenade:
		ps.WeaponID = p.ActiveGrenade
	case SlotCharge:
		ps.WeaponID = "charge"
	default:
		if w := s.ActiveWeapon(p); w != nil {
			ps.WeaponID = w.ID
			ps.Ammo = clampU16(w.Ammo)
			ps.Reserve = clampU16(w.Reserve)
			ps.ZoomLevel = clampU8(w.ZoomLevel)
			if w.Scoped {
				ps.Flags |= PlayerFlagScoped
			}
			if w.Silencer {
				ps.Flags |= PlayerFlagSilenced
			}
		}
	}
	return ps
}

func (s *Sim) bombStateOf() BombState {
	bs := BombState{
		Carrier: s.Bomb.Carrier,
		Planted: s.Bomb.Phase == BombPlanted,
		Pos:     s.Bomb.Pos,
		Defuser: s.Bomb.Defuser,
	}
	bombTicks := uint32(ticksFor(s.cfg.Bomb))
	switch s.Bomb.Phase {
	case BombPlanted, BombDefused:
		bs.ExplodeTick = s.tick + uint32(max(s.Bomb.TicksLeft, 0))
		bs.PlantTick = bs.ExplodeTick - bombTicks
	case BombExploded:
		bs.ExplodeTick = s.tick
		bs.PlantTick = s.tick - bombTicks
	}
	if s.Bomb.Phase == BombPlanted && s.Bomb.Defuser != 0 {
		total := ticksFor(s.cfg.Defuse)
		if d := s.players[s.Bomb.Defuser]; d != nil && d.Loadout.DefuseKit {
			total = ticksFor(s.cfg.DefuseKit)
		}
		elapsed := max(s.Bomb.DefuseTicks, 0)
		if elapsed > total {
			elapsed = total
		}
		bs.DefuseEndTick = s.tick + uint32(total-elapsed)
		bs.DefuseProgress = float32(elapsed) / float32(total)
	}
	if s.Bomb.Phase == BombCarried && s.Bomb.PlantTicks > 0 {
		total := ticksFor(s.cfg.Plant)
		bs.PlantProgress = float32(min(s.Bomb.PlantTicks, total)) / float32(total)
	}
	return bs
}

// BuildSnapshot assembles self's view of the current simulation state. All
// players are included; Spotted only contains enemies spotted for self's team;
// Events holds the events of the most recent Step.
func (s *Sim) BuildSnapshot(self PlayerID) Snapshot {
	raiders, wardens := s.Scores()
	snap := Snapshot{
		Tick:         s.tick,
		Self:         self,
		Phase:        s.phase,
		PhaseEndsAt:  float64(s.phaseEndsAtTicks()) / TickRate,
		Round:        s.Round(),
		ScoreRaiders: raiders,
		ScoreWardens: wardens,
		FirstTo:      s.cfg.FirstTo,
		Bomb:         s.bombStateOf(),
	}
	if len(s.lastEvents) > 0 {
		snap.Events = append([]Event(nil), s.lastEvents...)
	}
	if len(s.projectiles) > 0 {
		snap.Projectiles = s.Projectiles()
	}
	if len(s.smokes) > 0 {
		snap.Smokes = s.Smokes()
	}
	if len(s.fires) > 0 {
		snap.Fires = s.Fires()
	}
	players := s.Players()
	snap.Players = make([]PlayerState, 0, len(players))
	for _, p := range players {
		snap.Players = append(snap.Players, playerStateOf(s, p))
	}
	me := s.players[self]
	if me == nil {
		return snap
	}
	pr := PlayerPrivate{
		Money:     int32(me.Money),
		Primary:   me.Loadout.Primary,
		Secondary: me.Loadout.Secondary,
		HasBomb:   me.Loadout.HasBomb,
		DefuseKit: me.Loadout.DefuseKit,
	}
	for i, id := range GrenadeOrder {
		pr.Grenades[i] = clampU8(me.Loadout.Grenades[id])
	}
	if me.Loadout.Primary != "" {
		pr.OwnedSlots |= OwnedSlotPrimary
	}
	if me.Loadout.Secondary != "" {
		pr.OwnedSlots |= OwnedSlotSecondary
	}
	if me.Loadout.HasBlade {
		pr.OwnedSlots |= OwnedSlotBlade
	}
	if totalGrenades(me) > 0 {
		pr.OwnedSlots |= OwnedSlotGrenade
	}
	if me.Loadout.HasBomb {
		pr.OwnedSlots |= OwnedSlotCharge
	}
	snap.You = pr
	snap.Spotted = s.SpottedFor(me.Team)
	return snap
}
