# Web-Strike / `siesta` — Design

Date: 2026-12-27
Status: **Approved — revised 2026-12-27 for MIT open-source release**

## 1. Intent and why

A browser-played, 3D first-person tactical shooter for colleagues on an office LAN during breaks. It should feel like CS:GO — same movement, same gun handling, same round rhythm, same utility play — without asking anyone to install anything or depend on the internet.

One colleague runs one Go executable on a work PC. It serves the game to everyone on the LAN and prints `http://<lan-ip>:8080`. Everyone else opens that URL in Chrome, Edge or Firefox, picks a team and plays. The host's PC runs only the lightweight Go simulation and static file server; all rendering happens in each player's browser.

The reference folder `G:\Projects\Kisak-Strike` provided CS:GO's movement and weapon logic. The real CS:GO Legacy installation on this machine (`G:\SteamLibrary\steamapps\common\csgo legacy\csgo`) provides authentic content at build time.

The project is open source under the MIT license (? 2026 maecry) at `https://github.com/maecry/web-strike`. To keep the public repository free of third-party copyrighted content and trademarks, every in-game name ? weapons, utility, gear, factions and map ? is original to Web-Strike. Reference-game content is read by a local-only importer whose output is gitignored and never committed.

I think this is for quick, low-commitment matches among colleagues, so time-to-fun, zero installs on player PCs and low machine load matter as much as authenticity.

## 2. Goals

- **CS:GO feel first:** Source/CS:GO movement in Hammer units, 64 Hz server simulation, client-side prediction and reconciliation, CS:GO weapon data, recoil/accuracy behavior, economy and bomb rules.
- **Real reference content, original names and map:** real weapon models, sounds, icons, textures and data are read at build time from the user's local reference installation, arranged on an original map named `siesta` that deliberately mirrors the classic three-lane desert, plaza-window and terracotta old-town layouts. All game-facing names are original to Web-Strike.
- **Full core utility:** Frag Grenade, Flashbang, Smoke Grenade, Firebomb/Incendiary, Charge, plus Armor Vest, Vest + Helmet and Defuse Kit.
- **LAN-first and open source:** one Go server, one port, no internet, no CDN, no telemetry, no account system, no installs for players; MIT-licensed source with no third-party assets in the repository.
- **Light:** low-poly static map, baked lighting, capped particle budgets, target 60 fps at 1080p on integrated graphics.
- **Easy to host:** one built executable; run it, share the printed URL, play.

## 3. Non-goals

- Not a 2D/top-down game and not an imitation with fake movement.
- Not public internet matchmaking, dedicated-server hosting, accounts, anti-cheat, ranks, stats persistence, skins, cases, trading, stickers, Steam inventory or Workshop maps.
- No voice chat, mobile/touch controls, gamepad support or bots in v1.
- **No third-party assets or trademarks in the public repo.** The MIT license covers Web-Strike's own code and docs. Generated reference-game assets are read from the user's local install, stay gitignored, and are not licensed or redistributed by this project.
- Not every one of CS:GO's 30+ weapons, and not a bit-for-bit Source engine port. V1 ships a complete, competitive core arsenal (section 8) with data-driven imports so more weapons can be added later.
- No full skeletal reference-game player animation library. Enemies use real reference-game operator models (mapped to the in-game Raiders and Wardens) in a neutral standing pose, with procedural lean, bob and crouch posing (skeleton/skin weights retained where conversion allows so limbs can be posed; a naturally posed static mesh is an acceptable fallback, never a T-pose or generic placeholder). Weapon viewmodels get procedural idle/sway/recoil/reload/zoom motion.
- No Source engine quirks that do not affect play (bunny-hop edge cases beyond CS:GO air acceleration, exact ragdolls, physics props, breakable glass, decals, sprays).

## 4. Constraints and reference facts

- Workspace: `G:\Projects\web-strike`, git repository on branch `main`, remote `origin` = `https://github.com/maecry/web-strike.git` (repo currently empty).
- Toolchain available: Go 1.27.4, Node 26.13.1, Python 3.13.17, npm 11.20, ffmpeg, Git. No Blender installed.
- Simulation stays in Source/Hammer units (1 u = 0.0254 m): run speed 260 u/s, player hull 32×32×72 u standing and 32×32×54 u crouched, eye height 64 u. This lets CS:GO constants be used unchanged.
- CS:GO Legacy root: `G:\SteamLibrary\steamapps\common\csgo legacy\csgo`.
  - Loose maps include `de_dust2.bsp` (310.6 MB), `de_inferno.bsp` (97.5 MB), `de_mirage.bsp` (59.9 MB).
  - `resource/overviews/de_{dust2,mirage,inferno}.txt` and `de_*_radar.dds` give top-down radar layouts.
  - `pak01_dir.vpk` + `pak01_000..203.vpk` hold ~24k VTF textures, ~22.5k WAV sounds, ~11.8k MDL models, including CS:GO viewmodels (`models/weapons/v_rif_ak47.*`, `v_rif_m4a1.*`, `v_snip_awp.*`, `v_pist_deagle.*`, `v_knife_default_*.*`), weapon world models, and operator models.
  - `scripts/items/items_game.txt` has weapon prefabs with attributes. Example Marauder: price 2700, damage 36, armor ratio 1.55, cycle time 0.1, clip 30 / reserve 90, max player speed 215, penetration 2, plus inaccuracy/recoil/recovery fields.
- Movement values confirmed in `Kisak-Strike\game\shared\cstrike15\cs_shareddefs.cpp` and `movevars_shared.cpp` / `cs_gamemovement.cpp`:
  - `CS_PLAYER_SPEED_RUN = 260.0`, walk modifier `0.52`, crouch modifier `0.34`.
  - `sv_accelerate 5.5`, `sv_airaccelerate 12`, `sv_friction 5.2`, `sv_stopspeed 80`, `sv_maxspeed 320`, `sv_gravity 800`, jump impulse `301.993377`.
  - Stamina: jump cost `0.08`, land cost `0.05`, recovery `60`/s, max `80`; duck-repeat window `0.4` s.
- **License:** MIT (`LICENSE`, `Copyright (c) 2026 maecry`), covering only Web-Strike's source code and documentation, not locally extracted third-party assets.
- **Git identity:** commits authored and committed as `maecry <maecry@users.noreply.github.com>`; no `Co-Authored-By` trailers, ever.
- **Public-repo hygiene:** no reference-game assets, binaries, extracted textures, sounds or models are committed; `generated/` is gitignored except `.keep` placeholders; no third-party trademarks in game-facing names. Reference-game names appear only inside the local importer as functional file/prefab mappings and in the README's non-affiliation notice.
- Assets are read only from the user's local reference installation at build time. The public repository never bundles or downloads them; the importer takes the local install root as an argument.

## 5. Approaches considered

- **A — Original three-lane map + real reference gear, original names (selected).** Use real reference-game weapon data, sounds, icons, textures and models at build time, but author a new map (`siesta`) whose routes and pacing echo the classic desert three-lane, plaza-window and terracotta old-town maps. Game-facing items, factions and the map carry original names, so the public repo stays clean. Fits the familiar-but-original map ask, stays compact for break-time rounds, loads faster, and avoids depending on a 310 MB BSP conversion.
- **B — Convert an actual reference map (rejected).** Maximum familiarity, but the web conversion is heavy and risky, the download grows a lot, and the result is a copy of someone else's map rather than an original map in the same style.

## 6. Player experience

### 6.1 Session flow

1. Host runs `webstrike.exe` (optionally `-addr :8080`). The server prints all LAN URLs. Windows Firewall may ask once to allow private-network access.
2. Players open the URL. They enter a name, pick Raiders or Wardens (a "Auto" option puts them on the smaller team; teams cap at 5 each, up to 10 players total) and press Ready.
3. Map assets load with a progress bar while players wait. When at least one player is on each team and every connected player is Ready, a 5-second countdown starts the match. First player to connect is the lobby host only in the sense that they can adjust optional match settings (`first to 5`, `8` (default), or `13`); everything else is automatic.
4. Match runs; at halftime (after half the rounds needed minus one: after 7 rounds for first-to-8) teams swap sides and the game performs a full halftime reset: every player respawns with default pistol + blade, `$800`, no armor, grenades, kit or other weapons; loss streaks reset; Charge is reassigned. The 5-second freeze applies.
5. Match ends with a win banner and scoreboard. Players can Ready again for a rematch; the server resets to lobby.

Mid-match joins load in as spectators and are placed on the team with fewer players at the next round start. Leaving frees the slot. If a team becomes empty mid-round, the round finishes, then the game pauses in a "waiting for players" freeze state until both teams are populated again.

### 6.2 Controls (classic tactical-shooter defaults)

`WASD` move; mouse look (Pointer Lock); `LMB` fire / plant advance? (plant and defuse use `E` hold); `RMB` alt-fire (scope, silencer toggle, underhand grenade throw where applicable); `Space` jump; `Ctrl` crouch (toggle on `C` too); `Shift` walk; `R` reload; `E` use / plant / defuse / pick up; `B` buy menu; `1` primary, `2` pistol, `3` blade, `4` cycle grenades, `5` Charge; `Q` last weapon; mouse wheel cycles; `Tab` scoreboard; `Esc` pause/release mouse. `F` inspects? Not in v1.

### 6.3 Match rules

- **Mode:** bomb defusal, Raiders vs Wardens, max 5 per side, human players only.
- **Round timing:** 5 s freeze; 1:45 live round; 40 s Charge timer after plant; 3.2 s plant; 10 s defuse, 5 s with kit.
- **Round wins:** Raiders win by eliminating all Wardens, by the Charge exploding, or by time expiring without a plant. Wardens win by defusing the Charge, by time expiring before a plant, or by eliminating all Raiders while the Charge is not planted. Once the Charge is planted, the round continues until it explodes or is defused, even if all Raiders die.
- **Match:** first to 8 rounds by default (configurable 5/8/13), sides swap after 7 rounds (or `target - 1` rounds in general). No overtime; first-to-N guarantees a winner.
- **Health/armor:** 100 HP. Armor Vest 100 armor ($650), Vest + Helmet ($1000). Armor absorbs damage by the weapon's armor ratio and degrades. Helmet protects against headshots; no helmet means headshots bypass armor.
- **Friendly fire:** off in v1. Falling damage applies above CS:GO's no-damage landing threshold.
- **Economy:** start `$800`, cap `$16,000`. Round win `$3,250`; loss bonus ladder `$1,400 → $1,900 → $2,400 → $2,900 → $3,400` by consecutive losses; Raiders get `$800` each on bomb plant regardless of outcome; kill rewards follow the reference weapon classes (blade highest, SMG/shotgun high, rifle/pistol standard, Titan low, utility kills standard). Halftime applies the full reset described in §6.1 (money `$800`, loss streaks cleared, loadout cleared).
- **Buying:** Buy menu opens with `B` during freeze and for 20 s after freeze while inside the team's buy zone. It pauses nothing; movement continues. Purchases only for the current team and class; unique items once (armor upgrade handled, kit only Wardens), max 4 grenades total and max 2 flashbangs. Selling back for full price is allowed inside the same buy window in the buy zone. Purchases are blocked while dead (you keep your loadout for next round only if you survived; standard CS:GO: items are lost on death).
- **Loadout persistence:** within a half, surviving players keep weapons, armor (remaining value), grenades and kit into the next round; ammo refills each round. Dead players start next round with default pistol and blade only. Charge is reassigned to a living Raider each round (last carrier if alive, otherwise random/first living Raider). If the bomb is dropped, any Raider can pick it up; if it is lost out of bounds, it returns to a random living Raider after a few seconds. Halftime clears all loadouts and armor as described in §6.1.
- **Spectating:** on death, show a short killer/damage card, then follow a living teammate (LMB/Space cycles) in first person until the round ends; `Tab` remains available.
- **Kill feed, scoreboard and round banner:** always show who killed whom with weapon icon and headshot marker; `Tab` shows team, money, K/D/A, score; round-end banner states the reason.

### 6.4 Lobby, pause and disconnects

- No pause once live. A disconnected player's body is removed; if they were carrying Charge it drops. They may rejoin as a new player at the next round.
- Browser tab hidden for more than 30 s in a live round counts as disconnected; reconnect is a fresh join.
- Match settings (first-to) are a small lobby control for the lobby host.

## 7. Movement specification

All of this runs at fixed 64 Hz on the server with the same code mirrored in the client prediction loop (shared constants; separate Go/TS implementations verified by a shared vector test suite).

- **Input command:** sequence number, tick delta, forward/back/left/right as -1/0/1, jump, crouch, walk, yaw, pitch, buttons (fire, alt, reload, use, etc.). Client predicts only its own movement; weapons, damage, grenades and economy are server-authoritative.
- **Ground movement:** Source-style friction then accelerate: friction uses `sv_friction 5.2`, `sv_stopspeed 80`; acceleration uses `sv_accelerate 5.5` and wish direction/speed with `sv_maxspeed 320`. Base wish speed is 260, multiplied by 0.52 when walking and 0.34 when fully crouched (`CS_PLAYER_SPEED_DUCK_MODIFIER * duckFraction + 1 - duckFraction` during the crouch transition). Weapon max speed (e.g. Marauder 215, Titan 200, blade 250) replaces 260 while that weapon is active and is applied before walk/crouch modifiers.
- **Counter-strafing** must emerge naturally from the friction/acceleration model — no special-case "stop on opposite key" code.
- **Air movement:** `sv_airaccelerate 12`, air wish speed capped at 30 u/s, gravity 800, jump impulse 301.993377, `sv_maxvelocity 3500`. No extra bunny-hop boost; air-strafing curves follow from AirAccelerate.
- **Jump/stamina:** jumping adds 0.08 stamina penalty, landing adds based on landing speed (0.05 base), stamina recovers 60/s up to 80; accumulated stamina lowers jump impulse exactly as CS:GO does. Duck key must be released for 0.4 s before a duck-jump chain is recognized as a new duck.
- **Crouching:** smooth hull/eye interpolation between 72 u and 54 u hull and 64 u → 46 u eye height over ~0.2 s; uncrouch is blocked when headroom is insufficient. Crouch-jump and crouch-walking work through the same hull collision.
- **Collision:** static world as axis-aligned boxes, ramps and step-ups (`18 u` step height), with swept AABB resolution; ground snapping on ramps; no player-player collision beyond keeping players from spawning inside each other (players pass through each other in v1? No — implement simple hull separation so players cannot overlap; no pushing). Collision floor uses a grid broadphase.
- **Camera:** default horizontal field of view equivalent to CS:GO 16:9 Hor+ (vertical FOV 73.74°); scoped FOVs come from each weapon's zoom data. View bob minimal/off; landing camera dip; weapon kick on fire.
- **Prediction/reconciliation:** client sends inputs at 64 Hz; server simulates and returns last-acked input sequence plus authoritative position/velocity/flags; client replays unacked inputs when corrected. Remote players are interpolated 100 ms in the past. Server keeps 1 s of position history for lag compensation (cap rewind at 200 ms) on hitscan shots.
- **Fall damage:** landing speed above CS:GO's threshold reduces health by CS:GO's formula (no damage from normal jump distance, no damage during freeze).
- **Footsteps:** sound events emitted based on distance traveled; silent while walking or crouch-walking; different timing while running.

## 8. Weapons and combat

### 8.1 Data-driven arsenal (v1)

Imported from `items_game.txt` prefabs (resolving prefab inheritance). Any missing attribute fails the import loudly with the weapon name and field.

| Slot | Weapons | Team | Role |
|---|---|---|---|
| Melee | Ranger Blade (`blade`, default for both) | Both | Fastest movement, backstab bonus |
| Pistol | Sparrow (`sparrow`, Raiders default), Hush (`hush`, Wardens default), Rook (`rook`), Hammer (`hammer`) | Class-restricted as noted | Defaults, force-buy, eco power |
| SMG | Wasp (`wasp`, Raiders), Veil (`veil`, Wardens) | Class-restricted | Anti-eco, high kill reward |
| Rifle | Jackal (`jackal`, Raiders), Lynx (`lynx`, Wardens), Marauder (`marauder`, Raiders), Sentinel (`sentinel`, Wardens), Wraith (`wraith`, Wardens) | Class-restricted | Full-buy core |
| Sniper | Kestrel (`kestrel`), Titan (`titan`) | Both | Scoped, movement penalty, bolt-action |
| Utility | Frag Grenade (`frag`), Flashbang (`flashbang`), Smoke Grenade (`smoke`), Firebomb (`firebomb`, Raiders) / Incendiary (`incendiary`, Wardens), Charge (`charge`) | Per item | See section 9 |
| Gear | Armor Vest (`vest`), Vest + Helmet (`vest_helmet`), Defuse Kit (`defuse_kit`, Wardens) | Per item | Defense |

Prices, team availability, magazine/reserve ammo, damage, armor ratio, penetration, range, range modifier, cycle time, reload time, max player speed, kill reward, spread/inaccuracy/recoil/recovery attributes, zoom FOVs, and full-auto/burst/silencer capability are imported from the reference `items_game.txt` and augmented by hand-checked reference-game values where the file lacks an attribute (noted in `weapons.json`). The Marauder's imported values (36 damage, $2,700, 30/90, 215 u/s, 1.55 armor ratio, 2 penetration) are the reference check for the importer.

### 8.2 Firing model

- **Hitscan** with server-side spread cone from current inaccuracy; random values are server-chosen, tracers/muzzle flash are cosmetic. Range falloff uses the reference game's 500-unit range-modifier step.
- **Inaccuracy state:** base spread + stance (stand/crouch) + movement (move) + airborne (jump) + landing + fire bloom (heat per shot), recovering via the weapon's recovery-time curve. Crouching reduces inaccuracy; moving or jumping inflates it. Accuracy crosshair reflects the real cone; scope replaces it.
- **Recoil:** deterministic per-weapon spray pattern driven by the weapon's recoil seed/angle/magnitude and variance fields, with vertical rise, horizontal drift, visual view punch and recovery, tuned against the reference spray shapes (Marauder and Sentinel/Wraith are the reference). First-shot accuracy uses the weapon's normal stance inaccuracy from the data (the reference game is never pinpoint when standing; crouching tightens the cone), with no fire-bloom added on the first shot. No first-person-only RNG: the server's result is what counts.
- **Fire modes:** full-auto, semi-auto (click per shot; holding does not auto-fire), bolt-action (Titan/Kestrel cycle with scope un-scope/re-scope), burst for Sparrow/Lynx where the reference weapons have it. Silencers on Hush and Wraith can be toggled with RMB (different sound, tracer and inaccuracy behavior).
- **Reload:** R with per-weapon reload time; empty-reload vs tactical reload timings; reload cancels on weapon switch; ammo counts per magazine and reserve.
- **Weapon handling:** draw time, holster/switch, quick-switch (`Q`), fire-rate gating, shotgun-less hitscan only. Walk-over-auto pickup is off; `E` picks up a nearby dropped primary/pistol (drops on death, disappears at round end). Bomb pickup uses `E`.
- **Zoom:** RMB cycles zoom levels with the reference zoom FOVs and timings; movement slows while scoped; scope overlay is a black vignette with fine crosshair; sniper un-scopes briefly on firing and scopes again automatically if RMB is held (reference behavior); quick-scope works.
- **Hitboxes:** head, chest/arms, stomach, legs built as capsules/boxes around the player hull; hitscan tests the rewound positions. Damage multipliers: head ×4 (weapons with their own specific multipliers, e.g. Titan), chest/arms ×1, stomach ×1.25, legs ×0.75.
- **Armor:** if armor > 0, health damage is scaled by the weapon's armor ratio and armor absorbs the remainder; armor value degrades with absorbed damage. Headshots require a helmet; without one, armor does not reduce head damage.
- **Penetration (wallbangs):** designated thin surfaces (`penetrable: true` in map data: wooden doors, crates, thin plaster walls) can be shot through using each weapon's penetration power. Each surface reduces damage by a power-based factor; maximum two penetrations; server confirms impact surfaces and damage. Thick stone/metal is impenetrable. Impact particles/decals show where shots land.
- **Hit feedback:** server sends hit confirmation (head/body/armor), damage vignette, slow/tagging on hit for 0.3 s, death camera and kill feed. No health regeneration.

### 8.3 Grenade throws and handling

- Utility is thrown with LMB (full throw) or RMB (underhand lob) once primed; pull-pin/throw timing approximates the reference game. Throw origin is the camera with a small offset; trajectory inherits player velocity for a running throw.
- Grenades are server-simulated spheres with gravity, bounce restitution/friction against map collision, rolling settle, and bounce sound events at impact. Explosion/detonation timers run on the server.
- Max 4 grenades carried total, max 2 flashbangs. Grenade kills award the standard utility kill money. A player can carry one Charge (Raiders only, slot 5).
- Smoke, fire and flash effects are shared by all clients identically; their gameplay effects (LOS, damage, blind, extinguish) are decided on the server with the same geometric tests the client uses to hide/reveal.

## 9. Utility specification

Exact damage/radius/duration numbers live in `shared/data/grenades.json`, tuned to the reference game's values; the behaviors below are the contract.

| Utility | Throw / detonation | Gameplay effect | Counterplay / interactions |
|---|---|---|---|
| **Frag Grenade** | Bounces; 1.5 s fuse after throw | 350 u radius, up to 98 damage before armor; damage falls with distance and requires line of sight from detonation; armor ratio applied | Avoidable around corners; friendly fire is off for teammates, self-damage from your own Frag is on |
| **Flashbang** | Bounces; 1.5 s fuse after throw | Blinds any player with line of sight to the pop; duration scales with view angle (facing the flash = longest, max ≈ 5 s) and distance; white fade-out overlay + ring sound | Turn away / break LOS; teammates can be flashed (even with team damage off); flashed bots do not exist |
| **Smoke grenade** | Lands, blooms over ~1 s, 18 s duration, ~144 u radius | Dense volumetric cloud that blocks **vision** through it for all players; enemies whose eye-to-camera segment crosses the cloud are not rendered and not shown on radar; smoke bloom extinguishes Firebomb/incendiary fire inside its radius | Bullets, grenades and players pass through smoke; smoke can be thrown into chokes, sites and onto fires |
| **Firebomb (Raiders) / Incendiary (Wardens)** | Breaks/ignites on ground contact; ~7 s burn, ~150 u radius | Fire pool deals damage per second while a player stands in it (armor applies per the reference rules); visible flames and crackle | Smoke bloom extinguishes it; fire forces players out of positions and delays pushes; does not block bullets |
| **Charge** | Carried by a Raider in slot 5; hold `E` in a bomb site for 3.2 s to plant | 40 s timer with accelerating beeps; audible from anywhere with distance falloff; explosion at 0 s ends the round and damages nearby players | Wardens hold `E` on the bomb for 10 s (5 s with kit); defuse progress bar and sound; releasing `E` cancels plant or defuse, moving cancels defuse, and planting locks movement |

Additional utility rules:

- Smoke vision blocking is server-authoritative for gameplay (enemy visibility events and radar), and the client renders the same cloud volume so it never sees hidden enemies. First-person camera inside a smoke is heavily fogged.
- Flash overlay, burn screen tint, smoke fog and Frag camera shake are local visual feedback driven by server events.
- Fire pools are represented as a list of burning ground discs matching the walkable floor; fire damage ticks 4×/s while the player's hull overlaps a pool.
- All grenade/timer state is included in snapshots; late joiners see existing smoke/fire/bomb timers correctly.

## 10. Map `siesta`

### 10.1 Concept

A compact, sun-bleached old-town bomb-defusal map (working title **Siesta**) that blends three classic map shapes into one original layout:

- **Desert three-lane bones:** Raider spawn at the south; Long A along the east with Long Doors and a sunken Pit; a central Mid lane with Mid Doors and a Catwalk/Short A to the A site; B reached through a tunnel-like B lane; A north-east, B north-west, Warden spawn north-center.
- **Plaza-window elements:** a Window room giving a sightline across Mid, a Connector linking Mid to A Short, a Warden/Ticket route into A, a Market/Underpass route into B, and central crate clusters on both sites.
- **Terracotta old-town elements:** tighter arches and a curved, chokey B approach (the Bazaar, with a banana-like bend), a courtyard B site with a central well/pillar, and warmer plaster/roof materials.

Playable footprint ~3,200 × 3,400 u (~81 × 86 m) — compact so rotations and rounds are brisk. Walkable elevations are deliberately limited to two height changes: the sunken Pit (−24 u, ramped in and out) on Long A and the A-site plateau (+24 u, reached by ramps/steps from Catwalk/Short A, Ticket and Rambla). Every other walkable floor — Raider Spawn, Warden Spawn, Mid, B Site, Bazaar, Market, Window room and the main Catwalk before its final ramp — is at y = 0. The Window room sits at grade with a window opening that gives a plaza-style sightline across Mid; it is not a raised floor. Catwalk/Short A is at grade along its L and ramps up to the A plateau. The Balcony is a decorative, non-walkable overlook above A. All walls are 128–192 u thick unless marked penetrable.

### 10.2 Floor plan (x = east, z = south, y = up; schematic, not to scale)

```
                              NORTH / -Z
      ┌────────────────────── WARDEN SPAWN ───────────────────────┐
      │   Market          Window room          Ticket (ramp)      │
      │     │               │    │                 │              │
  ┌───┴─ B SITE ◄── Connector ─ Mid North ─ Short A ─► A SITE ────┴───┐
  │  Well / Arches          ▲          ▲           Center Crates     │
  │  (Bazaar stalls)     B Link     Catwalk         Firebox/Balcony   │
  │       │                            │                 │            │
  │   Bazaar (curved lane, arches)   Mid Plaza     Rambla (Long A)   │
  │       │                            │             │  Pit          │
  │   B Doors                    Mid Doors     Long Doors (arch)     │
  │       └───────────────── RAIDER SPAWN ─────────────────┘          │
  └──────────────────────────────────────────────────────────────────┘
                              SOUTH / +Z
```

Zone rectangles (approx., in u; builder may nudge walls ±10% while preserving routes and timings):

| Zone | x range | z range | Notes |
|---|---|---|---|
| Raider Spawn + Raider buy zone | −450…450 | 1300…1900 | South; three exits: B (west), Mid (north), Long (east) |
| B Doors | −1500…−1150 | 900…1250 | Arch/gap choke from Raider spawn into Bazaar |
| Bazaar (B lane) | −1600…−1050 | −650…950 | Curved lane bending around a building block; two arches and a crate nook |
| B Site | −1600…−800 | −1500…−700 | Bomb site B (floor y=0); central Well/pillar cover, Bazaar stalls/crates, Market exit north, Arches to Warden side |
| Market | −1000…−550 | −1450…−950 | Covered Warden-side shop connecting Warden spawn to B site |
| Mid North / Connector | −300…350 | −1000…−350 | Open mid top; Connector door west/north into B Link; window opening from Window room overlooks Mid |
| Window room | −100…350 | −1350…−1000 | At grade (y=0); plaza-style window opening overlooking Mid; exits to Connector and Warden Spawn/Ticket |
| Mid Plaza | −300…300 | −350…700 | Main Titan lane; cover boxes at mid; Catwalk exit east, B Link exit west |
| Mid Doors | −250…250 | 700…950 | Double-door choke from Raider spawn to Mid |
| B Link | −800…−300 | −500…−100 | Underpass/shop door from Mid to Market/B Site |
| Catwalk / Short A | 300…900 | −500…−100 | L-shaped route at grade (y=0) from Mid to A Short, then ramping up to the A plateau (+24 u) |
| A Site | 700…1500 | −1500…−700 | Bomb site A on the +24 u plateau; Center Crates, Firebox (east), decorative non-walkable Balcony (north overlook), Ticket entry (north-west) |
| Ticket / Warden → A | 450…950 | −1600…−950 | Warden-side ramp from Warden Spawn (y=0) up to A Short and the +24 u A plateau |
| Rambla (Long A) | 1050…1600 | −650…1250 | Long lane along east edge; Pit (−24 u, ramped) around z = 100…450; ramps up to the A plateau at the north end |
| Long Doors | 1100…1550 | 950…1250 | Arch/choke from Raider spawn to Rambla |
| Warden Spawn + Warden buy zone | −500…500 | −1800…−1250 | North; three exits: Market (B), Window/Ticket (Mid/A) |

Other layout rules:

- **Bomb sites:** A site rectangle covers the A plateau around Center Crates; B site covers the Well courtyard. Both have at least 3 distinct plant-safe spots and cover from every entry.
- **Buy zones:** rounded rectangles covering Raider Spawn and Warden Spawn only.
- **Spawn points:** 5 Raider spawn points around the Raider Spawn rectangle facing north; 5 Warden spawn points around the Warden Spawn rectangle facing south; spawn assignment is deterministic per team slot, never inside geometry.
- **No fall-off ledges**, no usable doors, no ladders, no water, no moving geometry. Geometry is static boxes, ramps, steps and decorative non-colliding props.
- **Route timings** (target, with blade out, from spawn): Raider → A via Long ≈ 12 s; Raider → A via Catwalk ≈ 11 s; Raider → B via Bazaar ≈ 10 s; Raider → Mid Doors ≈ 3.5 s; Warden → A ≈ 4 s; Warden → B ≈ 4 s; Warden → Window ≈ 3 s. Builder validates these with the movement sim and adjusts lane lengths to hit them within ±1 s.
- **Balance checks:** every site has at least two Warden and two Raider entries; Mid connects to both sites via at least two routes; no sightline from a spawn to an enemy spawn; no spot where a player hull can get stuck; all floors reachable.

### 10.3 Look and materials (real CS:GO textures, original arrangement)

Warm sandstone and dusty stone floors (desert feel), worn plaster/sand walls with wooden doors and shutters (plaza feel), terracotta roof trims, arches and awnings (old-town feel). Palette: sand, ochre, off-white plaster, faded teal shutters, dark wood crates and rusty metal. The importer extracts the chosen local reference materials (VMT/VTF) and converts them to web textures; the map builder applies them to boxes with world-aligned UVs. Decorative props: crate stacks, market stalls, awnings, arches, a central well, balcony railings, roof silhouettes and a fixed sky backdrop. No baked lightmaps; lighting is a warm directional sun, sky/ground ambient, vertex-color AO at wall bases and cheap static prop shading.

### 10.4 Map format

`shared/map/siesta.json` is the single source of truth for both Go collision and the Three.js renderer. It contains:

- `solids`: axis-aligned boxes and ramps with `x/y/z` extents or `min`/`max`, material key, `penetrable` flag and optional carve-out surface material.
- `decals`/`props`: client-only visual items (non-colliding).
- `spawns.raiders`, `spawns.wardens`: positions and yaw.
- `bombsites.a`, `bombsites.b`: axis-aligned plant rectangles.
- `buyzones.raiders`, `buyzones.wardens`.
- `callouts`: named rectangles for HUD location text and grenade callouts.
- `lights`, `sky`, `fog`, `ambient` hints.
- `compat`: engine collision version.

Server and client both parse the same JSON; a Go test and a TypeScript test assert the JSON validates (schema + reachability).

## 11. Presentation and UI

### 11.1 HUD (DOM/CSS overlay over the WebGL canvas)

- Classic tactical HUD layout: money top-left, radar circle top-left under money (rotating with player), round timer and team scores top-center, team alive pips, kill feed top-right, health/armor bottom-left, ammo bottom-right, weapon/utility inventory along the lower right, Charge timer/bomb carrier icons as applicable.
- Radar visibility follows CS:GO's spotted-only rule: teammates, the bomb carrier, planted Charge and only enemies currently spotted by a living teammate are shown. An enemy is spotted for a team while any living teammate has unobstructed line of sight to their upper body within a 100° horizontal FOV; smoke blocks sighting. Spotted state lingers 1 s after LOS is lost. Teammates always see their own team's markers; the planted Charge is visible to both teams.
- Crosshair: static/dynamic toggle, color, gap, thickness, outline; classic green default. Scope overlay for snipers with black surround and thin crosshair; Titan scope hides most of the world.
- Buy menu (`B`): CS:GO-style category tabs (Pistols, SMGs, Rifles, Snipers, Utility, Gear) with weapon icons, names, prices, owned/affordability state, numeric hotkeys; works with mouse or keys; closes on Esc/B/buy-window end.
- Scoreboard (`Tab`), round-win banner, freeze-time prompt, plant/defuse progress bar, "you are dead" card, spectate bar, flash white/fade, damage vignette, hitmarker, low-ammo/empty prompts and location callout.
- Lobby: name field, Raiders / Auto / Wardens, Ready, player list (team, host, ready), match first-to setting for lobby host, server address text, "how to play" key list.
- Fonts: bundled open-source display/UI font; no Google Fonts/CDN requests.

### 11.2 Audio (Web Audio API, all real CS:GO WAV files)

- 3D positional audio with HRTF/panning and distance attenuation for gunfire, footsteps, grenade bounces/explosions, fire crackle, Charge beeps, plant/defuse, hit/impact sounds. 2D for own gun, reload, zoom, UI clicks, buy, round start/win/lose stingers.
- Weapon fire/reload/zoom/draw sounds mapped from reference soundscript names where possible to extracted WAVs; bullet whiz/impact sounds for near misses and surfaces.
- Distance-based muffling/reverb optional; at minimum, far gunfire is quieter and Charge beeps are audible with falloff. Volume sliders for master/effects/UI in the pause menu; `M` toggles mute.
- Voice chat is not included.

### 11.3 Visual effects and performance

- Muzzle flash (sprite + brief point light), tracers, shell casings, bullet impact puffs/decals, blood/hit puff, smoke cloud (layered sprites/volumetric billboards, CS:GO smoke sprite if available), fire pool (animated sprites + light glow), flashbang pop, explosion, Charge light blink, viewmodel kick/sway.
- Hard caps: ≤ 64 active particles for smoke/fire combined, ≤ 32 transient particles, at most 2 dynamic point lights visible at once, no real-time shadow maps by default. Render resolution scale option (Auto/75%/100%), capped devicePixelRatio.
- Target: 60 fps at 1920×1080 on integrated graphics (Intel Iris Xe/UHD-class) at default settings; 120 fps on discrete GPUs uncapped optional. WebGL2 required; show a clear error page if unavailable.

## 12. Technical architecture

### 12.1 Stack

- **Server:** Go 1.27, standard `net/http` + `embed`; WebSocket via `github.com/coder/websocket` (small dependency). No database.
- **Client:** TypeScript + Vite + Three.js (latest stable 0.18x at build time), bundled locally; Node 26 only needed for development/build, not for hosting.
- **Asset import:** Node/TypeScript CLI (`tools/importer`) run at build time with the local reference-game root (`scripts/prepare.ps1 -SourceDir <path>`); outputs go to gitignored `generated/` and are embedded into the build. It parses VPK directories/archives, decodes VTF→WebP (DXT1/3/5/BGRA), parses the reference `items_game.txt`, extracts WAVs and viewmodel/operator model bundles, and remaps every item to Web-Strike's original id/name (for example the reference rifle prefab becomes the in-game Marauder).
- **Single executable:** `go build` embeds `generated/webroot`, `generated/assets`, `generated/data` and `shared/map/siesta.json`. Final `webstrike.exe` is the only file the host needs. Build scripts (`scripts/prepare.ps1`, `scripts/build.ps1`) run import → client build → Go tests → Go build.

### 12.2 Directory layout

```
web-strike/
  LICENSE                     # MIT, Copyright (c) 2026 maecry
  README.md                   # setup, hosting, controls, asset/licence notice
  cmd/server/main.go          # flags, HTTP, WS upgrade, embedded FS
  internal/game/              # fixed-step sim: movement, collision, weapons, grenades, bomb, round, economy
  internal/net/               # protocol codec, snapshot/input binary formats
  internal/lobby/             # WebSocket server, lobby, host, team/ready, match settings
  shared/map/siesta.json      # original map (embedded + served)
  shared/data/                # tuning.json (hand-checked values), generated weapons.json at build
  shared/testdata/            # movement vectors, snapshot fixtures
  client/                     # Vite + TS + Three.js
    src/{net,sim,prediction,render,input,hud,ui,audio,debug,vendor}/
  tools/importer/             # local reference-game asset importer (Node/TS, outputs gitignored)
  generated/                  # gitignored outputs; only .keep placeholders are committed
  docs/superpowers/{specs,plans}/
  scripts/{prepare.ps1,build.ps1}
```

### 12.3 Simulation model

- One process, one concurrent match room. 64 Hz fixed-step tick (`tick = 1/64 s`). Order per tick: apply queued inputs → player movement/collision (including bomb movement lock) → weapons (draw/fire/reload/zoom/switch) → grenades/Charge projectiles → effects/damage → round state/economy → emit snapshot.
- Server-authoritative for all gameplay state. Clients send inputs only; no client hit claims. History ring buffer (1 s) of player transforms for lag-compensated hitscan; rewind limited to 200 ms.
- Snapshots: compact binary at 64 Hz containing tick, acked input seq, scores/timers/money? (per-client fields can be unicast), all player transforms (position, velocity, yaw, pitch, flags, health? health per team/player), weapon/ammo/zoom state, active grenades/fires/smokes, bomb state, events queue. Inputs are small binary frames at 64 Hz. Lobby/buy/chat-like metadata use JSON messages. Use reliable ordered WebSocket delivery; sequence/tick numbers discard stale data. No delta compression required at 10 players (measure; add if frames exceed budget).
- Client-side prediction mirrors movement/collision only, replays unacknowledged inputs on authoritative correction, smooths small errors over ~100 ms, and interpolates remote entities at t − 100 ms. Shots/effects are predicted locally cosmetically; tracers use server-confirmed impact for other players.
- Tick/network budget: 64 Hz; expected snapshot < 2 KB; WebSocket frames batched per tick (one snapshot per tick, inputs coalesced up to 2 per tick to survive jitter).

### 12.4 Protocol outline

- Text JSON messages. Client→server: `hello`, `team` (`raiders`/`wardens`), `ready`, `setting` (`firstTo`), `buy`, `sell`. Server→client: `welcome` (player id, protocol 1, tick rate 64, host flag), `lobby` (host, firstTo, phase, round, scores, players with team/ready), `notice`, `error`.
- Binary messages: client inputs are 24-byte little-endian frames (`seq u32, tick u32, buttons u32, yaw f32, pitch f32, forward i8, side i8, slot u8, pad`); server snapshots are versioned binary frames (magic `WSS1`) carrying tick, acked sequence, phase timers, scores, all player states (position, velocity, yaw/pitch, flags, health, armor, ammo, weapon id, K/D/A, duck/stamina), per-recipient private state, projectiles, smokes, fires, bomb state, per-recipient spotted enemies and batched events.
- All numeric gameplay values use little-endian fixed types. Protocol version handshake; mismatched clients get a "refresh the page / rebuild" message.

### 12.5 Server lifecycle and networking

- Flags: `-addr :8080` default, `-seed 1` optional. First-to is a lobby setting (5, 8 default or 13). Prints local + LAN IPv4 URLs on startup. Binds on all interfaces (`0.0.0.0`/`::`). Uses one port for HTTP and WebSocket upgrade. No TLS (LAN); WebSocket accepts `ws://` and same-origin.
- Routes: `/` static client from embedded `generated/webroot`, `/api/health`, `/api/map`, `/api/weapons`, `/api/manifest`, `/ws`; no external URLs and no other filesystem access. Unknown paths return 404.
- Only the lobby host may change match settings; host passes to the next connected player if they leave. If a non-host tries, the server rejects with a notice shown in lobby. Joining auto-balances to the smaller team (tie → Raiders); team changes are allowed in lobby only while that team has fewer than 5 players.
- Graceful handling of full server (10 players → clear "server full" error and close), duplicate names (auto-suffix), unsupported browser (no WebGL2 → static message), missing generated assets (server refuses to start and prints the exact `prepare.ps1` command). Malformed JSON, wrong-size binary frames and spam are ignored or rate-limited without crashing the tick loop.

### 12.6 Asset import pipeline

`scripts/prepare.ps1 -SourceDir <local reference installation>` (called by `scripts/build.ps1`; re-run when the source install or the roster changes) runs the importer and builds the client into `generated/webroot`:

1. Validate the local source root (`scripts/items/items_game.txt`, `pak01_dir.vpk`). Fail with an actionable message if missing. The tool never downloads anything.
2. Parse the reference KeyValues item file; map every original Web-Strike item id to its reference prefab/model through `tools/importer/src/roster.ts`. Extract v1 weapons/gear/grenade items into `generated/data/weapons.json` with original ids, original display names and provenance of each field (imported vs hand-tuned in `shared/data/tuning.json`). Mandatory missing attributes fail loudly with item id and field.
3. Extract only the VPK entries listed by the game's manifest (viewmodels, operator models, materials/textures, weapon sounds, icons, SFX) into `generated/assets/local/...`; never extract the whole VPK.
4. Decode textures (VTF → WebP), copy/convert audio, and load real MDL/VVD/VTX + VMT/VTF models through a vendored MIT Source 1 loader (or convert to GLB if that proves more robust). Validate every model/material/icon/sound referenced by the manifest exists; unresolved required assets fail the import.
5. Emit `generated/assets/manifest.json` (materials for the map keys, operators, generated FX sprites, SFX, file hashes/sizes), `generated/data/weapons.json` and `generated/data/import-report.json`.
6. **Vertical slice first:** prove the Marauder viewmodel + fire sound + icon + texture and both faction operator models end-to-end in the browser before converting the rest of the roster. This proof is the go/no-go gate.

Model conversion notes: reference viewmodel MDL/VVD/VTX files can be processed by a small custom converter or an existing open-source Source 1 loader; bind-pose static conversion is acceptable for viewmodels (procedural animation), while operator models retain skeleton/skin weights where the converter allows it so limbs can be posed procedurally. If an operator rig cannot be preserved, the importer may bake a natural neutral standing pose (for example from the model's idle sequence) into a static mesh used with whole-body procedural lean/bob/crouch; a T-pose, missing enemy model or generic placeholder is a build-failing error. Every required weapon viewmodel, HUD icon, fire sound and SFX is a hard gate: the importer fails visibly for that asset rather than silently substituting a placeholder.

### 12.7 Security and data handling

- LAN-only trust model: no accounts, no secrets, no persistence. Still validate every client message (sizes, ranges, sequence, origin); rate-limit inputs; ignore malformed binary frames without crashing the server. Cap player count at 10; cap name length 24 display chars; strip control characters; escape player names with `textContent`.
- Serve only embedded files; no arbitrary filesystem paths from HTTP. Each recipient's snapshot contains only the spotted-enemy set for their own team, so a modified client cannot learn hidden enemy positions from another team's data.
- Generated reference-game assets remain gitignored and are not covered by the project's MIT license.

### 12.8 Open-source and licensing

- **Repository:** `https://github.com/maecry/web-strike`, default branch `main`; remote `origin` points there.
- **License:** root `LICENSE` is MIT, `Copyright (c) 2026 maecry`. The MIT license covers Web-Strike's source code, docs, map data and generated FX sprites. Locally extracted reference-game assets are third-party content, are never committed, and are not licensed by this project.
- **Git authorship:** local repo config `user.name "maecry"`, `user.email "maecry@users.noreply.github.com"`; every commit is authored/committed as maecry with no `Co-Authored-By` trailer or other co-author attribution.
- **Naming:** all game-facing names are original: factions Raiders/Wardens, map `siesta`, and items `blade, sparrow, hush, rook, hammer, wasp, veil, jackal, lynx, marauder, sentinel, wraith, kestrel, titan, frag, flashbang, smoke, firebomb, incendiary, charge, vest, vest_helmet, defuse_kit`. Reference-game filenames/prefabs appear only inside the local importer as functional mappings.
- **README notice:** "Web-Strike is an independent open-source project, not affiliated with or endorsed by Valve. No game assets are included; the optional local importer reads files from a user-supplied installation and keeps the output out of version control." README also shows the MIT license and asset-handling rules.
- **Pre-push check:** `git status --short` and `git ls-files generated` show no generated reference assets staged or tracked before pushing.

## 13. Map/data validation and testing

- **Shared movement vectors:** a JSON fixture of movement scenarios (run, walk, crouch, counter-strafe stop, jump apex, air-strafe arc, ramp/step, crouch-uncrouch blocked by ceiling, landing stamina) with expected positions from the Go reference implementation; TS prediction tests replay the same fixture and assert equality within tiny tolerance.
- **Go unit tests:** damage/armor/headshot/falloff math; economy rewards and loss ladder; buy validation; round-state machine and halftime swap; bomb timer/defuse; grenade fuse, bounce, smoke LOS blocking, fire ticks, flash scaling; hitbox/rewind lag compensation; penetration limits; protocol round-trip.
- **Map tests:** schema validation; spawn points outside solids and on floor; flood-fill reachability from every spawn to both bomb sites, buy zones and callouts using a 32×32×72 hull sample; route timing checks (§10.2); every penetrable surface flagged deliberately; no solid overlapping a spawn.
- **Integration tests:** headless fake WS clients run through connect → lobby → ready → live round → buy → kill → plant → defuse/explode → halftime → match end; verify snapshots and per-client state.
- **Browser E2E (Playwright):** two real browser contexts join `http://localhost:PORT`, enter lobby, start match, move with keyboard/mouse, open buy menu, fire, verify HUD updates; one window plants, the other defuses; smoke hides an enemy; flash overlay appears; screenshots for visual check. 
- **Manual LAN smoke test:** host on one PC, second PC opens LAN URL, plays one full round and one round with utility. Required before "done".
- **Performance check:** measure frame time in Chrome on an integrated-GPU machine if available, otherwise report measured numbers on this machine + the render budget, and keep within §11.3 caps.

## 14. Acceptance criteria (v1)

1. `LICENSE` is MIT (`Copyright (c) 2026 maecry`), the repo has no tracked generated/reference assets, and every commit is authored/committed as `maecry` with no co-author trailer; `scripts/build.ps1` produces one `webstrike.exe`; running it on a clean LAN host with no internet serves the game and prints a working URL.
2. Two browser clients on different machines join via LAN URL, pick Raiders/Wardens, Ready, and complete a match through halftime to a winner without using the internet.
3. Movement passes the shared vector suite: 260/0.52/0.34 speed behavior, counter-strafing, jump apex (~302 impulse, g 800), air-strafing, crouch/uncrouch headroom, step-up, stamina, weapon speed modifiers.
4. All 14 guns in §8.1 can be bought (team rules enforced), fired, reloaded, switched and kill; headshots, armor, damage falloff, penetration and recoil/spread behave per spec; extracted reference fire sounds play; viewmodels show real reference weapon geometry under original names.
5. Frag Grenade, Flashbang, Smoke Grenade, Firebomb/Incendiary and Charge work per §9, including smoke blocking enemy visibility, smoke extinguishing fire, flash scaling by view angle/LOS, fire damage over time, bomb plant/defuse/explosion.
6. `siesta` loads from `shared/map/siesta.json`; all three lanes/sites, both spawns, buy zones, callouts and routes work; route timings pass; radar matches the layout; visuals use extracted reference textures with the intended desert/plaza/old-town feel and original item/faction names in every game-facing surface.
7. HUD, radar, buy menu, scoreboard, kill feed, round banners, score/eco state, spectating and audio work; no console errors during a full match.
8. Measured performance is within budget on the dev machine; map + assets compressed initial download ≤ 40 MB (or documented reason); 10-player headless load test keeps tick at 64 Hz without drift.

## 15. Builder calls left open

These are intentionally left to the builder, within the constraints above:

- Exact WebSocket/binary encoding details, snapshot field packing and whether delta compression is needed after measuring.
- Exact converter implementation for MDL/VVD/VTX/VMT/VTF → web assets (custom, vendored loader, or existing open-source tool); vertical-slice Marauder validation is the gate.
- Which specific CS:GO materials/textures are chosen for each surface, as long as the palette and three-map blend hold.
- Exact wall/cover dimensions and prop placement within the §10.2 zones, as long as routes, timings, cover counts and reachability tests pass.
- Fonts, particle sprite design, UI polish and audio mix, within "CS:GO-like, offline, lightweight".
- Test frameworks and fixture formats.

## 16. Future work (not v1)

More weapons (shotguns, MGs, remaining pistols/rifles), bots for 1-player warm-up, more original maps, team damage/reflection, voice/radio commands, match history/stats, multiple simultaneous rooms, overtime, full skeletal player animations, additional map skins/callout voice lines.
