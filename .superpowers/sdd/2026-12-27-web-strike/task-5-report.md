# Task 5 report — Importer media (VTF decoding, icons, map textures, audio, FX sprites, manifest)

**Status:** DONE_WITH_CONCERNS (complete and green; minor interface deviations and deferred model/operator work noted below)
**Branch / commit:** `task-5-importer-media` @ `0ae2d6d feat: import reference icons textures sounds and fx sprites` (base `2b3df7f`)
**Worktree:** `G:\Projects\web-strike-t4` (clean after commit; `generated/` outputs exist locally but are gitignored and were NOT committed)

## What was implemented

- `tools/importer/src/vtf.ts` — `decodeVTF(buf) -> {width, height, rgba}`.
  - Header: `VTF\0` signature, version major/minor as two `u32` (7.0–7.5 only; other versions throw), header size, width/height, flags (bit `0x4000` = cubemap faces), frames, high-res format, mip count, low-res format/dims, depth (≥7.2), resource dictionary inside `headerSize` (≥7.3) with 8-byte pad.
  - Skips low-res thumbnail (any supported format, or `0xffffffff`/zero dims = none), skips smaller mips (computed iteratively, mips are smallest→largest, mip 0 located after `sum(smaller mip sizes) * frames * faces * depth`), decodes mip 0 frame 0. No 16-byte alignment padding (verified byte-exact against real 7.2–7.5 files).
  - Formats: 0 RGBA8888, 1 ABGR8888, 2 RGB888, 3 BGR888, 12 BGRA8888, 13 DXT1 (4-colour and c0≤c1 transparent mode), 14 DXT3 (explicit 4-bit alpha, forced 4-colour), 15 DXT5 (both alpha interpolation modes). Unsupported formats throw `Unsupported VTF high-res image format <id> ...` (and low-res equivalent); truncated buffers throw with needed/available byte counts.
- `tools/importer/src/manifest.ts` — `MAP_MATERIAL_KEYS` (12), `PARTICLE_KEYS` (`smoke, muzzle, flash, fire, spark, explosion`), `FileRecord`, `Manifest`, `fileRecord(urlPath, data)` (sha256 + size).
- `tools/importer/src/media.ts` — `runImport(sourceDir, repoRoot)` full pipeline (async because `sharp` is async):
  - Validates source dir (`scripts/items/items_game.txt`, `pak01_dir.vpk`), loads tuning from `<repoRoot>/shared/data/tuning.json`, builds `GameData` (Task 4), validates `mapMaterials` has all 12 keys, opens the VPK.
  - Icons: all 14 weapons + 6 grenades + 3 gear from `ROSTER[id].icon` VTF → WebP ≤128 px (`fit: inside`, `withoutEnlargement`, alpha kept), `generated/assets/local/icons/<id>.webp`.
  - Sounds: every non-empty `tuning.weapons[id].sounds[name]` VPK path → raw bytes copied to `generated/assets/local/sounds/<id>/<name>.wav`; validates RIFF/WAVE header; missing entries throw naming the VPK path and weapon/sound.
  - Materials: for each of the 12 keys reads the VMT from the VPK, resolves `$basetexture` (quoted/unquoted, backslash or slash, optional `materials/` prefix or `.vtf` suffix) via exported `resolveBaseTexturePath`, extracts that VTF, re-encodes to WebP ≤1024 px without alpha (`removeAlpha`) → `generated/assets/local/materials/<key>.webp`.
  - FX: `generateFxSprites()` renders six original SVG sprites (radial-gradient smoke puff, muzzle star, bright flash, fire blob, spark streak, explosion burst; 128 px except explosion 256 px) plus an original siesta sun-under-arch radar glyph (128 px) to `generated/assets/local/fx/<key>.webp` and `.../fx/radar.webp`.
  - All buffers are produced in memory first; files + `generated/assets/manifest.json` + `generated/data/weapons.json` + `generated/data/import-report.json` are written only after every required asset succeeds.
  - `manifest.json` keys: `version: 1`, `materials`, `operators: {raiders: "", wardens: ""}` (pending Task 6), `particles`, `radar: {iconUrl}`, `files` (sorted by `path`; `path` is the public URL path `/assets/local/...`, matching every other manifest URL and mapping to `generated/assets/local/...`). No extra keys, no timestamps.
  - `files`, `totalBytes` (= sum of listed asset sizes), `warnings`, `weapons`, `manifest` returned as `ImportResult`; report has `stage: 'full'`, `categories.{icons,sounds,materials,fx}.{count,bytes}`, `counts`, `warnings`.
  - Exported helpers: `extractVpkFile(vpk, vpkPath, what)` (rejects `..`, absolute, `:`, NUL before lookup; missing entry error names the exact VPK path), `resolveBaseTexturePath`, `encodeVtfWebp(vtf, maxSize, {opaque})` (used by tests for the fake-format-99 case), `generateFxSprites`.
- `tools/importer/src/cli.ts` — now only runs `runImport(sourceDir, repoRootAbs)` (same `INIT_CWD` resolution), prints warnings + paths/counts, exit 0 on success and `Import failed: ...` exit 1 on error. Removed the Task 4 `runDataStage` export (git grep found no callers).
- `tools/importer/package.json` — added devDependency `sharp ^0.35.6`. Committed `tools/importer/package-lock.json` (registry URLs only, no local paths/assets).
- `shared/data/tuning.json` — **`stone_wall` corrected**: was `materials/anubis/sandstone_wall03.vmt` whose `$basetexture` is `anubis/sandstone01`, identical to `sand_wall` (`materials/anubis/sandstone_wall01.vmt` → same VTF; both WebPs were byte-identical). Now `materials/anubis/hr_stone_wall05_plaster01.vmt` → `materials/anubis/hr_stone_wall05.vtf` (1024×1024 DXT1, distinct). All 12 map materials now produce 12 distinct WebPs; every other VMT path was verified against the real install.

## TDD / verification evidence

- **RED:** `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run` → exit 1, `Test Files 2 failed | 2 passed (4)`, `Error: Cannot find module './vtf' imported from .../vtf.test.ts` and `Cannot find module './media' imported from .../media.test.ts`; existing 21 tests passed.
- **GREEN (real install):** same command → exit 0, `Test Files 4 passed (4)`, `Tests 46 passed (46)` (~4.2 s).
- **Skip clean (no install):** `SOURCE_GAME_DIR` unset → exit 0, `Tests 25 passed | 21 skipped (46)`.
- **Typecheck:** `npm --prefix tools/importer run build` (`tsc --noEmit`) → exit 0, no output.
- **CLI:** `$env:SOURCE_GAME_DIR='...'; npm --prefix tools/importer run import -- "$env:SOURCE_GAME_DIR" .` → exit 0:
  - `Wrote G:\Projects\web-strike-t4\generated\data\weapons.json (14 weapons, 6 grenades, 3 gear)`
  - `Wrote G:\Projects\web-strike-t4\generated\assets\manifest.json (139 files, 9733326 bytes)`
  - Warning: `manifest.operators is empty: operator models are extracted by the model stage (Task 6)`.
  - Two consecutive CLI runs produced byte-identical `manifest.json` (same SHA-256).
- **Tests covered:**
  - Synthetic VTF: every supported format (0, 1, 2, 3, 12, 13, 14, 15) incl. DXT1 transparent mode, DXT3/5 forced 4-colour, DXT5 both alpha modes; low-res skip + smaller mips + 7.2 depth + 7.3+ resource dictionary + 7.0 no-lowres non-square; unsupported format 99 error containing `99`, truncated buffer, bad signature, unsupported version 8.0.
  - Real install VTF: all 23 roster icons (weapons, grenades, VGUI gear) decode power-of-two, `rgba.length === w*h*4`, alpha > 0; patched real icon with format 99 throws containing `99`.
  - Media helpers: fake VTF format 99 → `encodeVtfWebp` rejects with `99`; `extractVpkFile` rejects `..` and absolute paths and names missing paths; `$basetexture` normalization cases; FX sprite WebP/alpha/≤256 px checks; missing source dir message.
  - Real `runImport` into fresh temp repo (tuning copied into `<temp>/shared/data/tuning.json`): manifest exact keys, 139 files > 80, unique sorted paths, sha256/size match disk, `totalBytes` matches; `weapons.json` identical to `result.weapons`; report categories sum to `totalBytes`; every weapon icon/sound exists under `generated/` (WebP ≤128×128 with alpha; WAV RIFF/WAVE > 44 bytes), all weapon/grenade/gear icons exist; all 12 materials exist as WebP with max dim ≤1024 (`awning` 2048×1024 → 1024×512, no alpha); six particle sprites + radar icon exist and are linked; determinism (second run same manifest text and hashes); missing VPK entries throw naming the path; `tuning.mapMaterials` keys match and resolve to real VTFs.

## Files changed (committed, 9 files)

`shared/data/tuning.json` (1 line), `tools/importer/package.json`, `tools/importer/package-lock.json` (new), `tools/importer/src/cli.ts`, `tools/importer/src/manifest.ts` (new), `tools/importer/src/media.ts` (new), `tools/importer/src/media.test.ts` (new), `tools/importer/src/vtf.ts` (new), `tools/importer/src/vtf.test.ts` (new). Nothing under `generated/`; no other paths touched.

## Formats encountered in the real install

- Icons: all 23 roster icons are **format 15 (DXT5)**. Inventory icons (weapons/grenades) are VTF **7.5** (512×512, header 96, 2 resources, low-res 16×16 format 13). VGUI gear icons (`kevlar`, `kevlar_helmet`, `defuser`) are VTF **7.1** (256×128, header 64, 9 mips, low-res 16×8 format 13) — decoded and resized to 128×64 WebP with alpha.
- Map materials: **format 13 (DXT1)** for 11 keys and **format 15 (DXT5)** for `shutter`; versions 7.2 (sand_floor, sand_wall, plaster_wall, stone_wall, awning 2048×1024), 7.4 (metal 256×512), 7.5 (cobble_floor, terracotta, wood_door 512×1024, wood_crate 256×256, shutter, dark_stone). All low-res thumbnails are format 13. So only high-res formats 13 and 15 and versions 7.1–7.5 were exercised by real files; formats 0/1/2/3/12/14 and versions 7.0/7.3 are covered by synthetic tests.

## Asset counts / sizes (real repo `generated/`)

- Manifest-listed files: **139** = 23 icons + 97 sounds + 12 materials + 7 fx sprites (6 particles + radar).
- Per category: icons 23 files / 69,524 bytes; sounds 97 files / 8,392,784 bytes; materials 12 files / 1,232,904 bytes; fx 7 files / 38,114 bytes. **Total 9,733,326 bytes.**
- `generated/assets` including `manifest.json` (24,880 bytes) and `.keep`: 141 files, **raw 9,758,206 bytes (~9.3 MiB)**, **gzip -9 per file total 7,200,990 bytes (~6.87 MiB, 0.738 ratio)** — WAV gzip 5,853,509, WebP gzip 1,341,858 (already compressed), manifest gzip 5,603. Sounds are ~86% of the bytes.
- Icons max dimensions 128×128 (23 files); material dimensions: awning 1024×512, cobble_floor/dark_stone/plaster_wall/sand_floor/sand_wall/shutter/stone_wall 1024×1024, terracotta 512×512, metal 256×512, wood_crate 256×256, wood_door 512×1024; 12/12 distinct SHA-256.
- FX sprites: smoke/muzzle/flash/fire/spark/radar 128×128, explosion 256×256, all WebP with alpha ≤ 256 px.

## Self-review

- Caught a real bug during implementation: 3-byte RGB888/BGR888 stride was wrong in the first pass (tests caught it; fixed).
- Fixed `$basetexture` regex to accept the common `"$basetexture" "value"` quoting form and single quotes.
- Sharp SVG `density: 96` upscaled 256 px sprites to 341 px; removed (default 72) so sprites are exact 128/256 px.
- Duplicate `sand_wall`/`stone_wall` texture found by hashing outputs and corrected in `tuning.json`; test now covers VTF/VMT existence plus material distinctness via output review.
- Failure atomicity: all extraction/encoding happens before any file write, so a missing VPK path, bad VTF or missing VMT leaves no half-written output.
- Path safety: `..`, absolute, drive/colon and NUL VPK paths are rejected before lookup; VPK `read()` also re-validates.
- WAV bytes are validated as RIFF/WAVE (not just non-empty); empty sound fields are skipped (blade has only fire/draw).
- Manifest order is stable (`files` sorted; fixed key order; no timestamps) and a test re-runs the import to prove identical bytes; `import-report.json` still carries `generatedAt` like Task 4 (report only, not part of manifest).

## Deviations / concerns for later tasks

1. **`runImport` is async** (`Promise<ImportResult>`) because `sharp` encoding is Promise-only; tests and CLI await it. `ImportResult` otherwise has exactly `files, totalBytes, warnings, weapons, manifest`.
2. **Model `.mdl` check:** the brief's test bullet said assert `.model.view + '.mdl'` resolves to a file in `tempRepo/generated`. Model bundle extraction is Task 6's scope (`models.ts`, `.mdl/.vvd/.dx90.vtx` + model materials), and Task 5's outputs do not include models, so `media.test.ts` asserts the viewmodel/world `.mdl` exists in the VPK at the roster path and that `model.view` has the `/assets/local/models/...` URL shape. Same reasoning as the Task 4 report (no viewmodel bundles extracted yet).
3. **`manifest.files[].path`** is the public URL path `/assets/local/...` (not repo-relative). Task 6 should reuse `fileRecord(path, data)` from `manifest.ts`, append records, keep `files` sorted, and fill `operators.raiders`/`operators.wardens` with non-empty model base URLs; users of `manifest` can map any URL to disk via `join(repoRoot, 'generated', ...url.slice(1).split('/'))`.
4. **`manifest.operators`** is `{raiders: "", wardens: ""}` (pending Task 6) and `runImport` emits a static warning in `warnings`/`import-report.json` saying so.
5. **Tuning lookup is `<repoRoot>/shared/data/tuning.json`** (Task 4 convention). Tests using a temp `repoRoot` must copy `shared/data/tuning.json` into it first (done in `media.test.ts`).
6. **`runDataStage` removed** from `cli.ts`; nothing else referenced it. Task 6 modifies `cli.ts` to add model extraction after `runImport`.
7. **`import-report.json`** lives at `generated/data/import-report.json` (Task 4 location / plan Task 10 path), with `stage: 'full'` and per-category totals; `.gitignore` already covers it.
8. `generated/` in this worktree now holds the Task 5 outputs (139 assets + manifest + weapons.json + import-report.json) ready for later tasks; it remains untracked/ignored.
