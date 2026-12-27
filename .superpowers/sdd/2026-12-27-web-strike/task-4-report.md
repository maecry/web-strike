# Task 4 report — Reference importer foundation (VPK, KeyValues, roster, `weapons.json`)

**Status:** DONE_WITH_CONCERNS (functionally complete; hand-tuned values and a few real-install mapping deviations noted below)
**Branch / commit:** `task-4-importer` @ `2b3df7f feat: add reference vpk and weapon data importer` (base `9b9add7`)
**Worktree:** `G:\Projects\web-strike-t4` (clean after commit; `generated/data/*` is gitignored and was not committed)

## What was implemented

- `tools/importer/package.json` — ESM package, scripts `import` (`tsx src/cli.ts`), `test` (`vitest`), `build`/`typecheck` (`tsc --noEmit`); devDependencies `tsx`, `typescript`, `vitest`, `@types/node` (`sharp` deferred to Task 5 per ruling; no lockfile committed).
- `tools/importer/tsconfig.json` — strict TS, `noUncheckedIndexedAccess`, Bundler resolution, no emit.
- `tools/importer/src/vpk.ts` — `openVPK(dirVpkPath): VPK` with `find`, `list(prefix)`, `read(entry)`; VPK v1/v2 headers, extension/path/file tree parse, preload bytes, embedded (`0x7fff`) entries, external archives `pak01_%03d.vpk`, CRC32 check (`node:zlib.crc32`), bounds checks, actionable errors for bad signature/version/truncation/missing archive, and `..` / absolute path rejection in `read`.
- `tools/importer/src/keyvalues.ts` — tokenizer + recursive parser: quoted/unquoted tokens, `//` comments, braces, `\"` `\\` `\n` `\t` `\r` escapes, BOM strip, error messages with line numbers. Repeated object keys merge recursively (needed because `items_game.txt` repeats top-level `prefabs`/`items` blocks); later scalar keys win.
- `tools/importer/src/roster.ts` — `WEAPON_IDS` (14), `GRENADE_IDS` (6), `GEAR_IDS` (3), `ROSTER` with original Web-Strike `id`/`name`, category/slot/team, reference prefab/item class, verified extensionless view/world model base, icon VTF path, and spec-table price.
- `tools/importer/src/items.ts` — `loadItemsGame(sourceDir)` (unwraps top-level `items_game`), `resolvePrefab(itemsGame, name)` (inheritance chain, deep merge, cycle/missing detection), `resolveItem(itemsGame, itemName)` (item entry merged over its prefab), `loadTuning(path)`, `buildGameDataFromItems(itemsGame, tuning)`, `buildGameData(sourceDir, tuning)`. Produces the exact `weapons.json` shape from the brief: `weapons[14]`, `gear[3]`, `grenades[6]`, `economy`. Team/price/model/icon/item_class are imported from `items_game.txt` and asserted against the roster spec table; mandatory attributes and tuning fields fail with `Weapon <id> ... "<field>"` / `Grenade <id> ... "<field>"` messages.
- `tools/importer/src/cli.ts` — `runDataStage(sourceDir, repoRoot)` + CLI: validates `scripts/items/items_game.txt` and `pak01_dir.vpk` exist (actionable error otherwise), writes `generated/data/weapons.json` and `generated/data/import-report.json` (stage, resolved source root, ISO timestamp, counts, warnings). Exported for Task 5 to extend.
- `tools/importer/src/vpk.test.ts` — synthetic VPK tests (v1 external archive + preload, v2 embedded, CRC mismatch, `..` rejection, bad header, missing archive, archive name resolution) plus gated real-install tests (ak47 `.mdl`/`.vvd` `IDST` + >1000 bytes, ≥15000 entries, ak47 sounds).
- `tools/importer/src/items.test.ts` — pure KeyValues/roster/tuning tests plus gated real-install tests (prefab resolution, full key-set/shape checks, authoritative Marauder/team assertions, every roster/tuning model+icon+sound exists in VPK, `mapMaterials` VMT + `$basetexture` VTF exist, missing prefab attribute, missing tuning field, team mismatch).
- `shared/data/tuning.json` — hand-authored: `economy` (authoritative values), `weapons` (per-id `reloadTime`, `drawTime`, `killReward`, `fireModes`, `zoom`, `silencer`, `sounds{fire,reload,draw,clipout,clipin,bolt,zoomIn,zoomOut,empty}`), `grenades` (`killReward`, `spec{...}`), and `mapMaterials` (12 map material keys → verified VMT paths).

## TDD / verification evidence

- **RED:** `npm test -- --run` (with `SOURCE_GAME_DIR` set) → exit 1, `Test Files 2 failed (2), Tests no tests`, `Cannot find module './vpk'` and `Cannot find module './items'` (modules absent).
- **GREEN (real install):** `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run` → exit 0, `Test Files 2 passed (2)`, `Tests 21 passed (21)`.
- **Skip clean (no install):** with `SOURCE_GAME_DIR` unset → exit 0, `Tests 10 passed | 11 skipped (21)`.
- **Typecheck:** `npm --prefix tools/importer run build` → exit 0 (`tsc --noEmit`, no output).
- **CLI (from repo root):** `npm --prefix tools/importer run import -- "$env:SOURCE_GAME_DIR" .` → `Wrote G:\Projects\web-strike-t4\generated\data\weapons.json (14 weapons, 6 grenades, 3 gear)`, exit 0. `import-report.json` written. Bad source dir → exit 1 with `Invalid reference game directory "...": missing ...`.
- **Output sanity:** `generated/data/weapons.json` parses; 14 weapon keys, 6 grenade keys, 3 gear keys; Marauder: price 2700, damage 36, armorRatio 1.55, penetration 2, range 8192, cycleTime 0.1, magSize 30, reserveMax 90, maxSpeed 215, killReward 300, team `raiders`, category `rifle`, view `/assets/local/models/weapons/v_rif_ak47`, icon `/assets/local/icons/marauder.webp`, fire `/assets/local/sounds/marauder/fire.wav`. No reference-game names in any display `name`.

## Files changed (committed, 10 files)

`shared/data/tuning.json`, `tools/importer/package.json`, `tools/importer/tsconfig.json`, `tools/importer/src/{vpk,keyvalues,roster,items,cli}.ts`, `tools/importer/src/{vpk,items}.test.ts`.

## Verified mappings from the local install (read-only; `pak01_dir.vpk` has 133,676 entries)

Weapons (`game id` → prefab → view / world / icon; price, team, kill award from prefab):

| id | name | prefab | view / world base | icon VTF | $ | team | killReward |
|---|---|---|---|---|---|---|---|
| blade | Ranger Blade | `melee` | `v_knife_default_ct` / `w_knife_default_ct` | `inventory_icon_weapon_knife.vtf` | 0 | both | 1500 |
| sparrow | Sparrow | `weapon_glock_prefab` | `v_pist_glock18` / `w_pist_glock18` | `inventory_icon_weapon_glock.vtf` | 200 | raiders | 300 |
| hush | Hush | `weapon_usp_silencer_prefab` | `v_pist_223` / `w_pist_223` | `inventory_icon_weapon_usp_silencer.vtf` | 200 | wardens | 300 |
| rook | Rook | `weapon_p250_prefab` | `v_pist_p250` / `w_pist_p250` | `inventory_icon_weapon_p250.vtf` | 300 | both | 300 |
| hammer | Hammer | `weapon_deagle_prefab` | `v_pist_deagle` / `w_pist_deagle` | `inventory_icon_weapon_deagle.vtf` | 700 | both | 300 |
| wasp | Wasp | `weapon_mac10_prefab` | `v_smg_mac10` / `w_smg_mac10` | `inventory_icon_weapon_mac10.vtf` | 1050 | raiders | 600 |
| veil | Veil | `weapon_mp9_prefab` | `v_smg_mp9` / `w_smg_mp9` | `inventory_icon_weapon_mp9.vtf` | 1250 | wardens | 600 |
| jackal | Jackal | `weapon_galilar_prefab` | `v_rif_galilar` / `w_rif_galilar` | `inventory_icon_weapon_galilar.vtf` | 1800 | raiders | 300 |
| lynx | Lynx | `weapon_famas_prefab` | `v_rif_famas` / `w_rif_famas` | `inventory_icon_weapon_famas.vtf` | 2050 | wardens | 300 |
| marauder | Marauder | `weapon_ak47_prefab` | `v_rif_ak47` / `w_rif_ak47` | `inventory_icon_weapon_ak47.vtf` | 2700 | raiders | 300 |
| sentinel | Sentinel | `weapon_m4a1_prefab` | `v_rif_m4a1` / `w_rif_m4a1` | `inventory_icon_weapon_m4a1.vtf` | 3100 | wardens | 300 |
| wraith | Wraith | `weapon_m4a1_silencer_prefab` | `v_rif_m4a1_s` / `w_rif_m4a1_s` | `inventory_icon_weapon_m4a1_silencer.vtf` | 2900 | wardens | 300 |
| kestrel | Kestrel | `weapon_ssg08_prefab` | `v_snip_ssg08` / `w_snip_ssg08` | `inventory_icon_weapon_ssg08.vtf` | 1700 | both | 300 |
| titan | Titan | `weapon_awp_prefab` | `v_snip_awp` / `w_snip_awp` | `inventory_icon_weapon_awp.vtf` | 4750 | both | 100 |

All weapon icon paths are under `materials/icons/`. Fire modes: blade `melee`; sparrow `semi-auto,burst` and lynx `full-auto,burst` (both prefabs have `has burst mode = 1`); jackal/marauder/sentinel/wraith/wasp/veil `full-auto`; hush/rook/hammer `semi-auto`; kestrel/titan `bolt-action`. Silencer: only hush and wraith (`has silencer = 1`). Zoom: kestrel `[{40,0.05},{15,0.05}]`, titan `[{40,0.05},{10,0.05}]` (prefab `zoom fov 1/2`, `zoom time 1/2`); all others `[]`.

Grenades / charge / gear (all `icon`/`model`/`used_by_classes`/`in game price`/`item_class` verified):

| id | name | item name = item_class | world model base | icon VTF | $ | team |
|---|---|---|---|---|---|---|
| frag | Frag Grenade | `weapon_hegrenade` | `w_eq_fraggrenade` | `materials/icons/inventory_icon_weapon_hegrenade.vtf` | 300 | both |
| flashbang | Flashbang | `weapon_flashbang` | `w_eq_flashbang` | `materials/icons/inventory_icon_weapon_flashbang.vtf` | 200 | both |
| smoke | Smoke Grenade | `weapon_smokegrenade` | `w_eq_smokegrenade` | `materials/icons/inventory_icon_weapon_smokegrenade.vtf` | 300 | both |
| firebomb | Firebomb | `weapon_molotov` | `w_eq_molotov` | `materials/icons/inventory_icon_weapon_molotov.vtf` | 400 | raiders |
| incendiary | Incendiary | `weapon_incgrenade` | `w_eq_incendiarygrenade` | `materials/icons/inventory_icon_weapon_incgrenade.vtf` | 600 | wardens |
| charge | Charge | `weapon_c4` (prefab `c4`) | `w_ied` | `materials/icons/inventory_icon_weapon_c4.vtf` | 0 | raiders |
| vest | Armor Vest | `item_kevlar` | `w_eq_armor` | `materials/vgui/gfx/vgui/kevlar.vtf` | 650 | both |
| vest_helmet | Vest + Helmet | `item_assaultsuit` | `w_eq_armor_helmet` | `materials/vgui/gfx/vgui/kevlar_helmet.vtf` | 1000 | both |
| defuse_kit | Defuse Kit | `item_defuser` | `w_defuser` | `materials/vgui/gfx/vgui/defuser.vtf` | 400 | wardens |

Sounds: chosen from `scripts/game_sounds_weapons.txt` first-person single-shot entries (`Weapon_AK47.Single` → `ak47_01..03`, `Weapon_Glock.Single` → `glock_01..02`, `Weapon_USP.SilencedShot` → `usp_01..03`, `Weapon_M4A1.Silenced` → `m4a1_silencer_01`, etc.), `*_clipout`/`*_clipin`/`*_draw`, slides/bolts (`ak47_boltpull`, `*_boltback`, `*_slideback`), scope `zoom.wav` for kestrel/titan, `sound/weapons/clipempty_{pistol,rifle}.wav` for empty, and `knife_slash1`/`knife_deploy1` for blade. Every non-empty path is asserted to exist in the VPK by `items.test.ts`.

`mapMaterials` (verified: VMT exists in VPK and its `$basetexture` VTF exists): `sand_floor` `materials/anubis/sand_ground01.vmt`, `cobble_floor` `materials/cobblestone/hr_c/inferno/cobblestone_a.vmt`, `sand_wall` `materials/anubis/sandstone_wall01.vmt`, `plaster_wall` `materials/anubis/plaster_wall01_bot.vmt`, `stone_wall` `materials/anubis/sandstone_wall03.vmt`, `terracotta` `materials/de_cbble/rooftile_a_01.vmt`, `wood_door` `materials/de_cbble/door_wood_exterior_01.vmt`, `wood_crate` `materials/de_cbble/cratesm01.vmt`, `metal` `materials/metal/door01.vmt`, `shutter` `materials/metal/hr_metal/hr_metal_shutters_02.vmt`, `dark_stone` `materials/cobblestone/hr_c/inferno/cobblestone_b.vmt`, `awning` `materials/models/props/de_dust/hr_dust/dust_awnings/dust_awning_fabric_01.vmt`.

## Deviations from the brief's suggested names (all game ids/names/prices/teams unchanged)

1. **Hush viewmodel:** the brief suggested `v_pist_usp_silencer`; that model does not exist in the install. Prefab `weapon_usp_silencer_prefab` uses `models/weapons/v_pist_223.mdl` / `w_pist_223.mdl`, which do exist; roster and `weapons.json` use `v_pist_223` / `w_pist_223`.
2. **Gear reference names/classes:** the install uses items `item_kevlar`, `item_assaultsuit`, `item_defuser` (classes `item_kevlar`, `item_assaultsuit`, `item_defuser`), not `weapon_kevlar` / `weapon_assaultsuit` / `weapon_defuser`. Gear items have no `icon_default_image` in `items_game.txt`; icons use the existing VGUI VTF icons (`materials/vgui/gfx/vgui/{kevlar,kevlar_helmet,defuser}.vtf`). Output URLs still follow `/assets/local/icons/<id>.webp`.
3. **Fire sounds:** first-person single-shot wavs (`*_01.wav` etc.) are used instead of third-person `*-1.wav`; Hush uses the silenced shot `usp_01.wav`; Wraith uses `m4a1_silencer_01.wav`.
4. **Other sound fields:** there is no dedicated `reload.wav` for these guns, so `reload` points at the reference clip-out sample (clipout/clipin/bolt are separate fields). `zoomIn` and `zoomOut` both use the scope's `zoom.wav`. Unused fields are `""` and produce an empty URL (blade has only fire/draw; non-scoped guns have empty zoomIn/zoomOut). All nine keys are present on every weapon.
5. **Blade model:** uses the prefab `melee` models `v_knife_default_ct` / `w_knife_default_ct` (the T-team knife `*_default_t` also exists; one blade id for both teams).
6. **`items_game.txt` structure:** file is wrapped in a top-level `items_game` block and repeats `prefabs`/`items` blocks; `parseKeyValues` merges repeated object blocks and `loadItemsGame` returns the inner `items_game` object. Base prefab `statted_item_base` supplies defaults for most combat attributes (damage 42, armor ratio 1, etc.), so prefab inheritance is deep-merged; a missing mandatory attribute is detected when absent from the entire chain. Tests cover `recoil seed` (not in any base) and `damage` removed from both prefab and `statted_item_base`.
7. **`grenades[id].model`** is the world-model URL derived from `model_world` (e.g. `w_eq_fraggrenade`, `w_ied`) since the schema has a single `model` field; Task 5/6 may need the viewmodel separately from the roster/prefab.
8. **`mapMaterials`** is included in `tuning.json` (12 keys from `shared/map/README.md`); Task 4's importer does not consume it yet — it is verified by a gated test and ready for the Task 5 media stage. If Task 5 expects different keys/structure, only that block changes.
9. **CLI repoRoot resolution:** `npm --prefix tools/importer run ...` runs with cwd `tools/importer`, so the CLI resolves a relative `<repoRoot>` against `process.env.INIT_CWD ?? process.cwd()`. The brief's exact command `npm --prefix tools/importer run import -- "$env:SOURCE_GAME_DIR" .` from the repo root works.
10. **`package-lock.json`** was not committed (not in the listed paths); `sharp` is not in `package.json` yet (Task 5 adds it). `package.json` has extra `build`/`typecheck` scripts for `tsc --noEmit`.

## Concerns / things later tasks should know

- **Hand-tuned values not derivable from the prefab:** `reloadTime`, `drawTime` (CS:GO-style values chosen by hand), `grenades[*].spec` (frag 1.5 s / 350 u / 98 dmg from spec; smoke 144 u / 18 s; fire 150 u / 7 s / 40 dps; throwSpeed 750 from prefab `throw velocity`; underhandSpeed 450, restitution 0.55, friction 0.6, flashbang radius 1024 / flashMaxSeconds 5 / flashMinDot 0.5 are hand-picked starting points), and `charge.spec` all zeros (bomb timing lives in the round/economy config). Task 9/12 tuning should revisit these numbers; the shape is stable.
- **Economy** is copied from `tuning.economy` and validated for shape; authoritative values match the plan header.
- **Gear icons come from `materials/vgui/gfx/vgui/*.vtf`** — confirm in Task 5 that the VTF→WebP converter handles their format/size; if not, the panorama SVGs (`materials/panorama/images/icons/equipment/{kevlar,assaultsuit,defuser}.svg`) exist as a fallback.
- **`hush` silenced vs unsilenced fire:** only the silenced (`usp_01.wav`) variant is listed because `sounds` has a single `fire` field; Wraith similarly only has the silenced sample. If Task 7/8 adds silencer toggling and expects distinct unsilenced audio, extend the sounds object then (`usp_unsilenced_01.wav`, `m4a1_01.wav` are present in the install).
- Viewmodel/world model bundles were not extracted here (Task 5); this task verified only directory entries exist in the VPK (`*.mdl`, icons, sounds, VMT/VTF pairs).
