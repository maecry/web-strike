# Task 9 Report — Grenades, utility effects, fire/smoke/flash and spotted logic

**Status:** DONE
**Commit:** `e8be989 feat: add grenades utility effects and spotted radar logic` (branch `main`, author `maecry <maecry@users.noreply.github.com>`, plain message, no co-author trailer)
**Files changed (all under `internal/game/`):**
- New: `grenade.go`, `utility.go`, `spotted.go`, `grenade_test.go`, `utility_test.go`, `spotted_test.go`
- Modified: `sim.go`, `weapon.go`, `round.go` (only to call `s.clearUtility()` on match/round/halftime/lobby resets and clear `ActiveGrenade`/`PrevSlot` in `resetRound`)

## What was implemented

- **Grenade slot / throw (`grenade.go`, `weapon.go`)**
  - `selectSlot(p, SlotGrenade)` enters slot 4 with the first owned grenade type (sorted id); pressing slot 4 again while in slot 4 cycles types. `BtnCycleGrenade` (edge) cycles owned types with wrap. Single owned type emits nothing on cycle.
  - `BtnFire` (edge) = full throw (`spec.throwSpeed`), `BtnAlt` (edge) = underhand (`spec.underhandSpeed`). `EvGrenadeThrown` carries `FlagUnderhand` for underhand only.
  - Throw origin = eye position + forward * 8 u; velocity = aim direction * speed + **50% of player velocity** (`p.Move.Vel`). Projectile ID allocated, `EndTick = tick + ticksFor(fuse)` (data fuse 1.5 s for frag/flashbang/smoke); firebomb/incendiary (data fuse 0) use a 3 s air-burst safety tick and ignite on first ground contact.
  - Throw decrements `Loadout.Grenades[kind]`, deletes at zero, clears `ActiveGrenade` and selects `PrevSlot` (fallback secondary → blade → primary → Charge). Empty inventory makes slot 4 a no-op; no projectile is spawned.
  - `Player.ActiveGrenade string` and `Player.PrevSlot uint8` added.
- **Projectile physics (`grenade.go`)** — 4 u sphere (`GrenadeRadius`), gravity 800, 4 deterministic substeps per tick, swept `World.Raycast` with `maxDist = moveDist + radius` (no tunneling through 8 u walls at throw speed), restitution reflection `v -= n*(1+e)*vn`, `EvGrenadeBounce` when `|vn| > 10`, floor tangential friction `*(1-friction)` on bounce, rolling friction `(1-friction)^(4*dt)` per grounded tick, rest when horizontal and vertical speed ≤ 6 → `Resting=true`, `Vel=0`. Players do not collide with grenades.
- **Smoke (`utility.go`)** — blooms at projectile position at fuse end; radius 144 u, duration 18 s from data. `SmokeBlocks(a,b)` tests segment vs every active smoke sphere (closest point on segment ≤ radius). `EvSmokeBloom` emitted at bloom; `EvSmokeEnd` at `EndTick`. Bloom extinguishes every fire whose center is within the new smoke radius (horizontal/3D distance ≤ smoke radius), emitting `EvFireEnd`.
- **Flash (`utility.go`)** — `FlashDurationFor(viewer, flashPos)` = `flashMaxSeconds` (5) × facing factor × distance factor × LOS.
  - Facing: 3D dot of viewer forward `dirFromAngles(Yaw, Pitch)` with normalized eye→flash direction; 0 when `dot <= flashMinDot + 1e-9` (0.5); linear `(dot - minDot)/(1 - minDot)` up to 1 at dot 1.
  - Distance: linear `clamp(1 - dist/radius, 0, 1)` with data radius 1024; 0 at/outside radius.
  - LOS: any world solid blocks (non-penetrable walls ⇒ 0) and any active smoke blocks (`SmokeBlocks`).
  - Dead/disconnected viewers get 0. At detonation one `EvFlash` is emitted per affected living player (teammates and thrower included).
- **Frag (`utility.go`)** — detonates at fuse end; `EvExplosion` with radius 350. For each living player: blast→chest point (`feet + HullHeight(duck)*0.66`) distance < 350, world-only LOS (smoke does not stop blast damage), raw = `maxDamage * (1 - dist/radius)` (linear falloff, `maxDamage` 98). Armor via Task 8 `ComputeDamage(WeaponDef{Damage: raw, ArmorRatio: UtilityArmorRatio (1.0)}, HitChest, 0, armor, helmet)`: 98 raw unarmored = 98, armored = 49 health + 24 armor (with sub-unit gravity offset in tests). Damage routed through `ApplyDamage`: teammates ignored, thrower self-damage applies, kills emit `EvKill` with data `killReward` 300 and weapon id `frag`.
- **Firebomb / incendiary (`utility.go`)** — identical logic keyed by kind. Ignites on first ground-normal contact (`hit.Point` on the floor surface) or air-burst fuse projected to floor; radius 150, duration 7 s (448 ticks). 4 Hz damage ticks (`fireTickInterval = 16` ticks): first at `StartTick+16`, then every 16 ticks through `EndTick` inclusive (28 ticks × 10 raw = 280 raw over 7 s). Raw per tick = `spec.dps / 4`; armor via same Task 8 formula (10 raw → 5 health / 3 armor per tick armored; 10 health unarmored). Pool covers a player when the pool center is within `radius` of the player's 32×32 footprint (XZ AABB expanded by 16 u) and feet Y is within −16..+16 u of the pool height (excludes players on a plateau above/below or high in a jump). `EvFireEnd` on natural expiry or smoke extinguish.
- **Spotted (`spotted.go`)** — `SpottedLingerTicks = 64`, `SpottedFOVDegrees = 100` (half-FOV cosine). `ComputeSpotted` runs at the end of every `Sim.Step` (after movement, weapons, utility, round checks and before `RecordHistory`). An enemy is spotted for a team while any living+connected teammate (not the target) has `dot(ForwardFromYaw(obs.Yaw), flatten(targetEye−obsEye)) ≥ cos(50°)` and clear LOS (world ray + `SmokeBlocks`) between observer eye and target eye (`feet + EyeHeight(duckFrac)`). Sightings set expiry `tick + 64`; valid while `tick <= expiry` (64 ticks after last sighting tick). Dead/disconnected targets carry no spot; a team with zero living+connected players carries/spots nobody. `SpottedFor(team)` returns sorted spotted **enemy** IDs (own-team teammates are never in the set; they are always visible to the client by team).
- **Reset** — `clearUtility()` clears projectiles, smokes, fires, ID counters and spotted state in `startMatch`, `resetRound`, `halftimeReset`, `returnToLobby` (no end events emitted on reset; `EvRoundStart` follows).

## Exported state / accessors for Task 10 snapshots

- `ProjectileState{ ID uint32; Kind string; Pos, Vel Vec3; Owner PlayerID; StartTick, EndTick uint32; Radius float64; Grounded, Resting bool }`
- `SmokeState{ ID uint32; Pos Vec3; Radius float64; Owner PlayerID; StartTick, EndTick uint32 }`
- `FireState{ ID uint32; Kind string; Pos Vec3; Radius float64; Owner PlayerID; StartTick, EndTick, NextDamageTick uint32 }`
- Accessors return copies in ascending ID order: `s.Projectiles()`, `s.Smokes()`, `s.Fires()`. IDs are per-category (`uint32`, start at 1 each round) and reset on round reset. `EndTick` is an absolute sim tick (`s.Tick()`); late joiners derive remaining time as `EndTick - s.Tick()`. `Projectiles()` includes resting grenades; firebomb/incendiary projectiles have `EndTick` = air-burst safety tick (3 s) but normally vanish at ground ignition.
- `s.SmokeBlocks(a, b Vec3) bool`, `s.ComputeSpotted()`, `s.SpottedFor(team Team) []PlayerID`, `s.FlashDurationFor(viewer *Player, flashPos Vec3) float64`.
- `Event` gained appended field `Radius float64` (after `Group`); existing keyed literals unaffected.

## Event payloads (for Tasks 10/16)

- `EvGrenadeThrown`: Actor=thrower, Pos=spawn origin, Dir=throw direction, Weapon=grenade id, Value=projectile ID, Flags=`FlagUnderhand` (bit 2) if underhand else 0.
- `EvGrenadeBounce`: Actor=owner, Pos=sphere contact point, Pos2=surface normal, Dir=post-bounce velocity vector (units/s), Weapon=kind, Value=projectile ID, Radius=0. Emitted only when normal impact speed > 10 u/s.
- `EvExplosion` (frag only): Actor=owner, Pos=detonation point, Weapon="frag", Value=projectile ID, Radius=350. (Charge explosion keeps its existing fields, Weapon="" Radius=0.)
- `EvFlash` (one per affected viewer): Actor=thrower, Target=viewer ID, Pos=detonation point, Weapon="flashbang", Value=blind duration in 64 Hz ticks (`round(seconds*64)`), Radius=1024. Client checks `Target == own ID`.
- `EvSmokeBloom`: Actor=owner, Pos=cloud center, Weapon="smoke", Value=smoke ID, Radius=smoke radius (144).
- `EvSmokeEnd`: Actor=owner, Pos=cloud center, Weapon="smoke", Value=smoke ID, Radius=smoke radius.
- `EvFireStart`: Actor=owner, Pos=pool center on floor, Weapon="firebomb"|"incendiary", Value=fire ID, Radius=pool radius (150).
- `EvFireEnd`: Actor=owner, Pos=pool center, Weapon=kind, Value=fire ID, Radius=pool radius.
- `EvDamage`/`EvKill` via `ApplyDamage`: Actor=owner/thrower (or self for self-damage), Target=victim, Pos=victim feet, Weapon="frag"|"firebomb"|"incendiary", Value=health damage / kill reward.
- `EvSwitch`: Actor=player, Weapon=grenade id when entering/cycling slot 4 and the restored weapon id after throw.
- `Flags` bit 2 (`FlagUnderhand`) is set on underhand throws only; no other new flag usage.

## Tests and results

- `grenade_test.go`: `TestThrowModesAndBounce` (full 750+50% vel vs underhand 450+50%, FlagUnderhand, bounce off 8 u thin wall at x=996 with post-bounce vx = −restitution×800, EvGrenadeBounce pos/normal, no tunneling, settles to Resting/Vel 0), `TestGrenadeInventoryAndCap` (slot 4 select/cycle sorted wrap, decrement/remove at zero, restore previous slot, no throw without grenade, Buy cap 4 total / 2 flashbang).
- `utility_test.go`: `TestSmokeBlocksVisionAndExtinguishes` (thrown smoke blooms at exactly throw+96 ticks, active at 1.6 s, radius 144, duration 1152 ticks, blocks crossing segment not parallel-offset one, expires with EvSmokeEnd; smoke bloom hides enemy and extinguishes inside fire with EvFireEnd while outside fire survives), `TestFlashScaling` (eye-level ≈5 s, 20 u ~5 s, 45° shorter, 60°/minDot 0, facing away 0, 100 u vs 600 u shorter, smoke-blocked 0, behind wall 0 vs in front >0, teammate + thrower EvFlash ticks, enemy facing away not flashed), `TestFragGrenade` (unarmored 98 at 0 u, armored 49/24 → 51/76, half radius 49 < 98, at/outside radius 0, behind wall 0, teammate 0 + thrower self-damage), `TestFirebombAndIncendiary` (ground ignition, EvFireStart payload, radius 150, 448 ticks, armor 5/3 per tick → 80/88 after 1 s, outside 170 u takes 0, expiry EvFireEnd, smoke bloom removes fire; incendiary identical for Wardens).
- `spotted_test.go`: `TestSpottedRule` (own teammates never in spotted set; 49° spotted vs 51° not; behind observer not; either teammate sees; 64-tick linger exact then clear / refresh on tick 65; smoke-blocked LOS lingers 64 ticks then clears; no living teammates clears spotted both via `ComputeSpotted` and `Step`).
- **RED evidence:** tests written first; `go test ./internal/game -run '<7 tests>' -v` → `FAIL webstrike/internal/game [build failed]` with `undefined: ProjectileState`, `s.Projectiles undefined`, `p.ActiveGrenade undefined`, `undefined: SmokeBlocks/FlashDurationFor/SpottedFor/...`.
- **GREEN evidence:** targeted 7 tests → all PASS, `ok webstrike/internal/game 0.658s`; full `go test ./internal/game -count=1 -v` → 49 top-level PASS, 0 FAIL, `ok webstrike/internal/game 0.865s`; `go test ./... -count=1` → `ok webstrike 0.596s`, `ok webstrike/internal/game 0.848s`; `go vet ./...` exit 0; `gofmt -l internal/game` empty.

## Rulings / assumptions

- Armor ratio for utility damage is `UtilityArmorRatio = 1.0` (data has no armor ratio field for grenades); formula reuses Task 8 `ComputeDamage` with `HitChest`.
- Frag falloff is linear `(1 - d/r)` (brief allowed linear/quadratic); uses world-only LOS (smoke does not block blast damage). Fire does not check LOS (pool overlap only).
- Flash distance factor is linear to the data radius 1024; facing factor linear from `flashMinDot` (0.5) to 1; dot ≤ minDot+1e-9 yields 0 so the 60° boundary is exactly unflashing. Flash LOS is blocked by any world solid and by active smoke.
- Flash durations in `EvFlash.Value` are ticks at 64 Hz (not ms/seconds).
- Frag/fire events are attributed to the thrower/owner; `ApplyDamage` enforces friendly fire off and self-damage on. Player death from fire/frag that wipes a team ends the round via existing `ApplyDamage → checkElimination`.
- Fire overlap uses footprint distance (center to 32×32 XZ AABB ≤ radius) and feet Y within ±16 u of pool height; tighter than pure 3D center distance so "just outside" at 170 u takes 0 and players across a 24 u plateau are excluded.
- Smoke extinguish checks fire center distance ≤ smoke radius at bloom time only (a fire ignited inside an already-active smoke is not auto-extinguished; spec says smoke bloom extinguishes).
- Fire pool radius/hit point: ground contact fire sits at `hit.Point` (surface), duration from `EndTick`; damage tick at `EndTick` applies then pool expires (28 total ticks).
- Slot 4: pressing slot 4 while already holding slot 4 cycles owned types; `BtnCycleGrenade` cycles only while slot 4 is active. Throwing always holsters back to `PrevSlot` even if more grenades remain.
- `clearUtility` on round resets does not emit EvSmokeEnd/EvFireEnd.
- Round resets also clear spotted state; `ComputeSpotted` runs every Step in all phases.

## Self-review

- Checked all callers of modified functions: `selectSlot` (weapon.go stepWeapon + restoreAfterGrenade), `stepWeapon` (sim.go stepLive), `Event` literals (all keyed, appended `Radius` safe), `resetPlayerFull`/`resetRound`/`startMatch`/`halftimeReset`/`returnToLobby` (utility/spotted cleared), `equipWeapon`/`tryPickupWeapon` (clear `ActiveGrenade`/`PrevSlot`).
- Determinism: all iteration over sim state is sorted by player ID or ascending slice ID; the only map iterations (`spottedUntil` carry, `Grenades` keys) feed sorted outputs or order-independent next maps. No wall-clock, no global rand.
- Edge cases exercised: empty inventory, stale active grenade after sell, 8 u thin-wall tunneling, underhand flags, smoke boundary (inside vs offset > radius), flash at eye/cone edge/away/wall/smoke/distance, frag wall/half/outside/teammate/self, fire armor ticks / outside / expiry / smoke extinguish / airborne firebomb, incendiary team parity, spotted linger boundary tick 64/65, FOV 49°/51°, two observers, no living observers.
- `git show --stat HEAD` confirms only 9 files under `internal/game/` committed; working tree clean; no files outside `internal/game/` touched.

## Concerns

1. **No hidden spec drift found**, but `-race` was not run (same environment limitation as Task 8: no gcc/cgo).
2. **Tuning choices** (linear frag falloff, flash linear facing/distance factors, utility armor ratio 1.0, fire footprint ±16 u vertical window, fire air-burst 3 s) are documented constants/rulings above; Task 15/16 may adjust if visual/gameplay tuning demands.
3. **Multiple simultaneous fires** stack damage per pool (each pool ticks independently), which matches "list of burning ground discs" but is not de-duplicated per player.
4. **Firebomb/incendiary emit `EvFireStart` (not `EvExplosion`)** on ground contact; Task 10/16 clients should trigger ignition sound/visual from `EvFireStart`, and only treat `EvExplosion` with `Weapon=="frag"` as frag blast (Charge explosion still has empty Weapon).
5. **`round.go` was touched** (6 lines) to call `clearUtility()` on resets; brief listed only sim.go/weapon.go as modifiable but round reset clearing is required so leftover fire/smoke does not leak across rounds.

## Fix round after review

**Fix commit:** `a3c0c64 fix: keep sliding grenades on floor and make grenade slot idempotent` (on top of `e8be989`, plain message, no co-author trailer; only `internal/game/**`).

Findings addressed:
1. **Floor contact / sliding grenades (`grenade.go`)** — `advanceProjectile` now integrates each substep in two passes: (a) a vertical support probe that casts straight down far enough to cover this substep's fall, snaps grounded spheres to exactly `Radius/n.Y` from floor-like surfaces (`Normal.Y > 0.5`, tolerance 0.75 u while grounded) and cancels inward normal velocity; (b) a swept horizontal ray against walls only (`Normal.Y <= 0.5`) so thin walls still cannot tunnel. Hard floor impacts above `groundSettleSpeed = 200` bounce once with restitution + `EvGrenadeBounce`; softer landings/rolling settle silently onto the surface. A grounded sliding sphere stays at `floor + Radius`, emits no further bounce events, loses speed every tick via `rollingFriction` and reaches `Resting`/zero velocity. New regression test `TestGrenadeRollsOnFloor` throws north (no walls), steps to rest and asserts: never sinks below `floor + Radius` (`y=4`), grounded y within 0.05 of 4, exactly 1 floor bounce event, horizontal speed never increases, strictly decreases on each rolling tick, ≥5 rolling ticks, and rests at y=4.
2. **Idempotent slot 4 (`weapon.go`)** — `selectSlot(p, SlotGrenade)` returns nil when `p.ActiveSlot == SlotGrenade`; only entering slot 4 from another slot picks the first owned grenade and only `BtnCycleGrenade` cycles types. `TestGrenadeInventoryAndCap` now re-sends `Slot=SlotGrenade` 3 times and asserts the active grenade stays `flashbang` with no `EvSwitch`.
3. **Minor fixes** — `TestFragGrenade/zero_distance_armored` accepts armor 75 (exact 98 raw) or 76 (sub-unit gravity drop before detonation) and asserts health 51. `Sim.Step` calls `ComputeSpotted()` only when `s.phase == PhaseLive`; `SpottedFor` still returns nothing for a team with no living players, so all spotted tests pass unchanged.
- Files changed this round: `grenade.go`, `grenade_test.go`, `sim.go`, `utility_test.go`, `weapon.go`.
- **Tests:** targeted 8 tests PASS (`ok webstrike/internal/game 0.643s`); full `go test ./internal/game -count=1 -v` → 50 top-level PASS, 0 FAIL (`ok webstrike/internal/game 0.871s`); `go test ./... -count=1` → `ok webstrike 0.614s`, `ok webstrike/internal/game 0.871s`; `go vet ./...` exit 0; `gofmt -l internal/game` empty.
- **Concerns:** `groundSettleSpeed = 200` means a standard eye-height drop emits one floor bounce event rather than a chain of decaying micro-bounces (intentional so bounce events and rolling are unambiguous); ramps are handled via the vertical probe (grounded uphill/downhill motion follows the slope; steep ramp side impacts from the air are not specially modeled).

## Fix round 2 after review

**Fix commit:** `a427a43 fix: bounce grenades off ceilings and clear grounded state off ledges` (on top of `a3c0c64`; plain message, no co-author trailer; only `internal/game/**`).

Findings addressed:
1. **Ceilings/overhangs (`grenade.go`)** — `advanceProjectile` now runs a symmetric upward probe for upward-moving projectiles (`Vel.Y > 0`): ray up `Radius*2 + tolerance + rise`, accepts `Normal.Y < -0.5`, snaps the center to `Radius/(-n.Y)` below the surface, and reflects the normal velocity with `restitution` + emits `EvGrenadeBounce` (or kills it silently below the bounce threshold), always clearing `Grounded`. New regression test `TestGrenadeBouncesOffCeiling`: arena with a ceiling box underside at y=200, upward throw (pitch 85) → exactly one ceiling bounce event with `Pos2.Y < -0.5` at `Pos.Y ≈ 196`, post-bounce `Dir.Y < 0`, projectile never exceeds `200 − Radius` (no tunneling), then falls back below the ceiling.
2. **Grounded cleared on probe miss (`grenade.go`)** — the downward-support pass now tracks `supported`; when no floor contact is accepted it sets `pr.Grounded = false`, so rolling friction is skipped in free fall after rolling off a ledge. New regression test `TestGrenadeFallsOffLedge`: projectile rolling east across a 100 u ledge top → once past x=600 it is not grounded, falls, and its horizontal speed stays constant mid-air (no rolling friction).
- Files changed this round: `grenade.go`, `grenade_test.go`.
- **Tests:** targeted 10 tests PASS; full `go test ./internal/game -count=1 -v` → 52 top-level PASS, 0 FAIL (`ok webstrike/internal/game 0.907s`); `go test ./... -count=1` → `ok webstrike 0.626s`, `ok webstrike/internal/game 0.907s`; `go vet ./...` exit 0; `gofmt -l internal/game` empty.
- **Concerns:** none new; horizontal sweep still ignores floor-like normals (by design, vertical probes own floor/ceiling/ramp contact), so an airborne sphere moving horizontally under a very low overhang edge could clip into the ceiling volume before the next upward probe; not exercised by gameplay throws.
