package game

import (
	"fmt"
	"math"
)

// Tri is one collision triangle of a brush/displacement map mesh.
type Tri struct {
	A, B, C  Vec3
	Min, Max Vec3
	Material string
}

func buildTris(m *MapData) ([]Tri, error) {
	if m.Brush == nil || len(m.Brush.Tris) == 0 {
		return nil, nil
	}
	if len(m.Brush.Tris)%9 != 0 {
		return nil, fmt.Errorf("brush tris length = %d, want multiple of 9", len(m.Brush.Tris))
	}
	n := len(m.Brush.Tris) / 9
	if len(m.Brush.Mats) != 0 && len(m.Brush.Mats) != n {
		return nil, fmt.Errorf("brush mats length = %d, want %d", len(m.Brush.Mats), n)
	}
	tris := make([]Tri, n)
	for i := 0; i < n; i++ {
		o := i * 9
		for _, v := range m.Brush.Tris[o : o+9] {
			if !finite(v) {
				return nil, fmt.Errorf("brush triangle %d has non-finite coordinates", i)
			}
		}
		a := Vec3{m.Brush.Tris[o], m.Brush.Tris[o+1], m.Brush.Tris[o+2]}
		b := Vec3{m.Brush.Tris[o+3], m.Brush.Tris[o+4], m.Brush.Tris[o+5]}
		c := Vec3{m.Brush.Tris[o+6], m.Brush.Tris[o+7], m.Brush.Tris[o+8]}
		tris[i] = Tri{
			A: a, B: b, C: c,
			Min: Vec3{math.Min(a.X, math.Min(b.X, c.X)), math.Min(a.Y, math.Min(b.Y, c.Y)), math.Min(a.Z, math.Min(b.Z, c.Z))},
			Max: Vec3{math.Max(a.X, math.Max(b.X, c.X)), math.Max(a.Y, math.Max(b.Y, c.Y)), math.Max(a.Z, math.Max(b.Z, c.Z))},
		}
		if len(m.Brush.Mats) > 0 {
			tris[i].Material = m.Brush.Mats[i]
		}
	}
	return tris, nil
}

func triNorm(a, b, c Vec3) Vec3 {
	return b.Sub(a).Cross(c.Sub(a))
}

// rayTri is a double-sided Möller–Trumbore intersection returning the nearest
// positive t and a normal facing against dir.
func rayTri(o, d Vec3, tri Tri, maxT float64) (float64, Vec3, bool) {
	e1 := tri.B.Sub(tri.A)
	e2 := tri.C.Sub(tri.A)
	pvec := d.Cross(e2)
	det := e1.Dot(pvec)
	if math.Abs(det) < 1e-10 {
		return 0, Vec3{}, false
	}
	inv := 1 / det
	tvec := o.Sub(tri.A)
	u := tvec.Dot(pvec) * inv
	if u < -1e-7 || u > 1+1e-7 {
		return 0, Vec3{}, false
	}
	qvec := tvec.Cross(e1)
	v := d.Dot(qvec) * inv
	if v < -1e-7 || u+v > 1+1e-7 {
		return 0, Vec3{}, false
	}
	t := e2.Dot(qvec) * inv
	if t < 1e-6 || t > maxT {
		return 0, Vec3{}, false
	}
	n := e1.Cross(e2)
	if n.Dot(d) > 0 {
		n = n.Mul(-1)
	}
	return t, n.Normalize(), true
}

// raycastTris walks the broadphase grid along the ray and tests triangles in
// each visited cell. Details mirror World.Raycast's solid traversal.
func (w *World) raycastTris(origin, dir Vec3, maxDist float64) (RayHit, bool) {
	if maxDist <= 0 || dir.Len() == 0 || len(w.tris) == 0 {
		return RayHit{}, false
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
		tri := &w.tris[idx]
		t, n, ok := rayTri(origin, dir, *tri, maxDist)
		if !ok || t >= best.T {
			return
		}
		found = true
		best = RayHit{
			T: t, Point: origin.Add(dir.Mul(t)), Normal: n,
			SolidID: fmt.Sprintf("brush_%d", idx), Material: tri.Material,
		}
	}

	dx, dz := dir.X, dir.Z
	if math.Abs(dx) < 1e-12 && math.Abs(dz) < 1e-12 {
		ix := int(math.Floor((origin.X - w.originX) / broadphaseCell))
		iz := int(math.Floor((origin.Z - w.originZ) / broadphaseCell))
		if ix >= 0 && ix < w.cols && iz >= 0 && iz < w.rows {
			for _, idx := range w.triCells[iz*w.cols+ix] {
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
	ix := max(0, min(w.cols-1, int(math.Floor((px-w.originX)/broadphaseCell))))
	iz := max(0, min(w.rows-1, int(math.Floor((pz-w.originZ)/broadphaseCell))))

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
		for _, idx := range w.triCells[iz*w.cols+ix] {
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

// triBoxOverlap is the 13-axis separating-axis test between a triangle and an AABB.
func triBoxOverlap(tri *Tri, minX, maxX, minY, maxY, minZ, maxZ float64) bool {
	cx, cy, cz := (minX+maxX)/2, (minY+maxY)/2, (minZ+maxZ)/2
	hx, hy, hz := (maxX-minX)/2, (maxY-minY)/2, (maxZ-minZ)/2
	v := [3]Vec3{tri.A.Sub(Vec3{cx, cy, cz}), tri.B.Sub(Vec3{cx, cy, cz}), tri.C.Sub(Vec3{cx, cy, cz})}
	edges := [3]Vec3{v[1].Sub(v[0]), v[2].Sub(v[1]), v[0].Sub(v[2])}
	axes := [13]Vec3{
		{1, 0, 0}, {0, 1, 0}, {0, 0, 1},
		triNorm(tri.A, tri.B, tri.C),
		edges[0].Cross(Vec3{1, 0, 0}), edges[0].Cross(Vec3{0, 1, 0}), edges[0].Cross(Vec3{0, 0, 1}),
		edges[1].Cross(Vec3{1, 0, 0}), edges[1].Cross(Vec3{0, 1, 0}), edges[1].Cross(Vec3{0, 0, 1}),
		edges[2].Cross(Vec3{1, 0, 0}), edges[2].Cross(Vec3{0, 1, 0}), edges[2].Cross(Vec3{0, 0, 1}),
	}
	for _, a := range axes {
		if a.Len() < 1e-9 {
			continue
		}
		p0, p1, p2 := v[0].Dot(a), v[1].Dot(a), v[2].Dot(a)
		lo, hi := math.Min(p0, math.Min(p1, p2)), math.Max(p0, math.Max(p1, p2))
		r := hx*math.Abs(a.X) + hy*math.Abs(a.Y) + hz*math.Abs(a.Z)
		if lo > r+1e-6 || hi < -r-1e-6 {
			return false
		}
	}
	return true
}

func (w *World) hullBlockedTris(pos Vec3, hw, h, step float64) bool {
	if hw <= 0 || h <= 0 || len(w.tris) == 0 {
		return false
	}
	minX, maxX := pos.X-hw, pos.X+hw
	minY, maxY := pos.Y+step+insideEp, pos.Y+h-insideEp
	if maxY <= minY {
		return false
	}
	minZ, maxZ := pos.Z-hw, pos.Z+hw
	ix0 := max(0, int(math.Floor((minX-w.originX)/broadphaseCell)))
	ix1 := min(w.cols-1, int(math.Floor((maxX-w.originX)/broadphaseCell)))
	iz0 := max(0, int(math.Floor((minZ-w.originZ)/broadphaseCell)))
	iz1 := min(w.rows-1, int(math.Floor((maxZ-w.originZ)/broadphaseCell)))
	seen := map[int]bool{}
	for iz := iz0; iz <= iz1; iz++ {
		for ix := ix0; ix <= ix1; ix++ {
			for _, idx := range w.triCells[iz*w.cols+ix] {
				if seen[idx] {
					continue
				}
				seen[idx] = true
				t := &w.tris[idx]
				if t.Max.X <= minX+insideEp || t.Min.X >= maxX-insideEp ||
					t.Max.Y <= minY+insideEp || t.Min.Y >= maxY-insideEp ||
					t.Max.Z <= minZ+insideEp || t.Min.Z >= maxZ-insideEp {
					continue
				}
				if triBoxOverlap(t, minX, maxX, minY, maxY, minZ, maxZ) {
					return true
				}
			}
		}
	}
	return false
}

// groundHeightTris probes the hull footprint (center + four corners) downward
// and returns the highest support point at or below maxY.
func (w *World) groundHeightTris(pos Vec3, maxY, hw float64) (float64, bool) {
	if hw <= 0 || len(w.tris) == 0 {
		return 0, false
	}
	samples := [5][2]float64{
		{pos.X, pos.Z},
		{pos.X - hw, pos.Z - hw}, {pos.X + hw, pos.Z - hw},
		{pos.X - hw, pos.Z + hw}, {pos.X + hw, pos.Z + hw},
	}
	originY := maxY + 0.01
	best, found := math.Inf(-1), false
	for _, s := range samples {
		hit, ok := w.raycastTris(Vec3{s[0], originY, s[1]}, Vec3{Y: -1}, 4096)
		if !ok || hit.Point.Y > maxY+insideEp || hit.Normal.Y <= 0.2 {
			continue
		}
		if hit.Point.Y > best {
			best, found = hit.Point.Y, true
		}
	}
	return best, found
}

// ceilingHeightTris probes the hull footprint upward and returns the lowest
// ceiling/underside above minY.
func (w *World) ceilingHeightTris(pos Vec3, hw, minY float64) (float64, bool) {
	if hw <= 0 || len(w.tris) == 0 {
		return 0, false
	}
	samples := [5][2]float64{
		{pos.X, pos.Z},
		{pos.X - hw, pos.Z - hw}, {pos.X + hw, pos.Z - hw},
		{pos.X - hw, pos.Z + hw}, {pos.X + hw, pos.Z + hw},
	}
	originY := minY + insideEp
	best, found := math.Inf(1), false
	for _, s := range samples {
		hit, ok := w.raycastTris(Vec3{s[0], originY, s[1]}, Vec3{Y: 1}, 4096)
		if !ok || hit.Point.Y <= minY+insideEp || hit.Normal.Y >= -0.2 {
			continue
		}
		if hit.Point.Y < best {
			best, found = hit.Point.Y, true
		}
	}
	return best, found
}
