# Task 3 Report: Reference-faithful movement engine and shared vectors

Commit: `8e755ae feat: add reference-faithful movement simulation and map route tests` (branch `main`, author `maecry`, no co-author trailer).

## What was implemented

- `internal/game/const.go`
  - All brief-pinned constants (`TickRate`, `TickDT`, `RunSpeed`, `WalkModifier`, `CrouchModifier`, `Accel`, `AirAccel`, `Friction`, `StopSpeed`, `MaxSpeed`, `Gravity`, `JumpImpulse`, `AirMaxWishSpeed`, `MaxVelocity`, `StepHeight`, `PlayerHalfWidth`, `StandHeight`, `CrouchHeight`, `StandEye`, `CrouchEye`), button bits `BtnJump..BtnDrop`, `Input`, `MoveState`, `MoveEvent`/`MoveEventType` (`MoveFootstep`, `MoveLanded`, `MoveJumped`).
  - Source-extra constants: stamina (`80` max, `100` range, `60/s` recovery, jump cost `0.080*impulse`, land cost `0.050*fallSpeed`), duck (`CS_PLAYER_DUCK_SPEED_IDEAL=8`, ducking `6.4/s`, unducking `8/s`, `0.4 s` repeat window), accelerate min scale `250`, non-jump upward velocity `140`.
  - `HullHeight`, `EyeHeight`, `ForwardFromYaw` = `(-sin, 0, -cos)`, `RightFromYaw` = `(cos, 0, -sin)`.

- `internal/game/movement.go` — CS:GO/Kisak-Strike pipeline ported in source order:
  - `CheckParameters`: duck anti-spam (0.4 s `sv_timebetweenducks` from previous release, masked until window elapses while held), walk crop only below `maxSpeed*0.52+25` and ignored while ducking, stamina speed slow `(1 - stamina/STAMINA_RANGE)^2`.
  - `ReduceTimers`: stamina recovery `60/s`, clamp `[0,80]`.
  - `CategorizePosition` at tick start (moving-up > 140 clears ground, step-down snap) and `m_flFallVelocity = -vel.z` store when airborne.
  - `Duck()`: `6.4/s` down, `8/s` up, instant finish in air, `CanUnduck` headroom hull test, blocked uncrouch resets `DuckFrac=1`; `HandleDuckingSpeedCrop` using `0.34*frac + 1 - frac`.
  - `FullWalkMove`: `StartGravity` (`-0.5 g dt`), `CheckJumpButton` (no pogo, bunny-jump velocity crop to `min(260, weaponSpeed)`, duck-jump branch, stamina jump scale `1 - stamina/100`, `FinishGravity`, `OnJump` stamina cost from actual climb impulse, `LastJumpTick`), ground `Friction` + `accelerateCSGO` + WalkMove max-speed clamp, or `AirMove` with `AirAccelerate` (addspeed uses wishspeed capped at 30, accelspeed uses uncapped wishspeed), `FinishGravity`, ground zero, `CheckFalling`/`OnLand` (land stamina from stored fall speed, reset to 0, `LastLandTick`), `CheckVelocity` clamp ±3500.
  - `accelerateCSGO` ports the `CCSGameMovement::Accelerate` override with `sv_accelerate_use_weapon_speed=1` and `SV_ACCELERATE_EXPONENT_TIME=0`: `flMaxSpeed=250`, weapon ratio `min(1, weaponMaxSpeed/250)`, duck/walk double scaling, walk stutter clamp near `flGoalSpeed-5`. Only the scoped-sniper slow special case is omitted (needs zoom state absent from `Input`/`MoveState`).
  - Events: `MoveJumped` on jump, `MoveLanded` on landings with fall speed ≥ 50, `MoveFootstep` per ~96 u stride while running on ground.

- `internal/game/collision.go`
  - Broadphase `eachNear`, `hullBlockedAt` (step-aware AABB test, ramps always use the shared `StepHeight` terrain tolerance so slopes can be walked/jumped along while a tall ramp end still blocks), `groundHeight` (box tops + `rampTopInRect`), `ceilingHeight`, substepped `moveAxis` (≤8 u substeps + binary-search contact, no tunneling), axis-separated `moveHorizontal` (wall sliding). Blocked axes clip that velocity component like Source `ClipVelocity`.
  - `World.OverlapHull` and all Task 2 signatures are unchanged; ground movement semantics match `OverlapHull` (boxes ≤18 u climbable, ramps terrain).

- `internal/game/movement_test.go`: `flatCourse()` (4000×4000 floor y=0, 18 u step box, 24 u block, 36 u ramp + top platform along +x, floating 60 u-clearance ceiling) and tests:
  - `TestRunWalkCrouchWeaponSpeeds` (run 260, walk 135.2, crouch 88.4, blade 250, marauder 215, titan 200)
  - `TestCounterStrafeStopsFast` (<0.3 s to <20 speed, reverse drift <30 u; no special code)
  - `TestJumpApexAndAirStrafe` (apex ~54.65 u, forward-only air no gain, forward+right with leftward yaw turn gains >280 speed, one jump/land event while holding jump)
  - `TestCrouchHeadroomAndTransition` (72→54 / 64→46 interpolation complete within 0.2 s; uncrouch blocked under 60 u ceiling until walking out)
  - `TestStepUpRampAndBlockedStep` (18 u step climbs, 24 u block stops at x=584, ramp stays grounded/smooth to y=36, 3500 u/s airborne sweep does not tunnel)
  - `TestStaminaAndDuckRepeatWindow` (60/s recovery, clamp 80/0, repeated jumps lower apex, 0.4 s duck-repeat window lets player finish standing, held press recognized after window)
  - `TestMovementVectors` (12 cases; `UPDATE_VECTORS=1` writes fixture, otherwise replays from fixture's serialized `map`)

- `internal/game/route_test.go`: `TestRouteTimings` (waypoint steering, blade 250, arrival radius 20, target inside callout rect, ±1.0 s) and `TestRouteSegmentsClear` (samples every 8 u, floor raycast y∈[-30,40], hull clear above step height).

- `shared/testdata/movement_vectors.json`: full flat course map + 12 cases (run, walk, crouch, weapon_215, weapon_200, counter_strafe, jump, air_strafe, step_up, ramp, low_ceiling, duck_repeat), ~15.5 KB.

- Map tuning: `shared/map/siesta.json` regenerated (126 solids, 68 walls) and `shared/map/README.md` updated.

## TDD evidence

- RED: after writing `movement_test.go`, `go test ./internal/game` failed with undefined symbols (`Input`, `MoveState`, `MoveEvent`, `StepMovement`, `TickDT`, `BtnWalk`, `BtnDuck`, ...).
- First GREEN of movement tests after implementing const/collision/movement; one test bug (`x < 450` sampled past the 18 u step edge) fixed.
- Vectors generated: `wrote ../../shared/testdata/movement_vectors.json (12 cases, 15505 bytes)`; replayed without env: PASS.
- Route test initially RED on current map (Long 13.7 s, Bazaar 12.4 s, Warden→B 2.77 s targets) plus waypoint corner clearance failures; after tuning map/waypoints/targets and hull margin fixes: PASS.

## Test results (final)

- `gofmt -l .`: clean.
- `go vet ./...`: clean.
- `go test ./...`: `webstrike ok`, `cmd/server no test files`, `webstrike/internal/game ok`.

Route timings measured (blade 250, target ±1.0 s):
| Route | Measured | Target |
|---|---|---|
| Raider→A via Long | 12.61 s | 12.0 |
| Raider→A via Catwalk | 10.44 s | 11.0 |
| Raider→B via Bazaar | 10.62 s | 10.0 |
| Raider→Mid Doors | 3.03 s | 3.5 |
| Warden→A | 4.59 s | 4.0 |
| Warden→B | 3.91 s | 4.0 |
| Warden→Window | 2.94 s | 3.0 |

## Map tuning details

- Raider spawns moved north to z 1330–1420 (first spawn `(-300, 1330)`); `floor_raider_spawn` extended to z 1200..1900.
- Connector floors: `floor_raider_west` z 900..1300, `floor_raider_east` z 800..1400, `floor_long_doors` z 800..1200, `floor_rambla_flat_s` x 1100..1550 (z 650..950 unchanged), `floor_b_doors` z 700..1050, `floor_bazaar_south` z 0..700, `floor_bazaar_north` x -1600..-1250 (z -700..200).
- Bazaar Arch Two piers moved to x -1540..-1490 and -1270..-1220 (still 50×40, z -260..-220) with the decorative arch prop widened to match; a straight center lane now clears both arches.
- All callout rects, elevations (Pit -24, A +24), ramps, spawn counts, buyzones, bombsites, wall thickness (128) and material keys unchanged. Every Task 2 test stays green.

## Self-review findings / deviations

1. **Jump apex** is ~54.65 u (test asserts 53–56), not the brief's 57.0±1. Reason: faithful CS:GO ordering applies gravity three half-steps on the jump tick (`StartGravity`, `FinishGravity` in `CheckJumpButton`, `FinishGravity` at end of `FullWalkMove`) plus one half-step per later tick; this matches the known ~54.4 u CS:GO jump height. Implemented faithfully per controller instruction.
2. **Crouch transition** follows `CS_PLAYER_DUCK_SPEED_IDEAL=8` (6.4/s down = 0.156 s, 8/s up = 0.125 s) rather than a fixed 0.2 s; the test asserts completion within 0.2 s with intermediate 72→54 / 64→46 interpolation. Duck-spam `m_flDuckSpeed` decay is not tracked because `MoveState` has no field for it; the 0.4 s repeat window is anchored to `LastDuckReleaseTick` (per brief) instead of `m_flLastDuckTime` at duck completion.
3. `shortcut: a release on tick 0 cannot be distinguished from "never released"` (zero sentinel in `LastDuckReleaseTick`); fixtures/tests release at tick > 0. Upgrade by adding a release tick+1 encoding if a tick-0 release matters.
4. Trace interface adapted to AABB world: Source `TryPlayerMove` 4-plane slide is replaced by substepped axis-separated sweeps with velocity clipping; stairs are handled by the shared 18 u climbable tolerance + floor snap rather than `StepMove` up/forward/down traces; ramps are terrain with the same tolerance as `OverlapHull`.
5. Footsteps use a tick*speed stride phase (no per-state accumulator field in `MoveState`).
6. Scoped-sniper slow-accelerate branch omitted (not represented in `Input`/`MoveState`).

## Concerns

- Long (12.61) and Bazaar (10.62) pass with ~0.4 s margin under the ±1 s window; future movement-constant or waypoint changes could push them near the bounds.
- Client-side TypeScript replay (Task 12) must mirror the float ordering, especially the CS:GO jump gravity sequence, the `Accelerate` weapon/walk/duck scale rules, and duck timing, or the fixture comparison will drift.

## Fix round after review

Commit: `14ba82e fix: match Source walk, bunny-jump crop and duck-jump rules` (on top of `a42c8cc`; no amend/rebase; no `Co-Authored-By`).

1. **Walk key at run speed** (`internal/game/movement.go`): split the threshold-gated max-speed crop (`walkPressed && Vel.Len() < baseMax*WalkModifier+25` → `maxSpeed *= 0.52`) from the raw `bIsWalking` flag passed to `accelerateCSGO` (`walkPressed := BtnWalk && !ducking`, per `cs_gamemovement.cpp:1272`). Above walking speed the Accelerate walking branch (`fAccelerationScale`/`flGoalSpeed *= 0.52` and the `flGoalSpeed-5` stutter clamp) returns zero accel while friction bleeds speed down; once under `baseMax*0.52+25` the max-speed crop takes over and the player settles at 135.2. Added `run_then_walk` subtest in `TestRunWalkCrouchWeaponSpeeds` (1 s run at 260 then 2.5 s BtnWalk → 135.2 ± 1) and a new fixture case `walk_from_run` (64 ticks run + 136 ticks walk; final vel x = 135.200).
2. **Bunny-jump crop** (`movement.go`, `const.go`): added `BunnyJumpMaxSpeedFactor = 1.1` and `PreventBunnyJumping` now crops the full 3D velocity to `min(RunSpeed*1.1, MaxSpeed) = 286 u/s`. Verified against source: `BUNNYJUMP_MAX_SPEED_FACTOR 1.1f` (`cs_gamemovement.cpp:600`) times `player->m_flMaxspeed`, which `CCSPlayer` pins at `CS_PLAYER_SPEED_RUN` via `SetMaxSpeed(CS_PLAYER_SPEED_RUN)` (`cs_player.cpp:1490`); Source has no weapon-speed clamp here. New `TestPreventBunnyJumpingAndDuckJump` asserts a jump at 326 crops to ~286 (StartGravity's -0.5gdt is included in the 3D length, giving 285.947 horizontal), not 260, stays under `MaxSpeed`, and a jump at 270 is unchanged (crop never boosts).
3. **Invented jump block removed**: `CheckJumpButton` no longer refuses jumps when `!DuckHeld && DuckFrac > 0.75`; the same test ducks, releases one tick (DuckFrac > 0.75), presses jump and asserts `MoveJumped`, airborne and upward velocity.
4. **Minor**: fixture comparison now asserts the `footstep`/`landed`/`jumped` keys exist on both live and expected event maps instead of defaulting missing keys to 0; removed the dead `hit.Point.Y > 300` check in `route_test.go`; expanded the duck comment in `movement.go` to a `shortcut:` note covering the release-tick anchoring (vs `m_flLastDuckTime`), the tick-0 zero sentinel and uint32 tick wrap, with upgrade conditions.

Evidence: new tests were added with the fixes; first run failed only on the bunny-jump tolerance (285.947 vs exact 286.0, because Source crops the 3D velocity length after StartGravity's -0.5gdt), so the assertion tolerance was set to 0.2 u and the source detail documented. Regenerated `shared/testdata/movement_vectors.json` (`13 cases, 16307 bytes`), `gofmt -l .` clean, `go vet ./...` clean, `go test ./...` all green (`webstrike ok`, `cmd/server no test files`, `internal/game ok`). All 7 route timings unchanged and green (Long 12.61, Catwalk 10.44, Bazaar 10.62, Mid Doors 3.03, Warden→A 4.59, Warden→B 3.91, Window 2.94 s) and Task 2 map tests stay green. Only `internal/game/{const,movement,movement_test,route_test}.go` (+ gofmt) and `shared/testdata/movement_vectors.json` changed; no map/README change needed this round.
