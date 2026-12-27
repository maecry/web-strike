package game

import (
	"fmt"
	"encoding/json"
	"math"
	"os"
	"strings"
	"testing"
)

// mapSpec is the per-map contract checked by the map tests below.
type mapSpec struct {
	name           string
	required       []string // callouts that must be reachable from both spawns
	allReachable   bool     // every callout in the file must be reachable from both spawns
	minSolids      int
	minCover       int
	minProps       int
	maxProps       int // 0 means no upper bound
	minCallouts    int
	maxCallouts    int // 0 means no upper bound
	floors         []tierPoint
	ramps          []tierPoint
	intendedTiers  map[float64]bool
	excludeOffice  map[string]bool // floor ids exempt from intended-tier check
	bombMinWalkFrac float64
}

type tierPoint struct {
	name string
	x, z float64
	want float64
}

var mapSpecs = []mapSpec{
	{
		name: "siesta",
		required: []string{
			"Raider Spawn", "Warden Spawn", "Mid Plaza", "A Site", "B Site", "Window",
			"Catwalk", "Ticket", "Market", "Bazaar", "Rambla", "Long Doors", "Mid Doors", "Center Crates",
		},
		minSolids:       60,
		minCover:        0,
		minProps:        30,
		minCallouts:     14,
		floors:          siestaFloorTiers,
		ramps:           siestaRampTiers,
		intendedTiers:   intendedTiers,
		excludeOffice:   map[string]bool{"floor_a_terrace": true},
		bombMinWalkFrac: 0.6,
	},
	{
		name: "medina",
		required: []string{
			"Raider Spawn", "Warden Spawn", "Plaza", "Escalera", "Mirador", "Souk", "Arco",
			"Aljibe", "Pasaje", "B Site", "Terraza", "A Site", "Riad",
		},
		allReachable: true,
		minSolids:    100,
		minCover:     25,
		minProps:     25,
		maxProps:     35,
		minCallouts:  10,
		maxCallouts:  14,
		floors: []tierPoint{
			{"Raider Spawn", 0, 1400, 96},
			{"Escalera Landing", 0, 970, 48},
			{"Plaza", 0, 300, 0},
			{"Mirador", 0, -900, 48},
			{"Warden Spawn", 0, -1540, 32},
			{"Pasaje", -880, -1400, 24},
			{"Souk", -1200, 700, 0},
			{"B Site", -1200, -800, 0},
			{"Aljibe", -480, -400, -32},
			{"A Site", 850, -900, 64},
			{"Riad", 1350, -1300, 112},
			{"Arco", 1200, 1500, 16},
			{"Terraza", 1100, 200, 48},
			{"B Site step high", -900, -1056, 16},
			{"B Site step low", -900, -1032, 8},
		},
		ramps: []tierPoint{
			{"Escalera upper ramp", 0, 1150, 72},
			{"Escalera lower ramp", 0, 770, 24},
			{"Plaza to Mirador ramp", 0, -540, 24},
			{"Mirador to A ramp", 560, -820, 56},
			{"Warden to Mirador ramp", 0, -1170, 40},
			{"Warden to Pasaje ramp", -600, -1450, 28},
			{"Raider to Souk ramp", -800, 1390, 48},
			{"B to Aljibe ramp", -720, -440, -16},
			{"Aljibe to Plaza ramp", -392, -80, -16},
			{"A to Riad ramp", 1090, -1000, 88},
			{"Raider to Arco ramp", 800, 1520, 56},
			{"Arco to Terraza ramp", 1240, 940, 32},
			{"Terraza to A ramp", 1240, -190, 56},
		},
		intendedTiers: map[float64]bool{
			-32: true, 0: true, 8: true, 16: true, 24: true, 32: true, 48: true, 64: true, 96: true, 112: true,
		},
		bombMinWalkFrac: 0.6,
	},
	{
		name: "zoco",
		required: []string{
			"Raider Spawn", "Warden Spawn", "Zoco", "Alameda", "Pasarela", "Horno", "Callejón",
			"Patio", "Mirador", "A Site", "Pozo", "Balcón", "B Site", "Pila",
		},
		allReachable: true,
		minSolids:    100,
		minCover:     25,
		minProps:     25,
		maxProps:     35,
		minCallouts:  10,
		maxCallouts:  14,
		floors: []tierPoint{
			{"Raider Spawn", 0, 1500, 0},
			{"Zoco Lower Bend", -600, 760, 16},
			{"Zoco Arcade", -700, 80, 32},
			{"Zoco Upper Lane", -700, -640, 48},
			{"Alameda", 180, 400, 48},
			{"Pasarela", 100, -400, 48},
			{"Callejón", -20, -1350, 96},
			{"Warden Spawn", 420, -1480, 112},
			{"Patio", 900, -1440, 112},
			{"Mirador", 960, -1000, 112},
			{"Horno", 640, -220, 64},
			{"Horno step one", 780, -220, 80},
			{"Horno step two", 820, -220, 96},
			{"A Site", 1150, -150, 96},
			{"Pozo", 960, 400, -16},
			{"Balcón", 1620, 200, 128},
			{"B Site", -400, -1150, 96},
			{"B Platform", -820, -1480, 128},
		},
		ramps: []tierPoint{
			{"Zoco South ramp", -520, 1080, 8},
			{"Zoco Bend ramp", -680, 460, 24},
			{"Zoco Arcade ramp", -640, -140, 40},
			{"Zoco to B ramp", -640, -860, 72},
			{"Raider to Alameda ramp", 240, 1080, 24},
			{"Callejón to Pasarela ramp", -20, -950, 72},
			{"Mirador to A ramp", 1000, -690, 104},
			{"Pasarela to Horno ramp", 520, -220, 56},
			{"A to Pozo ramp", 1160, 390, 40},
			{"A to Balcón ramp", 1320, -180, 112},
		},
		intendedTiers: map[float64]bool{
			-16: true, 0: true, 8: true, 16: true, 24: true, 32: true, 40: true, 48: true, 56: true, 64: true,
			72: true, 80: true, 96: true, 104: true, 112: true, 128: true,
		},
		bombMinWalkFrac: 0.6,
	},
}

// siestaFloorTiers and siestaRampTiers mirror world_test.go's elevation table.
var siestaFloorTiers = []tierPoint{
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
}

var siestaRampTiers = []tierPoint{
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
}

func loadMapFile(t *testing.T, name string) (*MapData, *World) {
	t.Helper()
	raw, err := os.ReadFile("../../shared/map/" + name + ".json")
	if err != nil {
		t.Fatalf("read map %s: %v", name, err)
	}
	m, err := LoadMap(raw)
	if err != nil {
		t.Fatalf("LoadMap %s: %v", name, err)
	}
	if err := m.Validate(); err != nil {
		t.Fatalf("Validate %s: %v", name, err)
	}
	w, err := NewWorld(m)
	if err != nil {
		t.Fatalf("NewWorld %s: %v", name, err)
	}
	return m, w
}

func TestAllMapsContract(t *testing.T) {
	for _, spec := range mapSpecs {
		t.Run(spec.name, func(t *testing.T) {
			m, w := loadMapFile(t, spec.name)
			if m.Name != spec.name {
				t.Fatalf("name = %q, want %q", m.Name, spec.name)
			}
			// 5 spawns per team, each clear, on the floor and inside its buyzone.
			for _, team := range []string{"raiders", "wardens"} {
				spawns := m.Spawns[team]
				if len(spawns) != 5 {
					t.Errorf("spawns[%s] = %d, want 5", team, len(spawns))
				}
				buy, ok := m.Buyzones[team]
				if !ok || !buy.ValidRect() {
					t.Errorf("buyzone %s missing or invalid", team)
				}
				for i, sp := range spawns {
					if w.OverlapHull(sp.Pos, 16, 72) {
						t.Errorf("%s spawn %d at %+v overlaps a solid", team, i, sp.Pos)
					}
					for _, s := range m.Solids {
						if sp.Pos.X > s.Min.X && sp.Pos.X < s.Max.X &&
							sp.Pos.Z > s.Min.Z && sp.Pos.Z < s.Max.Z &&
							sp.Pos.Y+72 > s.Min.Y && sp.Pos.Y < s.Max.Y {
							t.Errorf("%s spawn %d at %+v intersects solid %q", team, i, sp.Pos, s.ID)
						}
					}
					hit, ok := w.Raycast(sp.Pos.Add(Vec3{Y: 8}), Vec3{Y: -1}, 32)
					if !ok || math.Abs(hit.Point.Y-sp.Pos.Y) > 2 {
						t.Errorf("%s spawn %d at %+v not on floor (hit %+v ok=%v)", team, i, sp.Pos, hit, ok)
					}
					if ok && !buy.Contains(sp.Pos.X, sp.Pos.Z) {
						t.Errorf("%s spawn %d at %+v outside buyzone %+v", team, i, sp.Pos, buy)
					}
				}
			}
			// Bombsites exist and their floor area is mostly walkable.
			sites := map[string]float64{"a": 0, "b": 0}
			for _, key := range []string{"a", "b"} {
				r, ok := m.Bombsites[key]
				if !ok || !r.ValidRect() {
					t.Errorf("bombsite %s missing or invalid", key)
					continue
				}
				total, walk := 0, 0
				for x := r.MinX + 32; x < r.MaxX-16; x += 64 {
					for z := r.MinZ + 32; z < r.MaxZ-16; z += 64 {
						total++
						hit, ok := w.Raycast(Vec3{X: x, Y: 200, Z: z}, Vec3{Y: -1}, 480)
						if !ok {
							continue
						}
						y := hit.Point.Y
						if y < -60 || y > 132 {
							continue
						}
						if !w.OverlapHull(Vec3{X: x, Y: y + 0.05, Z: z}, 16, 72) {
							walk++
						}
					}
				}
				frac := 0.0
				if total > 0 {
					frac = float64(walk) / float64(total)
				}
				sites[key] = frac
				if frac < spec.bombMinWalkFrac {
					t.Errorf("bombsite %q walkable fraction = %.2f (%d/%d), want >= %.2f", key, frac, walk, total, spec.bombMinWalkFrac)
				}
			}
			// Callout names.
			have := map[string]bool{}
			calloutRects := map[string]Rect{}
			for _, c := range m.Callouts {
				have[c.Name] = true
				calloutRects[c.Name] = c.Rect
			}
			for _, name := range spec.required {
				if !have[name] {
					t.Errorf("missing required callout %q", name)
				}
			}
			if len(m.Callouts) < spec.minCallouts || (spec.maxCallouts > 0 && len(m.Callouts) > spec.maxCallouts) {
				t.Errorf("callouts = %d, want %d..%d", len(m.Callouts), spec.minCallouts, spec.maxCallouts)
			}
			// Size budgets.
			if len(m.Solids) < spec.minSolids {
				t.Errorf("solids = %d, want >= %d", len(m.Solids), spec.minSolids)
			}
			cover := 0
			for _, s := range m.Solids {
				if strings.HasPrefix(s.ID, "cover_") {
					cover++
				}
			}
			if cover < spec.minCover {
				t.Errorf("cover solids = %d, want >= %d", cover, spec.minCover)
			}
			if len(m.Props) < spec.minProps || (spec.maxProps > 0 && len(m.Props) > spec.maxProps) {
				t.Errorf("props = %d, want %d..%d", len(m.Props), spec.minProps, spec.maxProps)
			}
			// Every prop is a supported kind with a manifest material.
			validMats := map[string]bool{
				"sand_floor": true, "cobble_floor": true, "sand_wall": true, "plaster_wall": true,
				"stone_wall": true, "terracotta": true, "wood_door": true, "wood_crate": true,
				"metal": true, "shutter": true, "dark_stone": true, "awning": true,
			}
			for i, s := range m.Solids {
				if !validMats[s.Material] {
					t.Errorf("solid %d %q has unsupported material %q", i, s.ID, s.Material)
				}
			}
			for i, raw := range m.Props {
				var p struct {
					Kind     string     `json:"kind"`
					Min      [3]float64 `json:"min"`
					Max      [3]float64 `json:"max"`
					Material string     `json:"material"`
				}
				if err := json.Unmarshal(raw, &p); err != nil {
					t.Errorf("prop %d invalid JSON: %v", i, err)
					continue
				}
				switch p.Kind {
				case "awning", "roof", "arch", "balcony", "crate", "palm", "lamp", "panel", "well":
				default:
					t.Errorf("prop %d has unsupported kind %q", i, p.Kind)
				}
				if !validMats[p.Material] {
					t.Errorf("prop %d has unsupported material %q", i, p.Material)
				}
				if p.Min[0] >= p.Max[0] || p.Min[1] >= p.Max[1] || p.Min[2] >= p.Max[2] {
					t.Errorf("prop %d has invalid bounds %v..%v", i, p.Min, p.Max)
				}
			}
			// Connectivity from both spawns to both bombsites, required callouts and (if requested) all callouts.
			grid, err := walkableGrid(w, 32)
			if err != nil {
				t.Fatalf("walkableGrid: %v", err)
			}
			for _, team := range []string{"raiders", "wardens"} {
				reached := grid.reachableFrom(m.Spawns[team])
				if len(reached) == 0 {
					t.Fatalf("%s: no reachable cells", team)
				}
				reachableIn := func(r Rect) bool {
					for idx := range reached {
						c := grid.cells[idx]
						if r.Contains(c.x, c.z) {
							return true
						}
					}
					return false
				}
				for _, key := range []string{"a", "b"} {
					if r, ok := m.Bombsites[key]; ok && !reachableIn(r) {
						t.Errorf("%s: bombsite %q has no reachable cell", team, key)
					}
				}
				check := spec.required
				if spec.allReachable {
					check = nil
					for _, c := range m.Callouts {
						check = append(check, c.Name)
					}
				}
				for _, name := range check {
					r, ok := calloutRects[name]
					if !ok {
						continue
					}
					if !reachableIn(r) {
						t.Errorf("%s: callout %q has no reachable cell", team, name)
					}
				}
			}
			// Intended elevation tiers at representative floor and ramp points.
			floor := func(x, z float64) (float64, bool) {
				hit, ok := w.Raycast(Vec3{X: x, Y: 140, Z: z}, Vec3{Y: -1}, 400)
				if !ok {
					return 0, false
				}
				return hit.Point.Y, true
			}
			for _, p := range spec.floors {
				got, ok := floor(p.x, p.z)
				if !ok || math.Abs(got-p.want) > 0.01 {
					t.Errorf("%s floor at (%.0f,%.0f) = %.2f ok=%v, want %.0f", p.name, p.x, p.z, got, ok, p.want)
				}
			}
			for _, p := range spec.ramps {
				got, ok := floor(p.x, p.z)
				if !ok || math.Abs(got-p.want) > 0.5 {
					t.Errorf("%s ramp at (%.0f,%.0f) = %.2f ok=%v, want ~%.0f", p.name, p.x, p.z, got, ok, p.want)
				}
			}
			// Every floor solid top is on an intended tier; every ramp end too and grade <= 24%.
			for _, s := range m.Solids {
				if s.Kind == "ramp" {
					for _, y := range []float64{s.YMin, s.YMax} {
						if !spec.intendedTiers[y] {
							t.Errorf("ramp %s ends at unintended height %.1f", s.ID, y)
						}
					}
					run := s.Max.Z - s.Min.Z
					if s.Axis == "x" {
						run = s.Max.X - s.Min.X
					}
					grade := math.Abs(s.YMax-s.YMin) / run
					if grade > 0.24+1e-9 {
						t.Errorf("ramp %s grade = %.1f%%, want <= 24%%", s.ID, grade*100)
					}
					lo, hi := math.Min(s.YMin, s.YMax), math.Max(s.YMin, s.YMax)
					if lo < -128 || hi > 128 {
						t.Errorf("ramp %s y %.1f..%.1f outside -128..128", s.ID, lo, hi)
					}
					continue
				}
				if strings.HasPrefix(s.ID, "floor_") && !spec.excludeOffice[s.ID] && !spec.intendedTiers[s.Max.Y] {
					t.Errorf("floor %s top = %.1f is not an intended tier", s.ID, s.Max.Y)
				}
			}
		})
	}
}

// ValidRect exposes rect validity for tests.
func (r Rect) ValidRect() bool { return r.valid() }

// TestNewMapWalkRoutes steers the real movement sim through each new map's lanes,
// ramps and cover to prove players can physically walk from both spawns to both sites.
func TestNewMapWalkRoutes(t *testing.T) {
	routes := map[string][]routeSpec{
		"medina": {
			{name: "Raider to B via Souk", team: "raiders", weaponSpeed: 250, waypoints: []Vec3{
				{X: -350, Z: 1460}, {X: -800, Z: 1460}, {X: -1200, Z: 1390}, {X: -1200, Z: 600},
				{X: -1200, Z: -150}, {X: -1200, Z: -500},
			}},
			{name: "Raider to A via Arco and Terraza", team: "raiders", weaponSpeed: 250, waypoints: []Vec3{
				{X: 300, Z: 1520}, {X: 800, Z: 1520}, {X: 1240, Z: 1500}, {X: 1240, Z: 1300},
				{X: 1240, Z: 1000}, {X: 1150, Z: 560}, {X: 1150, Z: 400}, {X: 1150, Z: 200},
				{X: 1240, Z: 0}, {X: 1240, Z: -300}, {X: 1240, Z: -480},
			}},
			{name: "Warden to B via Pasaje steps", team: "wardens", weaponSpeed: 250, waypoints: []Vec3{
				{X: -300, Z: -1450}, {X: -600, Z: -1450}, {X: -880, Z: -1450}, {X: -900, Z: -1060},
				{X: -900, Z: -900}, {X: -1240, Z: -620},
			}},
			{name: "Warden to A via Mirador", team: "wardens", weaponSpeed: 250, waypoints: []Vec3{
				{X: 0, Z: -1170}, {X: 0, Z: -900}, {X: 300, Z: -820}, {X: 560, Z: -820},
				{X: 800, Z: -820}, {X: 1000, Z: -800},
			}},
		},
		"zoco": {
			{name: "Raider to B via Zoco", team: "raiders", weaponSpeed: 250, waypoints: []Vec3{
				{X: -520, Z: 1300}, {X: -520, Z: 1200}, {X: -520, Z: 940}, {X: -620, Z: 760},
				{X: -680, Z: 460}, {X: -640, Z: 120}, {X: -640, Z: -140}, {X: -640, Z: -520},
				{X: -640, Z: -860}, {X: -640, Z: -1060}, {X: -500, Z: -1150},
			}},
			{name: "Raider to A via Alameda and Horno", team: "raiders", weaponSpeed: 250, waypoints: []Vec3{
				{X: 240, Z: 1300}, {X: 240, Z: 940}, {X: 180, Z: 500}, {X: 200, Z: 0},
				{X: 300, Z: -220}, {X: 500, Z: -220}, {X: 660, Z: -220}, {X: 780, Z: -220},
				{X: 900, Z: -150}, {X: 1200, Z: -150},
			}},
			{name: "Warden to A via Patio and Mirador", team: "wardens", weaponSpeed: 250, waypoints: []Vec3{
				{X: 650, Z: -1330}, {X: 820, Z: -1330}, {X: 1040, Z: -1320}, {X: 1040, Z: -1100},
				{X: 1040, Z: -1000}, {X: 1040, Z: -700}, {X: 1040, Z: -480},
			}},
			{name: "Alameda to B via Callejon", team: "raiders", weaponSpeed: 250, waypoints: []Vec3{
				{X: 240, Z: 1300}, {X: 240, Z: 940}, {X: 180, Z: 500}, {X: 200, Z: 0}, {X: 0, Z: -400}, {X: -20, Z: -700},
				{X: -20, Z: -950}, {X: -20, Z: -1150}, {X: -20, Z: -1350}, {X: -60, Z: -1350}, {X: -180, Z: -1350}, {X: -180, Z: -1180}, {X: -300, Z: -1180},
			}},
		},
	}
	for name, specs := range routes {
		t.Run(name, func(t *testing.T) {
			m, w := loadMapFile(t, name)
			for _, r := range specs {
				t.Run(r.name, func(t *testing.T) {
					got, arrived, st := runRoute(m, w, r)
					if !arrived {
						t.Fatalf("did not arrive within %.0f s (stopped at %+v)", routeMaxTicks*TickDT, st.Pos)
					}
					t.Logf("%s: %.2f s", r.name, got)
				})
			}
		})
	}
}

// walkProbe drives the real movement sim forward from start for ticks ticks and
// returns the final feet position, OnGround and the lowest feet height reached.
func walkProbe(w *World, start Vec3, yaw float32, ticks int) (Vec3, bool, float64) {
	st := MoveState{Pos: start, OnGround: true}
	// A hull on a ramp stands on the highest ramp surface under its footprint,
	// not on the centre-line raycast height used by the walkable grid.
	if floor, ok := w.groundHeight(st.Pos, st.Pos.Y+18, PlayerHalfWidth); ok && math.Abs(floor-st.Pos.Y) <= 18 {
		st.Pos.Y = floor
	}
	minY := st.Pos.Y
	for tick := 0; tick < ticks; tick++ {
		in := Input{Seq: uint32(tick), Tick: uint32(tick), Forward: 1, Yaw: yaw}
		StepMovement(w, &st, in, 250, uint32(tick), TickDT)
		if st.Pos.Y < minY {
			minY = st.Pos.Y
		}
	}
	return st.Pos, st.OnGround, minY
}

func assertSupported(t *testing.T, w *World, label string, pos Vec3, onGround bool) {
	t.Helper()
	floor, ok := w.groundHeight(pos, pos.Y+1, PlayerHalfWidth)
	if !onGround || !ok || math.Abs(floor-pos.Y) > 2 {
		t.Errorf("%s: ended unsupported at %+v (onGround=%v floor=%.1f ok=%v)", label, pos, onGround, floor, ok)
	}
}

// TestZocoPozoEdgeAndASouthGuarded is the regression for the under-Balcón void
// and the unguarded A south edge drop: walking east off Pozo or south off A
// (outside the ramp) must stay on supported floor, and the ramp must still work.
func TestZocoPozoEdgeAndASouthGuarded(t *testing.T) {
	_, w := loadMapFile(t, "zoco")
	const pozoY = -16.0
	for _, z := range []float64{180, 280, 380, 480, 580, 640} {
		label := fmt.Sprintf("Pozo east edge z=%.0f", z)
		pos, onGround, minY := walkProbe(w, Vec3{X: 1300, Y: pozoY, Z: z}, -90, 160)
		if minY < pozoY-1.5 {
			t.Errorf("%s: fell to y=%.1f (below Pozo floor %.1f), ended at %+v", label, minY, pozoY, pos)
		}
		if math.Abs(pos.Y-pozoY) > 1.5 || pos.X > 1396 {
			t.Errorf("%s: ended at %+v, want blocked on Pozo floor near x<=1396", label, pos)
		}
		assertSupported(t, w, label, pos, onGround)
	}
	const aY = 96.0
	for _, x := range []float64{860, 960, 1340, 1440} {
		label := fmt.Sprintf("A south edge x=%.0f", x)
		pos, onGround, minY := walkProbe(w, Vec3{X: x, Y: aY, Z: 90}, 180, 160)
		if minY < aY-0.5 {
			t.Errorf("%s: dropped to y=%.1f, want guarded on A (%.0f)", label, minY, aY)
		}
		if math.Abs(pos.Y-aY) > 1 || pos.Z > 118 {
			t.Errorf("%s: ended at %+v, want blocked on A near z<=118", label, pos)
		}
		assertSupported(t, w, label, pos, onGround)
	}
	// The intended ramp must still carry a hull down into Pozo.
	pos, onGround, minY := walkProbe(w, Vec3{X: 1160, Y: aY, Z: 90}, 180, 200)
	if minY < pozoY-1.5 {
		t.Errorf("A to Pozo ramp: dropped to y=%.1f below Pozo floor", minY)
	}
	if pos.Y > -10 || pos.Z < 300 {
		t.Errorf("A to Pozo ramp: ended at %+v, want descended into Pozo", pos)
	}
	assertSupported(t, w, "A to Pozo ramp", pos, onGround)
}

// TestReachableEdgesStaySupported probes every reachable walkable-grid cell that
// borders a missing neighbour or a >18 u drop: walking straight off that edge
// with the real movement sim must never fall into a void or below the lowest
// floor tier, and must end supported on a floor.
func TestReachableEdgesStaySupported(t *testing.T) {
	dirs := []struct {
		dx, dz int
		yaw    float32
	}{
		{0, -1, 0}, {0, 1, 180}, {1, 0, -90}, {-1, 0, 90},
	}
	for _, spec := range mapSpecs {
		t.Run(spec.name, func(t *testing.T) {
			_, w := loadMapFile(t, spec.name)
			grid, err := walkableGrid(w, 32)
			if err != nil {
				t.Fatalf("walkableGrid: %v", err)
			}
			reached := map[int]bool{}
			m := w.Map()
			for _, team := range []string{"raiders", "wardens"} {
				for idx := range grid.reachableFrom(m.Spawns[team]) {
					reached[idx] = true
				}
			}
			minFloor := math.Inf(1)
			for _, p := range spec.floors {
				minFloor = math.Min(minFloor, p.want)
			}
			minFloor -= 2
			probes := 0
			for idx := range reached {
				c := grid.cells[idx]
				key := [2]int{int(math.Round(c.x / grid.step)), int(math.Round(c.z / grid.step))}
				for _, d := range dirs {
					nidx, ok := grid.index[[2]int{key[0] + d.dx, key[1] + d.dz}]
					if ok && grid.cells[nidx].y >= c.y-18 {
						continue // normal connected edge (floor, step or ramp)
					}
					probes++
					label := fmt.Sprintf("edge (%0.f,%.0f,y=%.1f) dir (%d,%d)", c.x, c.z, c.y, d.dx, d.dz)
					pos, onGround, minY := walkProbe(w, Vec3{X: c.x, Y: c.y, Z: c.z}, d.yaw, 96)
					if minY < minFloor-1 {
						t.Errorf("%s: fell into void to y=%.1f (min floor %.1f), ended at %+v", label, minY, minFloor+2, pos)
						continue
					}
					assertSupported(t, w, label, pos, onGround)
				}
			}
			t.Logf("%d reachable cells, %d edge probes", len(reached), probes)
		})
	}
}
