> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 13 section after the line of dashes.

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

