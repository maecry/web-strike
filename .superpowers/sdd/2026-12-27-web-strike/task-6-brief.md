> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 6 section after the line of dashes.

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

### Task 6: Real reference-model proof — Marauder viewmodel and operator models in the browser

**Files:**
- Create: `tools/importer/src/models.ts`, `tools/importer/src/models.test.ts`
- Modify: `tools/importer/src/cli.ts`, `tools/importer/src/manifest.ts`
- Create: `client/src/vendor/source-model/{LICENSE,SourceModelLoader.js,MDLLoader.js,VVDLoader.js,VTXLoader.js,VMTLoader.js,VTFLoader.js}`
- Create: `client/src/debug/modelViewer.ts`, `client/playwright.config.ts`, `client/tests/model-proof.spec.ts`, `scripts/prepare.ps1`
- Modify: `client/src/main.ts`, `client/index.html`, `client/package.json`

**Interfaces:**
- Consumes: `VPK`, `runImport`, `manifest.json`, `weapons.json` from Tasks 4–5; built client copied into `generated/webroot`.
- Produces:
  - `extractModelBundle(vpk: VPK, outDir: string, modelBase: string, manifestFiles: FileRecord[]): void` — for base `/assets/local/models/weapons/v_rif_ak47`-style paths, writes `.mdl`, `.vvd`, `.dx90.vtx` and every referenced material `.vmt` + `.vtf` under `generated/assets/local/materials/...` so the client can load `<base>` at runtime. Model roster: viewmodels for all 14 gun ids (`model.view` in `weapons.json`); operator bases in manifest `operators.raiders` and `operators.wardens` (use real reference operator models such as `tm_phoenix` for `operators.raiders` and `ctm_sas` for `operators.wardens`, verified present in VPK). Any missing required model/skeleton/material throws with the VPK path.
  - `scripts/prepare.ps1 -SourceDir <path>`: runs importer, `npm --prefix client run build`, copies `client/dist/*` into `generated/webroot/` (keeping `.keep`). This is the artifact `go run ./cmd/server` serves.
  - Debug URL `/?debugModel=marauder|operator_raiders|operator_wardens`: renders the real model on a neutral backdrop with a fixed camera; on success sets `window.__modelReady = true` and `window.__modelStats = {meshes, triangles, bones}`; on failure sets `window.__modelError`.
  - Client vendored loader API: `loadSourceModel(baseUrl: string): Promise<{ group: THREE.Group; bones: THREE.Bone[]; stats: {meshes: number; triangles: number; bones: number} }>` (adapts MIT `gkjohnson/source-engine-model-loader` to current Three.js; keep its LICENSE).

- [ ] **Step 1: Write failing model tests**

`models.test.ts` (gated on `SOURCE_GAME_DIR`): extract Marauder bundle into a temp dir and assert `.mdl/.vvd/.dx90.vtx` exist, `.mdl` starts with `IDST`, at least one `.vmt` and one `.vtf` material file were extracted, manifest `files` includes them; extracting a nonexistent model base throws with that base; manifest `operators.raiders` and `operators.wardens` are non-empty URLs with a matching `.mdl`. Playwright `tests/model-proof.spec.ts`: for each debug model, open `/?debugModel=<id>`, wait for `__modelReady === true` (timeout 20 s), assert no `__modelError`, `stats.meshes > 0`, `stats.triangles > 0`; for operators assert `stats.bones > 0`; take a screenshot and assert at least 10% of sampled pixels differ from the page background; assert no browser console errors. Run: `pwsh -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` then `npm --prefix client run test:e2e -- tests/model-proof.spec.ts`; expect FAIL.

- [ ] **Step 2: Implement model extraction and vendored loader**

`models.ts`: resolve each weapon viewmodel base + operator models; determine required VMT/VTF by parsing MDL texture names and directories (or a roster-driven explicit material list from `tuning.json.modelMaterials[base]` if MDL parsing is deferred); copy bytes from VPK into `generated/assets/...` preserving `models/...` and `materials/...` relative paths. In the client, vendor the MIT loader files; update for installed Three.js (replace removed format/encoding constants, set color spaces, keep skinning attributes, name bones from MDL bone names); add a `loadSourceModel(baseUrl)` wrapper that also resolves material URLs through `/assets/local/materials/...` produced by the loader's VMT/VTF pipeline. **Builder note:** if the runtime Source model loader cannot render reference v49 models after reasonable fixes, replace it with a local MDL/VVD/VTX→GLB conversion inside the importer while keeping the same `loadSourceModel` interface, manifest model URLs and Playwright proof. Players/operators must end in a natural standing pose (arms down), never a T-pose.

- [ ] **Step 3: Add debug viewer, prepare script and Playwright config**

`modelViewer.ts`: load manifest via `/api/manifest`, resolve weapon viewmodel from `/api/weapons` or operator from manifest, call `loadSourceModel`, normalize camera framing, render a `WebGLRenderer` canvas at devicePixelRatio ≤ 1.5 with ambient + directional light; for operators apply a simple natural standing pose by rotating named arm bones (`UpperArm`/`Forearm`/`Clavicle` patterns), verify visually via screenshot. `playwright.config.ts`: `testDir: './tests'`, `use.baseURL = 'http://127.0.0.1:18080'`, `webServer: { command: 'go run ./cmd/server -addr 127.0.0.1:18080', cwd: '..', url: 'http://127.0.0.1:18080/api/health', reuseExistingServer: true, timeout: 120000 }`. `prepare.ps1` as defined. `main.ts` routes `?debugModel=` to the debug viewer, otherwise placeholder. Server `/api/manifest` (placeholder handler until Task 10) serves `generated/assets/manifest.json` from embed.

- [ ] **Step 4: Run proof, fix until green, commit**

Run: `pwsh -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` then `npm --prefix client run test:e2e -- tests/model-proof.spec.ts`; expect 3 models PASS with screenshots saved. This task is the go/no-go gate for real reference models: do not start Task 7 until Marauder and both operators render. Commit only source files and the vendored loader (generated assets stay untracked). Commit source files + vendored loader only (generated assets excluded):

```powershell
git add tools/importer client/src client/tests client/playwright.config.ts client/package.json client/package-lock.json client/index.html scripts/prepare.ps1
git commit -m "feat: prove real viewmodel and operator models in browser"
```

---

