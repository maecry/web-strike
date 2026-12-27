> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 2 section after the line of dashes.

# Web-Strike / `siesta` Implementation Plan

**Goal:** Ship a browser-played, LAN-hosted 3D tactical shooter with reference-faithful movement, real reference-game weapons/sounds/models under original names, and an original three-lane desert bomb map (`siesta`), served by one Go executable and released under MIT.

**Architecture:** One Go process embeds the built web client and locally generated reference-game assets, serves them over one HTTP port, and runs a 64 Hz authoritative simulation over WebSocket. The TypeScript/Three.js client predicts only its own movement, interpolates remote players and renders the game. A Node importer turns the locally installed reference files into `generated/` data and web assets; that output is gitignored and never published.

**Tech Stack:** Go 1.27 (`net/http`, `embed`, `github.com/coder/websocket`), TypeScript + Vite + Three.js + Vitest + Playwright, Node 26 importer (`tsx`, `sharp`), PowerShell build scripts.

**Spec:** `docs/superpowers/specs/2026-12-27-web-strike-design.md`

## Global Constraints

- Go 1.27.4; Node 26.13.1; TypeScript strict; Three.js + Vite; one `webstrike.exe`, one TCP port (default `:8080`), zero internet access at runtime, no CDN, no telemetry, no accounts.
- Simulation is in Source/Hammer units (1 u = 0.0254 m), fixed 64 Hz (`dt = 1/64`), all gameplay server-authoritative, client predicts movement only.
- Exact movement constants: run 260, walk ×0.52, crouch ×0.34, accel 5.5, air accel 12, friction 5.2, stop speed 80, max speed 320, gravity 800, jump impulse 301.993377, air wish speed cap 30, max velocity 3500, step height 18, hull 32×32×72 standing / 32×32×54 crouched, eye 64 / 46, FOV vertical 73.74° at 16:9. Yaw convention: `forward = (-sin(yaw), 0, -cos(yaw))`, yaw 0 faces north (−Z), positive yaw turns left, positive pitch looks up. Three.js camera uses `rotation.order = 'YXZ'`, `rotation.y = yaw`, `rotation.x = pitch`.
- Weapon IDs (all original names): `blade, sparrow, hush, rook, hammer, wasp, veil, jackal, lynx, marauder, sentinel, wraith, kestrel, titan`; grenades `frag, flashbang, smoke, firebomb, incendiary`; gear `vest, vest_helmet, defuse_kit`; bomb `charge`. Teams: `raiders` (attackers) and `wardens` (defenders).
- Authoritative data values (mapped from the reference rifle prefab to in-game `marauder`): price 2700, damage 36, armor ratio 1.55, penetration 2, range 8192, cycle 0.1 s, mag 30 / reserve 90, max speed 215. Start money $800, cap $16000; win $3250; loss ladder 1400/1900/2400/2900/3400; plant bonus $800; max 4 grenades, max 2 flashbangs.
- Match defaults: freeze 5 s, round 105 s, bomb 40 s, plant 3.2 s, defuse 10 s / 5 s with kit, buy window freeze + first 20 s of live round inside own buy zone, round-end banner delay 5 s, first-to 8 (host may choose 5/8/13), sides swap after `firstTo - 1` rounds with full halftime reset, max 5 per team / 10 players, friendly fire off, self-damage on. Default pistols: `sparrow` for Raiders, `hush` for Wardens.
- **Open-source rules:** repo `https://github.com/maecry/web-strike` (branch `main`); root `LICENSE` is MIT `Copyright (c) 2026 maecry`, covering only Web-Strike's own source/docs/data/FX. Local git identity is `maecry <maecry@users.noreply.github.com>`; commits never include `Co-Authored-By` or any co-author trailer. Reference-game assets come only from the local install; `generated/` outputs are gitignored except `.keep` placeholders and must never be committed/published. No third-party trademarks in game-facing names (weapons, items, teams, map, callouts): reference-game filenames/prefabs appear only inside the importer as functional mappings and in the README non-affiliation notice.
- Server HTTP routes: `/` static client, `/api/health`, `/api/map`, `/api/weapons`, `/api/manifest`, `/ws` WebSocket; no other filesystem access.
- Performance budgets: ≤ 40 MB compressed initial download target, no real-time shadow maps by default, ≤ 64 active smoke/fire particles, ≤ 32 transient particles, ≤ 2 dynamic point lights, 60 fps target at 1080p integrated graphics.
- Task 1 initializes git on branch `main`, adds remote `origin`, and configures the local author identity. Commit after every task using the listed paths only; never commit anything under `generated/` except `.keep`.
- `SOURCE_GAME_DIR` = `G:\SteamLibrary\steamapps\common\csgo legacy\csgo` on this machine. Async tests that need real reference files skip when `SOURCE_GAME_DIR` is unset.

## Review Focus

1. **Malformed, oversized, out-of-order or spammed client messages** — the server must ignore/rate-limit them and stay alive; a hostile name or bad binary frame must never crash the tick loop or corrupt another player's snapshot. Tested in Tasks 10 and 11.
2. **Client/server movement divergence at ramps, steps, corners and low ceilings** — a correction must never rubber-band a player through a wall or off a ramp; client replay must match the Go fixture within tolerance. Tested in Tasks 3 and 12.
3. **Utility edge geometry** — overlapping smokes, smoke on a fire, a player at the fire radius edge, flash behind geometry/smoke or facing away, self-damage vs teammates. Outcomes must be deterministic and hidden enemies must not leak through rendering or radar. Tested in Tasks 9, 15, and 16.
4. **Asset pipeline failures** — missing/renamed CS:GO files, unsupported VTF/MDL versions, or a missing icon/sound must fail with an actionable message, never ship a blank viewmodel or silent placeholder. Tested in Tasks 4, 5, and 6.
5. **Mid-round disconnect/rejoin, host leaving, full server** — bomb carrier disconnect drops Charge, lobby host passes to the next player, the 11th player is refused cleanly, and late joiners see correct smoke/fire/bomb timers. Tested in Tasks 7, 10, and 17.

---

### Task 2: `siesta` map data, collision world and validation

**Files:**
- Create: `shared/map/siesta.json`, `shared/map/README.md`
- Create: `internal/game/math.go`, `internal/game/mapdata.go`, `internal/game/world.go`, `internal/game/world_test.go`
- Modify: `embed.go`, `embed_test.go`

**Interfaces:**
- Consumes: `Generated` embed placeholder pattern from Task 1.
- Produces:
  - `type Vec3 struct { X, Y, Z float64 }` with `Add, Sub, Mul, Dot, Cross, Len, Len2D, Normalize, Distance` methods.
  - `type Rect struct { MinX, MaxX, MinZ, MaxZ float64 }` with `Contains(x, z float64) bool`.
  - `type Solid struct { ID string; Kind string; Min, Max Vec3; Axis string; YMin, YMax float64; Material string; Penetrable bool; Thickness float64; Name string }` — JSON keys `id, kind, min, max, axis, ymin, ymax, material, penetrable, thickness, name`; `kind` is `box` or `ramp`; a ramp footprint is `Min.X..Max.X` × `Min.Z..Max.Z` and rises linearly along `Axis` (`x` or `z`) from `YMin` at the low edge to `YMax` at the high edge.
  - `type Spawn struct { Pos Vec3; Yaw float64 }`; `type Callout struct { Name string; Rect Rect }`.
  - `type MapData struct { Version int; Name string; Solids []Solid; Props []json.RawMessage; Spawns map[string][]Spawn; Bombsites map[string]Rect; Buyzones map[string]Rect; Callouts []Callout }` — JSON keys `version, name, solids, props, spawns{raiders,wardens}, bombsites{a,b}, buyzones{raiders,wardens}, callouts`.
  - `func LoadMap(data []byte) (*MapData, error)`, `func (m *MapData) Validate() error`.
  - `type RayHit struct { T float64; Point, Normal Vec3; SolidID string; Penetrable bool; Thickness float64; Material string }`.
  - `func NewWorld(m *MapData) (*World, error)`, `func (w *World) Map() *MapData`, `func (w *World) Raycast(origin, dir Vec3, maxDist float64) (RayHit, bool)` (dir must be normalized; returns nearest positive hit), `func (w *World) OverlapHull(pos Vec3, halfWidth, height float64) bool` (pos = feet center; hull spans `Pos.Y .. Pos.Y+height`).
  - `var MapJSON []byte` via `//go:embed shared/map/siesta.json`.

- [ ] **Step 1: Author `shared/map/siesta.json`**

Build the §10 layout: all four spawns/buy zones/sites/callouts, 5 Raider spawns and 5 Warden spawns, floor/wall/ramp/crate solids. Walkable heights: only the Pit (`−24 u`, entered/left by ramps) and A plateau (`+24 u`, ramps from Catwalk, Ticket and Rambla); every other walkable surface is `y = 0`. Include at least: Raider Spawn, B Doors choke, curved Bazaar lane with arch gaps and crate nook, B Site with central Well and stall cover, Market, B Link, Mid Plaza cover, Mid Doors, Connector, Window room with a south-facing window opening (wall gap/ledge) onto Mid, Warden Spawn, Ticket ramp, Catwalk route with ramp up to A Short, A plateau with Center Crates/Firebox/Warden-side cover, Balcony as `props`, Long/Rambla with Pit and Long Doors, and decorative `props` for awnings/arches/roof shapes. `spawns` keys are `raiders` and `wardens`; `buyzones` keys are `raiders` and `wardens`. Callout names: Raider Spawn, Warden Spawn, Mid Plaza, A Site, B Site, Window, Catwalk, Ticket, Market, Bazaar, Rambla, Long Doors, Mid Doors, Center Crates. Walls 128–192 u thick; mark only wooden doors/crate and thin plaster surfaces `penetrable: true` with a realistic thickness (16–48 u). `shared/map/README.md` documents the schema and zone/callout map.

- [ ] **Step 2: Write failing map tests**

`internal/game/world_test.go` (package `game`):
- `TestLoadSiestaMap`: `LoadMap(MapJSON)` succeeds; `Validate()` succeeds; sites `a`/`b`, buyzones `raiders`/`wardens`, 5 spawns per team, callouts at least {Raider Spawn, Warden Spawn, Mid Plaza, A Site, B Site, Window, Catwalk, Ticket, Market, Bazaar, Rambla, Long Doors, Mid Doors, Center Crates}; `len(Solids) >= 60`.
- `TestSpawnPointsClearAndOnFloor`: for every spawn, `OverlapHull(spawn.Pos, 16, 72)` is false, and `Raycast(spawn.Pos.Add(Vec3{0,8,0}), Vec3{0,-1,0}, 32)` returns a hit whose `Point.Y` is within 2 u of `spawn.Pos.Y`.
- `TestReachabilityFromBothSpawns`: build a 32 u walkable grid using a hull test + downward floor ray; BFS from each spawn start; assert each of the callouts above contains at least one cell reachable from both Raider and Warden spawns.
- `TestOnlyIntendedElevations`: assert walkable floor ray hits in Raider Spawn, B Site, Mid Plaza, Window and Bazaar are at `y = 0`; Pit floor is `≈ −24`; A plateau floor is `≈ +24`; there is a continuous ramp/step transition (no vertical floor jump > 18 u along the BFS path between zones).
Run `go test ./internal/game -run 'TestLoadSiestaMap|TestSpawnPointsClearAndOnFloor|TestReachabilityFromBothSpawns|TestOnlyIntendedElevations' -v`; expect FAIL (symbols missing).

- [ ] **Step 3: Implement map types, validation, broadphase raycast and hull overlap**

Validate: required sites/spawns/zones/callouts, every referenced spawn count ≥ 5, solid extents non-empty, ramp `Axis` valid and `YMin != YMax`, solids finite, no overlapping spawn. Broadphase solids into a uniform 256 u XZ grid; raycast boxes with slab tests and ramp top planes (`y = YMin + (axisCoord − min)/(max − min) * (YMax − YMin)`) clipped to the footprint; ray origin inside a box returns `T = 0`. `OverlapHull` checks boxes/ramp volume under the footprint. `Validate` also enforces at least one ramp connecting to each non-zero walkable zone (use simple evidence checks; the reachability test is the real gate).

- [ ] **Step 4: Run tests until green, then commit**

```powershell
go test ./internal/game -run 'TestLoadSiestaMap|TestSpawnPointsClearAndOnFloor|TestReachabilityFromBothSpawns|TestOnlyIntendedElevations' -v
git add shared/map embed.go embed_test.go internal/game/math.go internal/game/mapdata.go internal/game/world.go internal/game/world_test.go
git commit -m "feat: add siesta map data and collision world"
```

---

