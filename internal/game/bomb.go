package game

import "math"

// Charge rules. Plant/defuse/bomb durations come from MatchConfig.
const (
	// DefuseRange is the maximum distance from the planted Charge at which a
	// Warden can defuse.
	DefuseRange = 64.0
	// BombPickupRange is the radius for picking up a dropped Charge / getting
	// the bomb from the ground.
	BombPickupRange = 64.0
	// ExplosionRadius and ExplosionMaxDamage define the Charge blast: linear
	// falloff from 500 damage at the centre to 0 at 350 u. Armor durability
	// absorbs an equal amount of the blast; health takes the full falloff.
	ExplosionRadius    = 350.0
	ExplosionMaxDamage = 500.0
)

// bombsiteAt returns "a" or "b" (checked in that order) when pos lies inside a
// bombsite rectangle, else "".
func (s *Sim) bombsiteAt(pos Vec3) string {
	if s.world == nil {
		return ""
	}
	sites := s.world.Map().Bombsites
	for _, key := range []string{"a", "b"} {
		if r, ok := sites[key]; ok && r.Contains(pos.X, pos.Z) {
			return key
		}
	}
	return ""
}

// dropBombAt puts the carried Charge on the ground at pos and returns EvBombDrop.
func (s *Sim) dropBombAt(pos Vec3, by PlayerID) Event {
	s.Bomb.Phase = BombDropped
	s.Bomb.Pos = pos
	s.Bomb.Carrier = 0
	s.Bomb.PlantTicks = 0
	return Event{Type: EvBombDrop, Actor: by, Pos: pos}
}

// explodeBomb resolves the Charge blast and awards the round to the Raiders.
// Elimination checks are suppressed while the blast is applied so that the
// explosion always decides the round.
func (s *Sim) explodeBomb(ids []PlayerID) []Event {
	bombPos := s.Bomb.Pos
	s.Bomb.Phase = BombExploded
	s.Bomb.TicksLeft = 0
	s.Bomb.Defuser = 0
	s.Bomb.DefuseTicks = 0
	evs := []Event{{Type: EvExplosion, Pos: bombPos}}
	s.exploding = true
	for _, id := range ids {
		p := s.players[id]
		if p == nil || !p.Alive || !p.Connected {
			continue
		}
		dist := p.Move.Pos.Distance(bombPos)
		if dist > ExplosionRadius {
			continue
		}
		dmg := int(math.Round(ExplosionMaxDamage * (1 - dist/ExplosionRadius)))
		if dmg <= 0 {
			continue
		}
		// Attacker 0 = world: hurts everyone, no kill reward, friendly fire ignored.
		evs = append(evs, s.ApplyDamage(p, dmg, dmg, 0, "charge", false)...)
	}
	s.exploding = false
	if s.phase == PhaseLive {
		evs = append(evs, s.finishRound(TeamRaiders)...)
	}
	return evs
}
