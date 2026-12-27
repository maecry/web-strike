package game

import (
	"math"
	"sort"
)

// Spotting constants.
const (
	// SpottedLingerTicks is how long a spotted enemy stays on radar after the
	// last tick any living teammate had line of sight (1 s at 64 Hz).
	SpottedLingerTicks = 64
	// SpottedFOVDegrees is the observer's total horizontal field of view.
	SpottedFOVDegrees = 100.0
)

var spottedHalfFOVCos = math.Cos(SpottedFOVDegrees * 0.5 * math.Pi / 180)

// livingTeamCount returns the number of living, connected players on team.
func (s *Sim) livingTeamCount(team Team) int {
	n := 0
	for _, p := range s.players {
		if p != nil && p.Team == team && p.Alive && p.Connected {
			n++
		}
	}
	return n
}

// canSpot reports whether observer has unobstructed world+smoke line of sight
// to target's eye within the 100 degree horizontal FOV.
func (s *Sim) canSpot(observer, target *Player) bool {
	obsEye := observer.Move.Pos.Add(Vec3{Y: EyeHeight(observer.Move.DuckFrac)})
	tgtEye := target.Move.Pos.Add(Vec3{Y: EyeHeight(target.Move.DuckFrac)})
	flat := Vec3{X: tgtEye.X - obsEye.X, Z: tgtEye.Z - obsEye.Z}
	if flat.Len2D() > 1e-6 {
		if ForwardFromYaw(observer.Yaw).Dot(flat.Normalize()) < spottedHalfFOVCos {
			return false
		}
	}
	if s.worldBlocked(obsEye, tgtEye) || s.SmokeBlocks(obsEye, tgtEye) {
		return false
	}
	return true
}

// ComputeSpotted recomputes the per-team spotted enemy set for the current
// tick. An enemy is spotted for a team while any living teammate other than
// the enemy has LOS in FOV; spotted state lingers SpottedLingerTicks after
// LOS is lost. A team with no living players spots nobody.
func (s *Sim) ComputeSpotted() {
	now := s.tick
	next := map[PlayerID]map[Team]uint32{}
	// Carry lingering entries while still valid and the team has a living player.
	for id, byTeam := range s.spottedUntil {
		target := s.players[id]
		if target == nil || !target.Alive || !target.Connected {
			continue
		}
		for team, exp := range byTeam {
			if now > exp || target.Team == team || s.livingTeamCount(team) == 0 {
				continue
			}
			if next[id] == nil {
				next[id] = map[Team]uint32{}
			}
			next[id][team] = exp
		}
	}
	// Fresh sightings, deterministic ID order.
	ids := s.sortedIDs()
	for _, tid := range ids {
		target := s.players[tid]
		if target == nil || !target.Alive || !target.Connected {
			continue
		}
		for _, team := range []Team{TeamRaiders, TeamWardens} {
			if target.Team == team || s.livingTeamCount(team) == 0 {
				continue
			}
			for _, oid := range ids {
				obs := s.players[oid]
				if obs == nil || obs.ID == target.ID || obs.Team != team || !obs.Alive || !obs.Connected {
					continue
				}
				if s.canSpot(obs, target) {
					if next[tid] == nil {
						next[tid] = map[Team]uint32{}
					}
					if exp := now + SpottedLingerTicks; exp > next[tid][team] {
						next[tid][team] = exp
					}
					break
				}
			}
		}
	}
	s.spottedUntil = next
}

// SpottedFor returns the spotted enemy player IDs for team, sorted ascending.
// Own-team players are never included: teammate markers are always visible to
// their own team and are not part of the spotted set.
func (s *Sim) SpottedFor(team Team) []PlayerID {
	if s.livingTeamCount(team) == 0 {
		return nil
	}
	var out []PlayerID
	for id, byTeam := range s.spottedUntil {
		target := s.players[id]
		if target == nil || !target.Alive || !target.Connected || target.Team == team {
			continue
		}
		if exp, ok := byTeam[team]; ok && s.tick <= exp {
			out = append(out, id)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}
