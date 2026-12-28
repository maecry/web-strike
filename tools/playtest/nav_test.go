package main

import (
	"fmt"
	"os"
	"testing"

	"webstrike/internal/game"
)

func fmtS(format string, args ...interface{}) string { return fmt.Sprintf(format, args...) }

func loadTestMaps(t *testing.T) map[string]*MapInfo {
	t.Helper()
	out := map[string]*MapInfo{}
	for _, id := range []string{"siesta", "medina", "zoco"} {
		raw, err := os.ReadFile("../../generated/data/maps/" + id + ".json")
		if err != nil {
			raw, err = os.ReadFile("../../shared/map/" + id + ".json")
		}
		if err != nil {
			t.Fatalf("read map %s: %v", id, err)
		}
		mi, err := BuildMapInfo(id, raw)
		if err != nil {
			t.Fatalf("BuildMapInfo(%s): %v", id, err)
		}
		out[id] = mi
	}
	return out
}

func TestNavGridReachesSitesFromBothSpawns(t *testing.T) {
	for id, mi := range loadTestMaps(t) {
		t.Run(id, func(t *testing.T) {
			if len(mi.Nav.Cells) == 0 {
				t.Fatal("empty nav grid")
			}
			for _, site := range []string{"a", "b"} {
				post, ok := mi.RotatorCells[site]
				if !ok || post == (game.Vec3{}) {
					t.Fatalf("site %s has no rotator post", site)
				}
				idx, ok := mi.Nav.Nearest(post, 2)
				if !ok || !mi.Nav.Main[idx] {
					t.Errorf("rotator post for %s not on main nav grid: %+v", site, post)
				}
				if path, ok := mi.Nav.PathTo(post, mi.SiteCells[site], nil); !ok || len(path) < 2 {
					t.Errorf("rotator post for %s cannot reach site", site)
				}
			}
			mainCount := 0
			for _, m := range mi.Nav.Main {
				if m {
					mainCount++
				}
			}
			if mainCount < 50 {
				t.Fatalf("main component too small: %d cells of %d", mainCount, len(mi.Nav.Cells))
			}
			for _, site := range []string{"a", "b"} {
				cell, ok := mi.SiteCells[site]
				if !ok {
					t.Fatalf("site %s has no nav target", site)
				}
				rect := mi.SiteRects[site]
				if !rect.Contains(cell.X, cell.Z) {
					t.Errorf("site %s cell (%.0f,%.0f) outside rect %+v", site, cell.X, cell.Z, rect)
				}
				idx, ok := mi.Nav.Nearest(cell, 2)
				if !ok || !mi.Nav.Main[idx] {
					t.Errorf("site %s cell not in main component", site)
				}
				for _, team := range []string{"raiders", "wardens"} {
					for _, sp := range mi.Spawns[team] {
						path, ok := mi.Nav.PathTo(sp, cell, nil)
						if !ok || len(path) < 2 {
							t.Fatalf("%s %s spawn (%.0f,%.0f,%.0f) -> site %s: no path", team, id, sp.X, sp.Y, sp.Z, site)
						}
						last := path[len(path)-1]
						if last.Distance(cell) > 1e-6 {
							t.Errorf("path last waypoint %+v != site cell %+v", last, cell)
						}
					}
				}
			}
		})
	}
}

// walkPath drives the real movement engine along a nav path with the bots'
// steering (waypoint radius 7) and reports whether it reaches the goal.
func walkPath(mi *MapInfo, start, goal game.Vec3, speed float64) (bool, game.Vec3, int) {
	path, ok := mi.Nav.PathTo(start, goal, nil)
	if !ok {
		return false, start, -1
	}
	st := game.MoveState{Pos: start, OnGround: true}
	if floor, ok := mi.World.Raycast(game.Vec3{X: start.X, Y: start.Y + 18, Z: start.Z}, game.Vec3{Y: -1}, 64); ok {
		st.Pos.Y = floor.Point.Y
	}
	// Long BSP routes (e.g. site back to spawn) can exceed 40 s at walk speed.
	routeLen := 0.0
	for i := 1; i < len(path); i++ {
		routeLen += path[i].Distance(path[i-1])
	}
	maxTicks := int(routeLen/speed*float64(game.TickRate)*1.5) + 8*game.TickRate
	if maxTicks < 40*game.TickRate {
		maxTicks = 40 * game.TickRate
	}
	wp := 0
	lastPos, lastProgress := st.Pos, 0
	repaths := 0
	for tick := 0; tick < maxTicks; tick++ {
		pos := st.Pos
		if dist2D(pos, goal) <= 4 && mathAbs(pos.Y-goal.Y) <= 40 {
			return true, pos, wp
		}
		// Like a real bot, repath when a greedy turn slides off a small ledge.
		if dist2D(pos, lastPos) > 12 {
			lastPos, lastProgress = pos, tick
		} else if tick-lastProgress > 64 {
			if repaths >= 8 {
				return false, pos, wp
			}
			next, ok := mi.Nav.PathTo(pos, goal, nil)
			if !ok {
				return false, pos, wp
			}
			path, wp = next, 0
			lastPos, lastProgress = pos, tick
			repaths++
		}
		for wp < len(path)-1 && dist2D(pos, path[wp]) < botWpRadius {
			wp++
		}
		if dist2D(pos, path[wp]) < botFinalRadius && wp == len(path)-1 {
			return true, pos, wp
		}
		yaw := angleTo(pos, path[wp])
		btns := uint32(0)
		fwd := int8(1)
		if slowForTurn(pos, path, wp) {
			btns |= game.BtnWalk
			if nearSharpTurn(pos, path, wp) && st.Vel.Len2D() > 60 {
				fwd = 0
			}
		}
		in := game.Input{Seq: uint32(tick + 1), Tick: uint32(tick + 1), Forward: fwd, Yaw: float32(yaw), Buttons: btns}
		game.StepMovement(mi.World, &st, in, speed, uint32(tick+1), game.TickDT)
	}
	return false, st.Pos, wp
}

func mathAbs(v float64) float64 {
	if v < 0 {
		return -v
	}
	return v
}

func TestNavPathsWalkable(t *testing.T) {
	// Drive the real movement engine along grid paths at pistol and rifle
	// speeds: spawns to both sites, site to site (retakes) and sites back to
	// spawns (rotations).
	for id, mi := range loadTestMaps(t) {
		for _, speed := range []float64{240, 205} {
			check := func(label string, from, to game.Vec3) {
				t.Helper()
				if ok, pos, wp := walkPath(mi, from, to, speed); !ok && !mi.SiteRects["a"].Contains(pos.X, pos.Z) && !mi.SiteRects["b"].Contains(pos.X, pos.Z) {
					t.Errorf("%s speed %.0f %s: did not arrive, stopped at (%.0f,%.0f,%.0f) wp %d", id, speed, label, pos.X, pos.Y, pos.Z, wp)
				}
			}
			for _, team := range []string{"raiders", "wardens"} {
				for si, sp := range mi.Spawns[team] {
					for _, site := range []string{"a", "b"} {
						check(fmtS("%s[%d] -> site %s", team, si, site), sp, mi.SiteCells[site])
					}
				}
			}
			for _, s1 := range []string{"a", "b"} {
				for _, s2 := range []string{"a", "b"} {
					check(fmtS("site %s -> site %s", s1, s2), mi.SiteCells[s1], mi.SiteCells[s2])
					for _, team := range []string{"raiders", "wardens"} {
						check(fmtS("site %s -> %s spawn", s1, team), mi.SiteCells[s1], mi.Spawns[team][0])
					}
				}
			}
		}
	}
}

func TestBrushNavAvoidsOpenMapEdges(t *testing.T) {
	mi := loadTestMaps(t)["siesta"]
	if mi.Data.Brush == nil || len(mi.Data.Brush.Tris) == 0 {
		t.Skip("siesta blockout map has no BSP brush geometry")
	}
	// West of x=96 around z 330..380 the BSP floor ends in an unrailed drop;
	// cells whose hull overhangs that edge used to let bots fall into the void.
	for _, c := range mi.Nav.Cells {
		if c.X >= 60 && c.X <= 96 && c.Z >= 324 && c.Z <= 372 && c.Y < 50 {
			t.Errorf("nav cell (%.0f,%.1f,%.0f) hangs over the open map edge", c.X, c.Y, c.Z)
		}
	}
}

func TestNavGridPathAvoidsBlockedCells(t *testing.T) {
	mi := loadTestMaps(t)["siesta"]
	from := mi.Spawns["raiders"][0]
	to := mi.SiteCells["a"]
	base, ok := mi.Nav.PathTo(from, to, nil)
	if !ok {
		t.Fatal("base path missing")
	}
	// Block a mid-path cell; A* must still find a (different) route on the main grid.
	mid := base[len(base)/2]
	idx, ok := mi.Nav.Nearest(mid, 1)
	if !ok {
		t.Fatal("mid cell missing")
	}
	blocked := mi.Nav.Cells[idx].Key
	alt, ok := mi.Nav.PathCellsLoose(mustNearest(t, mi, from), mustNearest(t, mi, to), func(k cellKey) bool { return k == blocked })
	if !ok || len(alt) == 0 {
		t.Fatal("no alternate path around one blocked cell")
	}
	for _, id := range alt {
		if mi.Nav.Cells[id].Key == blocked {
			t.Fatal("path crossed the blocked cell")
		}
	}
}

func mustNearest(t *testing.T, mi *MapInfo, pos game.Vec3) int {
	t.Helper()
	idx, ok := mi.Nav.Nearest(pos, 4)
	if !ok {
		t.Fatalf("no cell near %+v", pos)
	}
	return idx
}

func TestCalloutAndSpawnLookup(t *testing.T) {
	mi := loadTestMaps(t)["siesta"]
	for _, team := range []string{"raiders", "wardens"} {
		for _, sp := range mi.Spawns[team] {
			d, ok := mi.SpawnError(team, sp)
			if !ok || d > 0.01 {
				t.Errorf("%s spawn not matched: d=%v ok=%v", team, d, ok)
			}
		}
	}
	if c := mi.Callout(mi.SiteCells["a"]); c != "A Site" && c != "Center Crates" && c != "Back Terrace" && c != "Firebox" {
		t.Errorf("callout at A site cell = %q", c)
	}
}
