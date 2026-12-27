> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 4 section after the line of dashes.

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

### Task 4: Reference importer foundation — VPK, KeyValues, roster and `weapons.json`

**Files:**
- Create: `tools/importer/package.json`, `tools/importer/tsconfig.json`, `tools/importer/src/vpk.ts`, `tools/importer/src/keyvalues.ts`, `tools/importer/src/roster.ts`, `tools/importer/src/items.ts`, `tools/importer/src/cli.ts`, `tools/importer/src/items.test.ts`, `tools/importer/src/vpk.test.ts`, `shared/data/tuning.json`

**Interfaces:**
- Consumes: local reference-game directory only (never network).
- Produces:
  - `openVPK(dirVpkPath: string): VPK` with `find(path: string): VPKEntry | undefined`, `list(prefix: string): VPKEntry[]`, `read(entry: VPKEntry): Buffer`; `path` is lowercase forward-slash VPK path like `models/weapons/v_rif_ak47.mdl` (VPK v1/v2, external numbered archives and preload bytes supported).
  - `parseKeyValues(text: string): KVObject` (nested objects, quoted/unquoted tokens, `//` comments, escapes).
  - `WEAPON_IDS`, `GRENADE_IDS`, `GEAR_IDS` and `ROSTER` in `roster.ts`: for every original gun id → its reference prefab name, **original display name**, category (`pistol|smg|rifle|sniper|melee`), slot (`primary|secondary|melee`), team (`raiders|wardens|both`), view/world model base, inventory icon VTF path; for gear/grenades → reference item class, icon, model, team, original display name. Output `name` fields are always the original Web-Strike names (never the reference item name). Mapping (game id → reference prefab / viewmodel base — verify exact names against the local install during implementation): `blade` → default knife model; `sparrow` → `weapon_glock_prefab` / `v_pist_glock18`; `hush` → `weapon_usp_silencer_prefab` / `v_pist_usp_silencer`; `rook` → `weapon_p250_prefab` / `v_pist_p250`; `hammer` → `weapon_deagle_prefab` / `v_pist_deagle`; `wasp` → `weapon_mac10_prefab` / `v_smg_mac10`; `veil` → `weapon_mp9_prefab` / `v_smg_mp9`; `jackal` → `weapon_galilar_prefab` / `v_rif_galilar`; `lynx` → `weapon_famas_prefab` / `v_rif_famas`; `marauder` → `weapon_ak47_prefab` / `v_rif_ak47`; `sentinel` → `weapon_m4a1_prefab` / `v_rif_m4a1`; `wraith` → `weapon_m4a1_silencer_prefab` / `v_rif_m4a1_s`; `kestrel` → `weapon_ssg08_prefab` / `v_snip_ssg08`; `titan` → `weapon_awp_prefab` / `v_snip_awp`; `frag` → `weapon_hegrenade`; `flashbang` → `weapon_flashbang`; `smoke` → `weapon_smokegrenade`; `firebomb` → `weapon_molotov` (Raiders); `incendiary` → `weapon_incgrenade` (Wardens); `charge` → `weapon_c4`; `vest` → `weapon_kevlar`; `vest_helmet` → `weapon_assaultsuit`; `defuse_kit` → `weapon_defuser`. Display names are fixed in `roster.ts`: Ranger Blade, Sparrow, Hush, Rook, Hammer, Wasp, Veil, Jackal, Lynx, Marauder, Sentinel, Wraith, Kestrel, Titan, Frag Grenade, Flashbang, Smoke Grenade, Firebomb, Incendiary, Charge, Armor Vest, Vest + Helmet, Defuse Kit.
  - `buildGameData(sourceDir: string, tuning: Tuning): GameData` writing `generated/data/weapons.json` with this exact shape:
    - `weapons[id]`: `id, name, category, slot, team, price, damage, armorRatio, penetration, range, rangeModifier, cycleTime, magSize, reserveMax, reloadTime, drawTime, maxSpeed, killReward, fireModes(string[]), zoom([{fov,time}]), silencer(bool), inaccuracy{stand,crouch,move,jump,jumpInitial,land,fire,spread}, recoil{angle,angleVariance,magnitude,magnitudeVariance,seed,heatPerShot,recoveryStand,recoveryStandFinal,recoveryCrouch,recoveryCrouchFinal}, model{view,world,icon}, sounds{fire,reload,draw,clipout,clipin,bolt,zoomIn,zoomOut,empty}`.
    - `gear[id]`: `id, name, price, team, icon`.
    - `grenades[id]`: `id, name, price, team, killReward, icon, model, spec{fuseSeconds,radius,durationSeconds,maxDamage,dps,throwSpeed,underhandSpeed,restitution,friction,flashMaxSeconds,flashMinDot}`.
    - `economy`: `{startMoney:800,maxMoney:16000,winReward:3250,plantBonus:800,lossLadder:[1400,1900,2400,2900,3400],buyTimeSeconds:20}`.
    - URL rule: view/world `"/assets/local/" + <source path without extension>`, icon `"/assets/local/icons/<id>.webp"`, sound `"/assets/local/sounds/<id>/<name>.wav"`. Task 5 guarantees those files exist.
  - CLI: `npm --prefix tools/importer run import -- <sourceDir> <repoRoot>` (runs `tsx src/cli.ts`), data stage writes `generated/data/weapons.json` and `generated/data/import-report.json`.

- [ ] **Step 1: Scaffold importer package and write failing parser/data tests**

`package.json` scripts: `import: "tsx src/cli.ts"`, `test: "vitest"`. Dependencies: `sharp` (used in Task 5), `tsx`, `typescript`, `vitest`, `@types/node`. `vpk.test.ts`:
- `Test (pure) VPK entry lookup` gated on `SOURCE_GAME_DIR`: `openVPK(join(sourceDir, 'pak01_dir.vpk'))` finds `models/weapons/v_rif_ak47.mdl` and `models/weapons/v_rif_ak47.vvd`; `read(entry)` starts with `IDST` and length > 1000.
- Finds at least one sound under `sound/weapons/ak47/` and at least 15000 total entries.
`items.test.ts`:
- `parseKeyValues` parses nested sample text with comments and quoted numbers; `loadItemsGame(sourceDir)` exposes prefab `weapon_ak47_prefab`.
- `buildGameData(dir, tuning)` returns all 14 gun ids (`blade` plus 13 firearms); Marauder assertions exactly: `price=2700, damage=36, armorRatio=1.55, penetration=2, range=8192, cycleTime=0.1, magSize=30, reserveMax=90, maxSpeed=215, killReward=300, team='raiders', category='rifle'`; `sentinel.team='wardens'`, `hush.team='wardens'`, `jackal.team='raiders'`, `kestrel.team='both'`; all weapons have non-empty icon/view/fire fields; `wraith.team='wardens'`, `firebomb.team='raiders'`, `incendiary.team='wardens'`, `charge.team='raiders'`, `titan.armorRatio > 1`; `buildGameData` throws naming the weapon and missing attribute when a mandatory attribute is deleted from a cloned prefab.
Run: `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run`; expect FAIL (modules missing).

- [ ] **Step 2: Implement VPK reader, KeyValues and roster mapping**

VPK: parse directory tree into entries; resolve archive index from `pak01_dir.vpk` sibling files (`pak01_%03d.vpk`); support embedded preload bytes and CRC32 checks; reject paths containing `..` when extracting later. KeyValues: tokenizer + recursive object parser returning plain objects/strings. `roster.ts`: map ids to the CS:GO prefab names in `items_game.txt` (see mapping below), pick the viewmodel base for Wraith (`v_rif_m4a1_s`), Sparrow (`v_pist_glock18`), Hush (`v_pist_usp_silencer`), etc., verified against actual VPK listing; use `used_by_classes` + `in_game_price` from CS:GO and assert against the spec table. Tuning (`shared/data/tuning.json`) supplies hand-checked `reloadTime`, `drawTime`, `killReward`, missing `rangeModifier`, fire modes, zoom entries, silencer flag, and exact VPK sound paths per weapon (`sounds` object). If a prefab lacks an attribute (for example some pistols omit `rangeModifier`), `tuning.json` must supply it; otherwise throw with weapon id + field.

- [ ] **Step 3: Implement data stage CLI and verify**

`cli.ts` takes `<sourceDir> <repoRoot>`; validates `scripts/items/items_game.txt` and `pak01_dir.vpk` exist (actionable error otherwise); writes `generated/data/weapons.json` and report (counts, source root, timestamp, warnings). Run tests (must PASS) and `npm --prefix tools/importer run import -- "$env:SOURCE_GAME_DIR" .`; check `generated/data/weapons.json` exists, has 14 weapon keys and Marauder values above.

- [ ] **Step 4: Commit**

```powershell
git add tools/importer shared/data/tuning.json
git commit -m "feat: add reference vpk and weapon data importer"
```

---

