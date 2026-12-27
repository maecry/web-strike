> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 15 section after the line of dashes.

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

