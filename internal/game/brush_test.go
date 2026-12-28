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
	if y, ok := w.groundHeight(Vec3{-80, 20, 0}, 20, 16); !ok || math.Abs(y-16) > 1e-6 {
		t.Fatalf("groundHeight step = %v ok=%v", y, ok)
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
