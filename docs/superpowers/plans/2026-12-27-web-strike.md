# Web-Strike / `siesta` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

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

### Task 1: Repository scaffold, embed and client build

**Files:**
- Create: `.gitignore`, `LICENSE`, `go.mod`, `embed.go`, `embed_test.go`, `cmd/server/main.go`
- Create: `generated/webroot/.keep`, `generated/assets/.keep`, `generated/data/.keep`
- Create: `client/package.json`, `client/tsconfig.json`, `client/vite.config.ts`, `client/index.html`, `client/src/main.ts`, `client/src/styles.css`, `client/src/env.d.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: MIT-licensed repo `origin` = `https://github.com/maecry/web-strike.git` on `main`; package `webstrike` at the repo root exposing `var Generated embed.FS` with paths `generated/webroot`, `generated/assets`, `generated/data`; Vite client in `client/` building to `client/dist`; `cmd/server` binary able to serve a placeholder page.

- [ ] **Step 1: Initialize git, license and Go module**

Run, in order:
```powershell
git init -b main
git config user.name "maecry"
git config user.email "maecry@users.noreply.github.com"
git remote add origin https://github.com/maecry/web-strike.git
go mod init webstrike
go get github.com/coder/websocket@latest
```
Write `LICENSE` with the standard MIT text: `MIT License` / `Copyright (c) 2026 maecry` / permission and warranty paragraphs. Write `.gitignore` covering `/generated/assets/*` (negate `!.keep`), `/generated/data/*` (negate `!.keep`), `/generated/webroot/*` (negate `!.keep`), `/client/dist/`, `/dist/`, `**/node_modules/`, `/coverage/`, `/playwright-report/`, `/test-results/`, `/generated/import-report.json`, `*.exe`, `.env`. Verify `git config user.name` returns `maecry` and `git remote -v` shows the repo. Never add a `Co-Authored-By` trailer to any commit.

- [ ] **Step 2: Add embed + placeholder server**

`embed.go` exposes `//go:embed all:generated/webroot all:generated/assets all:generated/data` → `var Generated embed.FS`. `embed_test.go` test `TestGeneratedPlaceholdersExist` reads `generated/webroot/.keep`, `generated/assets/.keep`, `generated/data/.keep` from `Generated` and expects no error. `cmd/server/main.go` serves `Generated` at `/` on `-addr` (default `:8080`) and prints the listen URL. Run `go test ./... -run TestGeneratedPlaceholdersExist -v`; expect PASS.

- [ ] **Step 3: Scaffold the Vite client**

`client/package.json` scripts: `dev` (`vite`), `build` (`tsc --noEmit && vite build`), `test` (`vitest`), `test:e2e` (`playwright test`). Dependencies: `three`; devDependencies: `typescript`, `vite`, `vitest`, `@types/three`, `@playwright/test`. `vite.config.ts` uses `base: '/'` and build `outDir: 'dist'`. `index.html` loads `/src/main.ts`; `main.ts` renders a placeholder "WEB-STRIKE booting" element; `styles.css` resets margin and sets a dark full-viewport background. Run `npm --prefix client install` then `npm --prefix client run build`; expect `client/dist/index.html` to exist.

- [ ] **Step 4: Commit**

```powershell
git add .gitignore LICENSE go.mod go.sum embed.go embed_test.go cmd/server/main.go generated client/package.json client/package-lock.json client/tsconfig.json client/vite.config.ts client/index.html client/src docs
git commit -m "chore: scaffold go server and vite client"
git log -1 --format="%an <%ae> | %s"   # must show: maecry <maecry@users.noreply.github.com> | chore: scaffold go server and vite client
git show -s --format=%B HEAD            # must contain no Co-Authored-By
```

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

### Task 3: Reference-faithful movement engine and shared vectors

**Files:**
- Create: `internal/game/const.go`, `internal/game/collision.go`, `internal/game/movement.go`, `internal/game/movement_test.go`, `internal/game/route_test.go`
- Create: `shared/testdata/movement_vectors.json`

**Interfaces:**
- Consumes: `World`, `Vec3`, `MapJSON` from Task 2.
- Produces:
  - Constants: `TickRate = 64`, `TickDT = 1.0/64.0`, `RunSpeed = 260`, `WalkModifier = 0.52`, `CrouchModifier = 0.34`, `Accel = 5.5`, `AirAccel = 12`, `Friction = 5.2`, `StopSpeed = 80`, `MaxSpeed = 320`, `Gravity = 800`, `JumpImpulse = 301.993377`, `AirMaxWishSpeed = 30`, `MaxVelocity = 3500`, `StepHeight = 18`, `PlayerHalfWidth = 16`, `StandHeight = 72`, `CrouchHeight = 54`, `StandEye = 64`, `CrouchEye = 46`, `StandHeight`/`CrouchHeight`/`StandEye`/`CrouchEye` names exact; button bits `BtnJump=1<<0, BtnDuck=1<<1, BtnWalk=1<<2, BtnFire=1<<3, BtnAlt=1<<4, BtnReload=1<<5, BtnUse=1<<6, BtnCycleGrenade=1<<7, BtnLastWeapon=1<<8, BtnDrop=1<<9`; `ButtonJump` etc. not used.
  - `type MoveState struct { Pos, Vel Vec3; OnGround bool; DuckFrac float64; Stamina float64; DuckHeld bool; JumpHeld bool; LastDuckReleaseTick uint32; LastJumpTick uint32; LastLandTick uint32; FallSpeed float64 }`.
  - `type MoveEvent struct { Type MoveEventType; Pos Vec3 }` with `MoveFootstep`, `MoveLanded`, `MoveJumped`.
  - `func StepMovement(w *World, st *MoveState, in Input, weaponMaxSpeed float64, tick uint32, dt float64) []MoveEvent`; `func HullHeight(duckFrac float64) float64`; `func EyeHeight(duckFrac float64) float64`; `func ForwardFromYaw(yawDeg float64) Vec3`; `func RightFromYaw(yawDeg float64) Vec3`.
  - `type Input struct` is fully defined here: `Seq, Tick uint32; Forward, Side int8; Yaw, Pitch float32; Buttons uint32; Slot uint8`.

- [ ] **Step 1: Write movement tests against a synthetic `flatCourse` world**

`flatCourse()` builds a `MapData` floor 4000×4000 at `y=0`, a 18 u step box, a 24 u block, a 36 u→0 ramp along `x`, and a low 60 u ceiling box; all at known coordinates. Tests in `movement_test.go`:
- `TestRunWalkCrouchWeaponSpeeds`: 5 s forward on open floor → |speed − 260| ≤ 1; with `BtnWalk` → 135.2 ± 1; with `BtnDuck` held after crouch completes → 88.4 ± 1; `weaponMaxSpeed=215` → 215 ± 1; Titan 200 ± 1.
- `TestCounterStrafeStopsFast`: run east 1 s, then hold opposite direction; horizontal speed < 20 within 0.3 s and total reverse drift < 30 u.
- `TestJumpApexAndAirStrafe`: standing jump reaches 57.0 ± 1 u above floor; holding forward only in air does not increase horizontal speed beyond run speed; forward+right plus leftward yaw turn while airborne increases horizontal speed (air-strafing).
- `TestCrouchHeadroomAndTransition`: under the 60 u ceiling, standing is impossible until the player walks out; hull height interpolates 72→54 and eye 64→46 over ~0.2 s; uncrouch is blocked while under the ceiling.
- `TestStepUpRampAndBlockedStep`: walking into the 18 u step climbs it without jumping; walking into the 24 u block is blocked; walking up the ramp stays `OnGround` and raises `Pos.Y` smoothly to the top; no tunneling through walls at 64 Hz.
- `TestStaminaAndDuckRepeatWindow`: repeated jumps reduce jump apex as stamina grows; stamina recovers at 60/s; a duck press within 0.4 s of the previous release is not treated as a fresh duck-jump; values clamped to [0, 80].
- `TestMovementVectors`: reads/writes `shared/testdata/movement_vectors.json`. With env `UPDATE_VECTORS=1`, run a fixed case list (run, walk, crouch, weapon speed, counter-strafe, jump, air-strafe, step-up, ramp, low ceiling, duck-repeat) on `flatCourse` and write the fixture containing the full course map, per-case spawn/inputs/ticks/weaponSpeed and expected final `{pos, vel, onGround, duckFrac, stamina}` plus event counts. Without the env, compare live results to the fixture.

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./internal/game -run 'TestRunWalkCrouchWeaponSpeeds|TestCounterStrafeStopsFast|TestJumpApexAndAirStrafe|TestCrouchHeadroomAndTransition|TestStepUpRampAndBlockedStep|TestStaminaAndDuckRepeatWindow|TestMovementVectors' -v`; expect FAIL (undefined symbols).

- [ ] **Step 3: Implement movement and collision**

Port the algorithms from `Kisak-Strike\game\shared\cstrike15\cs_gamemovement.cpp` (friction, accelerate, air accelerate, jump/land stamina, duck handling) and `cs_shareddefs.cpp` / `movevars_shared.cpp` constants. Ground friction uses `sv_friction 5.2`, `sv_stopspeed 80`; accelerate uses `sv_accelerate 5.5`, `sv_maxspeed 320`; air accelerate uses `sv_airaccelerate 12` and wish speed cap 30. Weapon speed replaces the 260 base before walk/crouch modifiers. Collision: sweep the axis-aligned hull against box/ramp solids with step-up up to 18 u, simple player-vs-world only; keep `World.OverlapHull` consistent. Crouch interpolation lasts 0.2 s. No special counter-strafe code.

- [ ] **Step 4: Add route timing tests**

`route_test.go`: `TestRouteTimings` steers a simulated player with blade speed 250 u/s along hardcoded waypoint lists (one per route, follow floor heights via raycast) from the first spawn of each team and asserts target times: Raider→A via Long 12 s, Raider→A via Catwalk 11 s, Raider→B via Bazaar 10 s, Raider→Mid Doors 3.5 s, Warden→A 4 s, Warden→B 4 s, Warden→Window 3 s, each ±1.0 s. Tune `siesta.json` lengths/ramps (not the movement constants) until all pass. Also assert each route's waypoint segment does not pass through a non-penetrable solid above step height.

- [ ] **Step 5: Generate vectors, run all tests, commit**

Run: `$env:UPDATE_VECTORS='1'; go test ./internal/game -run TestMovementVectors -v; Remove-Item Env:UPDATE_VECTORS` then `go test ./internal/game -v`. Expect all PASS. Commit:

```powershell
git add internal/game shared/testdata/movement_vectors.json shared/map/siesta.json
git commit -m "feat: add reference-faithful movement simulation and map route tests"
```

---

### Task 4: Reference importer foundation — VPK, KeyValues, roster and `weapons.json`

**Files:**
- Create: `tools/importer/package.json`, `tools/importer/tsconfig.json`, `tools/importer/src/vpk.ts`, `tools/importer/src/keyvalues.ts`, `tools/importer/src/roster.ts`, `tools/importer/src/items.ts`, `tools/importer/src/cli.ts`, `tools/importer/src/items.test.ts`, `tools/importer/src/vpk.test.ts`, `shared/data/tuning.json`

**Interfaces:**
- Consumes: local reference-game directory only (never network).
- Produces:
  - `openVPK(dirVpkPath: string): VPK` with `find(path: string): VPKEntry | undefined`, `list(prefix: string): VPKEntry[]`, `read(entry: VPKEntry): Buffer`; `path` is lowercase forward-slash VPK path like `models/weapons/v_rif_ak47.mdl` (VPK v1/v2, external numbered archives and preload bytes supported).
  - `parseKeyValues(text: string): KVObject` (nested objects, quoted/unquoted tokens, `//` comments, escapes).
  - `WEAPON_IDS`, `GRENADE_IDS`, `GEAR_IDS` and `ROSTER` in `roster.ts`: for every original gun id → its reference prefab name, **original display name**, category (`pistol|smg|rifle|sniper|melee`), slot (`primary|secondary|melee`), team (`raiders|wardens|both`), view/world model base, inventory icon VTF path; for gear/grenades → reference item class, icon, model, team, original display name. Output `name` fields are always the original Web-Strike names (never the reference item name). Mapping (game id → reference prefab / viewmodel base — verify exact names against the local install during implementation): `blade` → default knife model; `sparrow` → `weapon_glock_prefab` / `v_pist_glock18`; `hush` → `weapon_usp_silencer_prefab` / `v_pist_usp_silencer`; `rook` → `weapon_p250_prefab` / `v_pist_p250`; `hammer` → `weapon_deagle_prefab` / `v_pist_deagle`; `wasp` → `weapon_mac10_prefab` / `v_smg_mac10`; `veil` → `weapon_mp9_prefab` / `v_smg_mp9`; `jackal` → `weapon_galilar_prefab` / `v_rif_galilar`; `lynx` → `weapon_famas_prefab` / `v_rif_famas`; `marauder` → `weapon_ak47_prefab` / `v_rif_ak47`; `sentinel` → `weapon_m4a1_prefab` / `v_rif_m4a1`; `wraith` → `weapon_m4a1_silencer_prefab` / `v_rif_m4a1_s`; `kestrel` → `weapon_ssg08_prefab` / `v_snip_ssg08`; `titan` → `weapon_awp_prefab` / `v_snip_awp`; `frag` → `weapon_hegrenade`; `flashbang` → `weapon_flashbang`; `smoke` → `weapon_smokegrenade`; `firebomb` → `weapon_molotov` (Raiders); `incendiary` → `weapon_incgrenade` (Wardens); `charge` → `weapon_c4`; `vest` → `weapon_kevlar`; `vest_helmet` → `weapon_assaultsuit`; `defuse_kit` → `weapon_defuser`. Display names are fixed in `roster.ts`: Ranger Blade, Sparrow, Hush, Rook, Hammer, Wasp, Veil, Jackal, Lynx, Marauder, Sentinel, Wraith, Kestrel, Titan, Frag Grenade, Flashbang, Smoke Grenade, Firebomb, Incendiary, Charge, Armor Vest, Vest + Helmet, Defuse Kit.
  - `buildGameData(sourceDir: string, tuning: Tuning): GameData` writing `generated/data/weapons.json` with this exact shape:
    - `weapons[id]`: `id, name, category, slot, team, price, damage, armorRatio, penetration, range, rangeModifier, cycleTime, magSize, reserveMax, reloadTime, drawTime, maxSpeed, killReward, fireModes(string[]), zoom([{fov,time}]), silencer(bool), inaccuracy{stand,crouch,move,jump,jumpInitial,land,fire,spread}, recoil{angle,angleVariance,magnitude,magnitudeVariance,seed,heatPerShot,recoveryStand,recoveryStandFinal,recoveryCrouch,recoveryCrouchFinal}, model{view,world,icon}, sounds{fire,reload,draw,clipout,clipin,bolt,zoomIn,zoomOut,empty}`.
    - `gear[id]`: `id, name, price, team, icon`.
    - `grenades[id]`: `id, name, price, team, killReward, icon, model, spec{fuseSeconds,radius,durationSeconds,maxDamage,dps,throwSpeed,underhandSpeed,restitution,friction,flashMaxSeconds,flashMinDot}`.
    - `economy`: `{startMoney:800,maxMoney:16000,winReward:3250,plantBonus:800,lossLadder:[1400,1900,2400,2900,3400],buyTimeSeconds:20}`.
    - URL rule: view/world `"/assets/local/" + <source path without extension>`, icon `"/assets/local/icons/<id>.webp"`, sound `"/assets/local/sounds/<id>/<name>.wav"`. Task 5 guarantees those files exist.
  - CLI: `npm --prefix tools/importer run import -- <sourceDir> <repoRoot>` (runs `tsx src/cli.ts`), data stage writes `generated/data/weapons.json` and `generated/data/import-report.json`.

- [ ] **Step 1: Scaffold importer package and write failing parser/data tests**

`package.json` scripts: `import: "tsx src/cli.ts"`, `test: "vitest"`. Dependencies: `sharp` (used in Task 5), `tsx`, `typescript`, `vitest`, `@types/node`. `vpk.test.ts`:
- `Test (pure) VPK entry lookup` gated on `SOURCE_GAME_DIR`: `openVPK(join(sourceDir, 'pak01_dir.vpk'))` finds `models/weapons/v_rif_ak47.mdl` and `models/weapons/v_rif_ak47.vvd`; `read(entry)` starts with `IDST` and length > 1000.
- Finds at least one sound under `sound/weapons/ak47/` and at least 15000 total entries.
`items.test.ts`:
- `parseKeyValues` parses nested sample text with comments and quoted numbers; `loadItemsGame(sourceDir)` exposes prefab `weapon_ak47_prefab`.
- `buildGameData(dir, tuning)` returns all 14 gun ids (`blade` plus 13 firearms); Marauder assertions exactly: `price=2700, damage=36, armorRatio=1.55, penetration=2, range=8192, cycleTime=0.1, magSize=30, reserveMax=90, maxSpeed=215, killReward=300, team='raiders', category='rifle'`; `sentinel.team='wardens'`, `hush.team='wardens'`, `jackal.team='raiders'`, `kestrel.team='both'`; all weapons have non-empty icon/view/fire fields; `wraith.team='wardens'`, `firebomb.team='raiders'`, `incendiary.team='wardens'`, `charge.team='raiders'`, `titan.armorRatio > 1`; `buildGameData` throws naming the weapon and missing attribute when a mandatory attribute is deleted from a cloned prefab.
Run: `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run`; expect FAIL (modules missing).

- [ ] **Step 2: Implement VPK reader, KeyValues and roster mapping**

VPK: parse directory tree into entries; resolve archive index from `pak01_dir.vpk` sibling files (`pak01_%03d.vpk`); support embedded preload bytes and CRC32 checks; reject paths containing `..` when extracting later. KeyValues: tokenizer + recursive object parser returning plain objects/strings. `roster.ts`: map ids to the CS:GO prefab names in `items_game.txt` (see mapping below), pick the viewmodel base for Wraith (`v_rif_m4a1_s`), Sparrow (`v_pist_glock18`), Hush (`v_pist_usp_silencer`), etc., verified against actual VPK listing; use `used_by_classes` + `in_game_price` from CS:GO and assert against the spec table. Tuning (`shared/data/tuning.json`) supplies hand-checked `reloadTime`, `drawTime`, `killReward`, missing `rangeModifier`, fire modes, zoom entries, silencer flag, and exact VPK sound paths per weapon (`sounds` object). If a prefab lacks an attribute (for example some pistols omit `rangeModifier`), `tuning.json` must supply it; otherwise throw with weapon id + field.

- [ ] **Step 3: Implement data stage CLI and verify**

`cli.ts` takes `<sourceDir> <repoRoot>`; validates `scripts/items/items_game.txt` and `pak01_dir.vpk` exist (actionable error otherwise); writes `generated/data/weapons.json` and report (counts, source root, timestamp, warnings). Run tests (must PASS) and `npm --prefix tools/importer run import -- "$env:SOURCE_GAME_DIR" .`; check `generated/data/weapons.json` exists, has 14 weapon keys and Marauder values above.

- [ ] **Step 4: Commit**

```powershell
git add tools/importer shared/data/tuning.json
git commit -m "feat: add reference vpk and weapon data importer"
```

---

### Task 5: Importer media — VTF decoding, icons, map textures, audio, FX sprites and manifest

**Files:**
- Create: `tools/importer/src/vtf.ts`, `tools/importer/src/media.ts`, `tools/importer/src/manifest.ts`, `tools/importer/src/vtf.test.ts`, `tools/importer/src/media.test.ts`
- Modify: `tools/importer/src/cli.ts`, `tools/importer/src/items.ts`, `shared/data/tuning.json` (add `mapMaterials`)
- Create generated outputs (not committed): `generated/assets/local/icons/*.webp`, `generated/assets/local/materials/*.webp`, `generated/assets/local/sounds/**/*.wav`, `generated/assets/local/fx/*.webp`, `generated/assets/manifest.json`

**Interfaces:**
- Consumes: `VPK`, `ROSTER`, `GameData` from Task 4.
- Produces:
  - `decodeVTF(buf: Buffer): { width: number; height: number; rgba: Buffer }` — supports VTF 7.0–7.5, high-res mip level 0, formats 0 RGBA8888, 1 ABGR8888, 2 RGB888, 3 BGR888, 12 BGRA8888, 13 DXT1, 14 DXT3, 15 DXT5; skips low-res thumbnail and header extras correctly; errors with format id on unsupported formats.
  - `runImport(sourceDir: string, repoRoot: string): ImportResult` — full pipeline; `ImportResult` has `files`, `totalBytes`, `warnings`, `weapons`, `manifest`.
  - `generated/assets/manifest.json` exact keys: `version: 1`, `materials: Record<mapMaterialKey, url>`, `operators: {raiders, wardens}` (model base URLs, filled in Task 6), `particles: {smoke, muzzle, flash, fire, spark, explosion}` (generated sprites), `radar: {iconUrl}` (siesta icon generated locally, not copied from maps), `files: [{path, sha256, size}]`.
  - `MAP_MATERIAL_KEYS`: `sand_floor, cobble_floor, sand_wall, plaster_wall, stone_wall, terracotta, wood_door, wood_crate, metal, shutter, dark_stone, awning`. `tuning.json.mapMaterials[key]` names the reference VMT source path under `materials/`; importer resolves `$basetexture` from the VMT text and extracts that VTF.

- [ ] **Step 1: Write failing media tests**

`vtf.test.ts` (gated on `SOURCE_GAME_DIR`): pick a real CS:GO icon VTF via VPK (`materials/panopticon`/inventory icon path discovered from roster); decode returns power-of-two width/height, `rgba.length === w*h*4`, at least one alpha > 0; unsupported format id throws containing the id. `media.test.ts`: call `runImport(sourceDir, tempRepo)`; assert every `weapons[id].model.icon`, `.sounds.fire`, `.model.view + '.mdl'` resolves to a file in `tempRepo/generated`; every manifest material/webp exists and is non-empty; each of the six particle sprites exists; `manifest.files.length > 80`; every weapon icon is WebP ≤ 128×128; total size of icons+sounds+fx+materials reported; exporting from a fake VTF with format 99 throws; extracting a VPK path containing `..` throws. Run: `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run`; expect FAIL.

- [ ] **Step 2: Implement VTF decode and image encoding**

Read VTF header fields (signature `VTF\0`, version, header size, width/height, frames, first frame, high-res format, mip count, low-res format/dims, depth for ≥7.2, resources for ≥7.3). Compute data start = header + low-res image (if low-res dims non-zero) + padding to header size when version ≥ 7.3. Decode the largest mip (first in file order after low-res? VTF stores mips smallest→largest, so largest is last; locate via iterative mip sizes or offset to the end region). Implement DXT1/3/5 block decode and uncompressed swizzles. Encode WebP with `sharp(rgba, {raw:{width,height,channels:4}}).resize(...).webp({quality:82})`.

- [ ] **Step 3: Implement extraction, FX sprites, manifest and wire full CLI**

Extract all weapon icons (inventory icon VTF → `generated/assets/local/icons/<id>.webp`), all `weapons.json` sounds (copy WAV bytes to `generated/assets/local/sounds/<id>/<name>.wav`; throw listing missing VPK path), map material textures (VTF → `generated/assets/local/materials/<key>.webp`, resize to max 1024 px), and generate particle/radar sprites with `sharp` into `generated/assets/local/fx/` (SVG/radial gradients: soft smoke puff, bright flash, muzzle star, fire blob, spark streak, explosion burst; a simple `siesta` radar icon SVG). `runImport` writes `weapons.json` (data stage + manifest-linked URLs remain as declared), `manifest.json`, and `import-report.json` (totals per category, missing/optional warnings). CLI runs `runImport`. Run tests and CLI; verify counts.

- [ ] **Step 4: Commit**

```powershell
git add tools/importer shared/data/tuning.json
git commit -m "feat: import reference icons textures sounds and fx sprites"
```

---

### Task 6: Real reference-model proof — Marauder viewmodel and operator models in the browser

**Files:**
- Create: `tools/importer/src/models.ts`, `tools/importer/src/models.test.ts`
- Modify: `tools/importer/src/cli.ts`, `tools/importer/src/manifest.ts`
- Create: `client/src/vendor/source-model/{LICENSE,SourceModelLoader.js,MDLLoader.js,VVDLoader.js,VTXLoader.js,VMTLoader.js,VTFLoader.js}`
- Create: `client/src/debug/modelViewer.ts`, `client/playwright.config.ts`, `client/tests/model-proof.spec.ts`, `scripts/prepare.ps1`
- Modify: `client/src/main.ts`, `client/index.html`, `client/package.json`

**Interfaces:**
- Consumes: `VPK`, `runImport`, `manifest.json`, `weapons.json` from Tasks 4–5; built client copied into `generated/webroot`.
- Produces:
  - `extractModelBundle(vpk: VPK, outDir: string, modelBase: string, manifestFiles: FileRecord[]): void` — for base `/assets/local/models/weapons/v_rif_ak47`-style paths, writes `.mdl`, `.vvd`, `.dx90.vtx` and every referenced material `.vmt` + `.vtf` under `generated/assets/local/materials/...` so the client can load `<base>` at runtime. Model roster: viewmodels for all 14 gun ids (`model.view` in `weapons.json`); operator bases in manifest `operators.raiders` and `operators.wardens` (use real reference operator models such as `tm_phoenix` for `operators.raiders` and `ctm_sas` for `operators.wardens`, verified present in VPK). Any missing required model/skeleton/material throws with the VPK path.
  - `scripts/prepare.ps1 -SourceDir <path>`: runs importer, `npm --prefix client run build`, copies `client/dist/*` into `generated/webroot/` (keeping `.keep`). This is the artifact `go run ./cmd/server` serves.
  - Debug URL `/?debugModel=marauder|operator_raiders|operator_wardens`: renders the real model on a neutral backdrop with a fixed camera; on success sets `window.__modelReady = true` and `window.__modelStats = {meshes, triangles, bones}`; on failure sets `window.__modelError`.
  - Client vendored loader API: `loadSourceModel(baseUrl: string): Promise<{ group: THREE.Group; bones: THREE.Bone[]; stats: {meshes: number; triangles: number; bones: number} }>` (adapts MIT `gkjohnson/source-engine-model-loader` to current Three.js; keep its LICENSE).

- [ ] **Step 1: Write failing model tests**

`models.test.ts` (gated on `SOURCE_GAME_DIR`): extract Marauder bundle into a temp dir and assert `.mdl/.vvd/.dx90.vtx` exist, `.mdl` starts with `IDST`, at least one `.vmt` and one `.vtf` material file were extracted, manifest `files` includes them; extracting a nonexistent model base throws with that base; manifest `operators.raiders` and `operators.wardens` are non-empty URLs with a matching `.mdl`. Playwright `tests/model-proof.spec.ts`: for each debug model, open `/?debugModel=<id>`, wait for `__modelReady === true` (timeout 20 s), assert no `__modelError`, `stats.meshes > 0`, `stats.triangles > 0`; for operators assert `stats.bones > 0`; take a screenshot and assert at least 10% of sampled pixels differ from the page background; assert no browser console errors. Run: `pwsh -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` then `npm --prefix client run test:e2e -- tests/model-proof.spec.ts`; expect FAIL.

- [ ] **Step 2: Implement model extraction and vendored loader**

`models.ts`: resolve each weapon viewmodel base + operator models; determine required VMT/VTF by parsing MDL texture names and directories (or a roster-driven explicit material list from `tuning.json.modelMaterials[base]` if MDL parsing is deferred); copy bytes from VPK into `generated/assets/...` preserving `models/...` and `materials/...` relative paths. In the client, vendor the MIT loader files; update for installed Three.js (replace removed format/encoding constants, set color spaces, keep skinning attributes, name bones from MDL bone names); add a `loadSourceModel(baseUrl)` wrapper that also resolves material URLs through `/assets/local/materials/...` produced by the loader's VMT/VTF pipeline. **Builder note:** if the runtime Source model loader cannot render reference v49 models after reasonable fixes, replace it with a local MDL/VVD/VTX→GLB conversion inside the importer while keeping the same `loadSourceModel` interface, manifest model URLs and Playwright proof. Players/operators must end in a natural standing pose (arms down), never a T-pose.

- [ ] **Step 3: Add debug viewer, prepare script and Playwright config**

`modelViewer.ts`: load manifest via `/api/manifest`, resolve weapon viewmodel from `/api/weapons` or operator from manifest, call `loadSourceModel`, normalize camera framing, render a `WebGLRenderer` canvas at devicePixelRatio ≤ 1.5 with ambient + directional light; for operators apply a simple natural standing pose by rotating named arm bones (`UpperArm`/`Forearm`/`Clavicle` patterns), verify visually via screenshot. `playwright.config.ts`: `testDir: './tests'`, `use.baseURL = 'http://127.0.0.1:18080'`, `webServer: { command: 'go run ./cmd/server -addr 127.0.0.1:18080', cwd: '..', url: 'http://127.0.0.1:18080/api/health', reuseExistingServer: true, timeout: 120000 }`. `prepare.ps1` as defined. `main.ts` routes `?debugModel=` to the debug viewer, otherwise placeholder. Server `/api/manifest` (placeholder handler until Task 10) serves `generated/assets/manifest.json` from embed.

- [ ] **Step 4: Run proof, fix until green, commit**

Run: `pwsh -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` then `npm --prefix client run test:e2e -- tests/model-proof.spec.ts`; expect 3 models PASS with screenshots saved. This task is the go/no-go gate for real reference models: do not start Task 7 until Marauder and both operators render. Commit only source files and the vendored loader (generated assets stay untracked). Commit source files + vendored loader only (generated assets excluded):

```powershell
git add tools/importer client/src client/tests client/playwright.config.ts client/package.json client/package-lock.json client/index.html scripts/prepare.ps1
git commit -m "feat: prove real viewmodel and operator models in browser"
```

---

### Task 7: Game data loader, lobby/round state machine, economy, buy/sell and Charge

**Files:**
- Create: `internal/game/data.go`, `internal/game/sim.go`, `internal/game/round.go`, `internal/game/economy.go`, `internal/game/buy.go`, `internal/game/bomb.go`
- Create: `internal/game/testdata/weapons.json` (copy of generated/data/weapons.json; numbers/URLs only, no binaries), `internal/game/data_test.go`, `internal/game/round_test.go`, `internal/game/buy_test.go`, `internal/game/economy_test.go`, `internal/game/bomb_test.go`

**Interfaces:**
- Consumes: `World`, `MapJSON`, `MoveState`, `StepMovement`, `Input` from Tasks 2–3; data schema from Task 4.
- Produces:
  - `type GameData struct { Weapons map[string]WeaponDef; Gear map[string]GearDef; Grenades map[string]GrenadeDef; Economy EconomyDef }` mirroring Task 4 JSON (camelCase JSON tags); `func LoadGameData(data []byte) (*GameData, error)` validating all 14 weapon ids, 5 grenade ids, 3 gear ids, Marauder reference values and positive prices/damage/cycle time.
  - `type Team uint8` (`TeamRaiders=1`, `TeamWardens=2`), `type Phase uint8` (`PhaseLobby, PhaseFreeze, PhaseLive, PhaseRoundEnd, PhaseHalftime, PhaseMatchEnd`), `type PlayerID uint32`.
  - `type MatchConfig struct { FirstTo int; Freeze, Round, Bomb, Plant, Defuse, DefuseKit, BuyWindow, RoundEndDelay float64; Seed int64 }`; `func DefaultMatchConfig() MatchConfig` (firstTo 8, freeze 5, round 105, bomb 40, plant 3.2, defuse 10, defuseKit 5, buyWindow 20, roundEndDelay 5, seed 1). `firstTo` must be 5, 8 or 13.
  - `type Loadout struct { Primary, Secondary string; HasBlade, DefuseKit, HasBomb bool; Grenades map[string]int }`.
  - `type Player struct { ID PlayerID; Name string; Team Team; Slot int; Connected, Ready, Host, Alive bool; Move MoveState; Yaw, Pitch float64; Health, Armor int; Helmet bool; Money int; Loadout Loadout; ActiveSlot uint8; ... }` (Task 8 adds weapon runtimes).
  - `func NewSim(w *World, data *GameData, cfg MatchConfig) *Sim`; `func (s *Sim) AddPlayer(name string, team Team) PlayerID`; `func (s *Sim) RemovePlayer(id PlayerID)`; `func (s *Sim) SetTeam(id PlayerID, team Team) error` (lobby only, target team < 5; resets Ready); `func (s *Sim) SetReady(id PlayerID, ready bool) error`; `func (s *Sim) SetHost(id PlayerID)`; `func (s *Sim) SetFirstTo(id PlayerID, firstTo int) error` (host only, lobby only); `func (s *Sim) Buy(id PlayerID, item string) error`; `func (s *Sim) Sell(id PlayerID, item string) error`; `func (s *Sim) Step(inputs map[PlayerID]Input) []Event`; `func (s *Sim) ApplyDamage(target *Player, healthDmg, armorDmg int, attacker PlayerID, weapon string, headshot bool) []Event`; `func (s *Sim) Phase() Phase`, `Tick() uint32`, `Scores() (int, int)`.
  - Sentinel errors: `ErrNotEnoughMoney, ErrBuyClosed, ErrNotInBuyZone, ErrNotAllowed, ErrAlreadyOwned, ErrGrenadeLimit, ErrNotOwned, ErrTeamFull, ErrLobbyOnly, ErrNotHost, ErrBadSetting`.
  - `type Event struct { Type EventType; Actor, Target PlayerID; Pos, Pos2 Vec3; Weapon string; Value int32; Flags uint8 }` plus `EventType` constants: `EvShot, EvImpact, EvDryFire, EvReloadStart, EvReloadEnd, EvSwitch, EvZoom, EvHitConfirm, EvDamage, EvKill, EvFootstep, EvLanded, EvJumped, EvGrenadeThrown, EvGrenadeBounce, EvExplosion, EvFlash, EvSmokeBloom, EvSmokeEnd, EvFireStart, EvFireEnd, EvPlantStart, EvPlanted, EvDefuseStart, EvDefused, EvBombPickup, EvBombDrop, EvRoundStart, EvRoundEnd, EvMatchEnd, EvBuy, EvSell, EvPickup`.

- [ ] **Step 1: Copy the generated weapon data and write failing tests**

Run the Task 4 importer if needed and copy `generated/data/weapons.json` → `internal/game/testdata/weapons.json`. Tests:
- `data_test.go`: `TestLoadGameData` loads testdata; Marauder values equal spec; removing `weapons["titan"]` or setting `damage:0` returns error naming the id. `TestDefaultConfig`: exact defaults above.
- `round_test.go`: `TestLobbyStartConditions` (AddPlayer auto-balances to smaller team; needs ≥1 per team and all connected Ready; `SetTeam` fails once team has 5; non-host `SetFirstTo` returns `ErrNotHost`; valid host setting 5/8/13 accepted, others `ErrBadSetting`; Start moves to `PhaseFreeze`, freeze ends after 5 s to `PhaseLive`). `TestRoundWinConditions` using `ApplyDamage` kills and a short test config: all Wardens dead → Raider; all Raiders dead before plant → Warden; all Raiders dead after plant does NOT end round; bomb explosion → Raider; defuse → Warden; time expiry before plant → Warden; time never expires after plant. `TestHalftimeSwapAndReset`: with FirstTo=5 (swap after 4 rounds), after round 4 scores swap with teams, every player is Alive with default pistol+blade, `Money == 800`, `Armor == 0`, no primary/grenades/kit, loss streaks reset, Charge assigned to a Raider; match ends at 5 with `PhaseMatchEnd`. `TestRematchResetsToLobby`: after `PhaseMatchEnd` + 5 s, the sim returns to `PhaseLobby` with scores 0-0, teams kept, everyone unready, loadouts/armor/money reset, and Ready-ing up again starts a fresh match. `TestPlayerDisconnectDropsBomb`: removing the Raider carrier drops Charge at their feet; another Raider holding `BtnUse` nearby picks it up.
- `buy_test.go`: `TestBuyRules` — `Sim.Buy` during freeze inside Raiders/Wardens spawn succeeds and deducts exact price; live after 20 s returns `ErrBuyClosed`; outside own buyzone returns `ErrNotInBuyZone`; wrong-team item `ErrNotAllowed` (marauder for Wardens, sentinel for Raiders, defuse_kit for Raiders); duplicate primary returns `ErrAlreadyOwned`; 5th grenade `ErrGrenadeLimit`; 3rd flashbang `ErrGrenadeLimit`; insufficient money `ErrNotEnoughMoney`; `Sell` refunds exact price and removes item; `vest` sets Armor=100, `vest_helmet` sets Helmet; `TestLoadoutPersistenceWithinHalf` survives with remaining armor/primary/grenades and full ammo next round, dead player loses everything except default pistol+blade; surviving Raider keeps Charge if carrier. 
- `economy_test.go`: `TestEconomyRewards` — win 3250 for all players; loss ladder 1400→1900→2400→2900→3400→3400; reset on win; plant gives 800 to every Raider at round end whether won or lost; `ApplyDamage` kill awards from weapon data (blade 1500, wasp 600, marauder 300, titan 100, default 300); cap 16000.
- `bomb_test.go`: `TestBombPlantDefuseAndExplode` — Raider carrier inside bombsite holds `BtnUse` for 3.2 s → EvPlanted, movement locked during plant, releasing early cancels with no plant; BtnUse outside site does nothing; Warden within 64 u holds BtnUse 10 s (5 s with kit) → EvDefused + Warden win, releasing resets progress; bomb explodes at 40 s → Raider win; planted timer survives carrier death.

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./internal/game -run 'TestLoadGameData|TestDefaultConfig|TestLobbyStartConditions|TestRoundWinConditions|TestHalftimeSwapAndReset|TestPlayerDisconnectDropsBomb|TestBuyRules|TestLoadoutPersistenceWithinHalf|TestEconomyRewards|TestBombPlantDefuseAndExplode' -v`; expect FAIL.

- [ ] **Step 3: Implement the sim core**

`Sim.Step`: handle lobby auto-start; phase timers in ticks; movement for live connected players (freeze/lobby/bomb-plant lock skip movement; dead skip); `BtnUse` bomb plant/defuse/pickup; round-end detection; economy at round end; halftime swap/reset; round reset (respawn at team spawn slot, `sparrow` + `blade` for Raiders, `hush` + `blade` for Wardens, 100 HP, keep loadout for survivors, Charge assignment, ammo/armor semantics); match end. Economy and buy logic in their files. `ApplyDamage` subtracts health, kills when ≤ 0, marks `Alive=false`, drops primary/secondary? (primary/pistol drop handled in Task 8; Charge drops here), emits EvDamage/EvKill, awards killer money from `GameData` killReward for that weapon (default 300; blade 1500 if blade id), checks round end. All timing uses ticks (`dt=1/64`) not wall clock.

- [ ] **Step 4: Run tests until green, commit**

```powershell
go test ./internal/game -run 'TestLoadGameData|TestDefaultConfig|TestLobbyStartConditions|TestRoundWinConditions|TestHalftimeSwapAndReset|TestPlayerDisconnectDropsBomb|TestBuyRules|TestLoadoutPersistenceWithinHalf|TestEconomyRewards|TestBombPlantDefuseAndExplode' -v
git add internal/game
git commit -m "feat: add match rules economy buying and bomb logic"
```

---

### Task 8: Weapons and combat simulation

**Files:**
- Create: `internal/game/weapon.go`, `internal/game/combat.go`, `internal/game/hitbox.go`, `internal/game/history.go`, `internal/game/weapon_test.go`, `internal/game/combat_test.go`
- Modify: `internal/game/sim.go`, `internal/game/data.go` (weapon def fields as needed)

**Interfaces:**
- Consumes: Task 7 `Sim`, `Player`, `GameData`, `ApplyDamage`.
- Produces:
  - `type WeaponInstance struct { ID string; Slot uint8; Ammo, Reserve int; Scoped bool; ZoomLevel int; Silencer bool; NextFireTick, ReloadEndTick, DrawEndTick, LastFireTick uint32; ShotsFired int; Reloading bool; ... }`; `func (s *Sim) ActiveWeapon(p *Player) *WeaponInstance`; `func (s *Sim) WeaponDefFor(w *WeaponInstance) *WeaponDef`.
  - `type HitGroup uint8` (`HitHead, HitChest, HitStomach, HitLeg`); `func ComputeDamage(def WeaponDef, group HitGroup, dist float64, armor int, helmet bool) (healthDmg, armorDmg int)`; `func RangeModified(def WeaponDef, dist float64) float64`; `func CurrentInaccuracy(def WeaponDef, st *MoveState, duckFrac float64, w *WeaponInstance, sinceFireTicks uint32) float64` (inaccuracy units, radians conversion at shot time); `func (s *Sim) RewindPos(id PlayerID, viewTick, now uint32) Vec3`.
  - `Sim.Step` now selects slots (`Slot 1..5`, 0 = no change; `BtnLastWeapon`, `BtnCycleGrenade` reserved for Task 9), handles draw, firing, reload, zoom, semi/auto/burst/bolt gating, recoil/accuracy, hitscan with penetration, lag compensation, drops/pickup, and emits events for Task 10/14/16. Weapon runtime persists per player across rounds when alive.
  - `Sim.RecordHistory(now)` called at end of each Step; history ring 64 ticks.

- [ ] **Step 1: Write failing weapon/combat tests**

Use a synthetic open arena world (floor 6000×6000, wall at x=1000) and a `testGameData(t)` loaded from `testdata/weapons.json`. Tests:
- `combat_test.go` — `TestComputeDamage` table using real Marauder def: unarmored chest 36/0 armor; armored chest (armor 100, no helmet) 28 health, 4 armor; armored helmeted headshot 112 health (kills), 16 armor; unhelmeted headshot 144 health, 0 armor; legs 27/0 (36×0.75); stomach 45/0 (36×1.25); `RangeModified` = `36 * 0.98^(500/500)` at 500 u; `HitGroupAt` rays through head/chest/stomach/legs centers return the right group for standing and crouched hulls; `TestLagCompensation` moves target 64 u over 6 ticks, shooter with `Input.Tick = now-6` hits the old position within 200 ms cap; older than 13 ticks clamps to 200 ms. `TestWallPenetration` shoots through a 32 u penetrable crate (damage reduced, hit lands) and a 160 u non-penetrable wall (no hit); three penetrable layers stop after two. `TestWeaponSwitchDropPickup` killed player drops primary; nearby living player holding BtnUse picks it up, ammo carried; drop of active weapon swaps to pistol/blade.
- `All-gun pass` — `TestAllGunsFireAndReload`: table over all weapon ids in `testdata/weapons.json`: spawn with it, give full ammo, fire once (or swing for blade), assert EvShot/appropriate event, ammo decremented, reload cycle completes at `reloadTime` (blade skips), and max player speed applied matches data; `TestFriendlyFireOff`: a Raider shooting a Warden damages, a Raider shooting another Raider deals 0 health/armor damage (same as self-damage exception for grenades only).
- `weapon_test.go` — `TestFireRateAmmoAndReload`: holding fire with Marauder emits shots at 0.1 s spacing (≤ 10 in 1 s), mag drains to 0 then EvDryFire, `R` starts reload, reload ends at `reloadTime`, ammo refilled from reserve, firing during reload blocked, reload cancels on slot switch; Sparrow/Rook/Hammer semi-auto fire at most once per press (holding does not repeat); Titan/Kestrel bolt cycle blocks the next shot for cycle time and un-scopes briefly; burst-capable weapons fire 3-round burst when toggled by BtnAlt? (if `fireModes` includes burst); Wraith/Hush `BtnAlt` toggles silencer and changes sound/fire event flag. `TestSpreadAndRecoil`: `CurrentInaccuracy` crouch < stand < moving; air adds jump inaccuracy; with seeded RNG 500 shots from Marauder standing still all land inside 3× the cone and crouching spread RMS is smaller; 10-shot Marauder spray raises pitch (upward) by > 2° overall, drifts horizontally later, and recovers after firing stops; deterministic sequence with same seed. `TestZoom`: Titan RMB scopes to zoom FOV list with zoom time, scoped movement uses lower speed if defined (`maxSpeed`), firing while scoped un-scopes; `TestPlayerMoveSpeedByWeapon`: blade 250, Marauder 215, Titan 200, Sentinel 225 (from data; assert values from fixture).

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./internal/game -run 'TestComputeDamage|TestLagCompensation|TestWallPenetration|TestWeaponSwitchDropPickup|TestAllGunsFireAndReload|TestFriendlyFireOff|TestFireRateAmmoAndReload|TestSpreadAndRecoil|TestZoom|TestPlayerMoveSpeedByWeapon' -v`; expect FAIL.

- [ ] **Step 3: Implement combat and weapon handling**

Accuracy/recoil: inaccuracy in weapon units converted to angular spread like Source (`atan(inaccuracy / 100?)` — use the standard CS:GO relation with data units, tune against tests and document constant in `weapon.go`); recoil pattern from seed/angle/magnitude/variance/heatPerShot with CS:GO-style spray curves (Marauder and Sentinel/Marauder reference), deterministic per player/weapon per spray, decaying via recovery fields. Damage: hitgroup multipliers head ×4 (sniper/Titan data if different), chest ×1, stomach ×1.25, legs ×0.75; range falloff per 500 u; armor formula: when armor > 0 and (group != head || helmet), `health = round(raw * armorRatio * 0.5)` and `armorDmg = round((raw - raw*armorRatio*0.5) * 0.5)` (Marauder armored chest = 28 health / 4 armor, as tested); unarmored or unhelmeted head applies full damage. Penetration uses `Solid.Penetrable`/`Thickness` and `WeaponDef.Penetration`; reduce damage per layer; max 2. Rewind uses `Input.Tick` clamped to `[now-13, now]`. Fire events include origin, aim direction, hit point, hit player/group (for HUD/tracer).

- [ ] **Step 4: Run full sim tests and race detector, commit**

Run: `go test ./internal/game -v` and `go test -race ./internal/game`; expect PASS. Commit:

```powershell
git add internal/game
git commit -m "feat: add weapons hitscan recoil armor and lag compensation"
```

---

### Task 9: Grenades, utility effects, fire/smoke/flash and spotted logic

**Files:**
- Create: `internal/game/grenade.go`, `internal/game/utility.go`, `internal/game/spotted.go`, `internal/game/grenade_test.go`, `internal/game/utility_test.go`, `internal/game/spotted_test.go`
- Modify: `internal/game/sim.go`, `internal/game/weapon.go` (grenade slot selection/throw)

**Interfaces:**
- Consumes: `Sim`, `GrenadeDef`, `World`, `Spotted` camera state.
- Produces:
  - Exported state structs for snapshots (Task 10): `type ProjectileState struct { ID uint32; Kind string; Pos, Vel Vec3; Owner PlayerID; ... }`; `type SmokeState struct { ID uint32; Pos Vec3; Radius float64; EndTick uint32; ... }`; `type FireState struct { ID uint32; Pos Vec3; Radius float64; EndTick uint32; ... }`.
  - `func (s *Sim) SmokeBlocks(a, b Vec3) bool` (segment vs any active smoke sphere, 144 u radius); `func (s *Sim) ComputeSpotted() `; `func (s *Sim) SpottedFor(team Team) []PlayerID`; `func (s *Sim) FlashDurationFor(viewer *Player, flashPos Vec3) float64`.
  - `Sim.Step` handles active slot 4 (cycle grenade type with `BtnCycleGrenade`), throw on `BtnFire` (full `throwSpeed`) / `BtnAlt` (underhand `underhandSpeed`), projectile integration/bounce, detonation, effects, fire extinguish, and spotted set updates. Events per Task 7 list.

- [ ] **Step 1: Write failing utility tests**

- `grenade_test.go` — `TestThrowModesAndBounce`: full throw speed > underhand; projectile inherits 50% player velocity; hitting wall reflects velocity with `restitution`, emits EvGrenadeBounce, comes to rest, never tunnels; `TestGrenadeInventoryAndCap`: slot 4 cycles owned grenades; throwing decrements count and removes at zero; cannot throw without grenade; buy cap already enforced in Task 7.
- `utility_test.go` — `TestSmokeBlocksVisionAndExtinguishes`: after 1.6 s fuse at a point, active smoke for 18 s; `SmokeBlocks` true for a segment crossing the sphere, false for a segment beside it; enemy behind smoke is not spotted; a fire inside the radius is removed on bloom (EvFireEnd) while a fire outside survives; `TestFlashScaling`: direct close view full ≈ 5 s; edge of view cone shorter; facing > 90° away → 0; behind non-penetrable wall → 0; further distance shorter; flash affects teammates too; `TestFragGrenade`: at 0 u distance ≤ 98 health damage (armor applies, 98 raw), at half radius less, at/outside radius 0, behind wall 0, teammate takes 0 (friendly fire off), thrower takes self-damage; `TestFirebombAndIncendiary`: ignites on ground, pool lasts 7 s, player inside takes repeated health damage (armor applies), player just outside takes 0, pool disappears after duration, smoke bloom removes it; incendiary behaves identically for Wardens.
- `spotted_test.go` — `TestSpottedRule`: teammate always visible; enemy inside a living teammate's 100° horizontal FOV with clear LOS is spotted for that team; enemy behind observer → not spotted; enemy seen by either of two teammates → spotted; smoke-blocked LOS → not spotted, but lingers for 1 s (64 ticks) after LOS is lost; no living teammates → nobody spotted.

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./internal/game -run 'TestThrowModesAndBounce|TestGrenadeInventoryAndCap|TestSmokeBlocksVisionAndExtinguishes|TestFlashScaling|TestFragGrenade|TestFirebombAndIncendiary|TestSpottedRule' -v`; expect FAIL.

- [ ] **Step 3: Implement utility**

Grenade sphere physics (radius 4 u) integrates at 64 Hz using gravity 800 and `World.Raycast` for collisions, reflect velocity with restitution and apply ground friction; detonate per kind. Smoke: blooms at fuse end at projectile position, 18 s, radius 144. Flash: LOS check against world (smoke also blocks per design), duration = `flashMaxSeconds` × facing factor (dot of viewer forward and normalized direction to flash, 0 below `flashMinDot`) × distance factor × LOS. Frag: `maxDamage` (98) falls linearly/quadratically with distance inside radius 350; LOS from blast to player chest; armor formula from Task 8; friendly fire off except self. Firebomb/incendiary: on ground impact creates fire pool radius 150 for 7 s; tick 4×/s, DPS from spec with armor formula; extinguished by any smoke whose radius covers fire center. Input `BtnFire`/`BtnAlt` edge-triggered for throws; after throw, select previous weapon and clear active grenade. Spotted: computed each tick after movement/effects; linger 64 ticks; FOV 100° horizontal via dot(flatten(forward), flatten(toEnemy)) ≥ cos(50°), target point = enemy eye height (standing/crouched), observer eye = EyeHeight(duckFrac)+Pos.Y, clear LOS (world + smoke), enemy alive; team needs a living observer other than the target themselves.

- [ ] **Step 4: Run full sim tests, commit**

Run: `go test ./internal/game -v`; expect PASS. Commit:

```powershell
git add internal/game
git commit -m "feat: add grenades utility effects and spotted radar logic"
```

---

### Task 10: Snapshots, binary protocol, WebSocket server and lobby

**Files:**
- Create: `internal/game/snapshot.go`, `internal/game/snapshot_test.go`
- Create: `internal/net/protocol.go`, `internal/net/protocol_test.go`, `internal/net/testdata/snapshot_v1.bin`, `internal/net/testdata/snapshot_v1.json`
- Create: `shared/testdata/snapshot_v1.bin`, `shared/testdata/snapshot_v1.json` (copies of the net fixtures for the TypeScript client)
- Create: `internal/lobby/server.go`, `internal/lobby/server_test.go`
- Modify: `cmd/server/main.go`, `embed.go`, `embed_test.go`

**Interfaces:**
- Consumes: `Sim` from Tasks 7–9, `Input` from Task 3, `Event` from Task 7.
- Produces:
  - `type Snapshot struct { Tick uint32; AckSeq uint32; Self PlayerID; Phase Phase; PhaseEndsAt float64; Round int; ScoreRaiders, ScoreWardens int; FirstTo int; You PlayerPrivate; Players []PlayerState; Projectiles []ProjectileState; Smokes []SmokeState; Fires []FireState; Bomb BombState; Spotted []PlayerID; Events []Event }`; `func (s *Sim) BuildSnapshot(self PlayerID) Snapshot` — per-recipient `Spotted` for `self`'s team, includes all living/dead players, timers correct for late joiners. Field types detailed in `snapshot.go` and mirrored by the fixture.
  - `func EncodeSnapshot(Snapshot) []byte`, `func DecodeSnapshot([]byte) (Snapshot, error)`, `func EncodeInput(Input) []byte`, `func DecodeInput([]byte) (Input, error)` in `internal/net`. Input wire format (24 bytes, little-endian): `seq u32, tick u32, buttons u32, yaw f32, pitch f32, forward i8, side i8, slot u8, pad u8`. Snapshots: versioned binary with magic `"WSS1"`, u8 version, then fields in struct order; snapshot fixtures generated by `UPDATE_FIXTURES=1 go test ./internal/net -run TestSnapshotFixture` and committed to both `internal/net/testdata` and `shared/testdata`.
  - `type Config struct { FS fs.FS; MapJSON, WeaponsJSON, ManifestJSON []byte; FirstTo int; Seed int64 }`; `type Server struct`; `func NewServer(cfg Config) (*Server, error)`; `func (srv *Server) Handler() http.Handler`; `func (srv *Server) Run(ctx context.Context) error`; `func (srv *Server) stepOnce()` (test hook).
  - HTTP routes: `GET /`, static files from `FS` (webroot; `generated/webroot`), `GET /api/health` → 200 `{"ok":true}`, `GET /api/map` → `MapJSON`, `GET /api/weapons` → `WeaponsJSON`, `GET /api/manifest` → `ManifestJSON`, `GET /ws` WebSocket upgrade; unknown `/api/*` → 404 JSON; path traversal rejected; no directory listing.
  - JSON messages. Client→server: `{"type":"hello","protocol":1,"name":"..."}`; `{"type":"team","team":"raiders"|"wardens"}`; `{"type":"ready","ready":bool}`; `{"type":"setting","firstTo":5|8|13}`; `{"type":"buy","item":"marauder"}`; `{"type":"sell","item":"marauder"}`. Server→client: `welcome {type, playerId, protocol:1, tickRate:64, host:bool}`; `lobby {type, host, firstTo, phase, round, scoreRaiders, scoreWardens, players:[{id,name,team,ready,connected}]}`; `notice {type, code, message}`; `error {type, message}`. Binary client→server frames are inputs (24 bytes); binary server→client frames are snapshots. Send `lobby` broadcast whenever membership/team/ready/setting/phase/host changes.
  - Server loop: 64 Hz ticker; each tick drains latest queued input per client (at most one applied), calls `sim.Step`, broadcasts snapshot to every client (drop a client whose write queue is full or send blocks beyond 2 s); logs errors only. Join auto-assigns to the smaller team (tie → Raider), max 10 players. Name: trim, remove control chars, max 24 runes, empty → `Player`, duplicate → append ` (2)`, ` (3)`... Host: first connected player; if host disconnects or leaves, pass host to lowest-ID connected player. Team/ready/setting/buy/sell only before/after conditions per sim; errors → `notice`. Binary frame ≠ 24 bytes ignored; JSON > 1 KB or invalid → `notice`/ignore; > 128 messages/s per client → drop frames (rate limit); full server or protocol ≠ 1 → `error` then close code 1008. Client disconnect → `sim.RemovePlayer`; lobby broadcast.
  - `cmd/server/main.go`: flags `-addr :8080`, `-seed 1`; start checks: `generated/webroot/index.html` exists and is not placeholder, `generated/data/weapons.json`, `generated/assets/manifest.json` exist; otherwise print exact fix (`pwsh -File scripts/prepare.ps1 -SourceDir "<SOURCE_GAME_DIR>"`) and exit 1. Prints `Local: http://localhost:<port>` and every non-loopback IPv4 `LAN: http://<ip>:<port>`. Loads `MapJSON`, `Generated` data, creates Server, serves until SIGINT.

- [ ] **Step 1: Write failing protocol tests**

- `protocol_test.go`: `TestInputRoundTrip` for several inputs (negative axes, button bits, slot 5, yaw/pitch decimals) via encode→decode equality and len 24; `DecodeInput` rejects wrong length; `TestSnapshotRoundTrip` builds a populated `Snapshot` (2 players, projectile/smoke/fire/bomb, spotted set, several events), encode→decode deep-equal; `TestSnapshotFixture` writes/compares `shared/testdata/snapshot_v1.{bin,json}`. Run `go test ./internal/net -v`; expect FAIL.

- [ ] **Step 2: Write failing server tests**

`internal/lobby/server_test.go` (use `httptest.NewServer(srv.Handler())`, fake WS clients, tiny synthetic FS `fstest.MapFS`, test map/weapons/manifest; call `srv.stepOnce()` after sending to avoid ticker flakiness, plus one real-time test that waits 200 ms for ≥ 5 snapshots):
- `TestStaticAndAPIRoutes`: `/api/health` 200, `/api/map` returns bytes, `/api/weapons`, `/api/manifest`, `/` serves index, `/../embed.go`/`/api/nope` 404; no directory listing.
- `TestLobbyFlowAndSettings`: 2 clients hello; auto-assignment one Raider one Warden; both Ready → PhaseFreeze; welcome host true only for the first client; non-host `setting` → notice `not_host`; host sets 5 → lobby broadcast firstTo 5; buy invalid item → notice; valid buy during freeze → money deducted in snapshot.
- `TestSnapshotsAndPredictionAck`: after start, send input seq 1..3; call stepOnce; receive binary snapshot with `AckSeq == 3`; remote players present; events included.
- `TestMalformedAndRateLimit`: send 23-byte binary, garbage JSON, 10 KB name, 200 messages instantly; server stays up and next valid input still gets a snapshot; name trimmed/sanitized and XSS characters kept inert as data; malformed frames do not disconnect.
- `TestFullServerHostPassAndDisconnect`: 10 clients join; 11th receives `error` + close; host disconnects → next lowest-ID client becomes host and lobby broadcast says host; reconnecting client joins; disconnect of bomb carrier during live round → snapshot shows bomb dropped; reconnect is placed on smaller team as spectator until next round.
- `TestTickLoopRuns64Hz`: real `Run(ctx)` loop for ~400 ms; client receives ≥ 20 snapshots and tick values strictly increase.

- [ ] **Step 3: Implement snapshots, codec, server and main; run all tests**

Snapshot field specifics: `PlayerState { ID, Team, Pos, Vel, OnGround, DuckFrac, Stamina, Yaw, Pitch, Flags(bit0 alive, bit1 onGround, bit2 ducking, bit3 scoped, bit4 silenced), Health, Armor, Helmet, ActiveSlot, WeaponID, Ammo, Reserve, ZoomLevel }`; `PlayerPrivate { Money, Primary, Secondary, Grenades [5]uint8, HasBomb, DefuseKit, OwnedSlots }`; Task 15 adds `Kills, Deaths, Assists` to `PlayerState`; `BombState { Carrier PlayerID; Planted bool; Pos Vec3; PlantTick, ExplodeTick uint32; Defuser PlayerID; DefuseEndTick uint32; PlantProgress, DefuseProgress float32 }`; events encoded as generic field records by type. Run `$env:UPDATE_FIXTURES='1'; go test ./internal/net -run TestSnapshotFixture -v; Remove-Item Env:UPDATE_FIXTURES`, copy fixtures to `shared/testdata`, then `go test ./internal/net ./internal/lobby ./internal/game -v`; expect PASS. Wire `cmd/server/main.go` and run `go run ./cmd/server -addr 127.0.0.1:18080` after `prepare.ps1`; `curl http://127.0.0.1:18080/api/health` returns OK.

- [ ] **Step 4: Commit**

```powershell
git add internal/game/snapshot.go internal/game/snapshot_test.go internal/net internal/lobby shared/testdata cmd/server/main.go embed.go embed_test.go
git commit -m "feat: add snapshots websocket protocol and lobby server"
```

---

### Task 11: Client protocol codec, connection and lobby UI

**Files:**
- Create: `client/src/net/protocol.ts`, `client/src/net/connection.ts`, `client/src/ui/lobby.ts`, `client/src/net/protocol.test.ts`, `client/tests/lobby.spec.ts`
- Modify: `client/src/main.ts`, `client/src/styles.css`, `client/index.html`, `client/package.json` (add jsdom-free tests only; no new runtime deps)

**Interfaces:**
- Consumes: `shared/testdata/snapshot_v1.{bin,json}` from Task 10; server text/binary protocol from Task 10.
- Produces:
  - TS types `Team = 'raiders' | 'wardens'`, `Phase`, `InputFrame { seq, tick, buttons, yaw, pitch, forward, side, slot }`, `Snapshot` (exact mirror of Go `Snapshot`, including `PlayerPrivate`), `LobbyState`, `Welcome`, `Notice`, `Event`.
  - `encodeInput(i: InputFrame): ArrayBuffer` (24-byte little-endian layout pinned in Task 10), `decodeSnapshot(buf: ArrayBuffer): Snapshot`, `decodeJSON<T>(data: string): T`.
  - `class Connection { constructor(url: string); onWelcome?: (w: Welcome) => void; onLobby?: (l: LobbyState) => void; onSnapshot?: (s: Snapshot) => void; onNotice?: (n: Notice) => void; onClose?: (reason: string) => void; connect(name: string): void; sendInput(i: InputFrame): void; sendTeam(team: Team): void; sendReady(ready: boolean): void; sendSetting(firstTo: 5 | 8 | 13): void; sendBuy(item: string): void; sendSell(item: string): void; get connected(): boolean; }` — WebSocket binaryType `arraybuffer`; JSON sent as text; `window.location` host with `ws://` (or `wss://` if https) + `/ws`.
  - Lobby DOM (ids/data-role for tests): `#lobby` overlay with name input, connect button, team buttons `[data-team=raiders]` / `[data-team=wardens]`, ready button, player list `#lobby-players`, host-only first-to `<select id="first-to">` (5/8/13), notice/error line `#lobby-status`, keybind cheat sheet. Exposes `window.__appState: 'menu'|'lobby'|'loading'|'match'|'error'`; when a snapshot with phase ≠ `PhaseLobby` arrives, sets `loading`, then `match` once the Task 13 scene hook is ready (before Task 13 it sets `match` and shows the placeholder).
  - Server URLs are same-origin; no hardcoded LAN IP in client.

- [ ] **Step 1: Write failing codec tests**

`protocol.test.ts`: `decodeSnapshot` on the bytes of `shared/testdata/snapshot_v1.bin` deep-equals `snapshot_v1.json` (import JSON via `fs.readFileSync`); `encodeInput({seq:1,tick:64,buttons:0x201,yaw:-90,pitch:12.5,forward:1,side:-1,slot:3})` returns exactly the 24 little-endian bytes pinned in Task 10 (use a hardcoded hex expectation computed from the layout); unknown snapshot magic/version throws. Run `npm --prefix client test -- --run src/net/protocol.test.ts`; expect FAIL.

- [ ] **Step 2: Implement codec and Connection**

Use `DataView` little-endian; strings length-prefixed u16 + UTF-8 with TextEncoder/TextDecoder; validate buffer length and magic, throw readable errors. `Connection` wires open → send hello; message → text JSON handlers or binary snapshot decode; close → onClose(reason) and `window.__appState='error'` when mid-match (lobby UI shows "Disconnected — reload to rejoin"). It never auto-reconnects in v1. Browser tab visibility: on `visibilitychange`, record the hidden timestamp; when the tab becomes visible again after ≥ 30 s while the phase is live, close the socket and show the same disconnected message (matches the spec's hidden-tab rule).

- [ ] **Step 3: Build the lobby UI and app flow**

`lobby.ts` renders/updates lobby state with `textContent` only for names (no innerHTML), tracks local player id from welcome, disables team change when full/impossible, shows host controls only for host, shows Ready state on button, keeps error/notice line visible 4 s, stores name in `localStorage`. CSS: dark slate background with sand/teal accents, condensed uppercase headings, grid player list with Raider amber / Warden cool blue tags, responsive down to 1024 px, no external fonts/assets. Clicking canvas will later request pointer lock. `main.ts`: instantiate Connection on connect; fetch `/api/map` + `/api/weapons` + `/api/manifest` in parallel after welcome and cache in `window.__bootstrap`-shaped app state; on match phase set `window.__appState='match'` and show a placeholder element `#match-placeholder` ("siesta — loading world…") until Task 13.

- [ ] **Step 4: Add Playwright lobby test and run**

`tests/lobby.spec.ts`: page A and page B open `/`; enter names, click connect; each waits for `#lobby` visible and own name in player list; A clicks Wardens, B clicks Raiders (or whichever balances); A sets `#first-to` to 5 and expects B's select to show 5 (or disabled value); both click Ready; both wait for `#lobby` hidden and `window.__appState === 'match'` within 8 s; no console errors. Run `pwsh -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` then `npm --prefix client run test:e2e -- tests/lobby.spec.ts`; expect PASS. Run `npm --prefix client test -- --run`.

- [ ] **Step 5: Commit**

```powershell
git add client/src client/tests/lobby.spec.ts client/index.html client/package.json
git commit -m "feat: add client protocol lobby ui and matchmaking flow"
```

---

### Task 12: TypeScript movement parity and client-side prediction

**Files:**
- Create: `client/src/sim/constants.ts`, `client/src/sim/vec3.ts`, `client/src/sim/world.ts`, `client/src/sim/movement.ts`, `client/src/sim/movement.test.ts`, `client/src/prediction/predictor.ts`, `client/src/prediction/predictor.test.ts`
- Modify: `client/src/net/protocol.ts` and `shared/testdata/snapshot_v1.json` if Task 10 fixture shape needs the Task 12 test helpers (no new snapshot fields expected)

**Interfaces:**
- Consumes: `shared/testdata/movement_vectors.json` and `siesta.json` from Tasks 2–3; snapshot `PlayerState` fields.
- Produces:
  - Constants mirroring Go (`BtnJump=1, BtnDuck=2, BtnWalk=4, BtnFire=8, BtnAlt=16, BtnReload=32, BtnUse=64, BtnCycleGrenade=128, BtnLastWeapon=256, BtnDrop=512`; speeds; exported `TICK_DT = 1/64`).
  - `type MoveState { pos: Vec3; vel: Vec3; onGround: boolean; duckFrac: number; stamina: number; duckHeld: boolean; jumpHeld: boolean; lastDuckReleaseTick: number; lastJumpTick: number; lastLandTick: number; fallSpeed: number }`.
  - `class ClientWorld { constructor(map: MapData); raycast(origin: Vec3, dir: Vec3, maxDist: number): RayHit | null; overlapHull(pos: Vec3, halfWidth: number, height: number): boolean; }`.
  - `stepMovement(world: ClientWorld, st: MoveState, input: InputFrame, weaponMaxSpeed: number, tick: number, dt = TICK_DT): MoveEvent[]`; `hullHeight(duckFrac)`, `eyeHeight(duckFrac)`, `forwardFromYaw(yawDeg)`, `rightFromYaw(yawDeg)`, `stateFromPlayer(p: PlayerState): MoveState`.
  - `class Predictor { constructor(world: ClientWorld, selfId: number); readonly state: MoveState; pendingCount: number; predict(input: InputFrame, weaponMaxSpeed: number): void; reconcile(snapshot: Snapshot): void; }` — predicts only when `PhaseLive` and the local player is alive; drops acked inputs (`seq <= AckSeq`), resets the predicted move state to the local `PlayerState` (`Pos, Vel, OnGround, DuckFrac, Stamina`) from `snapshot.Players`, replays unacked inputs; ignores stale snapshots (`Tick` ≤ last).

- [ ] **Step 1: Add snapshot fields and write failing parity tests**

Use `PlayerState.DuckFrac`/`Stamina` added in Task 10; if they are missing, add them to the Go codec and regenerate fixtures (`$env:UPDATE_FIXTURES='1'; go test ./internal/net -run TestSnapshotFixture -v; Remove-Item Env:UPDATE_FIXTURES`), copy fixtures to `shared/testdata`, update `protocol.ts` decode + JSON fixture, rerun Task 11 tests. `movement.test.ts`: for every case in `movement_vectors.json`, construct `ClientWorld` from `fixture.course`, initialize state from case spawn, replay ticks exactly like the Go test (buttons, axes, yaw, weaponMaxSpeed) and assert final `pos/vel` within 0.01 u, `onGround` equal, `duckFrac/stamina` within 1e-3, event counts equal. `predictor.test.ts`: 5 predicted inputs, snapshot acking first 3 with matching authoritative state leaves `pendingCount === 2` and state equal to replay; a deliberately offset server position (10 u) snaps predicted state to server and replays remaining inputs; stale snapshot ignored; no prediction during freeze/dead. Run `npm --prefix client test -- --run src/sim/movement.test.ts src/prediction/predictor.test.ts`; expect FAIL.

- [ ] **Step 2: Port collision and movement to TypeScript**

Mirror the Go algorithms and math (Source units, float64-equivalent JS numbers): AABB boxes, ramp top planes, broadphase grid optional (map has < 150 solids, brute force fine), swept hull collision + 18 u step-up, 0.2 s duck interpolation, friction/accel/air accel/stamina. Keep function names and constants identical to Go; add comments only where the Source algorithm is non-obvious. Iterate until all vector cases pass exactly within tolerance. Any intentional divergence must be fixed in both languages, not papered over in tests.

- [ ] **Step 3: Implement Predictor and reconcile rules**

Client keeps pending inputs `{input, weaponMaxSpeed}`; `reconcile` uses `snapshot.AckSeq`, the local `PlayerState` (move fields and alive flag) and `snapshot.Phase`; if the server says dead/freeze, clear pending and adopt. Out-of-order/duplicate snapshots are ignored by tick.

- [ ] **Step 4: Run tests**

Run `go test ./internal/net ./internal/game -v` and `npm --prefix client test -- --run`; expect PASS. Commit:

```powershell
git add client/src/sim client/src/prediction client/src/net/protocol.ts shared/testdata internal/game/snapshot.go internal/net
git commit -m "feat: mirror reference movement in typescript with prediction reconciliation"
```

---

### Task 13: Three.js map scene, remote players, input and game loop

**Files:**
- Create: `client/src/render/mapMesh.ts`, `client/src/render/scene.ts`, `client/src/render/remotePlayers.ts`, `client/src/render/sky.ts`, `client/src/input/input.ts`, `client/tests/match-scene.spec.ts`
- Modify: `client/src/main.ts`, `client/src/styles.css`, `client/index.html`

**Interfaces:**
- Consumes: `MapData` from `/api/map`, `GameData` from `/api/weapons`, manifest from `/api/manifest`, `ClientWorld`, `Predictor`, `Connection`, loader from Task 6.
- Produces:
  - `buildMapMesh(map: MapData, manifest: Manifest, loader: THREE.TextureLoader): THREE.Group` — one merged `BufferGeometry` per material key from solid boxes and ramps (ramp = wedge with sloped top, vertical sides), world-aligned UVs (128 u per texture tile by default per material config), materials from `manifest.materials[key]` (`MeshLambertMaterial`, `SRGBColorSpace`, `RepeatWrapping`), fallback flat sand color if a key is missing (console warning); `props` boxes rendered non-colliding using same material lookup. No per-frame allocations.
  - `class SceneView { constructor(canvas: HTMLCanvasElement, map: MapData, manifest: Manifest, weapons: GameData); resize(): void; renderFrame(localPos: Vec3, yawDeg: number, pitchDeg: number, zoomFov: number | null): void; syncPlayers(snapshot: Snapshot, localId: number, nowMs: number): void; dispose(): void; }` — WebGLRenderer antialias, pixel ratio ≤ 1.5, outputColorSpace sRGB, fog, gradient sky dome, hemisphere + directional sun (no shadow maps), `PerspectiveCamera` near 4 far 12000; FOV computed from horizontal FOV 106° (16:9 default → vertical 73.74°), overridden by zoom FOV when scoped. Remote players: load operator model per team via cached `loadSourceModel(manifest.operators[team])`, natural standing pose from Task 6, position at feet, yaw, scale 1 (Source units); teammate name tag (DOM overlay or canvas sprite) and team tint marker only for teammates; hide any enemy for whom the local camera eye → enemy chest segment is blocked by an active smoke (reuse `smokeBlocks` from client sim utility in Task 16 — until then no smoke exists); interpolate snapshots with 100 ms delay (two-snapshot buffer, clamp extrapolation to 100 ms).
  - `class InputController { constructor(canvas: HTMLCanvasElement); requestPointerLock(): void; consume(): InputFrame-ready fields {forward, side, buttons, slot, yawDeg, pitchDeg}; setSensitivity(v: number): void; }` — pointer lock on canvas click; mousemove updates yaw (`yaw -= movementX * sens`) and pitch (`pitch -= movementY * sens`, clamp ±89°); WASD, Space, Ctrl, Shift, R, E, B, 1–5, Q, mouse buttons mapped to Go bits; `window.__debug.input` test hook.
  - App loop in `main.ts`: after welcome, fetch bootstrap JSON; on match phase build `ClientWorld`, `Predictor`, `SceneView`, `InputController`; `requestAnimationFrame` loop renders camera at `state.pos + eyeHeight(duckFrac)`, runs fixed 64 Hz accumulator producing InputFrame (seq++, tick = lastSnapshotTick), calls `predictor.predict(...)` and `connection.sendInput(...)`; each snapshot calls `predictor.reconcile`, updates `SceneView.syncPlayers`; `window.__appState='match'`, `window.__debug = { localPos: () => predictor.state.pos, phase: () => lastSnapshot.Phase, mapSolidCount, viewmodelId, buy: (id) => connection.sendBuy(id), fire... }` (debug object is read-only helpers for E2E).

- [ ] **Step 1: Write failing scene E2E test**

`tests/match-scene.spec.ts`: two pages join/ready (same helper as lobby test) with A as Raider and B as Warden; both wait for `window.__appState === 'match'` and `window.__debug.mapSolidCount() > 50`; wait 6 s for freeze to end (`__debug.phase() === 'live'`); assert canvas visible and screenshot has > 30% non-background pixel variance; record A's `localPos().z`, hold `W` for 700 ms, then assert z decreased by > 100 u (Raider spawn faces north, yaw 0 = −Z); assert no console errors and remote player count > 0. Run: `pwsh -File scripts/prepare.ps1 ...; npm --prefix client run test:e2e -- tests/match-scene.spec.ts`; expect FAIL.

- [ ] **Step 2: Implement map mesh, sky and scene**

Follow Source units. Ramp wedge geometry: footprint rect, top quad heights `YMin→YMax` along axis, four sides; UVs world-aligned on top and sides. Merge by material with `BufferGeometryUtils.mergeGeometries` (from three/examples/jsm/utils). Build a 12-box-gradient sky dome (BackSide sphere with vertex colors) and distance fog matched to sky horizon; directional light from the south-west at ~50° elevation, warm `0xfff1d6`, hemisphere light sky `0xbfd9ff` / ground `0xb08a5a`. Scene ambient exposure tuned so CS:GO textures read clearly. Texture loader: `colorSpace = SRGBColorSpace`, anisotropy min(4, renderer caps). Call `renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5) * resolutionScale)`, handle resize, pause rendering on `document.hidden`.

- [ ] **Step 3: Implement remote players and camera/game loop**

Remote player meshes are built lazily from manifest operator URLs; until models stream in, represent with a small team-colored marker (not a gameplay placeholder — models must appear within a few seconds; log load errors). For teammates attach a lightweight DOM/Sprite label with their name; enemies have no label. Hide enemy mesh + label when smoke LOS blocks (client-side function). Camera rotation: `camera.rotation.order='YXZ'; camera.rotation.set(pitchRad, yawRad, 0)`; camera position from predicted state + `eyeHeight(duckFrac)`; apply landing bob none. Freeze: movement prediction paused; send zero-axis inputs with the current view; during live send WASD/jump/etc. In loop, use `performance.now()` accumulator with max 4 catch-up steps; no per-frame GC churn (reuse input object).

- [ ] **Step 4: Run scene test, full TS unit tests and commit**

Run `npm --prefix client test -- --run`, `npm --prefix client run test:e2e -- tests/lobby.spec.ts tests/model-proof.spec.ts tests/match-scene.spec.ts`; expect PASS. Commit:

```powershell
git add client/src client/tests/match-scene.spec.ts client/index.html
git commit -m "feat: render siesta map remote players and predicted local movement"
```

---

### Task 14: Viewmodel, shooting UX, crosshair/scope and core HUD

**Files:**
- Create: `client/src/render/viewmodel.ts`, `client/src/hud/hudModel.ts`, `client/src/hud/hud.ts`, `client/src/hud/crosshair.ts`, `client/src/hud/hud.test.ts`, `client/tests/weapons.spec.ts`
- Modify: `client/src/main.ts`, `client/src/input/input.ts`, `client/src/render/scene.ts`, `client/src/styles.css`

**Interfaces:**
- Consumes: `loadSourceModel`, `weapons.json` model/sounds/icons URLs, `Snapshot`, `Event`, `Predictor`, `Connection`.
- Produces:
  - `class ViewModel { constructor(camera: THREE.PerspectiveCamera, weapons: GameData, renderer: THREE.WebGLRenderer); setWeapon(id: string | null): Promise<void>; update(dtSeconds: number, self: PlayerState, lookDelta: {dx, dy}, speed: number, onGround: boolean): void; onEvent(e: Event): void; readonly currentId: string | null; }` — attaches the loaded reference viewmodel to the camera at a fixed first-person transform (tuned per weapon id in a small `viewmodelPose` table), procedural sway from look delta, walk bob from speed, recoil kick on self `EvShot` (recover in ~0.15 s), reload dip/rotate between `EvReloadEnd - reloadTime` and `EvReloadEnd`, draw rise on `EvSwitch`, hide/shrink when `self.ZoomLevel > 0`. The real reference model must be visible; model load failures surface as visible error text, not empty hands.
  - `buildHudModel(): HudModel` — pure reducer: `applySnapshot(s, localId)` and `applyEvent(e)` update `{money, health, armor, helmet, ammo, reserve, weaponId, weaponSlot, grenadeCounts, hasBomb, roundTimeMs, scoreRaiders, scoreWardens, phase, killFeed[], hitMarkerAt, damageAt, flashUntil, scope, spectating, banner, notice, locationCallout, lowAmmo}`. Unit tests cover all transitions (timer format, hit marker, kill feed order/max 5, damage, buy notice, phase banner, spectating flag, Titan scope, dead state).
  - `class Hud { constructor(root: HTMLElement); render(model: HudModel): void; }` — DOM overlay updated only when model fields change; ids/data-role: `hud-money`, `hud-health`, `hud-armor`, `hud-ammo`, `hud-weapon`, `hud-timer`, `hud-score-raiders`, `hud-score-wardens`, `kill-feed`, `hit-marker`, `damage-vignette`, `flash-overlay`, `scope-overlay`, `round-banner`; weapon icon `<img>` from weapons.json icon URL; ammo `mag / reserve`.
  - `class Crosshair { update(opts: {mode: 'cross'|'dot'|'hidden'; gap: number; color: string; scoped: boolean; zoomLevel: number}): void; }` — CSS/DOM crosshair + scope overlay; settings persisted in localStorage (`crosshairColor`, `crosshairMode`, `crosshairGap`, `sensitivity`, `resolutionScale`).
  - Client fire input: while live/alive, BtnFire is held for auto weapons and briefly pressed for semi/bolt/pistol based on `weapons.json` `fireModes`; server is authoritative. On snapshot change of `You.ActiveSlot`/weapon id, call `viewModel.setWeapon(id)`. When `You.ZoomLevel > 0`, camera FOV uses `weapons[id].zoom[level-1].fov` and crosshair hidden, scope overlay visible.
  - Hit marker on `EvHitConfirm` with actor == self; red damage vignette on `EvDamage` target == self; kill feed from `EvKill` actor/target/weapon/headshot; own kill adds hit sound? (audio Task 16). HUD shows `banner` on `EvRoundEnd`/`EvPlanted` etc.

- [ ] **Step 1: Write failing HUD reducer tests**

`hud.test.ts`: `TestHudSnapshot`: given snapshot with money 4450, health 87, armor 100, ammo 27/90, round timer 97.4 s, scores 3–2 → formatted `"$4450"`, `"87"`, `"100"`, `"27 / 90"`, `"1:37"`, scores; dead player shows dead state; freeze shows `"0:05"`. `TestHudEvents`: hit confirm sets `hitMarkerAt`; damage sets `damageAt` and lowers health on next snapshot; kill feed keeps newest first and caps at 5; flash event sets `flashUntil = now + durationMs`; scope true when active weapon is Titan/Kestrel and ZoomLevel > 0. Run `npm --prefix client test -- --run src/hud/hud.test.ts`; expect FAIL.

- [ ] **Step 2: Implement HUD model, HUD DOM, crosshair and viewmodel**

Viewmodel transforms use Source-unit camera (`camera.add(group)` or scene child synced to camera); render order so weapon doesn't clip into walls: set viewmodel meshes `depthTest` normally but position within ~20–50 u of camera; if needed render viewmodel in a second pass with cleared depth. Pose table per weapon id (position/rotation/scale) tuned visually; default transform near camera lower-right pointing forward. Procedural animation math pure helper `viewmodelTransform(dt, state)` unit-testable (`viewmodel.test.ts` optional). Server `EvShot` for self drives kick + muzzle flash sprite + light + shell; tracers handled in Task 16, here local muzzle flash.

- [ ] **Step 3: Wire input, firing and HUD; add Playwright test**

`tests/weapons.spec.ts`: two pages start match; wait for live; page A (Raider) uses its default Sparrow pistol. Assert HUD money `$800`, health 100, armor 0, ammo `20 / 120`, weapon icon `<img>` loads (`naturalWidth > 0`), and the viewmodel screenshot shows gun pixels. Click the canvas to lock the pointer, fire one shot, wait 300 ms and assert the magazine count is `< 20`; press `R`, wait the reload time, assert ammo is back to `20 / 120`; press `3` and assert `window.__debug.viewmodelId()` becomes `blade`; press `2` and assert it returns to `sparrow`. Marauder/Titan viewmodels are proven by the Task 6 debug proof and Go weapon tests; scope overlay rendering is covered by HUD reducer tests and Task 17 manual verification.
  Run: prepare, `npm --prefix client test -- --run`, `npm --prefix client run test:e2e -- tests/weapons.spec.ts`; expect PASS.

- [ ] **Step 4: Commit**

```powershell
git add client/src client/tests/weapons.spec.ts
git commit -m "feat: add real viewmodel shooting ux crosshair and core hud"
```

---

### Task 15: Buy menu, scoreboard, radar, spectating, round flow UI and pause/settings

**Files:**
- Create: `client/src/ui/buyMenu.ts`, `client/src/ui/scoreboard.ts`, `client/src/ui/radar.ts`, `client/src/ui/pauseMenu.ts`, `client/src/ui/buyMenu.test.ts`, `client/src/ui/radar.test.ts`, `client/tests/hud.spec.ts`
- Modify: `internal/game/sim.go`, `internal/game/snapshot.go`, `internal/net/protocol.go`, `internal/net/protocol_test.go`, `shared/testdata/snapshot_v1.*`, `client/src/main.ts`, `client/src/hud/hud.ts`, `client/src/input/input.ts`, `client/src/styles.css`

**Interfaces:**
- Consumes: `GameData`, `Snapshot`, `Event`, `Connection`, HUD model from Task 14.
- Produces:
  - **K/D/A support:** extend Go `PlayerState` with `Kills, Deaths, Assists uint16`; in `Sim`, track each victim's last damaging attacker and tick; `ApplyDamage` credits kill to killer (Deaths++ on victim, Kills++ on killer), and awards an assist to a different last damager who dealt damage within the previous 10 s (640 ticks); no assist if same as killer or no damage. Add `TestAssistsAndScoreboardStats` in `internal/game`. Regenerate snapshots and update TS snapshot type/JSON fixture (same fixture command as Task 12).
  - `buildBuyCatalog(data: GameData): BuyCategory[]` — categories `Pistols, SMGs, Rifles, Snipers, Utility, Gear`, entries `{id, name, price, team, icon, kind, owned, affordable}`; `canOpenBuy(phase, liveElapsedSec, inBuyZone): boolean` true during freeze or (live with elapsed ≤ 20 s and in buy zone), false otherwise; `BuyMenu` DOM overlay shows items with icon/name/price, keyboard hotkeys and mouse; left-click sends `connection.sendBuy(id)`; a per-item "Sell" button shown when owned during an open buy window sends `sell`; displays current money and host/lobby notice; closes on `B`/`Esc`; releases pointer lock while open; movement keys remain active. Shows disabled reasons (`Not enough money`, `Not in buy zone`, `Buy window closed`).
  - `class Scoreboard { render(snapshot, localId): void; show(visible: boolean): void; }` — Tab-hold overlay; two team tables sorted by Kills desc; columns Player, Money, K, D, A, status; highlights local player.
  - `radarMarkers(snapshot, localId, mapCallouts?): { self, teammates, enemies, bomb, smokes, fires }` pure function + `class Radar { render(snapshot, localId): void; }` — 180 px circular canvas (DPR-aware), player-up rotation using local yaw, simplified top-down map derived from `siesta.json` zone/callout rectangles, A/B site letters, self arrow, all teammates, only `snapshot.Spotted` enemies, bomb carrier/planted Charge for both teams, smoke/fire dots. Pure marker test pins spotted-only rule.
  - Round-flow UI: freeze prompt ("Freeze time — buy with B"), round banner from phase transitions and `EvRoundEnd` (`RAIDERS WIN`/`WARDENS WIN` with reason: elimination, bomb detonated, bomb defused, time expired), plant/defuse progress bars driven by `BombState`, Charge planted timer and red pulse. Death card with killer name/weapon and "Spectating <name> — LMB to switch"; while dead/spectating camera follows selected living teammate's interpolated position/yaw (spectated index cycles on LMB/Space); inputs for movement/fire suppressed while spectating.
  - Pause/settings (`Esc`): releases pointer lock, dims game, shows Resume, controls, sliders/toggles persisted to localStorage: sensitivity (0.5–5.0), resolution scale (0.75/1.0/1.5 default 1.0), crosshair color (#00ff00 default, presets), crosshair mode (cross/dot/static/dynamic), master/sfx/ui volumes (0–100), mute (`M`). Resume re-locks pointer on click. No game pause.

- [ ] **Step 1: Write failing tests**

- Go `TestAssistsAndScoreboardStats`: A damages victim 40, B finishes victim → B Kills+1, victim Deaths+1, A Assists+1; damage older than 10 s gives no assist; self-kill/team damage no assist; killer gets no assist too.
- `buyMenu.test.ts`: `canOpenBuy` truth table (freeze true, live ≤20 in zone true, live >20 false, outside zone false, round-end false); catalog has 6 categories containing all 14 guns, 5 grenades, 3 gear; Marauder category Rifles price 2700 team `raiders`; owned/affordable flags computed from money/loadout; sell button shown only when owned.
- `radar.test.ts`: `radarMarkers` includes all teammates always, includes enemy only when their ID is in `snapshot.Spotted`, includes planted bomb and bomb carrier for both teams, excludes an enemy out of FOV (not in Spotted).
- `tests/hud.spec.ts`: two pages start match; hold Tab → scoreboard visible with names/teams; release → hidden; press B during freeze/live buy window → buy menu visible and pointer lock released; click Rook entry → money drops from $800 to $500 and Rook shown as owned; close with B; after live begins (>5 s), press B and assert buy menu still available inside spawn until 20 s; press Esc → pause menu visible; Tab hidden when menu open; radar canvas has non-background pixels; no console errors. Run tests; expect FAIL.

- [ ] **Step 2: Implement K/D/A, buy menu, radar, scoreboard, round UI, spectate and pause**

Implement UI modules with small state objects and DOM diffing. Buy menu hotkeys: number keys 1–9 select visible entries in the active category, Left/Right categories, Esc closes; also mouse. When menu opens, call `document.exitPointerLock()`; when it closes, re-request on next canvas click. Show notice text from `notice` messages in buy menu/pause. Spectate camera uses interpolated teammates; stop prediction while dead and resync when next round snapshot makes local player alive again (Predictor handles). Radar map outline: precompute from `MapData.Solids` top surfaces into a 2D path in world XZ; scale and rotate (`ctx.rotate(-yawRad)`? test only markers; visual manual). Keep radar rendering ≤ 2 ms/frame.

- [ ] **Step 3: Run tests and add screenshots**

Run `go test ./internal/game ./internal/net ./internal/lobby -v`, `npm --prefix client test -- --run`, `npm --prefix client run test:e2e -- tests/hud.spec.ts`; expect PASS. Inspect screenshots for radar/buy/scoreboard readability. Commit:

```powershell
git add internal/game internal/net shared/testdata client/src client/tests/hud.spec.ts
git commit -m "feat: add buy menu scoreboard radar spectating and settings ui"
```

---

### Task 16: World effects, utility visuals and reference audio

**Files:**
- Create: `client/src/render/effects.ts`, `client/src/render/utilityMath.ts`, `client/src/audio/audio.ts`, `client/src/audio/audio.test.ts`, `client/src/render/utilityMath.test.ts`, `client/tests/utility-audio.spec.ts`
- Modify: `tools/importer/src/roster.ts`, `tools/importer/src/media.ts`, `tools/importer/src/manifest.ts`, `shared/data/tuning.json` (add `ui`/`sfx` VPK paths), `client/src/render/scene.ts`, `client/src/main.ts`, `client/src/hud/hud.ts`, `client/src/ui/pauseMenu.ts`, `client/src/styles.css`

**Interfaces:**
- Consumes: `ProjectileState`, `SmokeState`, `FireState`, `BombState`, `Event`, manifest particles/sfx, weapons sounds.
- Produces:
  - **Importer SFX extension:** `manifest.sfx` map with keys `impact_concrete, impact_metal, impact_wood, impact_flesh, footstep, charge_beep, bounce, explosion, flash_pop, fire_loop, round_start, round_win, round_lose, buy, click, empty` pointing to extracted reference WAV URLs `/assets/local/sfx/<key>.wav` (source VPK paths in `tuning.json.sfx`); missing required SFX makes `runImport` fail with the key name. `manifest.files` includes them. Extend media test to assert all SFX files exist.
  - `class Effects { constructor(scene: THREE.Scene, manifest: Manifest, weaponData: GameData); onEvent(e: Event, snapshot: Snapshot, localId: number): void; sync(snapshot: Snapshot, localId: number, dt: number, camera: THREE.PerspectiveCamera): void; dispose(): void; }` — pooled visuals:
    - tracers: 2-segment additive line/quad from muzzle/flash origin to impact point, fade 80 ms, 32 max;
    - impacts: sprite from `manifest.particles.spark` at hit point (color by surface key), decal dot fade; blood/hit puff for players; muzzle flash (star sprite + ≤ 1 dynamic point light) on self shots;
    - projectiles: small 3D meshes (sphere/cylinder) per snapshot entry colored by kind (`frag` dark green, `flashbang` gray, `smoke` teal, `firebomb`/`incendiary` orange) with pulsing glow; removed when gone;
    - smokes: 12 crossed billboards (`manifest.particles.smoke`, transparent, depthWrite false) seeded deterministically from smoke ID inside radius 144 u, expand 0→full over 1 s, fade out last 2 s; dense enough to look opaque from outside; local player inside a smoke gets a DOM fog overlay (`#smoke-fog`) and enemies whose camera-to-chest segment intersects any smoke are hidden by `syncPlayers`/Effects (use `smokeBlocksSegment` from `utilityMath.ts`);
    - fires: flat animated disc + 8 billboard flames per pool (`manifest.particles.fire`), flicker, radius 150 u, ≤ 2 point lights; extinguish fade 0.2 s;
    - bomb: small box + blinking red sprite/light at `Bomb.Pos` when planted; explosion burst sprite + camera shake (self distance-based, decays 0.4 s) on `EvExplosion`.
    - Hard caps enforced in pools: ≤ 64 smoke/fire billboards total, ≤ 32 transient sprites; drop extras.
  - `smokeBlocksSegment(smokes: {pos: Vec3; radius: number}[], a: Vec3, b: Vec3): boolean` — closest distance from segment to smoke center ≤ radius.
  - `class AudioSystem { constructor(manifest: Manifest, weapons: GameData); async unlock(): Promise<void>; playEvent(e: Event, snapshot: Snapshot, localId: number): void; sync(snapshot: Snapshot, localId: number, cameraPos: Vec3, yawDeg: number): void; playUi(name: 'click'|'buy'|'roundStart'|'roundWin'|'roundLose'): void; setVolumes(master: number, sfx: number, ui: number): void; setMuted(m: boolean): void; readonly debugCounters: { sources: number; failedLoads: number }; }` — Web Audio API; `AudioContext` created/resumed in `unlock()` from a user gesture (connect button click, canvas click, keydown); master → sfx/ui gain nodes; `PannerNode` HRTF for positional events (listener updated from camera pos/yaw each sync), 2D gain for self gun/reload/zoom/hit; buffer cache by URL. Events: `EvShot` fire sound (self 2D, others positional, silenced variant flag), `EvReloadStart`/`EvReloadEnd` (clipout/clipin/bolt), `EvSwitch`/`EvZoom`/`EvDryFire`, `EvFootstep`, `EvLanded`, `EvGrenadeBounce`→bounce, `EvExplosion`, `EvFlash`→flash_pop, `EvSmokeBloom` (soft hiss via noise buffer), `EvFireStart`/`EvFireEnd`→fire_loop looped positional with gain fade, `EvPlantStart`/`EvPlanted` (Charge tick? use bounce/click), `EvHitConfirm` (self only, click), `EvKill` (self kill confirm), impact sfx from `EvImpact` flags. Charge beep: from `sync`, when planted schedule a `charge_beep` at intervals ramping 1.0 s → 0.12 s over the 40 s timer (first at plant+1 s), 2D/positional at bomb distance. Round phase transitions in `sync` call roundStart/roundWin/roundLose via UI gain. Failures increment `failedLoads`, log once, never crash. All real sounds are reference-game WAVs from `manifest.sfx`/`weapons.json`; only `EvSmokeBloom` noise is synthesized.
  - Pause menu volume sliders/mute call AudioSystem setters; settings persisted.

- [ ] **Step 1: Write failing unit tests**

- `utilityMath.test.ts`: `smokeBlocksSegment` true when segment passes through sphere (including endpoints inside), false when beside, false after smoke removed; grazing edge within radius true.
- `audio.test.ts` (fake `AudioContext`/nodes injected via `(globalThis as any).AudioContext`): `unlock()` creates context/resumes; `playEvent(EvShot self)` loads `/assets/local/sounds/...` via mocked fetch+decode once (second shot reuses cache) and increments `debugCounters.sources`; remote shot uses a PannerNode path (assert panner created); missing URL increments `failedLoads` and does not throw; `setVolumes` updates gain values; event for another player's reload does not play 2D centered. 
- Importer media test extension: all 16 `manifest.sfx` files exist and are non-empty. Run `npm --prefix tools/importer test -- --run`; expect FAIL until extension implemented.

- [ ] **Step 2: Implement importer SFX, effects and audio**

Add `tuning.json.sfx` VPK source paths and extract in `runImport`; missing key throws. Implement pooled effects with preallocated sprites/materials; use `AdditiveBlending` for muzzle/flash, normal transparent for smoke; render order for tracers. `smokeBlocksSegment` reused by `SceneView.syncPlayers` to hide enemies (replace Task 13 comment) and by radar? Radar simply uses server Spotted. Weapon fire events need a stable `Flags` convention for silenced/underhand etc. — document event flags in `effects.ts`/`audio.ts` header (e.g., bit0 headshot, bit1 silenced, bit2 self/underhand) matching Go `combat.go` comments. Wire `AudioSystem.unlock()` on first pointerdown/keydown; `Effects` and `AudioSystem` consume every event once in main loop; `Effects.sync` and `AudioSystem.sync` each snapshot.

- [ ] **Step 3: Playwright utility/audio test**

`tests/utility-audio.spec.ts`: two pages start match; page A (Raider) buys `smoke` (and `frag`) via buy menu or `window.__debug.buy('smoke')` during freeze (assert money reduced by 300); wait live; press `4` to select grenade, aim slightly down/forward, LMB throw; wait ~2.2 s for bloom and assert `window.__debug.smokeCount() >= 1`, `#smoke-fog` hidden when outside; screenshot changed vs before throw; fire Sparrow once and assert `window.__debug.audioCounters().sources > 0` and `failedLoads === 0`; no console errors. In parallel unit-tested flash/fire/HUD overlays; manual check in Task 17. Run: prepare, importer tests, client unit tests, Playwright test; expect PASS.

- [ ] **Step 4: Commit**

```powershell
git add tools/importer shared/data/tuning.json client/src client/tests/utility-audio.spec.ts
git commit -m "feat: add utility effects reference audio and charge feedback"
```

---

### Task 17: Integration hardening, performance, build script, README and final verification

**Files:**
- Create: `scripts/build.ps1`, `README.md`, `client/tests/final-smoke.spec.ts`
- Create: `internal/lobby/integration_test.go`
- Modify: `client/src/main.ts` (debug stats), `scripts/prepare.ps1` (idempotent, clear errors), any files needed for fixes

**Interfaces:**
- Consumes: every previous task.
- Produces:
  - `scripts/build.ps1` parameters `-SourceDir <path>` (required unless `-SkipImport`), `-SkipE2E`, `-SkipTests`; steps: `scripts/prepare.ps1` → `go test ./...` → optional `npm --prefix client test -- --run` + `npm --prefix client run test:e2e` → `go build -trimpath -ldflags "-s -w" -o dist/webstrike.exe ./cmd/server`; prints final exe path and sizes. Must run from any working directory (resolve repo root via `$PSScriptRoot`).
  - `internal/lobby/integration_test.go`: `TestHeadlessFullMatchWithTenClients` — 10 fake WS clients join, 5 per team, host sets firstTo 5; test server uses a short config (freeze 0.2 s, round 10 s, plant 0.5 s, defuse 0.5 s, bomb 2 s, round end 0.2 s); drive `stepOnce` while clients send inputs; script at least: buy during freeze, movement, a Raider plants and Wardens defuse, a Raider plants and bomb explodes, round time expires, halftime swap at 4 rounds, match ends at 5; assert every client receives monotonically increasing snapshots, score totals, host/setting, no goroutine leaks/timeouts. Also `TestTenClientTickBudget`: 10 clients × 1000 ticks of `stepOnce` completes with median < 2 ms/tick and never panics.
  - `client/tests/final-smoke.spec.ts`: two pages on the built server; complete a full quick round loop using real UI where feasible: start match (firstTo 5), buy smoke + flash + Frag via buy menu, throw smoke, fire/reload, open/close scoreboard/buy/pause, radar renders, no console errors; take screenshots at lobby, live Raider spawn with HUD, smoke bloomed, buy menu open. `window.__debug.perf()` returns `{avgFps, p95FrameMs, drawCalls, triangles, smokeAndFireSprites, transientSprites}` over the last 5 s; assert `drawCalls <= 200`, `triangles <= 500000`, `smokeAndFireSprites <= 64`, `transientSprites <= 32`, and report measured FPS (record in README; do not fail headless on FPS if software GPU — report it honestly).
  - Asset budget: build/prepare prints total raw and gzip size of served files (`generated/webroot` + `generated/assets`) using a small inline PowerShell/Node step; record measured raw/gzip in README; if gzip > 40 MB, reduce map texture/max icon dimensions or sound set in importer and re-run.
  - `README.md`: overview, quick start for host (build once with the local reference-game install path; players need only a browser), LAN/firewall notes, controls, match rules, weapon/utility list under original names, map description + callouts, architecture, **MIT license (`Copyright (c) 2026 maecry`) and repo URL `https://github.com/maecry/web-strike`**, asset/legal note with the no-affiliation disclaimer ("Web-Strike is an independent open-source project, not affiliated with or endorsed by Valve. No game assets are included; the optional local importer reads files from a user-supplied installation and keeps its output out of version control."), troubleshooting (WebGL2, missing assets, firewall), measured performance/download sizes, dev/test commands, known limits (real second physical PC not verified here; no bots/voice/full arsenal).

- [ ] **Step 1: Write failing integration and final-smoke tests**

Add `TestHeadlessFullMatchWithTenClients` and `TestTenClientTickBudget`; run `go test ./internal/lobby -run 'TestHeadlessFullMatchWithTenClients|TestTenClientTickBudget' -v`; expect FAIL or missing script. Add `final-smoke.spec.ts` and `perf` debug hook; run; expect FAIL until hook/build.

- [ ] **Step 2: Implement build script, perf hook, README**

`perf` hook in main loop accumulates frame `dt`, `renderer.info.render.calls`, `renderer.info.render.triangles`, pool counts; resets every 5 s; exposes snapshot. Build script handles spaces in paths, `$LASTEXITCODE` checks, failure stops execution, prints clear summary. README as above.

- [ ] **Step 3: Run full verification and fix everything**

Run in order:
1. `go test ./... -v` and `go test -race ./internal/game ./internal/net ./internal/lobby` — PASS.
2. `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run` — PASS.
3. `npm --prefix client test -- --run` — PASS.
4. `pwsh -File scripts/build.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` — PASS, produces `dist/webstrike.exe`.
5. Run `dist/webstrike.exe -addr 127.0.0.1:18080` in background; open `http://127.0.0.1:18080` with two browser contexts (Playwright `final-smoke.spec.ts` plus manual browser check) — lobby, match, buy, fire, utility, radar, scoreboard, pause all work, zero console errors; manually exercise a plant + defuse with the two windows (or note explicitly if that manual step was not exercised).
6. Measure served asset size and record numbers; if > 40 MB gzip, optimize importer outputs and repeat.
7. Start `dist/webstrike.exe -addr :8080`, open `http://<this-PC-LAN-IP>:8080` in a browser context to verify LAN binding; note in final report that a second physical PC was not available unless the user tests it.
8. Open-source hygiene check: `git status --short` is clean; `git ls-files generated` lists only `.keep` placeholders; `git ls-files | Select-String -Pattern '\.(mdl|vvd|vtx|vtf|vmt|wav|webp|bsp|vpk|png|jpg)$'` shows no generated reference assets (only intentional generated FX checked in, if any); `LICENSE` starts with `MIT License` and `Copyright (c) 2026 maecry`; `git log --format='%an <%ae> | %s%n%b'` shows every commit authored/committed as `maecry <maecry@users.noreply.github.com>` with no `Co-Authored-By`; `git remote -v` points at `https://github.com/maecry/web-strike.git`. Then push: `git push -u origin main` (if GitHub credentials are unavailable in this environment, leave the commit local and report that push is pending).

- [ ] **Step 4: Commit**

```powershell
git add scripts/build.ps1 scripts/prepare.ps1 README.md LICENSE client/tests/final-smoke.spec.ts internal/lobby/integration_test.go client/src docs
git commit -m "chore: add build script docs integration tests and final polish"
git push -u origin main
```

---

## Plan self-check notes (for the executor)

- Task 10 already puts `DuckFrac` and `Stamina` in `PlayerState`; Task 12 consumes them. Task 15 extends `PlayerState` with `Kills, Deaths, Assists`; Task 16 extends the manifest with `sfx`. Regenerate `shared/testdata/snapshot_v1.*` after Task 15 and keep Go/TS codecs and fixtures in lockstep.
- Event `Flags` bits: bit0 = headshot, bit1 = silenced, bit2 = local/self or underhand (documented in `internal/game/combat.go` and mirrored in `client/src/net/protocol.ts`).
- Open-source gate: every commit must be authored/committed as `maecry <maecry@users.noreply.github.com>` with **no `Co-Authored-By` trailer**. Before every commit, run `git status --short` and confirm no generated assets under `generated/` are staged. Game-facing names stay original; reference names live only in `tools/importer` mappings, server tests/fixtures, and the README non-affiliation notice.
- If a task's Playwright test needs the server, `scripts/prepare.ps1` must have been run with the local reference-game path; E2E tests skip with a clear message if `generated/assets/manifest.json` is absent, but the Task 17 verification must not skip.
- No placeholder art/asset may ship for required weapons/operators/materials/sfx; the Task 6 proof and Task 5 media tests are the gates.

