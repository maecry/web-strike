package main

import (
	"math"
	"testing"

	"webstrike/internal/game"
)

func TestOverlapSolidsDetectsWallAndClearSpawns(t *testing.T) {
	mi := loadTestMaps(t)["siesta"]
	for _, team := range []string{"raiders", "wardens"} {
		for _, sp := range mi.Spawns[team] {
			if ids := OverlapSolids(mi.World, sp, game.PlayerHalfWidth, game.HullHeight(0), 1.5); len(ids) != 0 {
				t.Errorf("%s spawn %+v overlaps solids %v", team, sp, ids)
			}
		}
	}
	for i := range mi.Data.Solids {
		s := &mi.Data.Solids[i]
		if s.Kind != "box" || s.Max.Y-s.Min.Y < 100 || s.Max.X-s.Min.X < 80 || s.Max.Z-s.Min.Z < 80 {
			continue
		}
		pos := game.Vec3{X: (s.Min.X + s.Max.X) / 2, Y: s.Min.Y, Z: (s.Min.Z + s.Max.Z) / 2}
		ids := OverlapSolids(mi.World, pos, game.PlayerHalfWidth, game.HullHeight(0), 1.5)
		found := false
		for _, id := range ids {
			if id == s.ID {
				found = true
			}
		}
		if !found {
			t.Fatalf("solid %s at centre %+v not reported (got %v)", s.ID, pos, ids)
		}
		return
	}
	t.Fatal("no suitable box solid found in siesta")
}

func TestCheckSpawnsFlagsOffSpawnPlayer(t *testing.T) {
	mi := loadTestMaps(t)["medina"]
	sp := mi.Spawns["raiders"][0]
	players := []game.PlayerState{{ID: 1, Team: game.TeamRaiders, Pos: sp}}
	if ok, detail := checkSpawns(mi, players); !ok || detail != "" {
		t.Errorf("on-spawn check = %v %q, want ok", ok, detail)
	}
	players[0].Pos = mi.SiteCells["a"]
	if ok, detail := checkSpawns(mi, players); ok || detail == "" {
		t.Errorf("site position passed spawn check (ok=%v detail=%q)", ok, detail)
	}
}

func TestMonitorFlagsBasicInvariants(t *testing.T) {
	maps := loadTestMaps(t)
	mi := maps["siesta"]
	mon := NewMonitor(maps)
	sp := mi.Spawns["raiders"][0]
	base := game.Snapshot{Round: 1, FirstTo: 5, Phase: game.PhaseLive}
	step := func(tick uint32, pos game.Vec3, vel game.Vec3) {
		snap := base
		snap.Tick = tick
		snap.Players = []game.PlayerState{{
			ID: 1, Team: game.TeamRaiders, Pos: pos, Vel: vel,
			Flags: game.PlayerFlagAlive, Health: 100, OnGround: true,
		}}
		mon.ObserveSnapshot("siesta", snap)
	}
	step(10, sp, game.Vec3{})
	// Teleport-sized displacement plus impossible velocity.
	step(11, game.Vec3{X: sp.X + 300, Y: sp.Y, Z: sp.Z}, game.Vec3{X: 5000})
	// Non-finite state.
	step(12, game.Vec3{X: math.NaN(), Y: sp.Y, Z: sp.Z}, game.Vec3{})
	// Below the floor limit (void) and far outside map bounds.
	step(13, game.Vec3{X: mi.Bounds.MaxX + 1000, Y: mi.MinFloor - 500, Z: sp.Z}, game.Vec3{})
	for kind, count := range map[string]int{
		"jump": mon.counts.Jump, "velocity": mon.counts.Velocity, "non_finite": mon.counts.NonFinite,
		"void": mon.counts.Void, "out_of_bounds": mon.counts.OutOfBounds,
	} {
		if count == 0 {
			t.Errorf("monitor did not flag %s", kind)
		}
	}
}
