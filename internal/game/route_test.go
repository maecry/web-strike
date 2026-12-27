package game

import (
	"math"
	"testing"
)

// routeSpec is a waypoint-steered route with the blade (weapon speed 250).
// Waypoints are XZ positions (Y is ignored: the floor is followed by the
// movement engine) and the last waypoint is the target point, which must lie
// inside targetCallout.
type routeSpec struct {
	name          string
	team          string
	weaponSpeed   float64
	want          float64 // target time in seconds
	targetCallout string
	waypoints     []Vec3
}

const routeTolerance = 1.0
const routeArriveRadius = 20.0
const routeWaypointRadius = 24.0
const routeMaxTicks = 20 * TickRate

func siestaRoutes() []routeSpec {
	return []routeSpec{
		{
			name: "Raider to A via Long", team: "raiders", weaponSpeed: 250, want: 12.0, targetCallout: "A Site",
			waypoints: []Vec3{
				{X: 650, Z: 1325},
				{X: 700, Z: 985},
				{X: 1040, Z: 820},
				{X: 1100, Z: -840},
			},
		},
		{
			name: "Raider to A via Catwalk", team: "raiders", weaponSpeed: 250, want: 11.0, targetCallout: "A Site",
			waypoints: []Vec3{
				{X: 0, Z: 1325},
				{X: 0, Z: 985},
				{X: 0, Z: 860},
				{X: 0, Z: 150},
				{X: 150, Z: -30},
				{X: 450, Z: -60},
				{X: 740, Z: -210},
				{X: 740, Z: -400},
				{X: 740, Z: -600},
				{X: 740, Z: -800},
				{X: 740, Z: -840},
			},
		},
		{
			name: "Raider to B via Bazaar", team: "raiders", weaponSpeed: 250, want: 10.0, targetCallout: "B Site",
			waypoints: []Vec3{
				{X: -625, Z: 1325},
				{X: -625, Z: 985},
				{X: -1050, Z: 620},
				{X: -1285, Z: -240},
				{X: -1250, Z: -570},
			},
		},
		{
			name: "Raider to Mid Doors", team: "raiders", weaponSpeed: 250, want: 3.5, targetCallout: "Mid Doors",
			waypoints: []Vec3{
				{X: 0, Z: 1325},
				{X: 0, Z: 985},
				{X: 0, Z: 760},
			},
		},
		{
			name: "Warden to A", team: "wardens", weaponSpeed: 250, want: 4.0, targetCallout: "A Site",
			waypoints: []Vec3{
				{X: 540, Z: -1790},
				{X: 830, Z: -1790},
				{X: 830, Z: -1430},
			},
		},
		{
			name: "Warden to B", team: "wardens", weaponSpeed: 250, want: 4.0, targetCallout: "B Site",
			waypoints: []Vec3{
				{X: -900, Z: -1490},
				{X: -900, Z: -1410},
			},
		},
		{
			name: "Warden to Window", team: "wardens", weaponSpeed: 250, want: 3.0, targetCallout: "Window",
			waypoints: []Vec3{
				{X: 150, Z: -1560},
				{X: 150, Z: -1150},
			},
		},
	}
}

// runRoute steers a simulated player through waypoints with Forward=1 and
// returns the time in seconds when the final waypoint is reached (within
// routeArriveRadius) and whether it arrived.
func runRoute(m *MapData, w *World, r routeSpec) (float64, bool, MoveState) {
	sp := m.Spawns[r.team][0].Pos
	st := MoveState{Pos: Vec3{X: sp.X, Y: sp.Y, Z: sp.Z}, OnGround: true}
	wp := 0
	for tick := 0; tick < routeMaxTicks; tick++ {
		for wp < len(r.waypoints)-1 {
			dx := r.waypoints[wp].X - st.Pos.X
			dz := r.waypoints[wp].Z - st.Pos.Z
			if math.Hypot(dx, dz) <= routeWaypointRadius {
				wp++
			} else {
				break
			}
		}
		target := r.waypoints[len(r.waypoints)-1]
		dx := target.X - st.Pos.X
		dz := target.Z - st.Pos.Z
		if math.Hypot(dx, dz) <= routeArriveRadius {
			return float64(tick) * TickDT, true, st
		}
		dirX := r.waypoints[wp].X - st.Pos.X
		dirZ := r.waypoints[wp].Z - st.Pos.Z
		yaw := math.Atan2(-dirX, -dirZ) * 180 / math.Pi
		in := Input{Seq: uint32(tick), Tick: uint32(tick), Forward: 1, Yaw: float32(yaw)}
		StepMovement(w, &st, in, r.weaponSpeed, uint32(tick), TickDT)
	}
	return float64(routeMaxTicks) * TickDT, false, st
}

func TestRouteTimings(t *testing.T) {
	m, w := loadSiesta(t)
	callouts := map[string]Rect{}
	for _, c := range m.Callouts {
		callouts[c.Name] = c.Rect
	}
	for _, r := range siestaRoutes() {
		t.Run(r.name, func(t *testing.T) {
			target := r.waypoints[len(r.waypoints)-1]
			rect, ok := callouts[r.targetCallout]
			if !ok {
				t.Fatalf("unknown callout %q", r.targetCallout)
			}
			if !rect.Contains(target.X, target.Z) {
				t.Fatalf("target (%.0f,%.0f) is outside callout %q", target.X, target.Z, r.targetCallout)
			}
			got, arrived, st := runRoute(m, w, r)
			if !arrived {
				t.Fatalf("did not arrive within %.0f s (stopped at %+v)", float64(routeMaxTicks)*TickDT, st.Pos)
			}
			t.Logf("%s: %.2f s (want %.1f +/- %.1f)", r.name, got, r.want, routeTolerance)
			if math.Abs(got-r.want) > routeTolerance {
				t.Errorf("time = %.2f s, want %.1f +/- %.1f", got, r.want, routeTolerance)
			}
		})
	}
}

func firstBlockingSolid(w *World, pos Vec3) string {
	id := ""
	hw, h := PlayerHalfWidth, StandHeight
	minX, maxX := pos.X-hw, pos.X+hw
	minZ, maxZ := pos.Z-hw, pos.Z+hw
	w.eachNear(minX, maxX, minZ, maxZ, func(s *Solid) {
		if id != "" {
			return
		}
		if maxX <= s.Min.X+insideEp || minX >= s.Max.X-insideEp ||
			maxZ <= s.Min.Z+insideEp || minZ >= s.Max.Z-insideEp {
			return
		}
		if s.Kind == "ramp" {
			x0, x1 := math.Max(minX, s.Min.X), math.Min(maxX, s.Max.X)
			z0, z1 := math.Max(minZ, s.Min.Z), math.Min(maxZ, s.Max.Z)
			if rampTopInRect(s, x0, x1, z0, z1) > pos.Y+StepHeight+insideEp {
				id = s.ID
			}
			return
		}
		if s.Max.Y > pos.Y+StepHeight+insideEp && s.Min.Y < pos.Y+h-insideEp {
			id = s.ID
		}
	})
	return id
}

// TestRouteSegmentsClear samples every waypoint segment of every route and
// asserts the 32x72 player hull fits at the local floor height and does not
// pass through any blocking solid above step height.
func TestRouteSegmentsClear(t *testing.T) {
	m, w := loadSiesta(t)
	for _, r := range siestaRoutes() {
		t.Run(r.name, func(t *testing.T) {
			sp := m.Spawns[r.team][0].Pos
			points := append([]Vec3{{X: sp.X, Z: sp.Z}}, r.waypoints...)
			for i := 0; i+1 < len(points); i++ {
				a, b := points[i], points[i+1]
				dx, dz := b.X-a.X, b.Z-a.Z
				segLen := math.Hypot(dx, dz)
				steps := int(math.Ceil(segLen / 8.0))
				if steps < 1 {
					steps = 1
				}
				for s := 0; s <= steps; s++ {
					f := float64(s) / float64(steps)
					x, z := a.X+dx*f, a.Z+dz*f
					hit, ok := w.Raycast(Vec3{X: x, Y: 140, Z: z}, Vec3{Y: -1}, 400)
					if !ok {
						t.Errorf("seg %d sample (%.1f,%.1f): no floor", i, x, z)
						continue
					}
					if hit.Point.Y < -60 || hit.Point.Y > 130 {
						t.Errorf("seg %d sample (%.1f,%.1f): top surface y=%.1f is not a walkable floor (hit %s)", i, x, z, hit.Point.Y, hit.SolidID)
						continue
					}
					if w.hullBlockedAt(Vec3{X: x, Y: hit.Point.Y + 0.05, Z: z}, PlayerHalfWidth, StandHeight, StepHeight) {
						t.Errorf("seg %d sample (%.1f,%.1f,y=%.1f): hull is blocked by solid %q above step height", i, x, z, hit.Point.Y, firstBlockingSolid(w, Vec3{X: x, Y: hit.Point.Y + 0.05, Z: z}))
						break
					}
				}
			}
		})
	}
}
