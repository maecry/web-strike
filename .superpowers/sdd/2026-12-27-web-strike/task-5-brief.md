> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 5 section after the line of dashes.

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

### Task 5: Importer media — VTF decoding, icons, map textures, audio, FX sprites and manifest

**Files:**
- Create: `tools/importer/src/vtf.ts`, `tools/importer/src/media.ts`, `tools/importer/src/manifest.ts`, `tools/importer/src/vtf.test.ts`, `tools/importer/src/media.test.ts`
- Modify: `tools/importer/src/cli.ts`, `tools/importer/src/items.ts`, `shared/data/tuning.json` (add `mapMaterials`)
- Create generated outputs (not committed): `generated/assets/local/icons/*.webp`, `generated/assets/local/materials/*.webp`, `generated/assets/local/sounds/**/*.wav`, `generated/assets/local/fx/*.webp`, `generated/assets/manifest.json`

**Interfaces:**
- Consumes: `VPK`, `ROSTER`, `GameData` from Task 4.
- Produces:
  - `decodeVTF(buf: Buffer): { width: number; height: number; rgba: Buffer }` — supports VTF 7.0–7.5, high-res mip level 0, formats 0 RGBA8888, 1 ABGR8888, 2 RGB888, 3 BGR888, 12 BGRA8888, 13 DXT1, 14 DXT3, 15 DXT5; skips low-res thumbnail and header extras correctly; errors with format id on unsupported formats.
  - `runImport(sourceDir: string, repoRoot: string): ImportResult` — full pipeline; `ImportResult` has `files`, `totalBytes`, `warnings`, `weapons`, `manifest`.
  - `generated/assets/manifest.json` exact keys: `version: 1`, `materials: Record<mapMaterialKey, url>`, `operators: {raiders, wardens}` (model base URLs, filled in Task 6), `particles: {smoke, muzzle, flash, fire, spark, explosion}` (generated sprites), `radar: {iconUrl}` (siesta icon generated locally, not copied from maps), `files: [{path, sha256, size}]`.
  - `MAP_MATERIAL_KEYS`: `sand_floor, cobble_floor, sand_wall, plaster_wall, stone_wall, terracotta, wood_door, wood_crate, metal, shutter, dark_stone, awning`. `tuning.json.mapMaterials[key]` names the reference VMT source path under `materials/`; importer resolves `$basetexture` from the VMT text and extracts that VTF.

- [ ] **Step 1: Write failing media tests**

`vtf.test.ts` (gated on `SOURCE_GAME_DIR`): pick a real CS:GO icon VTF via VPK (`materials/panopticon`/inventory icon path discovered from roster); decode returns power-of-two width/height, `rgba.length === w*h*4`, at least one alpha > 0; unsupported format id throws containing the id. `media.test.ts`: call `runImport(sourceDir, tempRepo)`; assert every `weapons[id].model.icon`, `.sounds.fire`, `.model.view + '.mdl'` resolves to a file in `tempRepo/generated`; every manifest material/webp exists and is non-empty; each of the six particle sprites exists; `manifest.files.length > 80`; every weapon icon is WebP ≤ 128×128; total size of icons+sounds+fx+materials reported; exporting from a fake VTF with format 99 throws; extracting a VPK path containing `..` throws. Run: `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run`; expect FAIL.

- [ ] **Step 2: Implement VTF decode and image encoding**

Read VTF header fields (signature `VTF\0`, version, header size, width/height, frames, first frame, high-res format, mip count, low-res format/dims, depth for ≥7.2, resources for ≥7.3). Compute data start = header + low-res image (if low-res dims non-zero) + padding to header size when version ≥ 7.3. Decode the largest mip (first in file order after low-res? VTF stores mips smallest→largest, so largest is last; locate via iterative mip sizes or offset to the end region). Implement DXT1/3/5 block decode and uncompressed swizzles. Encode WebP with `sharp(rgba, {raw:{width,height,channels:4}}).resize(...).webp({quality:82})`.

- [ ] **Step 3: Implement extraction, FX sprites, manifest and wire full CLI**

Extract all weapon icons (inventory icon VTF → `generated/assets/local/icons/<id>.webp`), all `weapons.json` sounds (copy WAV bytes to `generated/assets/local/sounds/<id>/<name>.wav`; throw listing missing VPK path), map material textures (VTF → `generated/assets/local/materials/<key>.webp`, resize to max 1024 px), and generate particle/radar sprites with `sharp` into `generated/assets/local/fx/` (SVG/radial gradients: soft smoke puff, bright flash, muzzle star, fire blob, spark streak, explosion burst; a simple `siesta` radar icon SVG). `runImport` writes `weapons.json` (data stage + manifest-linked URLs remain as declared), `manifest.json`, and `import-report.json` (totals per category, missing/optional warnings). CLI runs `runImport`. Run tests and CLI; verify counts.

- [ ] **Step 4: Commit**

```powershell
git add tools/importer shared/data/tuning.json
git commit -m "feat: import reference icons textures sounds and fx sprites"
```

---

