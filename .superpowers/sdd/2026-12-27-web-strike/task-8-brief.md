> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 8 section after the line of dashes.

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

