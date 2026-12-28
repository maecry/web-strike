# Web-Strike

Web-Strike is a browser-played, LAN-hosted 5v5 bomb-defusal tactical first-person shooter. One Go
executable serves the game client, the locally generated assets and the 64 Hz authoritative game
server on a single TCP port. Players only need a browser on the same network — nothing to install,
no accounts, no internet access at runtime, no telemetry.

- **Server:** Go 1.27 (`net/http`, `embed`, `github.com/coder/websocket`), one match room, fixed 64 Hz simulation.
- **Client:** TypeScript (strict) + Vite + Three.js, original HUD/UI, movement prediction.
- **Assets:** not shipped in this repository. A local Node importer turns files from a reference game
  installation you already own into original-named game data and web assets under `generated/`.
- **Maps:** three bomb-defusal maps — `siesta` (imported BSP world geometry, collision and blended
  materials when generated locally, with an original blockout fallback), `medina` and `zoco`
  (original JSON blockouts).
- **License:** MIT for Web-Strike's own source, docs, data and FX (see [License & legal](#license--legal)).

Repository: <https://github.com/maecry/web-strike>

---

## Quick start

### Players

Open the host's URL in a recent desktop browser (Chrome, Edge or Firefox) with WebGL2 enabled:

```
http://<host-LAN-IP>:8080
```

Enter a callsign, pick a team (Raiders or Wardens), wait for the lobby host to start, and play.

### Host

1. Build once (or obtain `dist\webstrike.exe`; it is not committed to git). See
   [Generate the assets yourself](#generate-the-assets-yourself) or, on a PC without the reference
   game files, [Hosting on a company PC without USB](#hosting-on-a-company-pc-without-usb).
2. Run the server:

   ```powershell
   .\dist\webstrike.exe -addr :8080
   ```

   The server prints the local and LAN URLs, for example:

   ```
   Local: http://localhost:8080
   LAN: http://192.168.1.20:8080
   ```

3. The first time it accepts connections, Windows Firewall asks whether to allow `webstrike.exe`.
   Allow it on **Private networks**. If you missed the prompt, allow TCP port 8080 inbound for
   private networks in Windows Defender Firewall.
4. Open `http://localhost:8080` on the host to enter the lobby, then share the printed LAN URL with
   the other players.

**LAN and firewall notes**

- Default listen address is `:8080` (all interfaces, TCP only). Use `-addr :8081` (or any
  `host:port`) if 8080 is taken; use `-addr 127.0.0.1:8080` to keep the game local-only.
- Optional `-seed 1` sets the simulation RNG seed.
- There is no TLS: Web-Strike is designed for a trusted LAN. Do not expose it to the internet.
- Players must be on the same LAN/VLAN and the port must be reachable through the host's firewall.
- The server needs one TCP port for HTTP, the WebSocket upgrade and asset downloads. No CDN, no
  external services.

---

## Generate the assets yourself

### Why assets are not in git

Web-Strike's own source, docs, map data and FX are MIT-licensed, but the reference game's models,
textures and icons are not ours to redistribute. `generated/` is gitignored (only `.keep`
placeholders are tracked) and must never be committed or published. The importer is optional: it
reads files from a reference-game installation **you supply** on your own machine and writes the
converted output locally. Reference-game filenames and prefab names appear only inside the importer
as functional mappings; every game-facing name in Web-Strike is original.

### Requirements

- **Go 1.27.4** on `PATH` (`go version`).
- **Node 26.13.1** with npm on `PATH` (`node --version`).
- A local installation of the reference game's `csgo` folder containing `pak01_dir.vpk` and
  `scripts\items\items_game.txt` (on the original dev machine:
  `G:\SteamLibrary\steamapps\common\csgo legacy\csgo`).
- Windows PowerShell 5.1 or later (`powershell.exe`), or PowerShell 7 if installed.

### Steps

From the repository root:

```powershell
# 1. Install dependencies (once; prepare.ps1 also runs npm ci automatically if they are missing)
npm --prefix tools/importer install
npm --prefix client install

# 2. Import assets + build the web client + refresh generated\webroot + print sizes (once per asset/client change)
powershell -ExecutionPolicy Bypass -File scripts\prepare.ps1 -SourceDir "G:\SteamLibrary\steamapps\common\csgo legacy\csgo"

# 3. Run tests and build the standalone executable
powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -SkipImport
```

Or use the one-shot build script, which runs `prepare.ps1`, `go test ./...`, the client unit and
e2e tests, the size report and `go build`:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -SourceDir "G:\SteamLibrary\steamapps\common\csgo legacy\csgo"
```

`build.ps1` switches: `-SkipImport` (reuse the existing `generated\` snapshot as-is, no reference
game needed), `-SkipTests` (skip Go tests, client unit tests and e2e), `-SkipE2E` (skip only the
Playwright e2e tests). It resolves the repo root from `$PSScriptRoot`, so it can be run from any
working directory; quote paths that contain spaces.

You can also run the importer directly:

```powershell
npm --prefix tools/importer run import -- "G:\SteamLibrary\steamapps\common\csgo legacy\csgo" "."
```

### What `generated\` contains

Everything under `generated\` is local output and is gitignored:

| Path | Contents |
|---|---|
| `generated\assets\` | Converted models/textures/icons, particle and sky textures, `manifest.json` |
| `generated\data\weapons.json` | Imported weapon/utility/gear/economy/knife data under original names |
| `generated\data\maps\siesta.json` | BSP-derived `siesta` world geometry, collision triangles, blended materials, spawns/zones (fallback: `shared\map\siesta.json`) |
| `generated\webroot\` | Built web client copied from `client\dist\` (served at `/`, embedded in the exe) |

`scripts\prepare.ps1` validates `-SourceDir` (checks `pak01_dir.vpk` and
`scripts\items\items_game.txt`), checks npm dependencies, runs the importer, builds the client
(`tsc --noEmit` + Vite), replaces the contents of `generated\webroot` (keeping `.keep`) with
`client\dist\*`, and prints raw + gzip sizes of the served files via `scripts\sizes.mjs`.

### Importer troubleshooting

- `Invalid reference game directory ... missing ...` — `-SourceDir` must point at the folder that
  contains `pak01_dir.vpk` and `scripts\items\items_game.txt` (the `csgo` folder itself, not its
  parent).
- Missing game file errors from the importer name the missing/renamed source file, prefab or
  attribute. Re-check your installation (files must not be compressed/encrypted or modified) and
  re-run `prepare.ps1`.
- Unsupported VTF image format, MDL/model version or unexpected items data fail the import with an
  actionable message instead of producing a blank model or silent placeholder.
- Importer/client dependency install failures — re-run `npm --prefix tools/importer ci` or
  `npm --prefix client ci` manually to see the npm error (network or proxy issues).

---

## Hosting on a company PC without USB

To play on a machine that has the repository and Go but not the reference game files, keep a
**private** snapshot of the generated outputs in a separate GitHub repo:

- Private assets repo: <https://github.com/maecry/web-strike-assets> (must stay **private** — it
  contains converted third-party reference assets; internal/personal use only, do not publish or
  make it public).
- Snapshot layout at the repo root: `assets\`, `data\`, `webroot\` and `README.md`.
  `generated\assets\manifest.json` lives inside `assets\`.

### Push a fresh snapshot (from the PC with the reference game)

1. Re-import and rebuild the client on the home PC:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\prepare.ps1 -SourceDir "G:\SteamLibrary\steamapps\common\csgo legacy\csgo"
   ```

   This refreshes `generated\assets`, `generated\data` and `generated\webroot` (including
   `generated\webroot\index.html` and `generated\assets\manifest.json`).

2. Mirror those three folders into a clone of the private assets repo (they sit at its root as
   `assets\`, `data\`, `webroot\`) and push:

   ```powershell
   git clone https://github.com/maecry/web-strike-assets.git
   # copy generated\assets\*    -> web-strike-assets\assets\
   # copy generated\data\*      -> web-strike-assets\data\
   # copy generated\webroot\*   -> web-strike-assets\webroot\
   git -C web-strike-assets add -A
   git -C web-strike-assets commit -m "Refresh asset snapshot"
   git -C web-strike-assets push
   ```

   Remove stale files in the snapshot rather than only overlaying new ones (the built client's hashed
   `static\` bundle names change on every build).

### Set up the company PC

1. Install Go 1.27 (Node is only needed if you use `scripts\build.ps1 -SkipImport` for the size
   report; the plain `go build` below needs Go only) and Git; sign in to GitHub so the private repo
   is readable.
2. Clone the public game repo and the private assets repo:

   ```powershell
   git clone https://github.com/maecry/web-strike.git
   git clone https://github.com/maecry/web-strike-assets.git
   ```

3. Copy the snapshot's three folders into `web-strike\generated\` (so you have
   `generated\assets\...`, `generated\data\weapons.json`, `generated\webroot\index.html`):

   ```powershell
   New-Item -ItemType Directory -Force web-strike\generated | Out-Null
   # Remove tracked .keep-only folders first so Copy-Item does not nest assets\assets.
   Remove-Item web-strike\generated\assets, web-strike\generated\data, web-strike\generated\webroot -Recurse -Force -ErrorAction SilentlyContinue
   Copy-Item web-strike-assets\assets  web-strike\generated\assets  -Recurse -Force
   Copy-Item web-strike-assets\data    web-strike\generated\data    -Recurse -Force
   Copy-Item web-strike-assets\webroot web-strike\generated\webroot -Recurse -Force
   Test-Path web-strike\generated\assets\manifest.json   # must be True
   ```

4. Build the single executable:

   ```powershell
   Set-Location web-strike
   if (-not (Test-Path dist)) { New-Item -ItemType Directory dist | Out-Null }
   go build -trimpath -ldflags "-s -w" -o dist\webstrike.exe .\cmd\server
   ```

   Or, with Node installed, `powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -SkipImport -SkipTests`
   (`-SkipImport` uses the snapshot as-is and does not touch `generated\`; add `-SkipE2E` instead of
   `-SkipTests` if you want tests to run).

5. Run it and open the game on the company PC:

   ```powershell
   .\dist\webstrike.exe -addr :8080
   ```

   Open `http://localhost:8080`; colleagues open `http://<company-PC-LAN-IP>:8080` (allow
   `webstrike.exe` through the firewall on private networks).

### Updating later

When the game changes, push a new snapshot from the home PC (steps above), then on the company PC:

```powershell
git -C web-strike pull
git -C web-strike-assets pull
Remove-Item web-strike\generated\assets, web-strike\generated\data, web-strike\generated\webroot -Recurse -Force -ErrorAction SilentlyContinue
Copy-Item web-strike-assets\assets  web-strike\generated\assets  -Recurse -Force
Copy-Item web-strike-assets\data    web-strike\generated\data    -Recurse -Force
Copy-Item web-strike-assets\webroot web-strike\generated\webroot -Recurse -Force
go build -trimpath -ldflags "-s -w" -o dist\webstrike.exe .\cmd\server
```

The server embeds `generated\` at compile time, so **rebuild the exe after replacing the snapshot or
`generated\webroot`**. The private snapshot is refreshed after game-data or client changes; if a
newer client/weapons update is missing on the company PC, re-import on the home PC and push again.

---

## Develop in VS Code

### Prerequisites

- Go 1.27.4 (with the Go extension for F5 debugging).
- Node 26.13.1 (includes npm).
- Optional: the reference game install for `Prepare Assets` (otherwise use a generated snapshot and
  `-SkipImport`).
- Git.

### Open and run

1. Clone and open the repository folder in VS Code:

   ```powershell
   git clone https://github.com/maecry/web-strike.git
   code web-strike
   ```

2. Install JS dependencies once in the integrated terminal:

   ```powershell
   npm --prefix client install
   npm --prefix tools/importer install
   ```

3. **Ctrl+Shift+B** runs the default build task (`Build Exe`). **Terminal → Run Task…** lists:
   - `Prepare Assets` — prompts for the path to your local `csgo` folder and runs `scripts\prepare.ps1`.
   - `Build Client` — `npm --prefix client run build` and copies `client\dist\*` into `generated\webroot`.
   - `Build Exe` — `go build -trimpath -ldflags "-s -w" -o dist/webstrike.exe ./cmd/server`.
   - `Run Server` — `go run ./cmd/server -addr :8080` in the background.
   - `Run Unit Tests` (runs Go and client unit tests), `Run Unit Tests (Go)`, `Run Unit Tests (Client)`.
   - `Run E2E Tests` — Playwright, serial workers.

4. **F5 / Run and Debug** (`.vscode/launch.json`):
   - `Run Server` — debugs the Go server on `:8080`.
   - `Open Game (Chrome)` / `Open Game (Edge)` — opens `http://localhost:8080`.
   - Compounds `Server + Chrome` / `Server + Edge` start both together.

   After changing client code, run `Build Client` (or `Prepare Assets`) before starting the server —
   the Go server serves `generated\webroot`, not `client\dist` or Vite's dev server.

### Where things live

```
cmd/server/            Go executable entry point (-addr, -seed)
internal/game/         Authoritative simulation: movement, weapons, grenades, round/bomb, maps, economy
internal/net/          Binary protocol codec (input frames, snapshots)
internal/lobby/        HTTP routes, WebSocket hub, lobby/host/team/ready, 64 Hz tick loop, integration tests
client/src/            TypeScript client (net, sim/prediction, render, input, hud, ui, debug, vendor)
client/tests/          Playwright e2e specs (isolated ephemeral-port servers, serial workers)
client/src/**/*.test.ts  Vitest unit tests
tools/importer/        Node/tsx asset importer (reference files -> generated/assets + data)
tools/mapgen/          Deterministic map generators (siesta, medina, zoco)
shared/map/            siesta.json, medina.json, zoco.json + map documentation
shared/data/           tuning.json (authoritative weapon/economy tuning consumed by the importer)
scripts/               prepare.ps1, build.ps1, sizes.mjs
embed.go               //go:embed generated/{webroot,assets,data} + ValidateGenerated
.vscode/               tasks.json, launch.json
```

---

## Controls

| Input | Action |
|---|---|
| `W` `A` `S` `D` | Move |
| Mouse | Aim (click the canvas to capture the pointer; `Esc` releases it and opens pause) |
| `LMB` | Fire / throw grenade / advance plant |
| `RMB` | Alt-fire: scope toggle (snipers), silencer toggle (Hush, Wraith), underhand grenade throw |
| `Space` | Jump |
| `Ctrl` or `C` | Crouch (hold) |
| `Shift` | Walk (silent, slower) |
| `R` | Reload |
| `E` | Use: plant Charge, defuse, pick up dropped weapon/Charge |
| `B` | Open/close buy menu (also `Esc`) |
| `F` | Inspect weapon (cosmetic) |
| `1` `2` `3` `4` `5` | Primary, pistol, blade, grenades, Charge |
| `4` again / mouse wheel | Cycle owned grenade types while slot 4 is active |
| `Q` | Last weapon |
| `Tab` | Hold for scoreboard |
| `Esc` | Pause/settings menu; closes buy menu or scoreboard |
| `1`–`3` | Vote for the next map at match end (map vote) |

---

## Match rules

- **Mode:** bomb defusal, Raiders (attackers) vs Wardens (defenders), 5 players per team, 10 players
  max, human players only, one match room per server. Friendly fire is off; self-damage is on.
- **Match length:** first to **8** rounds by default; the lobby host can choose first to 5, 8 or 13
  before the match starts (`#first-to` in the lobby). No overtime — first-to-N always produces a
  winner.
- **Timings:** 5 s freeze time; 1:45 (105 s) live round; 3.2 s plant; 40 s Charge timer once planted
  (the planted Charge decides the round, the round clock stops); 10 s defuse, 5 s with a Defuse Kit;
  5 s round-end banner.
- **Round wins:** explode the Charge or eliminate all Wardens (Raiders); defuse the Charge or
  eliminate all Raiders before a plant, or run out the round clock (Wardens).
- **Halftime:** sides swap after `first-to − 1` rounds (after 7 rounds for first-to-8, after 4 for
  first-to-5) with a full halftime reset: teams and scores swap, every player respawns with the
  default pistol + blade, `$800`, no armor, grenades, kit or other weapons; loss streaks reset; the
  Charge is reassigned.
- **Economy:** start `$800`, cap `$16,000`; round win `$3,250`; loss ladder `$1,400 / $1,900 /
  $2,400 / $2,900 / $3,400` for consecutive losses; plant bonus `$800` (Raiders); kill rewards per
  weapon (e.g. Marauder `$300`, blade `$1,500`). Default pistols: **Sparrow** for Raiders, **Hush**
  for Wardens. Surviving players keep their loadout into the next round with full magazines/reserve;
  dying loses weapons, armor and kit (next round gets the default pistol + blade).
- **Buying:** the buy menu (`B`) is open during freeze and for the first 20 s of the live round,
  only while standing inside your team's buy zone at spawn and while alive. It pauses nothing.
  Selling back at full price is allowed in the same window/zone. Limits: 4 grenades total and at
  most 2 flashbangs per player. The Charge cannot be bought or sold.
- **Disconnects / joins:** the 11th player is refused cleanly; a disconnecting host passes host to
  the next connected player; a disconnected Charge carrier drops the Charge where they stood; mid-match
  joiners load in as spectators and are placed on the next round start; dead players spectate living
  teammates (LMB/Space cycles).
- **After the match:** a finished match returns everyone to the lobby with teams kept, scores and
  loadouts reset and ready flags cleared, so a rematch can start immediately. See
  [Map rotation & vote](#map-rotation--vote).

---

## Map rotation & vote

Web-Strike ships three maps: `siesta`, `medina` and `zoco`. When a match ends the server opens a
vote window (15 s, or closed early once every connected player has voted). Players pick one of the
three maps with `1`–`3` or the on-screen cards; the most-voted map wins, ties are broken at random,
and if nobody votes the server picks at random **never repeating the map that was just played**.
Explicit votes for the last map are still honoured. Once the result is known the server rotates the
map and returns everyone to the lobby with teams, names, knives and host preserved, ready for the
next match on the new map without reloading the page.

---

## Weapons, gear and utility

All names are original to Web-Strike. Data lives in `shared/data/tuning.json` (authoritative tuning
consumed by the importer) and is written to `generated/data/weapons.json`; prices are in-game dollars.

| Class | Item | ID | Team | Price | Notes |
|---|---|---|---|---:|---|
| Melee | Ranger Blade | `blade` | both | — | Default melee, `$1,500` kill reward |
| Pistols | Sparrow | `sparrow` | Raiders | $200 | Default Raider pistol, 20/120 |
| | Hush | `hush` | Wardens | $200 | Default Warden pistol, silenced (RMB toggles), 12/24 |
| | Rook | `rook` | both | $300 | 13/26 |
| | Hammer | `hammer` | both | $700 | 7/35 |
| SMGs | Wasp | `wasp` | Raiders | $1,050 | 30/100 |
| | Veil | `veil` | Wardens | $1,250 | 30/120 |
| Rifles | Jackal | `jackal` | Raiders | $1,800 | 35/90 |
| | Lynx | `lynx` | Wardens | $2,050 | 25/90 |
| | Marauder | `marauder` | Raiders | $2,700 | 36 dmg, 2 armor penetration, 30/90 |
| | Wraith | `wraith` | Wardens | $2,900 | Silenced, 20/80 |
| | Sentinel | `sentinel` | Wardens | $3,100 | 30/90 |
| Snipers | Kestrel | `kestrel` | both | $1,700 | 2 zoom levels (RMB), 10/90 |
| | Titan | `titan` | both | $4,750 | 2 zoom levels (RMB), 5/30 |
| Utility | Frag Grenade | `frag` | both | $300 | 1.5 s fuse, 350 u radius, up to 98 damage |
| | Flashbang | `flashbang` | both | $200 | 1.5 s fuse, up to 5 s blind, max 2 per player |
| | Smoke Grenade | `smoke` | both | $300 | 18 s smoke cloud, blocks vision |
| | Firebomb | `firebomb` | Raiders | $400 | 7 s fire area, 40 dps |
| | Incendiary | `incendiary` | Wardens | $600 | 7 s fire area, 40 dps |
| Objective | Charge | `charge` | Raiders | — | Bomb; plant (`E` in a bombsite), 40 s timer, cannot be bought |
| Gear | Armor Vest | `vest` | both | $650 | 100 armor |
| | Vest + Helmet | `vest_helmet` | both | $1,000 | 100 armor + helmet |
| | Defuse Kit | `defuse_kit` | Wardens | $400 | Halves defuse time to 5 s |

**Cosmetic knives:** the lobby knife picker selects the melee blade model (12 options plus the
default Standard Blade / `blade`): Butterfly, Karambit, M9, Flip, Huntsman, Falchion, Bowie,
Stiletto, Talon, Ursus, Navaja and Gut blades (`blade_*` IDs). Knives are cosmetic only; `F` inspects
the active weapon.

---

## Maps

All three maps are described by JSON; map geometry uses Source/Hammer units (1 u = 0.0254 m);
callouts are shown on the HUD and radar. `medina` and `zoco` (plus the `siesta` fallback) are
original Web-Strike layouts in `shared/map/`, generated by `tools/mapgen/`
(`node tools/mapgen/build_all.mjs`). See `shared/map/README.md` for full layouts, floor plans and
callout rectangles.

### `siesta` — imported BSP world (with original blockout fallback)

When the reference game files are available, the importer parses the reference bomb-defusal map BSP
(v21: entities, planes, faces, edges, displacements, texdata, pakfile) and writes
`generated\data\maps\siesta.json`: 60,070 collision triangles, 82 render groups (105,550 render
triangles), real map coordinates, team spawns snapped to the collision floor, bombsites/buy zones
derived from brush entities and 14 callouts. World materials are converted from the reference VTFs
to WebP; 70 groups use WorldVertexTransition (second layer, blend-modulate texture and per-vertex
blend alpha from the displacement grid), rendered by a small Lambert shader patch in
`client/src/render/mapMesh.ts`. Base textures with alpha (the translucent antenna/satellite cards
and slatted wood ceiling) keep their alpha channel and render with alpha cutout. Placed
`func_brush` models (the Warden-spawn canopy slab, beams, roll-up door trim) are rendered at their
entity origin on top of the world faces; disabled or out-of-world models are skipped, and
brush-entity faces are decorative (render-only). Far 3D-skybox dioramas parked outside the playable
world band (the distant city backdrop and miniature skybox ground) are skipped so they cannot
appear as fogged fragments in the painted sky. See-through wall openings, narrow seams and
wall-corner notches are sealed with render-only filler panels textured from adjacent faces
(collision stays the original BSP triangle soup). The HUD radar
rasterizes the BSP collision triangles into a coarse floor/wall footprint when the map has no
blockout solids. The server and client prefer `generated\data\maps\<id>.json` (or
`/api/map?map=<id>`) and fall back to `shared\map\<id>.json` when it is absent. Collision is the
same triangle soup on both sides (`internal/game/brush.go`, `client/src/sim/brushWorld.ts`):
double-sided Möller–Trumbore raycasts with a 13-axis AABB/triangle SAT broadphase grid, footprint
floor/ceiling probes and `internal/game/step` movement; a hull that ends up overlapping geometry
(such as after landing inside a low wall from a jump) is nudged to the nearest free spot instead
of freezing every later move.

The original JSON blockout in `shared\map\siesta.json` remains the public fallback and test
fixture: Raider spawn on a high southern terrace (+64), Warden spawn on a northern plateau (+48),
Mid Plaza at datum 0, B Site in a north-west courtyard (+40), A Site on a north-east plateau (+96
with Back Terrace at +120) and a sunken Rambla Pit (-48). Covered moments in the blockout: Raider
and Warden porticos, Window room, Mid Doors and Long Doors gatehouses, Ticket arcade, Catwalk
landing, B Link underpass and the Bazaar arches.

- **Callouts:** Raider Spawn, Warden Spawn, B Doors, Bazaar, B Site, Well, Market, B Link,
  Mid Plaza, Mid Doors, Mid North, Window, Catwalk, Ticket, A Site, Back Terrace, Firebox,
  Center Crates, Long Doors, Rambla (Long A).
- **Bombsites:** A at +96 (x 900–1400, z -1400–-880), B at +40 (x -1500–-900, z -1400–-800).

### `medina` — compact multi-level medina

Compact town with tiers from -32 to +112: a high Raider terrace (+96, roofed portico) and Warden
plateau (+32), the Escalera stair lane down to Plaza (mid, 0), the covered Souk arcade running west
to B Site (0), the sunken covered cistern Aljibe (-32) linking Plaza to B, the covered Pasaje
corridor (+24) from Warden spawn to B, A Site on a +64 plateau, the raised covered hall Riad (+112)
over A, the covered gatehouse Arco (+16) and the Terraza lane (+48).

- **Callouts:** Raider Spawn, Warden Spawn, Escalera, Plaza, Mirador, Souk, B Site, Aljibe, Pasaje,
  A Site, Riad, Arco, Terraza.
- **Bombsites:** A at +64 (x 760–1360, z -1040–-500), B at 0 (x -1360–-880, z -1000–-380).

### `zoco` — winding walled market lane and fountain courtyard

Raider spawn sits low (0) in the south. The Zoco climbs north through ramps, roofs and two arches to
B Site (+96), a courtyard around the raised fountain kerb Pila. Alameda and Pasarela form the mid
lane (+48), with the arched Callejón passage (+96) between B and mid and the covered Horno arcade
(+64) into A Site (+96). A sunken Pozo pit (-16) sits beside A under the raised Balcón overlook
(+128). Warden spawn is a northern plateau (+112) with the covered Patio and Mirador gallery.

- **Callouts:** Raider Spawn, Zoco, B Site, Pila, Callejón, Alameda, Pasarela, Horno, A Site, Pozo,
  Balcón, Warden Spawn, Patio, Mirador.
- **Bombsites:** A at +96 (x 900–1440, z -460–80), B at +96 (x -920–-160, z -1600–-1080).

---

## Architecture

- **One process, one port.** `cmd/server` loads the embedded `generated/` filesystem (web client,
  assets, data) and `shared/map/siesta.json`, validates that real generated assets exist
  (`ValidateGenerated`), then serves everything on one HTTP port. Routes: `/` static client,
  `/assets/*` static game assets (files only, no directory listing/traversal), `/api/health`,
  `/api/map`, `/api/weapons`, `/api/manifest`, and `/ws` WebSocket upgrade. No other filesystem
  access; no internet access at runtime; no accounts, database or telemetry.
- **Authoritative 64 Hz simulation.** `internal/game` is a fixed-step simulation (`dt = 1/64 s`) in
  Source/Hammer units with exact movement constants, collision against the map JSON, weapon
  fire/reload/zoom, hitboxes with lag compensation (1 s history, 200 ms cap), grenade/utility specs,
  round/bomb state machine, economy and buy validation. All gameplay is server-authoritative.
- **Protocol.** WebSocket text frames carry JSON lobby/buy messages (`hello`, `team`, `ready`,
  `setting`, `buy`, `sell`, `knife` from clients; `welcome`, `lobby`, `notice`, `error` from the
  server). Binary frames carry compact input frames (client to server, 64 Hz) and per-recipient
  snapshots (server to client, 64 Hz: tick, acked input sequence, scores/timers, players, private
  inventory/money, projectiles/smokes/fires, Charge state, spotted enemies, events). Malformed,
  oversized, out-of-order and spammed messages are ignored or rate-limited (128 messages/s per
  client, 1 KB JSON cap); slow clients are dropped when their queue backs up.
- **Client.** `client/src` is TypeScript (strict) + Three.js. It predicts only its own movement
  (mirroring the movement/collision code) and replays unacknowledged inputs on correction; remote
  players are interpolated 100 ms in the past. Rendering is one merged map mesh per material with
  baked vertex colours, no real-time shadow maps, at most 2 dynamic point lights and pooled effects
  (32 tracers, 32 transient sprites, 64 smoke/fire billboards combined, 32 decals). HUD, buy menu,
  scoreboard, radar, pause/settings, spectate bar, flash/fog/damage overlays are DOM/CSS.
  `window.__debug` exposes test/debug hooks (including
  `perf()` for the last 5 s frame/draw-call/pool window).
- **Asset pipeline.** `tools/importer` (Node 26, `tsx`, `sharp`) parses the user's reference install
  (`scripts/items/items_game.txt`, `pak01_dir.vpk`, models/textures), maps reference prefabs
  to Web-Strike's original names through `shared/data/tuning.json` and the importer's internal
  roster, converts images (WebP) and writes `generated/assets` (with
  `manifest.json`) and `generated/data/weapons.json`. **Mapping rule:** reference filenames/prefabs
  live only inside the importer (and local build logs); every game-facing name, callout and map is
  original, and no third-party trademarks appear in the UI, HUD or data.
- **Maps.** `tools/mapgen` deterministically generates `shared/map/{siesta,medina,zoco}.json`
  (solids, ramps, props, spawns, bombsites, buy zones, callouts). The same JSON drives Go collision
  and the Three.js map mesh builders. For `siesta`, the importer's BSP world
  (`generated/data/maps/siesta.json`) overrides that blockout and drives brush triangle collision
  and textured render groups in both Go and TypeScript.

---

## Performance and download sizes

Measured on the development machine (Windows, i5-class CPU, Chrome headless using SwiftShader
software WebGL unless noted). Re-measure with `scripts\sizes.mjs` and the tests below after changes.

### Served files and executable

| Item | Raw | Gzip (per-file, level 6) |
|---|---:|---:|
| `generated\webroot` (4 files incl. built HTML/JS/CSS) | 0.8 MB | 0.2 MB |
| `generated\assets` (384 files: compressed model textures, BSP map materials, icons, `.ani` clips) | 49.6 MB | 34.7 MB |
| `generated\data` (4 files incl. `weapons.json` and the 19.4 MB BSP `siesta` map JSON) | 19.4 MB | 2.1 MB |
| **Served total** (392 files) | **69.8 MB** (73,170,228 bytes) | **37.0 MB** (38,831,283 bytes) |
| `dist\webstrike.exe` (`-trimpath -ldflags "-s -w"`) | 76.7 MB (80,401,408 bytes) | - |

Model textures are converted by the importer from the local reference VTFs to opaque WebP (max
1024 px, quality 82) and the client's VMT loader remaps `.vtf` to `.webp`; geometry is
kept as imported (model meshes plus external `.ani` animation blocks and separate knife `*_anim`
MDL/ANI models; no audio is extracted). BSP map materials are converted to WebP at up to
1024 px (blend-modulate textures at 512 px; base textures with transparency keep alpha for
cutout), one texture per unique base/second-layer VTF, and the
map JSON stores collision and render triangles. Served total is **37.0 MB gzip / 69.8 MB raw**
(2.1 MB gzip for the `siesta` map JSON, which is fetched once over HTTP via `/api/map` when the map
loads), inside the **≤ 40 MB compressed initial download** budget; the executable is ~76.7 MB
because it embeds the raw asset snapshot. Re-measure with `node scripts/asset-size.mjs` or
`powershell -File scripts/build.ps1 -SkipImport -SkipTests`.

### Server and renderer

| Metric | Measured | Budget / target |
|---|---:|---|
| 10-client simulation tick (`TestTenClientTickBudget`, 1000 ticks of `stepOnce`) | mean 0.10–0.21 ms, p95 0.5–1.0 ms, max 1.6–2.5 ms per tick across runs (median below Windows timer resolution, reported as 0 s) | < 2 ms median; tick budget 15.6 ms at 64 Hz |
| Server process working set during a live 2-player match (`webstrike.exe`, sampled over the final-smoke run) | max 41.9 MB RSS | < 150 MB |
| Renderer draw calls per frame (final-smoke, last 5 s window) | 80–81 | ≤ 200 |
| Renderer triangles per frame | ~108.2k | ≤ 500,000 |
| Active smoke/fire billboards | 8 average with one bloomed smoke | ≤ 64 |
| Active transient sprites | 0 average (no firefight in the window) | ≤ 32 |
| Frame rate, headless Chromium / SwiftShader software WebGL, 1280×720 viewport (640×360 backing canvas) | ~28 fps average, p95 frame 50 ms | 60 fps target at 1080p integrated GPU (not measured on real hardware) |

Host target note: on a host-class desktop (i5-12400 / 16 GB), the server is expected to use well
under 5% of one core and under 150 MB RSS; the 10-client synthetic tick cost above is about 0.1–0.2 ms
mean at 64 Hz (~1% of one core), and measured RSS is ~42 MB. CPU share of the real process was
not separately profiled. The headless frame rate is software rendering and is reported for
regression tracking only — real-hardware 60 fps at 1080p integrated graphics has not been measured.

---

## Development and test commands

Run from the repository root unless noted. Windows PowerShell 5.1 syntax.

```powershell
# Go
go test ./... -count=1
go vet ./...
go test ./internal/lobby -run 'TestHeadlessFullMatchWithTenClients|TestTenClientTickBudget' -v
# Race detector needs a C toolchain (cgo); not available on the original dev machine (no gcc/cl)
$env:CGO_ENABLED='1'; go test -race ./internal/game ./internal/net ./internal/lobby

# Client
npm --prefix client test -- --run                       # Vitest unit tests (src)
npm --prefix client run build                           # tsc --noEmit + vite build -> client\dist
npm --prefix client run test:e2e -- --workers=1         # Playwright e2e, serial (software GPU is slow)
$env:WEBSTRIKE_SERVER_EXE='G:\Projects\web-strike\dist\webstrike.exe'   # final-smoke against the built exe (optional)
$env:WEBSTRIKE_SHOT_DIR='C:\some\folder'                # save final-smoke screenshots there (optional)

# Importer (tests that read real reference files skip when SOURCE_GAME_DIR is unset)
$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'
npm --prefix tools/importer test -- --run
npm --prefix tools/importer run typecheck

# Persona 5v5 playtest harness (10 bots play all 3 maps, vote/rotation and zero-vote fallback)
go run ./tools/playtest -seed 1 -timeout 240s

# Maps (deterministic regeneration)
node tools/mapgen/build_all.mjs

# Build scripts
powershell -ExecutionPolicy Bypass -File scripts\prepare.ps1 -SourceDir "<csgo folder>"
powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -SourceDir "<csgo folder>" [-SkipTests] [-SkipE2E]
powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -SkipImport [-SkipTests] [-SkipE2E]
node scripts\sizes.mjs .
```

Test suites:

- **Go** — `internal/game` unit tests (movement/collision vectors, weapons/combat, grenades/utility,
  bomb/round/halftime, economy/buy, maps/routes), `internal/net` protocol round-trips,
  `internal/lobby` HTTP/WebSocket/lobby/host/rate-limit tests plus
  `TestHeadlessFullMatchWithTenClients` (10 WebSocket clients play a full first-to-5 match: freeze
  buys, movement, plant + defuse, plant + explosion, round-time expiry, halftime swap after 4
  rounds, match end at 5 and return to lobby, monotonic snapshots for every client) and
  `TestTenClientTickBudget`.
- **Persona playtest (`tools/playtest`)** — ten WebSocket bots (Entry, Anchor, Support, Lurker,
  IGL per team) play full first-to-5 matches across `siesta`, `medina` and `zoco`, vote and rotate
  maps, and run a zero-vote fallback scenario, checking void/out-of-bounds/clipping/teleport/
  stuck/buy/vote/rotation invariants and writing JSON/Markdown reports (`-quick` for a short run).
  On BSP `siesta` the nav grid uses 24 u cells (32 u on blockout maps), rejects cells whose hull
  would overhang an unrailed ledge, and bots coast on sharp turns instead of sliding off; stuck
  detection measures actual travel so zigzag corners are not mistaken for being stuck.
- **Client unit (Vitest)** - HUD model, radar (markers and BSP brush footprint), buy catalog/menu,
  prediction, protocol, map, brush triangle collision, utilities helpers and FK/frameanim clip decoding (constant tracks,
  sections, bone remapping).
- **Client e2e (Playwright, serial)** – lobby, match scene/movement, weapons, knives/inspect,
  HUD/buy/scoreboard/radar/pause, utility, model proof pages, the animation lab
  (`/?debugAnims=1`: all 13 guns and 13 knives playing the decoded real CS:GO idle, fire/attack,
  reload/inspect and draw clips), and `final-smoke.spec.ts`
  (two pages on an isolated server: host sets first-to 5, real buy-menu purchases of Smoke +
  Flashbang + Frag, smoke throw/bloom with grenade cycling, Sparrow fire + reload, scoreboard,
  buy menu, pause, radar pixels, zero console errors, and `window.__debug.perf()` budget
  assertions plus FPS report).

`window.__debug.perf()` returns the last completed 5 s window:
`{ avgFps, p95FrameMs, drawCalls, triangles, smokeAndFireSprites, transientSprites }`
(all zeros before the first window closes). The perf window uses a fixed per-frame accumulator and
a preallocated sample ring; sorting happens once per 5 s window.

---

## Troubleshooting

- **Black canvas / "WebGL2" issues:** Web-Strike needs a browser with WebGL2 enabled (recent
  Chrome, Edge or Firefox) and working GPU drivers. In headless/remote sessions software WebGL is
  slow but works. Update the browser/driver, or disable browser flags that block WebGL.
- **`missing generated assets: ...` when starting the server:** `generated\` is incomplete (only
  `.keep` placeholders, or `index.html` is still the placeholder). Run
  `scripts\prepare.ps1 -SourceDir "<csgo folder>"` once, or copy the snapshot's `assets\`, `data\`
  and `webroot\` into `generated\`, then rebuild the exe.
- **Firewall / LAN players cannot connect:** allow `webstrike.exe` (or TCP port 8080) inbound on
  Private networks; make sure the server is started with `-addr :8080` (not `127.0.0.1`) and that
  players use the `LAN:` URL printed at startup. Guest/AP-isolated Wi-Fi blocks LAN peers.
- **Stale client after edits (`generated\webroot`):** the server embeds and serves
  `generated\webroot`, not `client\dist`. Run `Build Client` / `prepare.ps1`, or copy
  `client\dist\*` into `generated\webroot` (keeping `.keep`), then rebuild the exe — `go run` /
  `go build` embed `generated\` at compile time.
- **Importer missing file errors:** the importer names the missing/renamed file, prefab or
  attribute. Confirm `-SourceDir` is the `csgo` folder containing `pak01_dir.vpk` and
  `scripts\items\items_game.txt`, and that the installation is complete and unmodified.
- **Port already in use:** choose another port (`-addr :8081`) or stop the process listening on
  8080 (`Get-NetTCPConnection -LocalPort 8080`; the Playwright `webServer` config reuses an existing
  server on `127.0.0.1:18080`, so stop stray `server.exe`/`go run` processes before e2e runs).
- **Slow or dropped players:** each client needs to keep up with 64 Hz binary snapshots; a client
  whose write queue fills or whose write stalls is disconnected (reload the page to rejoin, or
  return to the lobby for the next match). On headless software rendering, expect low FPS; frame
  time does not affect server-authoritative gameplay.

---

## Known limits

- **Second physical PC on the LAN was not verified here.** Binding on all interfaces was verified
  on the host by requesting the game through its own LAN IP; a separate physical machine and the
  Windows Firewall prompt flow still need a real two-machine test.
- **No in-game bots, no voice chat, no full arsenal.** (The test-only persona harness lives in
  `tools/playtest` and is not part of the game.) The game ships 13 weapons (blade + 12 guns), 5
  utility items (including the Charge) and 3 gear items, with 12 cosmetic knife variants. Training
  bots, voice/text chat and the full reference arsenal are out of scope.
- **Real-hardware frame rate not measured.** The 60 fps at 1080p integrated-graphics target is a
  design budget; only headless SwiftShader numbers exist (see above).
- **Single match room per server**, no accounts, ranks, persistence or matchmaking. After each
  match players vote for the next of the three maps (random fallback never repeats the last map).
- **Go race detector** was not run on the original dev machine (no C toolchain/gcc available for
  cgo); run it where `CGO_ENABLED=1` works.

---

## License & legal

Web-Strike is released under the MIT License — `Copyright (c) 2026 maecry`. The `LICENSE` file
covers only Web-Strike's own source code, documentation, map data and FX. Repository:
<https://github.com/maecry/web-strike>.

> Web-Strike is an independent open-source project, not affiliated with or endorsed by Valve. No
> game assets are included; the optional local importer reads files from a user-supplied
> installation and keeps its output out of version control.

- `generated/` (imported assets, data and built webroot copies) is gitignored except `.keep`
  placeholders and must never be committed or published.
- The private snapshot repository used for the company-PC workflow
  (`https://github.com/maecry/web-strike-assets`) contains converted third-party reference assets:
  keep it private and use it internally only.
- Reference-game filenames/prefabs appear only inside the importer as functional mappings; every
  game-facing name, callout, map and UI string is original to Web-Strike.
