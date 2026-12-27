package game

import (
	"encoding/json"
	"math"
	"strings"
	"testing"

	root "webstrike"
)

var requiredCallouts = []string{
	"Raider Spawn", "Warden Spawn", "Mid Plaza", "A Site", "B Site", "Window",
	"Catwalk", "Ticket", "Market", "Bazaar", "Rambla", "Long Doors", "Mid Doors", "Center Crates",
}

func loadSiesta(t *testing.T) (*MapData, *World) {
	t.Helper()
	m, err := LoadMap(root.MapJSON)
	if err != nil {
		t.Fatalf("LoadMap: %v", err)
	}
	if err := m.Validate(); err != nil {
		t.Fatalf("Validate: %v", err)
	}
	w, err := NewWorld(m)
	if err != nil {
		t.Fatalf("NewWorld: %v", err)
	}
	return m, w
}

func TestLoadSiestaMap(t *testing.T) {
	m, _ := loadSiesta(t)
	if m.Name != "siesta" {
		t.Errorf("name = %q, want siesta", m.Name)
	}
	for _, key := range []string{"a", "b"} {
		if _, ok := m.Bombsites[key]; !ok {
			t.Errorf("missing bombsite %q", key)
		}
	}
	for _, key := range []string{"raiders", "wardens"} {
		if got := len(m.Spawns[key]); got != 5 {
			t.Errorf("spawns[%s] = %d, want 5", key, got)
		}
		if _, ok := m.Buyzones[key]; !ok {
			t.Errorf("missing buyzone %q", key)
		}
	}
	callouts := map[string]bool{}
	for _, c := range m.Callouts {
		callouts[c.Name] = true
	}
	for _, name := range requiredCallouts {
		if !callouts[name] {
			t.Errorf("missing callout %q", name)
		}
	}
	if len(m.Solids) < 60 {
		t.Errorf("solids = %d, want >= 60", len(m.Solids))
	}
	if len(m.Props) < 30 {
		t.Errorf("props = %d, want >= 30", len(m.Props))
	}
}

func TestSpawnPointsClearAndOnFloor(t *testing.T) {
	m, w := loadSiesta(t)
	for team, spawns := range m.Spawns {
		for i, sp := range spawns {
			if w.OverlapHull(sp.Pos, 16, 72) {
				t.Errorf("%s spawn %d at %+v overlaps a solid", team, i, sp.Pos)
			}
			hit, ok := w.Raycast(sp.Pos.Add(Vec3{Y: 8}), Vec3{Y: -1}, 32)
			if !ok {
				t.Errorf("%s spawn %d at %+v has no floor below", team, i, sp.Pos)
				continue
			}
			if math.Abs(hit.Point.Y-sp.Pos.Y) > 2 {
				t.Errorf("%s spawn %d floor y = %.2f, want %.2f", team, i, hit.Point.Y, sp.Pos.Y)
			}
		}
	}
}

func TestReachabilityFromBothSpawns(t *testing.T) {
	m, w := loadSiesta(t)
	grid, err := walkableGrid(w, 32)
	if err != nil {
		t.Fatalf("walkableGrid: %v", err)
	}
	for _, team := range []string{"raiders", "wardens"} {
		reached := grid.reachableFrom(m.Spawns[team])
		if len(reached) == 0 {
			t.Fatalf("%s: no reachable cells from spawns", team)
		}
		for _, name := range requiredCallouts {
			found := false
			for idx := range reached {
				cell := grid.cells[idx]
				for _, c := range m.Callouts {
					if c.Name == name && c.Rect.Contains(cell.x, cell.z) {
						found = true
						break
					}
				}
				if found {
					break
				}
			}
			if !found {
				t.Errorf("%s: callout %q has no reachable cell", team, name)
			}
		}
	}
}

// Intended walkable floor tiers of siesta v2 (Mid Plaza is datum 0).
var intendedTiers = map[float64]bool{
  -48: true, 0: true, 8: true, 16: true, 24: true, 32: true, 40: true, 48: true, 64: true, 96: true, 120: true,
}

func TestOnlyIntendedElevations(t *testing.T) {
	m, w := loadSiesta(t)
	floor := func(x, z float64) float64 {
		t.Helper()
		hit, ok := w.Raycast(Vec3{X: x, Y: 140, Z: z}, Vec3{Y: -1}, 400)
		if !ok {
			t.Fatalf("no floor at (%.1f, %.1f)", x, z)
		}
		return hit.Point.Y
	}
	for _, p := range []struct {
		name string
		x, z float64
		want float64
	}{
		{"Raider Spawn", 0, 1620, 64},
		{"Warden Spawn", 0, -1600, 48},
		{"B Site", -1300, -1300, 40},
		{"B Platform", -1500, -1000, 64},
		{"Bazaar South", -1200, 700, 24},
		{"Bazaar North", -1280, -150, 32},
		{"Market", -700, -1600, 48},
		{"B Link", -500, -500, 8},
		{"B Connector", -750, -600, 24},
		{"Mid Plaza", 0, 300, 0},
		{"Mid North", 0, -700, 16},
		{"Mid Doors", 0, 720, 24},
		{"Window", 150, -1200, 32},
		{"Long Doors", 700, 950, 16},
		{"Catwalk South", 400, -150, 0},
		{"Catwalk Landing", 800, -500, 48},
		{"Rambla North", 1100, -300, 0},
		{"Rambla South", 1100, 625, 0},
		{"Pit", 1100, 250, -48},
		{"A Site", 850, -900, 96},
		{"A Back Terrace", 1080, -1380, 120},
		{"Ticket Arcade", 600, -1830, 48},
	} {
		if got := floor(p.x, p.z); math.Abs(got-p.want) > 0.01 {
			t.Errorf("%s floor = %.2f, want %.0f", p.name, got, p.want)
		}
	}
	for _, p := range []struct {
		name      string
		x, z, want float64
	}{
		{"Raider to B Doors ramp", -625, 1150, 40},
		{"Raider to Mid Doors ramp", 0, 1150, 44},
		{"Raider to Long Doors ramp", 650, 1150, 40},
		{"Long Doors to Rambla ramp", 1100, 750, 8},
		{"Pit South ramp", 1100, 480, -24},
		{"Pit North ramp", 1100, 60, -24},
		{"Rambla to A ramp", 1100, -600, 48},
		{"Mid Doors ramp", 0, 625, 12},
		{"Mid North ramp", 0, -225, 8},
		{"Window to Warden ramp", 150, -1475, 40},
		{"Ticket ramp", 830, -1600, 72},
		{"Catwalk Lower ramp", 740, -300, 24},
		{"Catwalk Upper ramp", 740, -700, 72},
		{"Bazaar Bend ramp", -1180, 100, 28},
		{"Market to B ramp", -900, -1350, 44},
		{"B Connector ramp", -900, -525, 32},
		{"B Link West ramp", -650, -500, 16},
		{"B Link East ramp", -350, -500, 12},
	} {
		if got := floor(p.x, p.z); math.Abs(got-p.want) > 0.5 {
			t.Errorf("%s floor = %.2f, want ~%.0f", p.name, got, p.want)
		}
	}
	// No unintended floors: every floor solid sits on one of the intended
	// tiers and every ramp stays inside the tier range.
	for _, s := range m.Solids {
		if s.Kind == "ramp" {
			for _, y := range []float64{s.YMin, s.YMax} {
				if !intendedTiers[y] {
					t.Errorf("ramp %s ends at unintended height %.1f", s.ID, y)
				}
			}
			continue
		}
		if strings.HasPrefix(s.ID, "floor_") && s.ID != "floor_a_terrace" && !intendedTiers[s.Max.Y] {
			t.Errorf("floor %s top = %.1f is not an intended tier", s.ID, s.Max.Y)
		}
	}
}

func TestMapValidationRejectsBrokenData(t *testing.T) {
	m, _ := loadSiesta(t)
	bad := *m
	bad.Spawns = map[string][]Spawn{"raiders": m.Spawns["raiders"]}
	if err := bad.Validate(); err == nil {
		t.Error("Validate accepted map without wardens spawns")
	}
	bad = *m
	bad.Solids = append([]Solid(nil), m.Solids...)
	for i := range bad.Solids {
		if bad.Solids[i].Kind == "box" {
			bad.Solids[i].Min.X, bad.Solids[i].Max.X = 10, 5
			break
		}
	}
	if err := bad.Validate(); err == nil || !strings.Contains(strings.ToLower(err.Error()), "extent") {
		t.Errorf("Validate broken extents err = %v, want mention of extents", err)
	}
}

func TestWindowOpeningOntoMid(t *testing.T) {
	_, w := loadSiesta(t)
	// Clear sightline through the 180 u window gap (sill top 112, header bottom 220).
	if hit, ok := w.Raycast(Vec3{150, 160, -900}, Vec3{0, 0, -1}, 400); ok {
		t.Errorf("window gap blocked by %s at T=%.1f", hit.SolidID, hit.T)
	}
	for _, x := range []float64{20, 270} {
		hit, ok := w.Raycast(Vec3{x, 160, -900}, Vec3{0, 0, -1}, 200)
		if !ok {
			t.Errorf("ray at x=%.0f passed through the window wall", x)
			continue
		}
		if !strings.Contains(hit.SolidID, "window_wall") || !hit.Penetrable || hit.Thickness > 48 {
			t.Errorf("ray at x=%.0f hit %s (penetrable=%v thickness=%.0f), want penetrable window plaster",
				x, hit.SolidID, hit.Penetrable, hit.Thickness)
		}
	}
	// The sill (y 16..112) and header (y 220..300) are penetrable plaster too.
	for _, y := range []float64{70, 260} {
		hit, ok := w.Raycast(Vec3{150, y, -900}, Vec3{0, 0, -1}, 200)
		if !ok || !strings.Contains(hit.SolidID, "window_") || !hit.Penetrable || hit.Thickness > 48 {
			t.Errorf("ray at y=%.0f hit %+v ok=%v, want penetrable window sill/header", y, hit, ok)
		}
	}
}

func TestBazaarBendOpen(t *testing.T) {
	_, w := loadSiesta(t)
	for z := 20.0; z <= 190; z += 8 {
		want := 32 - 8*(z/200)
		hit, ok := w.Raycast(Vec3{-1180, 140, z}, Vec3{0, -1, 0}, 400)
		if !ok || math.Abs(hit.Point.Y-want) > 0.1 {
			t.Errorf("bazaar bend floor at z=%.0f = %+v ok=%v, want y=%.2f", z, hit.Point, ok, want)
			continue
		}
		if w.OverlapHull(Vec3{-1180, hit.Point.Y + 0.05, z}, 16, 72) {
			t.Errorf("bazaar bend blocked at z=%.0f", z)
		}
	}
}

func TestRaycastAndHullSemantics(t *testing.T) {
	m := &MapData{Solids: []Solid{
		{ID: "wood", Kind: "box", Min: Vec3{0, 0, 10}, Max: Vec3{10, 10, 20}, Material: "wood_crate", Penetrable: true, Thickness: 16},
		{ID: "near", Kind: "box", Min: Vec3{0, 0, 4}, Max: Vec3{10, 10, 6}, Material: "stone_wall"},
		{ID: "step18", Kind: "box", Min: Vec3{100, 0, 0}, Max: Vec3{110, 18, 10}, Material: "stone_wall"},
		{ID: "step24", Kind: "box", Min: Vec3{130, 0, 0}, Max: Vec3{140, 24, 10}, Material: "stone_wall"},
		{ID: "ramp", Kind: "ramp", Min: Vec3{0, 0, 100}, Max: Vec3{100, 24, 200}, Axis: "z", YMin: 0, YMax: 24, Material: "sand_floor"},
	}}
	w, err := buildWorld(m)
	if err != nil {
		t.Fatalf("buildWorld: %v", err)
	}
	// Nearest positive hit wins.
	hit, ok := w.Raycast(Vec3{5, 5, -5}, Vec3{0, 0, 1}, 100)
	if !ok || hit.SolidID != "near" || math.Abs(hit.T-9) > 1e-9 {
		t.Errorf("nearest hit = %+v ok=%v, want solid near T=9", hit, ok)
	}
	if hit.Normal != (Vec3{0, 0, -1}) {
		t.Errorf("near hit normal = %+v, want (0,0,-1)", hit.Normal)
	}
	// Branch normal and metadata propagation from the far box.
	hit, ok = w.Raycast(Vec3{5, 5, 25}, Vec3{0, 0, -1}, 100)
	if !ok || hit.SolidID != "wood" || math.Abs(hit.T-5) > 1e-9 || hit.Normal != (Vec3{0, 0, 1}) {
		t.Errorf("wood hit = %+v ok=%v, want wood T=5 normal (0,0,1)", hit, ok)
	}
	if !hit.Penetrable || hit.Thickness != 16 || hit.Material != "wood_crate" {
		t.Errorf("wood metadata = penetrable:%v thickness:%v material:%q", hit.Penetrable, hit.Thickness, hit.Material)
	}
	hit, ok = w.Raycast(Vec3{15, 5, 5}, Vec3{-1, 0, 0}, 100)
	if !ok || hit.SolidID != "near" || math.Abs(hit.T-5) > 1e-9 || hit.Normal != (Vec3{1, 0, 0}) {
		t.Errorf("side hit = %+v ok=%v, want near T=5 normal (1,0,0)", hit, ok)
	}
	// Origin inside a box returns T = 0.
	hit, ok = w.Raycast(Vec3{5, 5, 15}, Vec3{0, 0, 1}, 100)
	if !ok || hit.T != 0 || hit.SolidID != "wood" {
		t.Errorf("inside hit = %+v ok=%v, want wood T=0", hit, ok)
	}
	// Ramp top plane: downward ray at mid-ramp hits y=12 at T=88 with an up/back normal.
	hit, ok = w.Raycast(Vec3{50, 100, 150}, Vec3{0, -1, 0}, 200)
	if !ok || hit.SolidID != "ramp" || math.Abs(hit.Point.Y-12) > 1e-9 || math.Abs(hit.T-88) > 1e-9 {
		t.Errorf("ramp hit = %+v ok=%v, want ramp at y=12 T=88", hit, ok)
	}
	if hit.Normal.Y <= 0 || hit.Normal.Z >= 0 {
		t.Errorf("ramp normal = %+v, want +Y and -Z", hit.Normal)
	}
	// Hull can step onto an 18 u box but not a 24 u one.
	if w.OverlapHull(Vec3{105, 0, 5}, 16, 72) {
		t.Error("18 u step should be climbable")
	}
	if !w.OverlapHull(Vec3{120, 0, 5}, 16, 72) {
		t.Error("24 u block should block the hull")
	}
	// A hull walking on the ramp surface is clear; at grade against its high end is blocked.
	if w.OverlapHull(Vec3{50, 12, 150}, 16, 72) {
		t.Error("hull standing on the ramp surface should be clear")
	}
	if !w.OverlapHull(Vec3{50, 0, 180}, 16, 72) {
		t.Error("hull at grade against the tall ramp end should be blocked")
	}
}

func TestJSONWireKeys(t *testing.T) {
	b, err := json.Marshal(struct {
		Pos  Vec3 `json:"pos"`
		Rect Rect `json:"rect"`
	}{Vec3{1, 2, 3}, Rect{4, 5, 6, 7}})
	if err != nil {
		t.Fatal(err)
	}
	want := `{"pos":{"x":1,"y":2,"z":3},"rect":{"minx":4,"maxx":5,"minz":6,"maxz":7}}`
	if string(b) != want {
		t.Errorf("wire JSON = %s, want %s", b, want)
	}
	m, err := LoadMap(root.MapJSON)
	if err != nil {
		t.Fatal(err)
	}
	out, err := json.Marshal(m)
	if err != nil {
		t.Fatal(err)
	}
	m2, err := LoadMap(out)
	if err != nil {
		t.Fatalf("re-load marshalled map: %v", err)
	}
	if err := m2.Validate(); err != nil {
		t.Errorf("marshalled map no longer validates: %v", err)
	}
}

type gridCell struct {
	x, z, y float64
}

type walkGrid struct {
	cells []gridCell
	index map[[2]int]int
	step  float64
}

func walkableGrid(w *World, step float64) (*walkGrid, error) {
	g := &walkGrid{index: map[[2]int]int{}, step: step}
	for ix := -1700.0; ix <= 1700; ix += step {
		for iz := -1960.0; iz <= 1960; iz += step {
			hit, ok := w.Raycast(Vec3{X: ix, Y: 140, Z: iz}, Vec3{Y: -1}, 400)
			if !ok {
				continue
			}
			y := hit.Point.Y
			if y < -60 || y > 132 {
				continue
			}
			if w.OverlapHull(Vec3{X: ix, Y: y + 0.05, Z: iz}, 16, 72) {
				continue
			}
			key := [2]int{int(math.Round(ix / step)), int(math.Round(iz / step))}
			g.index[key] = len(g.cells)
			g.cells = append(g.cells, gridCell{x: ix, z: iz, y: y})
		}
	}
	return g, nil
}

func (g *walkGrid) reachableFrom(spawns []Spawn) map[int]bool {
	seen := map[int]bool{}
	var queue []int
	for _, sp := range spawns {
		key := [2]int{int(math.Round(sp.Pos.X / g.step)), int(math.Round(sp.Pos.Z / g.step))}
		idx, ok := g.index[key]
		if !ok {
			for dx := -1; dx <= 1 && !ok; dx++ {
				for dz := -1; dz <= 1 && !ok; dz++ {
					idx, ok = g.index[[2]int{key[0] + dx, key[1] + dz}]
				}
			}
		}
		if ok && !seen[idx] {
			seen[idx] = true
			queue = append(queue, idx)
		}
	}
	dirs := [4][2]int{{1, 0}, {-1, 0}, {0, 1}, {0, -1}}
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		cell := g.cells[cur]
		key := [2]int{int(math.Round(cell.x / g.step)), int(math.Round(cell.z / g.step))}
		for _, d := range dirs {
			ni, ok := g.index[[2]int{key[0] + d[0], key[1] + d[1]}]
			if !ok || seen[ni] {
				continue
			}
			next := g.cells[ni]
			if math.Abs(next.y-cell.y) > 18 {
				continue
			}
			seen[ni] = true
			queue = append(queue, ni)
		}
	}
	return seen
}
