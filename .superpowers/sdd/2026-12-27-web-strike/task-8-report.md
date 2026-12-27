# Task 8 Report — Weapons and combat simulation

**Status:** DONE_WITH_CONCERNS (all brief tests and existing tests green; `-race` could not run because cgo/gcc is unavailable in this environment)
**Commit:** `dc6a644 feat: add weapons hitscan recoil armor and lag compensation` (branch `main`, plain message, no co-author trailer)
**Files changed (all under `internal/game/`):**
- New: `weapon.go`, `combat.go`, `hitbox.go`, `history.go`, `weapon_test.go`, `combat_test.go`
- Modified: `sim.go`, `round.go`, `buy.go`, `buy_test.go` (full-ammo-refill assertion added to `TestLoadoutPersistenceWithinHalf`)
- `data.go` needed no change: the existing `WeaponDef` fields (`Penetration`, `RangeModifier`, `Recoil.*`, `Inaccuracy.*`, `Zoom`, `Silencer`, `FireModes`, `DrawTime`, `ReloadTime`, `CycleTime`, `MaxSpeed`) already parse every key in `testdata/weapons.json`.

## What was implemented

- **Weapon runtimes (`weapon.go`)** — `WeaponInstance` with brief fields plus runtime state (`ZoomEndTick`, `Burst`, `BurstLeft`, `SprayIndex`, `FireInaccuracy`, `RecoilPitch`, `RecoilYaw`, `RecoilHeat`). `Player.Weapons map[string]*WeaponInstance` keyed by weapon id; `Sim.ActiveWeapon`, `Sim.WeaponDefFor`. Instances are created full-ammo on reset/buy, removed on sell/death/drop, and carried (ammo included) on pickup.
- **Step pipeline integration (`sim.go`)** — in `PhaseLive` each living, non-planting/defusing player runs `stepWeapon` before movement: reload timers, recoil recovery, slot selection (`Input.Slot` 1..5, 0 no-op; SlotGrenade reserved for Task 9, SlotCharge selectable while carrying), ground weapon pickup on Use, `BtnDrop`, `BtnAlt` (silencer / zoom / burst toggle), `BtnReload`, then firing (`handleFire`/`fireShot`). All 64 Hz tick-based; per-player processing in sorted ID order; no wall-clock.
- **Firing** — full-auto (held), semi-auto/bolt-action/melee (press edge), 3-round burst (toggled via `BtnAlt` when data `fireModes` includes `burst`), dry fire on empty magazine (`EvDryFire`), cycle gating via `NextFireTick = tick + ticksFor(cycleTime)`, draw gating via `DrawEndTick` on slot switch/pickup/drop swap, reload starts with `R` (`ReloadEndTick = tick + ticksFor(reloadTime)`), completes exactly at `reloadTime`, transfers `min(need, reserve)`, cancels on slot switch, blocked while reloading.
- **Accuracy / recoil** — `CurrentInaccuracy(def, st, duckFrac, w, sinceFireTicks)` in data units (crouch/stand base, movement or air jump penalty, exponentially decaying accumulated fire penalty); `InaccuracyUnitRadians = 0.0005` (`atan(units*0.0005)` cone half-angle). Seeded deterministic RNG (splitmix64/FNV over seed, player id, weapon id, shot number, salt) samples a uniform disc. Recoil pattern uses data `magnitude`, `angleVariance`, `heatPerShot`, `recoveryStand/Crouch`: vertical ramp then ease-off, horizontal drift from the 6th shot of a spray, recovery after a 0.4 s delay. View punch is excluded from spread-cone tests once recovered; `SprayIndex`, `FireInaccuracy`, `RecoilHeat` reset after 0.5 s without firing.
- **Damage / hitboxes (`combat.go`, `hitbox.go`)** — `HitGroup` (`HitChest` zero, `HitHead`, `HitStomach`, `HitLeg`), `HitGroupAt(origin, dir, feet, duckFrac)` over the 32×32×72/54 hull with vertical bands 34%/50%/83%. `RangeModified` = `damage * rangeModifier^(dist/500)`. `ComputeDamage` multipliers head ×4, chest ×1, stomach ×1.25, legs ×0.75; armor formula yields Marauder 28/4 armored chest, 112/16 armored helmeted headshot, 144/0 unhelmeted headshot, 36/0 chest, 27/0 legs, 45/0 stomach. Weapon hits route through `Sim.ApplyDamage` (existing friendly-fire-off/self-damage-on, rewards, Charge drop, elimination preserved).
- **Hitscan (`combat.go`)** — nearest enemy hull (skips self/teammates) with optional lag-comp rewind; world ray walk via `Solid.Penetrable`/`Thickness`: non-penetrable blocks, up to `min(round(Penetration), 2)` penetrable layers are pierced with damage × `0.5^layers`, the next layer blocks. Traversal advances `thickness/|dir·normal| + 1` so rays at shallow angles do not re-hit the same box. Melee uses `MeleeRange = 80`, no spread/penetration, no ammo/reload.
- **Events** — `Event` extended with `Dir Vec3` and `Group HitGroup` (appended fields, keyed literals unaffected). `EvShot`: Pos=eye origin, Dir=aim with spread, Pos2=hit/end point, Target=hit player or 0, Group, Value=health damage, Flags bits documented in `combat.go`: bit0 headshot, bit1 silenced (`FlagSilenced`), bit2 `FlagUnderhand` (local/self or underhand, reserved for Task 9). `EvImpact` (Pos=point, Pos2=normal), `EvHitConfirm`, `EvDryFire`, `EvReloadStart/End`, `EvSwitch` (slot switch, silencer toggle with `FlagSilenced`, burst toggle Value 1/0), `EvZoom` (Value zoom level 0..N), `EvPickup`, and appended `EvDrop` (end of enum so existing values stay stable).
- **Zoom** — `BtnAlt` cycles data zoom levels (Titan 40°→10°, Kestrel 40°→15°), sets `Scoped`, `ZoomLevel`, `ZoomEndTick = tick + ticksFor(level.Time)`; scoped movement uses `ScopedSpeedFactor = 0.75` of data `maxSpeed`; firing un-scopes and emits `EvZoom` 0; bolt weapons cannot re-scope or re-fire until cycle ends.
- **Lag compensation (`history.go`)** — `RecordHistory(now)` snapshots all players' feet pos/duck each `Step` into a 64-tick ring; `RewindPos(id, viewTick, now)` clamps to `[now-13, now]` (200 ms) and uses `Input.Tick` when non-zero; zero tick means no rewind.
- **Drops / pickup / round reset** — primary drops on death with carried ammo (`EvDrop`), ground pickup on Use within 64 u (`EvPickup`, draw time applied), `BtnDrop` swaps primary→pistol→blade. `resetRound` rebuilds survivors' kept weapons at full mag/reserve and dead players' default pistol+blade fresh; drops cleared on round start/reset/halftime/lobby. `buy.go` creates fresh weapon instances on purchase and removes/replaces on sell.
- **Pre-flight ammo ruling** — `TestLoadoutPersistenceWithinHalf` now fires 3 Marauder and 2 Sentinel rounds before round end and asserts survivors refill to 30/90 and dead players hold only fresh default pistol (data mag/reserve) + blade; old `shortcut:` comment removed.

## Tests and results

New tests:
- `combat_test.go`: `TestComputeDamage` (table + `RangeModified`), `TestHitGroupAt`, `TestLagCompensation` (rewind 6 ticks hits old position; clamp at 13 ticks), `TestWallPenetration` (penetrable crate reduced hit, two layers less damage, three layers blocked at 3rd, 160 u solid wall blocks), `TestWeaponSwitchDropPickup` (death drop with ammo, Use pickup, BtnDrop primary→pistol→blade), `TestAllGunsFireAndReload` (all 14 weapons from testdata: shot, ammo, reload timing, blade skips, max speed from data), `TestFriendlyFireOff` (Raider→Raider 0 health/armor, Raider→Warden armored 72/96).
- `weapon_test.go`: `TestFireRateAmmoAndReload` (Marauder 1 s hold spacing/≤10 shots, empty+`EvDryFire`, reload timing/refill/blocked firing/cancel on slot switch; semi-auto sparrow/rook/hammer; bolt titan/kestrel cycle + un-scope; burst sparrow/lynx 3-round; silencer wraith/hush flag toggle), `TestSpreadAndRecoil` (inaccuracy order, fire decay, 500 seeded shots inside 3× cone with max within cone, crouch RMS < stand RMS, 10-shot spray pitch > 2°, yaw ~0 after 5 shots and drift after 10, recovery after stop, same-seed determinism), `TestZoom` (Titan zoom levels/times, scoped speed from data×factor, scoped movement peak, fire un-scopes), `TestPlayerMoveSpeedByWeapon` (blade 250/Marauder 215/Titan 200 pinned, Sentinel from fixture, all guns from data, actual movement peak).
- Existing tests (`data_test`, `round_test`, `economy_test`, `buy_test`, `bomb_test`, movement/world/route) stay green.

- **RED evidence** (tests written first): targeted `go test ./internal/game -run '...' -v` → `FAIL webstrike/internal/game [build failed]` with `s.ActiveWeapon undefined`, `tc.p.Weapons undefined`, `undefined: HitGroup`, `undefined: HitChest`, etc.
- **GREEN evidence:** targeted 11 tests → `ok webstrike/internal/game 0.679s`; full `go test ./internal/game -count=1 -v` → 42 `--- PASS`, 0 `--- FAIL`, `ok webstrike/internal/game 0.746s`; `go test ./... -count=1` → `ok webstrike 0.702s`, `ok webstrike/internal/game 0.897s`; `go vet ./...` exit 0; `gofmt -l .` empty.

## Rulings / assumptions

- `HitChest` is the zero `HitGroup` so an unset group never becomes a headshot; brief listing order was not taken as iota order.
- `Event.Flags` bits: 0 headshot, 1 silenced, 2 local/self or underhand (documented in `combat.go`).
- Penetration: max layers `min(round(Penetration), 2)`; each layer halves both health and armor damage (`PenetrationDamageScale = 0.5`); slabs traversed by `thickness/|dir·normal| + 1`; melee never penetrates.
- Scoped speed: `maxSpeed * ScopedSpeedFactor (0.75)` because the importer data has no scoped-speed field (marked `shortcut:` in `weapon.go`).
- Recoil model: per-spray deterministic seeded pattern from data recoil fields; view punch stored on `WeaponInstance.RecoilPitch/RecoilYaw` (not written into `Player.Pitch`, which is overwritten by input each tick); recovery starts after 26 ticks at `rate * 0.1°/tick`. `jumpInitial`/`land` inaccuracy fields are not used (no land tick in `CurrentInaccuracy` signature; marked `shortcut:`).
- Draw time is applied on slot switch, weapon pickup and post-drop swap; initial/bought/reset weapons are ready (DrawEndTick 0) so tests and round-start firing are not blocked during freeze.
- Burst is press-triggered (`BtnAlt` toggles `Burst` on weapons whose data `fireModes` include `burst`); a started burst finishes its three rounds even if fire is released, and holding fire does not start a new burst without release/repress.
- Silencer starts enabled when `data.silencer` is true; `BtnAlt` toggles it and emits `EvSwitch` with/without `FlagSilenced`.
- Teammates are skipped by hitscan (friendly fire off, bullets pass through teammates); enemy hits route through `ApplyDamage`.
- Drops: death drops the primary with carried ammo; `BtnDrop` can drop primary or secondary (pistol drop leaves the player with blade); pickup only fills an empty primary slot or replaces the default pistol to avoid pickup ping-pong while Use is held; picked-up weapons incur their draw time.
- Round reset rebuilds kept weapon runtimes (same loadout ids, full mag/reserve, transient state cleared) rather than mutating old instances.
- `EvDrop` was appended after `EvPickup` (existing event numbering unchanged).
- `TestLoadoutPersistenceWithinHalf` fires upward (Pitch 89) so the refill test cannot hit anyone or alter round economy.

## Self-review

- Checked callers/tests affected by sim changes: `giveDefaultLoadout` now rebuilds `Player.Weapons`; `resetRound`, `halftimeReset`, `returnToLobby`, `startMatch` clear drops and rebuild/refill weapons; `ApplyDamage` now emits `EvDrop` on primary-carrying deaths; existing round/buy/economy/bomb tests all pass unchanged except the required added assertions.
- Determinism: all per-player simulation loops use `sortedIDs()`; map iteration only over `Weapons` in `rebuildWeapons` (order-independent); RNG is hash-based per shot, no global rand; no wall-clock.
- Edge cases covered: empty mag dry fire, reload with partial reserve/empty reserve guard, reload cancel, bolt cycle gating, burst release/repress, scope blocked during bolt cycle, firing while scoped, friendly fire via direct sim shot, death drop and ammo carry, pickup range/Use, round reset refill for survivors and fresh default for dead.
- `git show --stat HEAD` confirms only 10 files under `internal/game/` committed; working tree clean.

## Concerns

1. **Race detector not run:** `go test -race ./internal/game` fails with `-race requires cgo` and then `gcc not found` (no C compiler on PATH), so race verification is environment-blocked; `go vet` and normal tests pass.
2. **Recoil/inaccuracy are tuned approximations, not bit-exact CS:GO curves:** constants documented in `weapon.go` (`RecoilPitchScale`, `RecoilYawScale`, `RecoilRecoveryScale`, `fireInaccuracyRecoveryTicks`, etc.); tests pin the behavioral properties (spray climbs > 2°, horizontal drift later, recovery, seeded determinism).
3. **Scoped move speed factor (0.75)** is a documented placeholder until/unless data carries a scoped speed field.
4. **Pickup semantics** deliberately do not swap an occupied non-default slot (prevents Use-held ping-pong); Task 10/14 may want richer client-driven swap behavior.
5. **Event ordering** on a hitting shot is `EvImpact`s → `EvShot` → `EvHitConfirm` → `EvDamage`/`EvKill`/`EvDrop`; Task 10 should consume events by type rather than position.
6. **`-race` and Task 6 concurrent worktree**: `G:\Projects\web-strike-t4` untouched; no files outside `internal/game/` modified or committed.
