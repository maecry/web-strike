> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 16 section after the line of dashes.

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

