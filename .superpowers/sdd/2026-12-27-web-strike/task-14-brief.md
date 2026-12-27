> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 14 section after the line of dashes.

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

