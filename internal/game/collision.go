package game

import "math"

// Collision helpers for the movement engine. They adapt Source's swept AABB
// traces to siesta's box/ramp solids; step height and geometry semantics match
// World.OverlapHull (boxes rising <= StepHeight above the feet are climbable,
// ramps are terrain).

// eachNear calls fn for every solid in the broadphase cells overlapping the
// XZ rectangle [minX,maxX] x [minZ,maxZ], each solid at most once.
func (w *World) eachNear(minX, maxX, minZ, maxZ float64, fn func(s *Solid)) {
	ix0 := int(math.Floor((minX - w.originX) / broadphaseCell))
	ix1 := int(math.Floor((maxX - w.originX) / broadphaseCell))
	iz0 := int(math.Floor((minZ - w.originZ) / broadphaseCell))
	iz1 := int(math.Floor((maxZ - w.originZ) / broadphaseCell))
	seen := map[int]bool{}
	for iz := max(iz0, 0); iz <= min(iz1, w.rows-1); iz++ {
		for ix := max(ix0, 0); ix <= min(ix1, w.cols-1); ix++ {
			for _, idx := range w.cells[iz*w.cols+ix] {
				if seen[idx] {
					continue
				}
				seen[idx] = true
				fn(&w.m.Solids[idx])
			}
		}
	}
}

// hullBlockedAt reports whether a hull (feet center pos, half width hw, height h)
// collides with a solid that is not climbable. Boxes whose top is at most
// pos.Y+step do not block. Ramps always use the shared StepHeight terrain
// tolerance so walking and jumping along a slope is not treated as a wall,
// while a ramp's tall end still blocks a hull at grade.
func (w *World) hullBlockedAt(pos Vec3, hw, h, step float64) bool {
	if len(w.tris) > 0 {
		return w.hullBlockedTris(pos, hw, h, step)
	}
	minX, maxX := pos.X-hw, pos.X+hw
	minZ, maxZ := pos.Z-hw, pos.Z+hw
	blocked := false
	w.eachNear(minX, maxX, minZ, maxZ, func(s *Solid) {
		if blocked {
			return
		}
		if maxX <= s.Min.X+insideEp || minX >= s.Max.X-insideEp ||
			maxZ <= s.Min.Z+insideEp || minZ >= s.Max.Z-insideEp {
			return
		}
		if s.Kind == "ramp" {
			if pos.Y+h <= rampBase {
				return
			}
			x0, x1 := math.Max(minX, s.Min.X), math.Min(maxX, s.Max.X)
			z0, z1 := math.Max(minZ, s.Min.Z), math.Min(maxZ, s.Max.Z)
			if rampTopInRect(s, x0, x1, z0, z1) > pos.Y+StepHeight+insideEp {
				blocked = true
			}
			return
		}
		if s.Max.Y > pos.Y+step+insideEp && s.Min.Y < pos.Y+h-insideEp {
			blocked = true
		}
	})
	return blocked
}

// groundHeight returns the highest support surface at or below maxY under the
// hull footprint (boxes' tops and ramp surfaces).
func (w *World) groundHeight(pos Vec3, maxY, hw float64) (float64, bool) {
	if len(w.tris) > 0 {
		return w.groundHeightTris(pos, maxY, hw)
	}
	minX, maxX := pos.X-hw, pos.X+hw
	minZ, maxZ := pos.Z-hw, pos.Z+hw
	best, found := math.Inf(-1), false
	w.eachNear(minX, maxX, minZ, maxZ, func(s *Solid) {
		x0, x1 := math.Max(minX, s.Min.X), math.Min(maxX, s.Max.X)
		z0, z1 := math.Max(minZ, s.Min.Z), math.Min(maxZ, s.Max.Z)
		if x1 <= x0+insideEp || z1 <= z0+insideEp {
			return
		}
		top := s.Max.Y
		if s.Kind == "ramp" {
			top = rampTopInRect(s, x0, x1, z0, z1)
		}
		if top <= maxY+insideEp && (!found || top > best) {
			best, found = top, true
		}
	})
	return best, found
}

// ceilingHeight returns the lowest box underside strictly above minY over the
// hull footprint. Ramps are terrain, never ceilings.
func (w *World) ceilingHeight(pos Vec3, hw, minY float64) (float64, bool) {
	if len(w.tris) > 0 {
		return w.ceilingHeightTris(pos, hw, minY)
	}
	minX, maxX := pos.X-hw, pos.X+hw
	minZ, maxZ := pos.Z-hw, pos.Z+hw
	best, found := math.Inf(1), false
	w.eachNear(minX, maxX, minZ, maxZ, func(s *Solid) {
		if s.Kind != "box" {
			return
		}
		if maxX <= s.Min.X+insideEp || minX >= s.Max.X-insideEp ||
			maxZ <= s.Min.Z+insideEp || minZ >= s.Max.Z-insideEp {
			return
		}
		if s.Min.Y > minY+insideEp && (!found || s.Min.Y < best) {
			best, found = s.Min.Y, true
		}
	})
	return best, found
}

// moveAxis sweeps the hull along one axis by delta in substeps no larger than
// 8 u so thin solids cannot be tunneled through at high speed. When blocked it
// binary-searches the last free position on that axis and reports blocked.
func (w *World) moveAxis(pos Vec3, axis int, delta, hw, h, step float64) (Vec3, bool) {
	if delta == 0 {
		return pos, false
	}
	const maxSub = 8.0
	n := int(math.Ceil(math.Abs(delta) / maxSub))
	if n < 1 {
		n = 1
	}
	sub := delta / float64(n)
	for i := 0; i < n; i++ {
		cur := axisVal(pos, axis)
		cand := pos
		setAxis(&cand, axis, cur+sub)
		if !w.hullBlockedAt(cand, hw, h, step) {
			pos = cand
			continue
		}
		lo, hi := 0.0, 1.0
		for k := 0; k < 12; k++ {
			mid := (lo + hi) / 2
			c := pos
			setAxis(&c, axis, cur+sub*mid)
			if w.hullBlockedAt(c, hw, h, step) {
				hi = mid
			} else {
				lo = mid
			}
		}
		setAxis(&pos, axis, cur+sub*lo)
		return pos, true
	}
	return pos, false
}

// depenetrate moves a hull that overlaps geometry (for example after landing
// from a jump into a low wall) out to the nearest unblocked spot at the same
// feet height. Without it a single overlapping tick freezes every later move.
func (w *World) depenetrate(pos Vec3, hw, h, step float64) Vec3 {
	if !w.hullBlockedAt(pos, hw, h, step) {
		return pos
	}
	for _, r := range [...]float64{1, 2, 3, 4, 6, 8, 12, 16, 24, 32} {
		for k := 0; k < 16; k++ {
			a := float64(k) * math.Pi / 8
			cand := Vec3{X: pos.X + math.Cos(a)*r, Y: pos.Y, Z: pos.Z + math.Sin(a)*r}
			if !w.hullBlockedAt(cand, hw, h, step) {
				return cand
			}
		}
	}
	return pos
}

// moveHorizontal slides the hull by (dx, dz), resolving X then Z independently
// so a blocked axis does not stop the other (wall sliding).
func (w *World) moveHorizontal(pos Vec3, dx, dz, hw, h, step float64) (Vec3, bool, bool) {
	pos, blockedX := w.moveAxis(pos, 0, dx, hw, h, step)
	pos, blockedZ := w.moveAxis(pos, 2, dz, hw, h, step)
	return pos, blockedX, blockedZ
}
