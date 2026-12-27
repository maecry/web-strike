> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 9 section after the line of dashes.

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

