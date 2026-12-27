> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 3 section after the line of dashes.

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

