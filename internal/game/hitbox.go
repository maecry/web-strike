package game

import "math"

// HitGroup identifies the body region a hitscan ray struck. The zero value is
// the neutral chest group so an unset group never becomes a headshot.
type HitGroup uint8

const (
	HitChest HitGroup = iota
	HitHead
	HitStomach
	HitLeg
)

func (g HitGroup) String() string {
	switch g {
	case HitHead:
		return "head"
	case HitChest:
		return "chest"
	case HitStomach:
		return "stomach"
	case HitLeg:
		return "legs"
	}
	return "unknown"
}

// Vertical hit-group bands as fractions of the hull height (72 standing /
// 54 crouched): legs below 34%, stomach 34-50%, chest 50-83%, head top 17%.
const (
	hitLegTopFrac     = 0.34
	hitStomachTopFrac = 0.50
	hitHeadBottomFrac = 0.83
)

func hitGroupForY(y, feetY, height float64) HitGroup {
	rel := y - feetY
	switch {
	case rel >= height*hitHeadBottomFrac:
		return HitHead
	case rel >= height*hitStomachTopFrac:
		return HitChest
	case rel >= height*hitLegTopFrac:
		return HitStomach
	default:
		return HitLeg
	}
}

// rayHull intersects a ray with a player's axis-aligned hull (feet center,
// 32x32 footprint, height from duckFrac) and reports hit distance, body group
// and whether it hit.
func rayHull(origin, dir, feet Vec3, duckFrac float64) (float64, HitGroup, bool) {
	if dir.Len() == 0 {
		return 0, HitChest, false
	}
	dir = dir.Normalize()
	h := HullHeight(duckFrac)
	hw := PlayerHalfWidth
	minP := Vec3{X: feet.X - hw, Y: feet.Y, Z: feet.Z - hw}
	maxP := Vec3{X: feet.X + hw, Y: feet.Y + h, Z: feet.Z + hw}
	tNear, tFar := math.Inf(-1), math.Inf(1)
	for axis := 0; axis < 3; axis++ {
		oo := axisVal(origin, axis)
		dd := axisVal(dir, axis)
		lo, hi := axisVal(minP, axis), axisVal(maxP, axis)
		if math.Abs(dd) < 1e-12 {
			if oo < lo || oo > hi {
				return 0, HitChest, false
			}
			continue
		}
		t1, t2 := (lo-oo)/dd, (hi-oo)/dd
		if t1 > t2 {
			t1, t2 = t2, t1
		}
		if t1 > tNear {
			tNear = t1
		}
		if t2 < tFar {
			tFar = t2
		}
		if tNear > tFar {
			return 0, HitChest, false
		}
	}
	if tFar < 0 {
		return 0, HitChest, false
	}
	t := tNear
	if t < 0 {
		t = 0
	}
	p := origin.Add(dir.Mul(t))
	return t, hitGroupForY(p.Y, feet.Y, h), true
}

// HitGroupAt returns the hit group of a ray against a player hull at feet with
// the given crouch fraction (0 standing, 1 fully crouched).
func HitGroupAt(origin, dir, feet Vec3, duckFrac float64) (HitGroup, bool) {
	_, g, ok := rayHull(origin, dir, feet, duckFrac)
	return g, ok
}
