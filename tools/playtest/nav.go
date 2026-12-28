package main

import (
	"container/heap"
	"fmt"
	"math"
	"sort"

	"webstrike/internal/game"
)

// cellKey identifies a nav grid cell by its step-scaled XZ coordinates.
type cellKey [2]int

// NavCell is one walkable floor sample at the centre of a grid cell.
type NavCell struct {
	Key cellKey
	X   float64
	Y   float64
	Z   float64
}

// NavGrid is a walkability grid built from the map collision world with the
// same rules as internal/game's walkable-grid test: fixed grid spacing (24 u
// on BSP brush maps, 32 u on blockout maps), downward rays for floor heights,
// and a standing hull overlap check. A column can hold multiple cells at
// different heights (BSP rooms under bridges/ceilings).
type NavGrid struct {
	Step  float64
	Cells []NavCell
	Index map[cellKey][]int
	Bounds game.Rect
	// Main marks cells in the connected component containing every spawn
	// point. Elevated isolated tops (crates/roofs) are walkable samples but
	// not part of Main, so routing never targets them.
	Main []bool
	// Adj lists the validated edges between neighbouring cells: the standing
	// hull fits along the whole centre-to-centre segment and the height step
	// is at most 18 u.
	Adj [][]int
}

const (
	navStep       = 32.0
	// BSP corridors/ramps are tighter than the blockout layout; a 24 u grid
	// finds the A-site ramp opening that 32 u columns land beside.
	navBrushStep  = 24.0
	navMaxStepY   = 18.0
	navFloorMinY  = -60.0
	navFloorMaxY  = 132.0
	navProbeTopY  = 140.0
	navProbeRange = 400.0
	navHullHalf   = 16.0
	navHullHeight = 72.0
	// Keep routing clear of walls: a hull exactly touching a wall face gets
	// snagged by float drift in the movement collision checks.
	navClearance   = 2.5
	navMaxExpanded = 20000
	navMaxLayers   = 8
)

// navBounds returns the XZ area to sample. Brush (BSP) worlds include the 3D
// skybox geometry far outside the playable map, so those are bounded by the
// callout rectangles, spawns and objectives instead of raw triangle extents.
func navBounds(m *game.MapData) (minX, maxX, minZ, maxZ float64, ok bool) {
	minX, minZ = math.Inf(1), math.Inf(1)
	maxX, maxZ = math.Inf(-1), math.Inf(-1)
	add := func(x0, x1, z0, z1 float64) {
		minX, maxX = math.Min(minX, x0), math.Max(maxX, x1)
		minZ, maxZ = math.Min(minZ, z0), math.Max(maxZ, z1)
		ok = true
	}
	if m.Brush != nil && len(m.Brush.Tris) > 0 {
		for _, c := range m.Callouts {
			add(c.Rect.MinX, c.Rect.MaxX, c.Rect.MinZ, c.Rect.MaxZ)
		}
		for _, r := range m.Bombsites {
			add(r.MinX, r.MaxX, r.MinZ, r.MaxZ)
		}
		for _, r := range m.Buyzones {
			add(r.MinX, r.MaxX, r.MinZ, r.MaxZ)
		}
		for _, team := range []string{"raiders", "wardens"} {
			for _, sp := range m.Spawns[team] {
				add(sp.Pos.X-64, sp.Pos.X+64, sp.Pos.Z-64, sp.Pos.Z+64)
			}
		}
		if ok {
			return minX - navStep, maxX + navStep, minZ - navStep, maxZ + navStep, true
		}
	}
	for _, s := range m.Solids {
		add(s.Min.X, s.Max.X, s.Min.Z, s.Max.Z)
	}
	return minX, maxX, minZ, maxZ, ok
}

// NewNavGrid samples the world on a navStep grid.
func NewNavGrid(w *game.World, m *game.MapData) *NavGrid {
	minX, maxX, minZ, maxZ, ok := navBounds(m)
	if !ok {
		return &NavGrid{Step: navStep, Index: map[cellKey][]int{}}
	}
	floorMin, floorMax, probeTop := navFloorMinY, navFloorMaxY, navProbeTopY
	step := navStep
	brush := m.Brush != nil && len(m.Brush.Tris) > 0
	if brush {
		// BSP worlds have floors below -60 (CT spawn / lower tunnels) and
		// rooftops above the blockout terrace range.
		floorMin, floorMax, probeTop = -220, 260, 280
		step = navBrushStep
	}
	g := &NavGrid{
		Step:  step,
		Index: map[cellKey][]int{},
		Bounds: game.Rect{
			MinX: math.Floor(minX/step) * step, MaxX: math.Ceil(maxX/step) * step,
			MinZ: math.Floor(minZ/step) * step, MaxZ: math.Ceil(maxZ/step) * step,
		},
	}
	ix0, ix1 := int(math.Round(g.Bounds.MinX/step)), int(math.Round(g.Bounds.MaxX/step))
	iz0, iz1 := int(math.Round(g.Bounds.MinZ/step)), int(math.Round(g.Bounds.MaxZ/step))
	down := game.Vec3{Y: -1}
	for ix := ix0; ix <= ix1; ix++ {
		for iz := iz0; iz <= iz1; iz++ {
			x, z := float64(ix)*step, float64(iz)*step
			// Step down through every surface in the column: a floor under a
			// roof/bridge is hidden from a single ray cast from the top.
			top := probeTop
			for layer := 0; layer < navMaxLayers && top > floorMin; layer++ {
				hit, hitOk := w.Raycast(game.Vec3{X: x, Y: top, Z: z}, down, top-floorMin+32)
				if !hitOk {
					break
				}
				y := hit.Point.Y
				if y < floorMin || y > probeTop+1 {
					break
				}
				if y <= floorMax && !w.OverlapHull(game.Vec3{X: x, Y: y + 0.05, Z: z}, navHullHalf+navClearance, navHullHeight+1) {
					if brush && !brushCellSupported(w, x, y, z) {
						top = y - 0.5
						continue
					}
					k := cellKey{ix, iz}
					g.Index[k] = append(g.Index[k], len(g.Cells))
					g.Cells = append(g.Cells, NavCell{Key: k, X: x, Y: y, Z: z})
				}
				top = y - 0.5
			}
		}
	}
	g.Adj = make([][]int, len(g.Cells))
	dirs := [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}}
	for i := range g.Cells {
		c := g.Cells[i]
		for _, d := range dirs {
			for _, ni := range g.Index[cellKey{c.Key[0] + d[0], c.Key[1] + d[1]}] {
				n := g.Cells[ni]
				if math.Abs(n.Y-c.Y) > navMaxStepY {
					continue
				}
				if edgeWalkable(w, c, n) {
					g.Adj[i] = append(g.Adj[i], ni)
				}
			}
		}
	}
	g.Main = make([]bool, len(g.Cells))
	// Flood fill from every spawn point to find the main playable component.
	var queue []int
	seed := func(pos game.Vec3) {
		if idx, ok := g.nearestAny(pos, 3, false); ok && !g.Main[idx] {
			g.Main[idx] = true
			queue = append(queue, idx)
		}
	}
	for _, team := range []string{"raiders", "wardens"} {
		for _, sp := range m.Spawns[team] {
			seed(sp.Pos)
		}
	}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, ni := range g.neighbors(cur, nil) {
			if !g.Main[ni] {
				g.Main[ni] = true
				queue = append(queue, ni)
			}
		}
	}
	return g
}

// Nearest returns the nav cell closest to pos (XZ distance plus twice the
// height difference, so upper/lower floors do not get confused), searching
// ring cells around the rounded key. It prefers cells in the main component.
func (g *NavGrid) Nearest(pos game.Vec3, maxRing int) (int, bool) {
	return g.nearestAny(pos, maxRing, true)
}

func (g *NavGrid) nearestAny(pos game.Vec3, maxRing int, preferMain bool) (int, bool) {
	k := cellKey{int(math.Round(pos.X / g.Step)), int(math.Round(pos.Z / g.Step))}
	best, bestScore := -1, math.Inf(1)
	for dx := -maxRing; dx <= maxRing; dx++ {
		for dz := -maxRing; dz <= maxRing; dz++ {
			if dx*dx+dz*dz > maxRing*maxRing {
				continue
			}
			for _, idx := range g.Index[cellKey{k[0] + dx, k[1] + dz}] {
				c := g.Cells[idx]
				score := math.Hypot(c.X-pos.X, c.Z-pos.Z) + 2*math.Abs(c.Y-pos.Y)
				if preferMain && idx < len(g.Main) && !g.Main[idx] {
					score += 1e6
				}
				if score < bestScore {
					best, bestScore = idx, score
				}
			}
		}
	}
	return best, best >= 0
}

// brushCellSupported keeps nav cells off open map edges: every point around
// the standing hull's footprint must either sit over floor or be walled off.
// The BSP world has unrailed ledges into the void that a centre-only check
// accepts, and bots cut those corners and fall out of the map.
func brushCellSupported(w *game.World, x, y, z float64) bool {
	const r = navHullHalf
	down := game.Vec3{Y: -1}
	for _, o := range [8][2]float64{{r, 0}, {-r, 0}, {0, r}, {0, -r}, {r, r}, {r, -r}, {-r, r}, {-r, -r}} {
		px, pz := x+o[0], z+o[1]
		if w.OverlapHull(game.Vec3{X: px, Y: y + 0.05, Z: pz}, 0.5, navHullHeight) {
			continue
		}
		hit, ok := w.Raycast(game.Vec3{X: px, Y: y + navMaxStepY, Z: pz}, down, 2*navMaxStepY+4)
		if !ok || hit.Point.Y < y-navMaxStepY || hit.Point.Y > y+navMaxStepY {
			return false
		}
	}
	return true
}

// edgeWalkable samples the standing hull along the straight segment between
// two neighbouring cell centres. A grid edge that clips a wall corner or a
// pillar between centres is rejected, so A* never routes through geometry the
// hull cannot physically pass.
func edgeWalkable(w *game.World, a, b NavCell) bool {
	const samples = 8
	for k := 1; k < samples; k++ {
		t := float64(k) / samples
		p := game.Vec3{X: a.X + (b.X-a.X)*t, Y: a.Y + (b.Y-a.Y)*t + 0.6, Z: a.Z + (b.Z-a.Z)*t}
		if w.OverlapHull(p, navHullHalf+navClearance, navHullHeight) {
			return false
		}
	}
	return true
}

// CellVec returns the floor point at the centre of a cell.
func (g *NavGrid) CellVec(idx int) game.Vec3 {
	c := g.Cells[idx]
	return game.Vec3{X: c.X, Y: c.Y, Z: c.Z}
}

// neighbors returns adjacent cells connected by a validated edge, minus
// cells rejected by blocked.
func (g *NavGrid) neighbors(idx int, blocked func(cellKey) bool) []int {
	adj := g.Adj[idx]
	if blocked == nil {
		return adj
	}
	out := make([]int, 0, len(adj))
	for _, ni := range adj {
		if !blocked(g.Cells[ni].Key) {
			out = append(out, ni)
		}
	}
	return out
}

type astarNode struct {
	idx int
	f   float64
}

type astarHeap []astarNode

func (h astarHeap) Len() int            { return len(h) }
func (h astarHeap) Less(i, j int) bool  { return h[i].f < h[j].f }
func (h astarHeap) Swap(i, j int)       { h[i], h[j] = h[j], h[i] }
func (h *astarHeap) Push(x interface{}) { *h = append(*h, x.(astarNode)) }
func (h *astarHeap) Pop() interface{} {
	old := *h
	n := len(old)
	x := old[n-1]
	*h = old[:n-1]
	return x
}

func octile(dx, dz float64) float64 {
	ax, az := math.Abs(dx), math.Abs(dz)
	mn, mx := math.Min(ax, az), math.Max(ax, az)
	return mx + (math.Sqrt2-1)*mn
}

// PathCells runs A* between two cell indices. blocked may be nil; when the
// blocked search fails the caller can retry without it.
func (g *NavGrid) PathCells(start, goal int, blocked func(cellKey) bool) ([]int, bool) {
	if start < 0 || goal < 0 || start >= len(g.Cells) || goal >= len(g.Cells) {
		return nil, false
	}
	// A blacklisted start cell is still a legal departure point: the blacklist
	// exists to stop a stuck bot from steering back into the same cell.
	if blocked != nil && blocked(g.Cells[goal].Key) {
		return nil, false
	}
	if start == goal {
		return []int{start}, true
	}
	gc := g.Cells[goal]
	gScore := map[int]float64{start: 0}
	came := map[int]int{}
	open := &astarHeap{{idx: start, f: octile(g.Cells[start].X-gc.X, g.Cells[start].Z-gc.Z)}}
	closed := map[int]bool{}
	for open.Len() > 0 {
		cur := heap.Pop(open).(astarNode)
		if closed[cur.idx] {
			continue
		}
		closed[cur.idx] = true
		if cur.idx == goal {
			var rev []int
			for at := goal; ; at = came[at] {
				rev = append(rev, at)
				if at == start {
					break
				}
			}
			for i, j := 0, len(rev)-1; i < j; i, j = i+1, j-1 {
				rev[i], rev[j] = rev[j], rev[i]
			}
			return rev, true
		}
		if len(closed) > navMaxExpanded {
			break
		}
		c := g.Cells[cur.idx]
		for _, ni := range g.neighbors(cur.idx, blocked) {
			if closed[ni] {
				continue
			}
			n := g.Cells[ni]
			cost := gScore[cur.idx] + math.Sqrt((n.X-c.X)*(n.X-c.X)+(n.Z-c.Z)*(n.Z-c.Z)+(n.Y-c.Y)*(n.Y-c.Y))
			if old, ok := gScore[ni]; ok && cost >= old {
				continue
			}
			gScore[ni] = cost
			came[ni] = cur.idx
			heap.Push(open, astarNode{idx: ni, f: cost + octile(n.X-gc.X, n.Z-gc.Z)})
		}
	}
	return nil, false
}

// PathCellsLoose runs A* with blocked first, retrying without it when the
// goal is walled off by blacklisted cells.
func (g *NavGrid) PathCellsLoose(start, goal int, blocked func(cellKey) bool) ([]int, bool) {
	if ids, ok := g.PathCells(start, goal, blocked); ok {
		return ids, true
	}
	return g.PathCells(start, goal, nil)
}

// PathTo returns waypoint positions (cell floor centres) from pos to target.
func (g *NavGrid) PathTo(pos, target game.Vec3, blocked func(cellKey) bool) ([]game.Vec3, bool) {
	si, ok := g.Nearest(pos, 4)
	if !ok {
		return nil, false
	}
	gi, ok := g.Nearest(target, 6)
	if !ok {
		return nil, false
	}
	ids, ok := g.PathCellsLoose(si, gi, blocked)
	if !ok {
		return nil, false
	}
	out := make([]game.Vec3, len(ids))
	for i, id := range ids {
		out[i] = g.CellVec(id)
	}
	return out, true
}

// MapInfo is the immutable per-map data shared by the harness: collision
// world, nav grid, site target cells, spawn lists and callouts.
type MapInfo struct {
	ID             string
	Data           *game.MapData
	World          *game.World
	Nav            *NavGrid
	SiteCells      map[string]game.Vec3
	SiteRects      map[string]game.Rect
	SiteCenter     map[string]game.Vec3
	RotatorCells   map[string]game.Vec3
	Spawns         map[string][]game.Vec3
	SpawnCentroids map[string]game.Vec3
	MinFloor       float64
	Bounds         game.Rect
	Callouts       []game.Callout
	SortedCallouts []game.Callout
}

// BuildMapInfo loads a map JSON into a MapInfo with a nav grid.
func BuildMapInfo(id string, raw []byte) (*MapInfo, error) {
	data, err := game.LoadMap(raw)
	if err != nil {
		return nil, fmt.Errorf("map %s: %w", id, err)
	}
	world, err := game.NewWorld(data)
	if err != nil {
		return nil, fmt.Errorf("map %s world: %w", id, err)
	}
	nav := NewNavGrid(world, data)
	mi := &MapInfo{
		ID: id, Data: data, World: world, Nav: nav,
		SiteCells: map[string]game.Vec3{}, SiteRects: map[string]game.Rect{}, SiteCenter: map[string]game.Vec3{},
		Spawns: map[string][]game.Vec3{}, SpawnCentroids: map[string]game.Vec3{},
		MinFloor: math.Inf(1), Bounds: nav.Bounds,
		Callouts: data.Callouts,
	}
	for _, c := range nav.Cells {
		if c.Y < mi.MinFloor {
			mi.MinFloor = c.Y
		}
	}
	for key, r := range data.Bombsites {
		center := game.Vec3{X: (r.MinX + r.MaxX) / 2, Z: (r.MinZ + r.MaxZ) / 2}
		mi.SiteRects[key] = r
		best, bestD := -1, math.Inf(1)
		for i, c := range nav.Cells {
			if !nav.Main[i] || !r.Contains(c.X, c.Z) {
				continue
			}
			d := math.Hypot(c.X-center.X, c.Z-center.Z)
			if d < bestD {
				best, bestD = i, d
			}
		}
		if best >= 0 {
			mi.SiteCells[key] = nav.CellVec(best)
			mi.SiteCenter[key] = nav.CellVec(best)
			continue
		}
		if idx, ok := nav.Nearest(game.Vec3{X: center.X, Z: center.Z}, 8); ok {
			mi.SiteCells[key] = nav.CellVec(idx)
			mi.SiteCenter[key] = nav.CellVec(idx)
		}
	}
	for _, team := range []string{"raiders", "wardens"} {
		var sum game.Vec3
		for _, sp := range data.Spawns[team] {
			mi.Spawns[team] = append(mi.Spawns[team], sp.Pos)
			sum = sum.Add(sp.Pos)
		}
		if n := len(data.Spawns[team]); n > 0 {
			sum = sum.Mul(1 / float64(n))
		}
		mi.SpawnCentroids[team] = sum
	}
	// RotatorCells holds, per called site, a post about a third of the way
	// toward the other site: the defending Entry can retake the called site
	// before the short bomb timer expires.
	mi.RotatorCells = map[string]game.Vec3{}
	for _, key := range []string{"a", "b"} {
		if a, okA := nav.Nearest(mi.SiteCells[key], 2); okA {
			if b, okB := nav.Nearest(mi.SiteCells[OtherSite(key)], 2); okB {
				if cells, ok := nav.PathCells(a, b, nil); ok && len(cells) > 0 {
					total := 0.0
					for i := 1; i < len(cells); i++ {
						total += nav.CellVec(cells[i]).Distance(nav.CellVec(cells[i-1]))
					}
					want, acc := total*0.35, 0.0
					mi.RotatorCells[key] = nav.CellVec(cells[0])
					for i := 1; i < len(cells); i++ {
						acc += nav.CellVec(cells[i]).Distance(nav.CellVec(cells[i-1]))
						if acc >= want {
							mi.RotatorCells[key] = nav.CellVec(cells[i])
							break
						}
					}
				}
			}
		}
		if mi.RotatorCells[key] == (game.Vec3{}) {
			mi.RotatorCells[key] = mi.SiteCells[key]
		}
	}
	mi.SortedCallouts = append([]game.Callout(nil), data.Callouts...)
	sort.SliceStable(mi.SortedCallouts, func(i, j int) bool {
		a := (mi.SortedCallouts[i].Rect.MaxX - mi.SortedCallouts[i].Rect.MinX) * (mi.SortedCallouts[i].Rect.MaxZ - mi.SortedCallouts[i].Rect.MinZ)
		b := (mi.SortedCallouts[j].Rect.MaxX - mi.SortedCallouts[j].Rect.MinX) * (mi.SortedCallouts[j].Rect.MaxZ - mi.SortedCallouts[j].Rect.MinZ)
		return a < b
	})
	return mi, nil
}

// Callout returns the smallest matching callout rect containing pos, or "?".
func (mi *MapInfo) Callout(pos game.Vec3) string {
	if mi == nil {
		return "?"
	}
	for _, c := range mi.SortedCallouts {
		if c.Rect.Contains(pos.X, pos.Z) {
			return c.Name
		}
	}
	return "?"
}

// SpawnError returns 0 when pos sits on one of team's spawn points.
func (mi *MapInfo) SpawnError(team string, pos game.Vec3) (float64, bool) {
	best := math.Inf(1)
	for _, sp := range mi.Spawns[team] {
		if d := math.Sqrt((sp.X-pos.X)*(sp.X-pos.X) + (sp.Y-pos.Y)*(sp.Y-pos.Y) + (sp.Z-pos.Z)*(sp.Z-pos.Z)); d < best {
			best = d
		}
	}
	return best, best <= 1.5
}

// TeamKey maps a game.Team to the map JSON key.
func TeamKey(t game.Team) string {
	if t == game.TeamWardens {
		return "wardens"
	}
	return "raiders"
}

// EnemyTeam returns the opposing side.
func EnemyTeam(t game.Team) game.Team {
	if t == game.TeamWardens {
		return game.TeamRaiders
	}
	return game.TeamWardens
}

// OtherSite returns "b" for "a" and vice versa.
func OtherSite(s string) string {
	if s == "a" {
		return "b"
	}
	return "a"
}

// LineOfSight reports whether world geometry blocks the segment a->b (with a
// small tolerance so grazing a surface does not count as blocked).
func LineOfSight(w *game.World, a, b game.Vec3) bool {
	d := b.Sub(a)
	dist := d.Len()
	if dist <= 1e-6 {
		return true
	}
	hit, ok := w.Raycast(a, d.Mul(1/dist), dist)
	return !ok || hit.T >= dist-4
}
