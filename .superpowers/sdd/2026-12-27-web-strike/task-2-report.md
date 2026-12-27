# Task 2 report — `siesta` map data, collision world and validation

**Implementer:** controller (inline), after two subagent attempts errored on output-length truncation and wrote nothing.

**Fix round after review (amend 35f1498):** (1) wall generator now emits one 128 u wall box per walkable-cell edge run facing non-walkable space; all 69 walls have exactly 128 u thickness in x or z; floors padded 16 u so edges tuck under wall faces. (2) walkable mask uses inclusive cell centers on mask rects padded 8 u, so boundaries on cell-center lines (Window z=-1000, Bazaar bend z=200, Connector x=-1000/-600) no longer seal; added TestWindowOpeningOntoMid and TestBazaarBendOpen. (3) Vec3/Rect gained lowercase JSON tags + TestJSONWireKeys. (4) callouts reordered specific-first (Center Crates, Long Doors, Window, Ticket, Market, then base). (5) removed dead code in Raycast, removed double buildWorld in NewWorld, documented rampBase, added TestRaycastAndHullSemantics (nearest hit, branch normal, origin-inside T=0, penetrable/thickness/material, ramp plane, 18 u step vs 24 u block, hull on ramp). (6) siesta.json now one solid per line. Arch piers documented as local cover, not boundary walls. `go test ./...` passes after fixes.

## What was implemented

- `shared/map/siesta.json` (28.8 KB, 125 solids): 23 floor boxes, 5 ramps, 67 auto-generated 128 u wall-band boxes, 30 manual solids (Mid Doors slabs, Window wall/door plaster, Bazaar arches, Well, stall counters, crates, Firebox, stone cover); 11 decorative props; 5 spawns per team; bombsites a/b; buyzones raiders/wardens; 14 callouts. Generated with a throwaway Python script in the temp dir (not committed); JSON is the committed source of truth.
- `shared/map/README.md`: schema, elevations, zone table, validation summary.
- `internal/game/math.go`: `Vec3` (Add/Sub/Mul/Dot/Cross/Len/Len2D/Normalize/Distance), `Rect.Contains`.
- `internal/game/mapdata.go`: `Solid`, `Spawn`, `Callout`, `MapData`, `LoadMap`, `MapData.Validate` (sites/spawns/zones/callouts/solid extents/ramp axis + grade link/spawn hull overlap), `RequiredCallouts`.
- `internal/game/world.go`: `RayHit`, `World`, `NewWorld`, `Map`, `Raycast` (256 u broadphase DDA, slab boxes with origin-inside T=0, ramp plane clips, nearest positive hit), `OverlapHull` (feet-center hull, 18 u step-up tolerance, ramp terrain max-height test).
- `embed.go`: added `//go:embed shared/map/siesta.json` → `var MapJSON []byte`.
- `embed_test.go`: `TestMapJSONEmbedded` checks embedded JSON parses and names `siesta`.
- `internal/game/world_test.go`: `TestLoadSiestaMap`, `TestSpawnPointsClearAndOnFloor`, `TestReachabilityFromBothSpawns`, `TestOnlyIntendedElevations`, plus `TestMapValidationRejectsBrokenData` (broken spawns / broken extents).

## TDD evidence

- RED: `go test ./internal/game` → compile errors `undefined: MapData, World, LoadMap, root.MapJSON, NewWorld, Vec3, Spawn`.
- First GREEN run exposed a real bug: `Validate` rejected `ramp_pit_north` because the grade-link check used min/max instead of |YMin|/|YMax|. Fixed.
- GREEN: `go test ./internal/game -run 'TestLoadSiestaMap|TestSpawnPointsClearAndOnFloor|TestReachabilityFromBothSpawns|TestOnlyIntendedElevations|TestMapValidationRejectsBrokenData' -v` → all 5 PASS.
- `go vet ./...` clean; `go test ./...` → `ok webstrike`, `ok webstrike/internal/game`.

## Geometry notes / rulings

- Ramp convention: `ymin` at the minimum axis edge, `ymax` at the maximum axis edge (matches plan formula `y = YMin + (coord - min)/(max - min) * (YMax - YMin)`). North-high ramps therefore store `YMin=24, YMax=0` or `YMin=0, YMax=24` depending on edge. README documents this.
- `OverlapHull` ignores boxes rising ≤ 18 u above the feet (step height) so hulls can step from ramps onto the A plateau and onto/off floor slabs; without it, hulls at the plateau edge collided with the floor box top. Ramps are checked by max surface height under the footprint vs `pos.Y + 18`.
- Walls are auto-generated as a 128 u band around the walkable union in 16 u cells, merged into 67 boxes; some blocks between close lanes are thicker than 128 u (e.g. 250 u between Mid and Raider-west/Rambla and Catwalk).
- Wall band material chosen by region (plaster B-side/north, sand A/east/south, stone Mid).
- `MapJSON` lives in root `embed.go` (`var MapJSON []byte`); the `game` test imports root package `webstrike` (no cycle).
- `Rect` JSON keys: `minx, maxx, minz, maxz`; `Vec3` keys: `x, y, z`.
- Route timing targets were designed by lane lengths (Raider→Mid Doors ~875 u, Raider→B via Bazaar ~1300 u + spawn offset, Warden→A/B ~1000-1250 u, etc.); Task 3 is the timing gate.

## Files changed

`shared/map/siesta.json`, `shared/map/README.md`, `internal/game/math.go`, `internal/game/mapdata.go`, `internal/game/world.go`, `internal/game/world_test.go`, `embed.go`, `embed_test.go`.

## Self-review / concerns

- Reachability grid passes from both teams to every required callout; spot elevation checks pass at 10 zero-height zones plus Pit/A/5 ramps.
- Potential nit: ramp raycast handles only the top plane (no side/underside faces); fine for floor rays, LOS/bullets through a ramp's side under-height volume are not modeled.
- Potential nit: floor boxes are 48 u thick boxes from y=-48, so a horizontal ray at negative y inside a floor slab hits the slab side (expected solid).
- The temp generator script was not committed (plan lists no generator file); if map edits become frequent, a committed generator might help later.
