package game

import "math"

// Event flags shared with the client (Task 11/12 mirror these bits):
//
//	bit 0 (FlagHeadshot, sim.go) = headshot
//	bit 1 (FlagSilenced)         = shot fired with an active silencer
//	bit 2 (FlagUnderhand)        = local/self or underhand (grenades, Task 9)
const (
	FlagSilenced  uint8 = 1 << 1
	FlagUnderhand uint8 = 1 << 2
)

// Hitscan damage tuning.
const (
	HeadshotMultiplier     = 4.0
	StomachMultiplier      = 1.25
	LegMultiplier          = 0.75
	RangeFalloffStep       = 500.0
	MeleeRange             = 80.0
	PenetrationLayersMax   = 2
	PenetrationDamageScale = 0.5
)

// RangeModified applies per-500-unit range falloff:
// damage * rangeModifier^(dist/500).
func RangeModified(def WeaponDef, dist float64) float64 {
	mod := def.RangeModifier
	if mod <= 0 || mod > 1 {
		mod = 1
	}
	if dist < 0 {
		dist = 0
	}
	return def.Damage * math.Pow(mod, dist/RangeFalloffStep)
}

// ComputeDamage returns the health and armor damage for one weapon hit.
// Hit-group multipliers: head x4, chest x1, stomach x1.25, legs x0.75. When
// armor > 0 and the hit is not an unhelmeted headshot, health takes
// round(raw * armorRatio * 0.5) and armor takes
// round((raw - raw*armorRatio*0.5) * 0.5).
func ComputeDamage(def WeaponDef, group HitGroup, dist float64, armor int, helmet bool) (healthDmg, armorDmg int) {
	raw := RangeModified(def, dist)
	switch group {
	case HitHead:
		raw *= HeadshotMultiplier
	case HitStomach:
		raw *= StomachMultiplier
	case HitLeg:
		raw *= LegMultiplier
	}
	if armor > 0 && (group != HitHead || helmet) {
		health := raw * def.ArmorRatio * 0.5
		armorDmg = int(math.Round((raw - health) * 0.5))
		healthDmg = int(math.Round(health))
		return healthDmg, armorDmg
	}
	return int(math.Round(raw)), 0
}

func scaleDamageForLayers(healthDmg, armorDmg, layers int) (int, int) {
	if layers <= 0 {
		return healthDmg, armorDmg
	}
	scale := math.Pow(PenetrationDamageScale, float64(layers))
	return int(math.Round(float64(healthDmg) * scale)), int(math.Round(float64(armorDmg) * scale))
}

type impactInfo struct {
	Point   Vec3
	Normal  Vec3
	Surface uint8 // Event flag surface class: 0 concrete/other, 1 metal, 2 wood
}

// Impact surface classes carried in EvImpact flags bits 0-1 (client mirrors
// these in render/effects.ts and audio/audio.ts headers).
func impactSurface(material string) uint8 {
	switch material {
	case "metal", "shutter":
		return 1
	case "wood_door", "wood_crate", "awning":
		return 2
	default:
		return 0
	}
}

type shotResult struct {
	Dir      Vec3
	HitPoint Vec3
	Distance float64
	Target   *Player
	Group    HitGroup
	Layers   int
	Impacts  []impactInfo
}

// traceHitscan finds the nearest enemy hull along the ray (rewound when
// hasView) and walks solids in front of it. Non-penetrable solids block; up to
// min(round(def.Penetration), 2) penetrable layers are pierced with damage
// scaled by 0.5 per layer; the next layer (or 3rd) blocks.
func (s *Sim) traceHitscan(shooter *Player, def *WeaponDef, origin, dir Vec3, maxDist float64, viewTick uint32, hasView bool) shotResult {
	res := shotResult{Dir: dir, Distance: maxDist, HitPoint: origin.Add(dir.Mul(maxDist))}

	var target *Player
	var targetT float64
	var targetGroup HitGroup
	found := false
	now := s.tick
	for _, id := range s.sortedIDs() {
		q := s.players[id]
		if q == nil || !q.Alive || !q.Connected || q.ID == shooter.ID || q.Team == shooter.Team {
			continue
		}
		pos, duck := q.Move.Pos, q.Move.DuckFrac
		if hasView {
			pos, duck = s.rewindSample(q.ID, viewTick, now)
		}
		t, g, ok := rayHull(origin, dir, pos, duck)
		if !ok || t > maxDist {
			continue
		}
		if !found || t < targetT || (t == targetT && q.ID < target.ID) {
			target, targetT, targetGroup, found = q, t, g, true
		}
	}

	maxLayers := PenetrationLayersMax
	if pen := int(math.Round(def.Penetration)); pen < maxLayers {
		maxLayers = pen
	}
	if maxLayers < 0 || isMeleeWeapon(def) {
		maxLayers = 0
	}

	layers := 0
	blocked := false
	var blockedPoint Vec3
	if s.world != nil {
		cur := origin
		curT := 0.0
		for curT < maxDist {
			hit, ok := s.world.Raycast(cur, dir, maxDist-curT)
			if !ok {
				break
			}
			hitDist := curT + hit.T
			if found && targetT <= hitDist+1e-6 {
				break // the enemy hull is in front of this wall
			}
			res.Impacts = append(res.Impacts, impactInfo{Point: hit.Point, Normal: hit.Normal, Surface: impactSurface(hit.Material)})
			if !hit.Penetrable || layers >= maxLayers {
				blocked = true
				blockedPoint = hit.Point
				break
			}
			layers++
			skip := hit.Thickness
			if skip < 1 {
				skip = 1
			}
			// Traverse the slab along the ray, not just its normal thickness.
			cos := math.Abs(hit.Normal.Dot(dir))
			if cos < 0.05 {
				cos = 0.05
			}
			advance := skip/cos + 1.0
			cur = hit.Point.Add(dir.Mul(advance))
			curT = hitDist + advance
		}
	}

	if blocked {
		res.HitPoint = blockedPoint
		return res
	}
	if found {
		res.Target = target
		res.Group = targetGroup
		res.Distance = targetT
		res.HitPoint = origin.Add(dir.Mul(targetT))
		res.Layers = layers
	}
	return res
}
