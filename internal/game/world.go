package game

import (
	"fmt"
	"math"
)

const (
	broadphaseCell = 256.0
	// stepUp is the movement step height: obstacles rising no more than this
	// above the feet do not block a hull (lets a hull walk onto ramps/plateaus).
	stepUp = 18.0
	// rampBase matches the bottom of wall boxes: ramps are solid from here up to their surface.
	rampBase = -128.0
	rayEps   = 1e-9
	insideEp = 1e-6
)

// RayHit is the nearest positive hit of a ray against the world.
type RayHit struct {
	T          float64
	Point      Vec3
	Normal     Vec3
	SolidID    string
	Penetrable bool
	Thickness  float64
	Material   string
}

// World is the immutable collision view of a validated MapData.
type World struct {
	m          *MapData
	originX    float64
	originZ    float64
	cols, rows int
	cells      [][]int
	tris       []Tri
	triCells   [][]int
}

func NewWorld(m *MapData) (*World, error) {
	if m == nil {
		return nil, fmt.Errorf("nil map")
	}
	if err := m.validateStatic(); err != nil {
		return nil, err
	}
	w, err := buildWorld(m)
	if err != nil {
		return nil, err
	}
	if err := validateSpawns(m, w); err != nil {
		return nil, err
	}
	return w, nil
}

func buildWorld(m *MapData) (*World, error) {
	tris, err := buildTris(m)
	if err != nil {
		return nil, err
	}
	minX, minZ := math.Inf(1), math.Inf(1)
	maxX, maxZ := math.Inf(-1), math.Inf(-1)
	for _, s := range m.Solids {
		minX, maxX = math.Min(minX, s.Min.X), math.Max(maxX, s.Max.X)
		minZ, maxZ = math.Min(minZ, s.Min.Z), math.Max(maxZ, s.Max.Z)
	}
	for i := range tris {
		t := &tris[i]
		minX, maxX = math.Min(minX, t.Min.X), math.Max(maxX, t.Max.X)
		minZ, maxZ = math.Min(minZ, t.Min.Z), math.Max(maxZ, t.Max.Z)
	}
	if math.IsInf(minX, 0) {
		return nil, fmt.Errorf("map has no solids")
	}
	w := &World{m: m, tris: tris}
	w.originX = math.Floor(minX/broadphaseCell) * broadphaseCell
	w.originZ = math.Floor(minZ/broadphaseCell) * broadphaseCell
	w.cols = int(math.Ceil((maxX-w.originX)/broadphaseCell)) + 1
	w.rows = int(math.Ceil((maxZ-w.originZ)/broadphaseCell)) + 1
	w.cells = make([][]int, w.cols*w.rows)
	w.triCells = make([][]int, w.cols*w.rows)
	for i, s := range m.Solids {
		ix0 := int(math.Floor((s.Min.X-w.originX)/broadphaseCell)) - 1
		ix1 := int(math.Floor((s.Max.X-w.originX)/broadphaseCell)) + 1
		iz0 := int(math.Floor((s.Min.Z-w.originZ)/broadphaseCell)) - 1
		iz1 := int(math.Floor((s.Max.Z-w.originZ)/broadphaseCell)) + 1
		ix0, iz0 = max(ix0, 0), max(iz0, 0)
		ix1, iz1 = min(ix1, w.cols-1), min(iz1, w.rows-1)
		for iz := iz0; iz <= iz1; iz++ {
			for ix := ix0; ix <= ix1; ix++ {
				k := iz*w.cols + ix
				w.cells[k] = append(w.cells[k], i)
			}
		}
	}
	for i := range tris {
		t := &tris[i]
		ix0 := max(0, int(math.Floor((t.Min.X-w.originX)/broadphaseCell)))
		ix1 := min(w.cols-1, int(math.Floor((t.Max.X-w.originX)/broadphaseCell)))
		iz0 := max(0, int(math.Floor((t.Min.Z-w.originZ)/broadphaseCell)))
		iz1 := min(w.rows-1, int(math.Floor((t.Max.Z-w.originZ)/broadphaseCell)))
		for iz := iz0; iz <= iz1; iz++ {
			for ix := ix0; ix <= ix1; ix++ {
				k := iz*w.cols + ix
				w.triCells[k] = append(w.triCells[k], i)
			}
		}
	}
	return w, nil
}

func (w *World) Map() *MapData { return w.m }

func axisVal(v Vec3, axis int) float64 {
	switch axis {
	case 0:
		return v.X
	case 1:
		return v.Y
	default:
		return v.Z
	}
}

func setAxis(v *Vec3, axis int, val float64) {
	switch axis {
	case 0:
		v.X = val
	case 1:
		v.Y = val
	default:
		v.Z = val
	}
}

func rampHeight(s *Solid, x, z float64) float64 {
	var c, lo, hi float64
	if s.Axis == "x" {
		c, lo, hi = x, s.Min.X, s.Max.X
	} else {
		c, lo, hi = z, s.Min.Z, s.Max.Z
	}
	return s.YMin + (c-lo)/(hi-lo)*(s.YMax-s.YMin)
}

func (w *World) Raycast(origin, dir Vec3, maxDist float64) (RayHit, bool) {
	if maxDist <= 0 || dir.Len() == 0 {
		return RayHit{}, false
	}
	if len(w.tris) > 0 {
		return w.raycastTris(origin, dir, maxDist)
	}
	dir = dir.Normalize()
	best := RayHit{T: math.Inf(1)}
	found := false
	seen := map[int]bool{}
	consider := func(idx int) {
		if seen[idx] {
			return
		}
		seen[idx] = true
		s := &w.m.Solids[idx]
		var t float64
		var n Vec3
		ok := false
		if s.Kind == "ramp" {
			t, n, ok = rayRamp(origin, dir, s, maxDist)
		} else {
			t, n, ok = rayBox(origin, dir, s, maxDist)
		}
		if !ok || t >= best.T {
			return
		}
		found = true
		best = RayHit{
			T: t, Point: origin.Add(dir.Mul(t)), Normal: n, SolidID: s.ID,
			Penetrable: s.Penetrable, Thickness: s.Thickness, Material: s.Material,
		}
	}

	dx, dz := dir.X, dir.Z
	if math.Abs(dx) < 1e-12 && math.Abs(dz) < 1e-12 {
		// Vertical ray stays in one broadphase cell.
		ix := int(math.Floor((origin.X - w.originX) / broadphaseCell))
		iz := int(math.Floor((origin.Z - w.originZ) / broadphaseCell))
		if ix >= 0 && ix < w.cols && iz >= 0 && iz < w.rows {
			for _, idx := range w.cells[iz*w.cols+ix] {
				consider(idx)
			}
		}
		return best, found
	}

	gMinX, gMaxX := w.originX, w.originX+float64(w.cols)*broadphaseCell
	gMinZ, gMaxZ := w.originZ, w.originZ+float64(w.rows)*broadphaseCell
	tEnter, tExit := 0.0, maxDist
	if t, ok := slabT(origin.X, dx, gMinX, gMaxX); !ok {
		return RayHit{}, false
	} else {
		tEnter, tExit = math.Max(tEnter, t[0]), math.Min(tExit, t[1])
	}
	if t, ok := slabT(origin.Z, dz, gMinZ, gMaxZ); !ok {
		return RayHit{}, false
	} else {
		tEnter, tExit = math.Max(tEnter, t[0]), math.Min(tExit, t[1])
	}
	if tEnter > tExit {
		return RayHit{}, false
	}

	px := origin.X + dx*tEnter
	pz := origin.Z + dz*tEnter
	ix := int(math.Floor((px - w.originX) / broadphaseCell))
	iz := int(math.Floor((pz - w.originZ) / broadphaseCell))
	ix = max(0, min(w.cols-1, ix))
	iz = max(0, min(w.rows-1, iz))

	stepX, stepZ := 0, 0
	tDeltaX, tDeltaZ := math.Inf(1), math.Inf(1)
	tMaxX, tMaxZ := math.Inf(1), math.Inf(1)
	if dx > 0 {
		stepX = 1
		tDeltaX = broadphaseCell / dx
		tMaxX = (w.originX + float64(ix+1)*broadphaseCell - origin.X) / dx
	} else if dx < 0 {
		stepX = -1
		tDeltaX = -broadphaseCell / dx
		tMaxX = (w.originX + float64(ix)*broadphaseCell - origin.X) / dx
	}
	if dz > 0 {
		stepZ = 1
		tDeltaZ = broadphaseCell / dz
		tMaxZ = (w.originZ + float64(iz+1)*broadphaseCell - origin.Z) / dz
	} else if dz < 0 {
		stepZ = -1
		tDeltaZ = -broadphaseCell / dz
		tMaxZ = (w.originZ + float64(iz)*broadphaseCell - origin.Z) / dz
	}

	for {
		for _, idx := range w.cells[iz*w.cols+ix] {
			consider(idx)
		}
		if tMaxX < tMaxZ {
			if tMaxX > maxDist || tMaxX > best.T {
				break
			}
			ix += stepX
			tMaxX += tDeltaX
			if ix < 0 || ix >= w.cols {
				break
			}
		} else {
			if tMaxZ > maxDist || tMaxZ > best.T {
				break
			}
			iz += stepZ
			tMaxZ += tDeltaZ
			if iz < 0 || iz >= w.rows {
				break
			}
		}
	}
	return best, found
}

// slabT returns the [near, far] ray parameters where the 1D ray o+d*t is inside [lo, hi].
func slabT(o, d, lo, hi float64) ([2]float64, bool) {
	if math.Abs(d) < 1e-12 {
		if o < lo || o > hi {
			return [2]float64{}, false
		}
		return [2]float64{math.Inf(-1), math.Inf(1)}, true
	}
	a, b := (lo-o)/d, (hi-o)/d
	if a > b {
		a, b = b, a
	}
	return [2]float64{a, b}, true
}

func rayBox(o, d Vec3, s *Solid, maxT float64) (float64, Vec3, bool) {
	tNear, tFar := math.Inf(-1), math.Inf(1)
	nearAxis, nearSign := -1, 0.0
	for axis := 0; axis < 3; axis++ {
		oo, dd := axisVal(o, axis), axisVal(d, axis)
		lo, hi := axisVal(s.Min, axis), axisVal(s.Max, axis)
		if math.Abs(dd) < 1e-12 {
			if oo < lo || oo > hi {
				return 0, Vec3{}, false
			}
			continue
		}
		t1, t2 := (lo-oo)/dd, (hi-oo)/dd
		sign := -1.0
		if t1 > t2 {
			t1, t2 = t2, t1
			sign = 1.0
		}
		if t1 > tNear {
			tNear, nearAxis, nearSign = t1, axis, sign
		}
		if t2 < tFar {
			tFar = t2
		}
		if tNear > tFar {
			return 0, Vec3{}, false
		}
	}
	if tFar < 0 {
		return 0, Vec3{}, false
	}
	if tNear < 0 {
		// Origin is inside the box: report T = 0.
		return 0, Vec3{}, true
	}
	if tNear > maxT {
		return 0, Vec3{}, false
	}
	var n Vec3
	if nearAxis >= 0 {
		setAxis(&n, nearAxis, nearSign)
	}
	return tNear, n, true
}

func rayRamp(o, d Vec3, s *Solid, maxT float64) (float64, Vec3, bool) {
	// Origin inside the ramp volume returns T = 0.
	if o.X >= s.Min.X && o.X <= s.Max.X && o.Z >= s.Min.Z && o.Z <= s.Max.Z &&
		o.Y <= rampHeight(s, o.X, o.Z) && o.Y >= rampBase {
		return 0, Vec3{}, true
	}
	var k, baseB, a float64
	var n Vec3
	if s.Axis == "z" {
		k = (s.YMax - s.YMin) / (s.Max.Z - s.Min.Z)
		baseB = o.Y - s.YMin - k*(o.Z-s.Min.Z)
		a = d.Y - k*d.Z
		n = Vec3{0, 1, -k}.Normalize()
	} else {
		k = (s.YMax - s.YMin) / (s.Max.X - s.Min.X)
		baseB = o.Y - s.YMin - k*(o.X-s.Min.X)
		a = d.Y - k*d.X
		n = Vec3{-k, 1, 0}.Normalize()
	}
	if math.Abs(a) < 1e-12 {
		return 0, Vec3{}, false
	}
	t := -baseB / a
	if t <= 0 || t > maxT {
		return 0, Vec3{}, false
	}
	p := o.Add(d.Mul(t))
	if p.X < s.Min.X-rayEps || p.X > s.Max.X+rayEps || p.Z < s.Min.Z-rayEps || p.Z > s.Max.Z+rayEps {
		return 0, Vec3{}, false
	}
	if p.Y < math.Min(s.YMin, s.YMax)-rayEps || p.Y > math.Max(s.YMin, s.YMax)+rayEps {
		return 0, Vec3{}, false
	}
	if n.Dot(d) > 0 {
		n = n.Mul(-1)
	}
	return t, n, true
}

// OverlapHull reports whether a hull (feet center, square half width, height)
// intersects any solid. Obstacles rising <= stepUp above the feet are
// climbable and do not count; ramps are terrain, not walls.
func (w *World) OverlapHull(pos Vec3, halfWidth, height float64) bool {
	if halfWidth <= 0 || height <= 0 {
		return false
	}
	if len(w.tris) > 0 {
		return w.hullBlockedTris(pos, halfWidth, height, stepUp)
	}
	minX, maxX := pos.X-halfWidth, pos.X+halfWidth
	minZ, maxZ := pos.Z-halfWidth, pos.Z+halfWidth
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
				s := &w.m.Solids[idx]
				if maxX <= s.Min.X+insideEp || minX >= s.Max.X-insideEp ||
					maxZ <= s.Min.Z+insideEp || minZ >= s.Max.Z-insideEp {
					continue
				}
				if s.Kind == "ramp" {
					if pos.Y+height <= rampBase {
						continue
					}
					top := rampTopInRect(s, math.Max(minX, s.Min.X), math.Min(maxX, s.Max.X),
						math.Max(minZ, s.Min.Z), math.Min(maxZ, s.Max.Z))
					if top > pos.Y+stepUp+insideEp {
						return true
					}
					continue
				}
				if s.Max.Y > pos.Y+stepUp+insideEp && s.Min.Y < pos.Y+height-insideEp {
					return true
				}
			}
		}
	}
	return false
}

// rampTopInRect returns the highest ramp surface height inside the given
// footprint sub-rectangle (the ramp is monotonic along its axis).
func rampTopInRect(s *Solid, x0, x1, z0, z1 float64) float64 {
	if s.Axis == "x" {
		return math.Max(rampHeight(s, x0, z0), rampHeight(s, x1, z0))
	}
	return math.Max(rampHeight(s, x0, z0), rampHeight(s, x0, z1))
}
