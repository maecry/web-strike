package game

import (
	"math"
	"os"
	"testing"
)

func triMeshMap() *MapData {
	// 400x400 floor at y=0, a wall at x=200 (z -100..100), and a 16 u step box
	// (top y=16) at x=-100..-60, z=-100..100.
	tris := []float64{
		// floor (-200..200)
		-200, 0, -200, 200, 0, -200, 200, 0, 200,
		-200, 0, -200, 200, 0, 200, -200, 0, 200,
		// wall at x=200
		200, 0, -100, 200, 120, -100, 200, 120, 100,
		200, 0, -100, 200, 120, 100, 200, 0, 100,
		// step top and front
		-100, 16, -100, -60, 16, -100, -60, 16, 100,
		-100, 16, -100, -60, 16, 100, -100, 16, 100,
		-60, 0, -100, -60, 16, -100, -60, 16, 100,
		-60, 0, -100, -60, 16, 100, -60, 0, 100,
	}
	return &MapData{Version: 1, Name: "brush-arena", Brush: &Brush{Tris: tris}}
}

func TestBrushWorldCollision(t *testing.T) {
	w, err := buildWorld(triMeshMap())
	if err != nil {
		t.Fatalf("buildWorld: %v", err)
	}
	if hit, ok := w.Raycast(Vec3{0, 50, 0}, Vec3{Y: -1}, 200); !ok || math.Abs(hit.Point.Y) > 1e-6 || hit.Normal.Y < 0.9 {
		t.Fatalf("floor raycast = %+v ok=%v", hit, ok)
	}
	if hit, ok := w.Raycast(Vec3{0, 50, 0}, Vec3{X: 1}, 400); !ok || math.Abs(hit.Point.X-200) > 1e-6 || hit.Normal.X > -0.9 {
		t.Fatalf("wall raycast = %+v ok=%v", hit, ok)
	}
	if w.OverlapHull(Vec3{180, 0, 0}, 16, 72) {
		t.Fatal("hull at x=180 should be clear of wall at x=200")
	}
	if !w.OverlapHull(Vec3{190, 0, 0}, 16, 72) {
		t.Fatal("hull at x=190 should overlap wall at x=200")
	}
	if w.OverlapHull(Vec3{-80, 0, 0}, 16, 72) {
		t.Fatal("16 u step should be climbable, not overlapping")
	}
	if !w.hullBlockedAt(Vec3{-80, 8, 0}, 16, 72, 0) {
		t.Fatal("hull intersecting the step volume should be blocked")
	}
	if y, ok := w.groundHeight(Vec3{0, 4, 0}, 4, 16); !ok || math.Abs(y) > 1e-6 {
		t.Fatalf("groundHeight floor = %v ok=%v", y, ok)
	}
	// A jump under a ceiling lower than the standing hull (72 u) must stop at
	// the current feet height, never clamp to ceil-72 below the floor.
	if y, ok := w.groundHeight(Vec3{-80, 20, 0}, 20, 16); !ok || math.Abs(y-16) > 1e-6 {
		t.Fatalf("groundHeight step = %v ok=%v", y, ok)
	}
}

func TestBrushLowCeilingJumpStaysOnFloor(t *testing.T) {
	m := triMeshMap()
	m.Brush.Tris = append(m.Brush.Tris,
		-60, 40, -60, 60, 40, -60, 60, 40, 60,
		-60, 40, -60, 60, 40, 60, -60, 40, 60,
	)
	w, err := buildWorld(m)
	if err != nil {
		t.Fatalf("buildWorld: %v", err)
	}
	st := MoveState{Pos: Vec3{0, 0, 0}, OnGround: true}
	for tick := 1; tick <= 64; tick++ {
		btns := uint32(0)
		if tick == 1 {
			btns = BtnJump
		}
		StepMovement(w, &st, Input{Seq: uint32(tick), Tick: uint32(tick), Buttons: btns}, 250, uint32(tick), TickDT)
		if st.Pos.Y < -1e-6 {
			t.Fatalf("fell below floor at tick %d: pos=%+v vel=%+v", tick, st.Pos, st.Vel)
		}
	}
	if !st.OnGround || math.Abs(st.Pos.Y) > 0.01 {
		t.Errorf("after jump under low ceiling: pos=%+v onGround=%v, want floor y=0 on ground", st.Pos, st.OnGround)
	}
}

func TestBrushEmbeddedHullEscapes(t *testing.T) {
	w, err := buildWorld(triMeshMap())
	if err != nil {
		t.Fatalf("buildWorld: %v", err)
	}
	// Start with the hull 6 u inside the wall at x=200 and push toward it;
	// the nudge must free the hull instead of freezing every later move.
	st := MoveState{Pos: Vec3{190, 0, 0}, OnGround: true}
	for tick := 1; tick <= 16; tick++ {
		StepMovement(w, &st, Input{Seq: uint32(tick), Tick: uint32(tick), Forward: 1, Yaw: -90}, 250, uint32(tick), TickDT)
	}
	if w.hullBlockedAt(st.Pos, 16, 72, StepHeight) {
		t.Fatalf("hull still overlaps the wall at %+v", st.Pos)
	}
	if st.Pos.X > 185 {
		t.Fatalf("embedded hull did not escape: x=%.2f", st.Pos.X)
	}
	if !st.OnGround || math.Abs(st.Pos.Y) > 0.01 {
		t.Errorf("escaped hull left the floor: pos=%+v onGround=%v", st.Pos, st.OnGround)
	}
}

func TestGeneratedSiestaBrushMap(t *testing.T) {
	raw, err := os.ReadFile("../../generated/data/maps/siesta.json")
	if err != nil {
		t.Skip("generated BSP siesta map not present")
	}
	m, err := LoadMap(raw)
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
	if len(w.tris) < 10000 {
		t.Fatalf("brush triangles = %d, want a real BSP world mesh", len(w.tris))
	}
	for _, team := range []string{"raiders", "wardens"} {
		if len(m.Spawns[team]) != 5 {
			t.Fatalf("spawns[%s] = %d, want 5", team, len(m.Spawns[team]))
		}
		buy := m.Buyzones[team]
		for i, sp := range m.Spawns[team] {
			if w.OverlapHull(sp.Pos, 16, 72) {
				t.Errorf("%s spawn %d overlaps geometry at %+v", team, i, sp.Pos)
			}
			hit, ok := w.Raycast(sp.Pos.Add(Vec3{Y: 8}), Vec3{Y: -1}, 40)
			if !ok || math.Abs(hit.Point.Y-sp.Pos.Y) > 2 {
				t.Errorf("%s spawn %d floor = %+v ok=%v, want %.2f", team, i, hit.Point, ok, sp.Pos.Y)
			}
			if !buy.Contains(sp.Pos.X, sp.Pos.Z) {
				t.Errorf("%s spawn %d outside buyzone", team, i)
			}
		}
	}
	for _, key := range []string{"a", "b"} {
		r := m.Bombsites[key]
		hits := 0
		for x := r.MinX + 32; x < r.MaxX-16; x += 64 {
			for z := r.MinZ + 32; z < r.MaxZ-16; z += 64 {
				if hit, ok := w.Raycast(Vec3{x, 400, z}, Vec3{Y: -1}, 800); ok && hit.Point.Y > -200 && hit.Point.Y < 300 {
					hits++
				}
			}
		}
		if hits == 0 {
			t.Errorf("bombsite %s has no floor rays", key)
		}
	}
	t.Logf("brush world: %d triangles, %d cells", len(w.tris), w.cols*w.rows)
}
