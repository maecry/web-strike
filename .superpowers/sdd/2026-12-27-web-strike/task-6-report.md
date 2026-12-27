# Task 6 report — Real reference-model proof (Marauder viewmodel + operator models in browser)

**Status:** DONE
**Branch / commit:** `task-6-model-proof` @ `95ee7a9 feat: prove real viewmodel and operator models in browser` (base `0ae2d6d`)
**Worktree:** `G:\Projects\web-strike-t4` (clean after commit; `generated/` outputs exist locally only, ignored, not committed)

## Go/no-go result

All three reference models render textured in the browser via the vendored MIT loader:
- `marauder` -> `/assets/local/models/weapons/v_rif_ak47` (full AK-47 viewmodel, wood + metal texture, broadside).
- `operator_raiders` -> `/assets/local/models/player/tm_phoenix` (Phoenix operator, standing, arms down, textured).
- `operator_wardens` -> `/assets/local/models/player/ctm_sas` (SAS operator, standing, arms down, textured, gas mask/vest/pouches).

## Model approach chosen

Vendored `gkjohnson/source-engine-model-loader` (MIT, `client/src/vendor/source-model/LICENSE` kept) and adapted it to Three.js 0.188 + these v49 CS:GO files rather than replacing it:
- `SourceModelLoader.js`: names bones from MDL bone names; renders only the default model (index 0) of each body part (fixes multi-bodygroup viewmodels like `v_pist_223`, `v_rif_m4a1_s`, `v_snip_ssg08`); removes removed `material.skinning`; resolves materials only after VTF decode; converts strip -> triangles; returns `bones`/`skeleton`.
- `VTXLoader.js`: fixed strip group stride 33 -> 25 and strip header stride 35 -> 27 (verified empirically against real v7 VTX files).
- `VTFLoader.js`: replaced removed Three format/encoding constants and compressed-texture dependency with a self-contained VTF 7.0-7.5 mip-0 decoder (formats 0/1/2/3/12/13/14/15, matching importer `vtf.ts` logic) producing an sRGB RGBA `DataTexture`. No WebGL S3TC extension dependency.
- `VMTLoader.js`: parses `$basetexture`, loads `<materials base>/<basetexture>.vtf` via VTFLoader, returns a DoubleSide `MeshPhongMaterial`; materials without `$basetexture` (weapon glass) become faint transparent glass instead of 404ing.
- `MDLLoader.js`, `VVDLoader.js`: unchanged upstream files.
- `client/src/modelLoader.ts`: `loadSourceModel(baseUrl)` wrapper returning `{ group, bones, stats: { meshes, triangles, bones } }`.

Importer side (`tools/importer/src/models.ts`):
- `OPERATOR_MODELS = { raiders: 'models/player/tm_phoenix', wardens: 'models/player/ctm_sas' }` (verified present; actual VPK path is `models/player/...`, not `models/players/...`).
- `parseMdlMaterialRefs(mdl, vpkPath)`: validates IDST + version 49 and reads texture names + cdtexture directories.
- `extractModelBundle(vpk, outDir, modelBase, manifestFiles)`: extracts `.mdl`, `.vvd`, `.dx90.vtx`; for each MDL texture resolves the first existing `<cdtexture><texture>.vmt` in `materials/` (lowercased VPK path), extracts the VMT and its `$basetexture` VTF to `outDir/local/materials/...`, writes to `outDir/local/models/...`, appends `fileRecord` entries to `manifestFiles` (deduped, deterministic). Missing `.mdl/.vvd/.dx90.vtx`, VMT, or VTF throws naming the VPK path/base. Missing signature/version throws. Materials without `$basetexture` (glass) extract the VMT only.
- `runModelStage(...)`: extracts all 14 weapon viewmodels from `weapons.json` `model.view` plus both operators; returns manifest operator URLs `/assets/local/models/player/{tm_phoenix,ctm_sas}` and files.
- `media.ts`: `runImport` runs the model stage after media writes, adds `categories.models` to `import-report.json`, fills `manifest.operators`, sorts `manifest.files`, drops the old empty-operators warning. `import-report.json` warnings are now `[]`.
- `cli.ts` needed no change (it calls `runImport`), so it was not modified.

Client / server / tooling:
- `client/src/debug/modelViewer.ts`: resolves `?debugModel=marauder|operator_raiders|operator_wardens` via `/api/weapons` or `/api/manifest`, renders at DPR <= 1.5, ambient + 2 directional lights, neutral backdrop `#4a505c` (same as page background), Z-up -> Y-up rotation, vertex-sampled bbox camera fit (92% of frame), fixed camera per model type (weapon broadside along Three X; operators front-quarter from Three +Z after finding models face Source -Y). Operators get an arms-down pose via world-axis bone rotations: UpperArm about Source Y by +/-40 deg (L +, R -), Forearm about Source X +15 deg. Sets `window.__modelStats`, then `window.__modelReady`; failures set `window.__modelError`.
- `client/src/main.ts` routes `?debugModel=` to the viewer; placeholder otherwise. `styles.css` neutral background. `index.html` adds `data:,` favicon (prevents 404 console error).
- `client/vite.config.ts`: `build.assetsDir: 'static'` because the client bundle's default `/assets/` collided with the Go server's generated game assets under `/assets/`.
- `client/tsconfig.json`: `allowJs: true` so TS imports the vendored JS.
- `cmd/server/main.go`: `/api/health` -> 200 `{"ok":true}`, `/api/manifest` -> embedded `generated/assets/manifest.json`, `/api/weapons` -> embedded `generated/data/weapons.json`, `/assets/` -> embedded `generated/assets` (needed for models/materials; embed only, no extra filesystem access), `/` static from `generated/webroot` with existing placeholder fallback.
- `scripts/prepare.ps1`: importer -> client build -> copies `client/dist/*` into `generated/webroot` keeping `.keep`; fails on non-zero exit codes. Works with `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` from repo root. `pwsh` is not installed on this machine (PowerShell 5.1.26100.9711 used).
- `client/playwright.config.ts`: per brief (`testDir: './tests'`, baseURL `http://127.0.0.1:18080`, webServer `go run ./cmd/server -addr 127.0.0.1:18080` cwd `..`, url `/api/health`, reuseExistingServer true, timeout 120000); `outputDir` points to `<tmp>/webstrike-model-proof` so screenshots are never inside the repo.
- `client/tests/model-proof.spec.ts`: 3 tests; per model opens `?debugModel=<id>`, waits for `__modelReady`/`__modelError` (20 s), asserts no error, meshes > 0, triangles > 0, operators bones > 0, samples a 96x96 downscale of the WebGL canvas and requires >= 10% pixels differing from body background, asserts zero console/page errors, saves screenshot. Marauder uses a 1280x720 viewport, operators 900x900 (aspect suited to each model so the whole model fits tightly; full-frame pixel sampling).

## TDD evidence

**RED**
- `SOURCE_GAME_DIR=... npm --prefix tools/importer test -- --run src/models.test.ts` -> exit 1: `Cannot find module './models'` imported from `src/models.test.ts` (no tests ran).
- `powershell -NoProfile -File scripts/prepare.ps1 -SourceDir $env:SOURCE_GAME_DIR` -> exit 1 / `-File parameter does not exist` (script not written yet).

**GREEN (final, after full `prepare.ps1` run)**
- `powershell ... -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` -> exit 0: `Wrote generated/data/weapons.json (14 weapons, 6 grenades, 3 gear)`, `Wrote generated/assets/manifest.json (234 files, 102679685 bytes)`, client build ok, webroot prepared.
- `npm --prefix tools/importer test -- --run` (with `SOURCE_GAME_DIR`) -> exit 0, `Test Files 5 passed (5)`, `Tests 50 passed (50)` (~5 s; includes new 4 model tests and updated media tests).
- Without `SOURCE_GAME_DIR` -> exit 0, `Test Files 4 passed | 1 skipped (5)`, `Tests 25 passed | 25 skipped (50)`.
- `npm --prefix tools/importer run build` (`tsc --noEmit`) -> exit 0.
- `npm --prefix client run build` (`tsc --noEmit && vite build`) -> exit 0 (only Vite >500 kB chunk-size warning, 583.88 kB JS / 145.98 kB gzip).
- `npm --prefix client run test:e2e -- tests/model-proof.spec.ts` -> exit 0, `3 passed (2.1s)`:
  - `ok 1 ... marauder renders the real reference model`
  - `ok 2 ... operator_raiders renders the real reference model`
  - `ok 3 ... operator_wardens renders the real reference model`
- Models tests cover: extracted `.mdl/.vvd/.dx90.vtx` exist, `.mdl` starts `IDST`, VMT + VTF extracted under `/assets/local/materials/`, manifest file records match sha256/size, re-extraction adds no duplicates, missing base throws with `models/weapons/v_does_not_exist`, manifest operators non-empty with extracted `.mdl/.vvd/.dx90.vtx`, all 14 viewmodels extracted and listed. Existing media determinism test still passes (second full import gives identical manifest bytes).

## Screenshots inspected (final run, in temp, not committed)

- `C:\Users\maecry\AppData\Local\Temp\webstrike-model-proof\model-proof-marauder-renders-the-real-reference-model\model-marauder.png`
  Saw: full AK-47 side view, wood stock/handguard and stamped metal receiver/curved magazine all textured, correct proportions, no missing faces or blank material. (Pixel diff passed at 1280x720; earlier 900x900 framing was ~7% because of the rifle's wide thin silhouette.)
- `C:\Users\maecry\AppData\Local\Temp\webstrike-model-proof\model-proof-operator-raide-d458d-rs-the-real-reference-model\model-operator_raiders.png`
  Saw: Phoenix operator facing camera front-quarter, balaclava/eyes, blue shirt, beige tactical vest, desert camo trousers, brown boots, gloved hands hanging naturally at sides — not a T-pose, fully textured.
- `C:\Users\maecry\AppData\Local\Temp\webstrike-model-proof\model-proof-operator-warde-49aee-rs-the-real-reference-model\model-operator_wardens.png`
  Saw: SAS operator facing camera front-quarter, gas mask/hood, blue uniform, dark vest with pouches/radio, thigh rig with red shells, grey knee pads, black boots, arms hanging naturally at sides — not a T-pose, fully textured.

## Generated output added (local only, gitignored)

- Manifest: 234 files / 102,679,685 bytes (was 139 / 9,733,326).
- New `models` category: 95 files / 92,946,359 bytes = 16 bundles x (.mdl + .vvd + .dx90.vtx) + 32 VMT + 31 VTF (snip_ssg08 glass VMT has no basetexture/VTF).
  - Operators: tm_phoenix (3 VMT/VTF, 3 material), ctm_sas (4 VMT/VTF); viewmodels 14 (AK-47 texture alone 5.6 MB DXT5 2048x2048; `v_snip_ssg08` 2 textures + glass VMT).
- Other categories unchanged: icons 23 / 69,524; sounds 97 / 8,392,784; materials 12 / 1,232,904; fx 7 / 38,114.
- `generated/assets` on disk: 236 files / 102,722,951 bytes (incl. `manifest.json` + `.keep`). Manifest operators: `{"raiders":"/assets/local/models/player/tm_phoenix","wardens":"/assets/local/models/player/ctm_sas"}`.
- Manifest `files` sorted, deduped, deterministic; no reference assets in git (`git ls-files generated` shows only the three `.keep` files).

## Files changed (22, committed)

- Importer: `tools/importer/src/models.ts` (new), `models.test.ts` (new), `media.ts`, `media.test.ts`.
- Client: `client/src/modelLoader.ts`, `client/src/debug/modelViewer.ts`, `client/src/vendor/source-model/{LICENSE,MDLLoader.js,SourceModelLoader.js,VMTLoader.js,VTFLoader.js,VTXLoader.js,VVDLoader.js}`, `client/tests/model-proof.spec.ts`, `client/playwright.config.ts`, `client/src/main.ts`, `client/src/styles.css`, `client/index.html`, `client/tsconfig.json`, `client/vite.config.ts`.
- Server / scripts: `cmd/server/main.go`, `scripts/prepare.ps1`.
- Not changed: `client/package.json`, `client/package-lock.json`, `shared/data/tuning.json`, `docs/`, `generated/`.

## Self-review

- Caught and fixed: Vite default `assets/` output collided with game `/assets/` (first e2e run timed out because the JS chunk 404'd); fixed with `assetsDir: 'static'`.
- Caught and fixed: VTX struct strides (25/27) and DXT5 colour-offset bug in the rewritten VTFLoader (before first successful render).
- Caught and fixed: initial operator pose rotated arms about the wrong axis (model faces Source -Y, arms along +/-X), which produced arms-forward; now rotated about Source Y and verified in screenshots facing camera with arms down.
- Caught and fixed: screenshots were being written to untracked `client/test-results/`; moved Playwright `outputDir` to the OS temp directory so nothing screenshot-related can be committed.
- All extraction happens before `manifest.json` is written; failure throws with VPK path. `ExtractModelBundle` validates IDST/version 49 and VPK path safety (no `..`, colon, NUL; modelBase must start with `/assets/local/models/`).
- Server only reads the embedded FS (plus static webroot); added `/assets/` from embed because the model URLs require it.

## Concerns / notes for later tasks

1. Material pipeline only extracts/loads `$basetexture` (albedo); `$bumpmap`, `$phongexponenttexture`, `$envmap` etc. are ignored (glass VMT has no basetexture and is rendered as translucent blue). Fine for proof, but later tasks wanting normal/spec maps must extend `extractModelBundle` + `VMTLoader`.
2. Extracted assets grew by ~93 MB (viewmodel VVDs + raw VTF materials). All 14 viewmodels + 2 operators are extracted per brief; the game should lazy-load models/materials rather than preload the manifest list to respect the 40 MB initial-download target.
3. `SourceModelLoader` only renders bodygroup model 0 per bodypart and uses skin family 0; animations/attachments/flexes are not loaded. Operator pose is a simple fixed arm rotation applied in the debug viewer, not stored in the model; later tasks reusing operators need the same pose helper (currently local to `modelViewer.ts`).
4. Camera framing in the debug viewer is bbox-vertex fitted per model type; the test uses a wide viewport for the rifle and square viewports for operators so the ≥10% pixel-difference assertion passes on the full frame (no test weakening: full-frame sampling against page background).
5. `pwsh` is absent on this machine; `scripts/prepare.ps1` was verified with Windows PowerShell 5.1 via `powershell -NoProfile -ExecutionPolicy Bypass -File ...`.
6. `tools/importer/src/cli.ts` was left unchanged (runImport now includes the model stage and the CLI already prints the updated file count/bytes).
