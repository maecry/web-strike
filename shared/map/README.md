# `siesta` map

`siesta.json` is the single source of truth for both Go collision (`internal/game`)
and the Three.js renderer. It is an original three-lane bomb map: Raider spawn
south, Warden spawn north, B site north-west, A site north-east on a raised
plateau, and Mid between them.

Coordinates are Source/Hammer units (1 u = 0.0254 m): **x** east, **y** up,
**z** south. Playable footprint is roughly 3,150 x 3,700 u.

## Top-level schema

| Key | Meaning |
|---|---|
| `version` | Schema version (`1`). |
| `name` | `siesta`. |
| `solids` | Collidable geometry (see below). |
| `props` | Client-only decorative items `{kind, name, min:[x,y,z], max:[x,y,z], material}`; never collide. |
| `spawns.raiders`, `spawns.wardens` | 5 entries each: `{pos:{x,y,z}, yaw}` in degrees. Yaw 0 faces north (-Z); 180 faces south (+Z). |
| `bombsites.a`, `bombsites.b` | Plant rectangles `{minx, maxx, minz, maxz}`. |
| `buyzones.raiders`, `buyzones.wardens` | Buy rectangles; spawn rooms only. |
| `callouts` | `{name, rect:{minx, maxx, minz, maxz}}` for HUD location text and radar/grenade callouts. Specific callouts are listed first (`Center Crates`, `Long Doors`, `Window`, `Ticket`, `Market`) so first-match lookup resolves overlapping rectangles; the base callouts follow. |

### Solids

Each solid is `{id, kind, min:{x,y,z}, max:{x,y,z}, axis, ymin, ymax, material, penetrable, thickness, name}`.

- `kind: "box"` — axis-aligned box `min..max`. Floors are boxes whose top face (`max.y`)
  is the walkable surface; floor boxes are padded 16 u in x/z so their edges tuck under
  the wall faces. Boundary walls are 128-192 u thick (in x or z) and span `y = -128..400`;
  where a wall wraps a corner or fills a narrow gap between lanes, separate 128 u wall
  boxes overlap. Manual solids are doors, penetrable plaster (16–48 u), crate/shop cover,
  the Well, Firebox, stone blocks and the two Bazaar arch piers (local 50×40 u cover,
  not boundary walls).
- `kind: "ramp"` — footprint `min.x..max.x` × `min.z..max.z`; the surface height is
  linear along `axis` (`"x"` or `"z"`): `ymin` at the minimum axis edge, `ymax` at
  the maximum axis edge. Ramps always connect grade (`0`) to an elevated floor.
- `penetrable` + `thickness` mark thin wooden doors/crates and plaster surfaces bullets
  can pass through. `material` is one of the importer's map material keys:
  `sand_floor, cobble_floor, sand_wall, plaster_wall, stone_wall, terracotta,
  wood_door, wood_crate, metal, shutter, dark_stone, awning`.

Collision rules: ray casts return the nearest positive hit (origin inside a box → `t = 0`);
hull overlap treats boxes rising ≤ 18 u (step height) above the feet as climbable
and ramps as terrain. Wall faces are emitted along every walkable-cell edge facing
non-walkable space, so every route is enclosed and every shared edge (passage) stays open.
Wire keys for vectors and rectangles are lowercase: `{x,y,z}` and `{minx,maxx,minz,maxz}`.

## Elevations

Only two height changes exist:

- **Pit** on Rambla (Long A): floor `y = -24`, ramped down/up on both ends.
- **A plateau** (A site): floor `y = +24`, reached by three ramps — Catwalk ramp
  (south), Ticket ramp (north, from Warden spawn) and Rambla ramp (east).

Every other walkable floor (Raider Spawn, Warden Spawn, Mid Plaza, Mid North, Mid Doors,
Window room, Connector, B Link, B Site, Bazaar, Market, Catwalk, Ticket corridor,
Long Doors, Rambla flats) is at `y = 0`. The Window room is at grade with a wall gap
overlooking Mid. The Balcony is a decorative `props` item above A.

## Lane tuning (route timings)

The Raider half is compacted so blade-out route times match §10.2: Raider spawns sit
at z 1330–1420 and the Raider Spawn floor extends to z 1200. Connector floors:
Raider West z 900–1300, Raider East z 800–1400, Long Doors floor z 800–1200 with
Rambla South widened to x 1100–1550, B Doors floor z 700–1050, Bazaar South z 0–700
and Bazaar North widened to x −1600…−1250. Bazaar Arch Two piers sit at
x −1540…−1490 and x −1270…−1220 (z −260…−220) so a straight center lane clears both
arches. Callout rectangles are unchanged. `route_test.go` steers the sim through each
lane and asserts the target times within ±1 s plus hull clearance along every segment.

## Zones and callouts

| Callout / zone | x range | z range | Notes |
|---|---|---|---|
| Raider Spawn | -450…450 | 1300…1900 | Buy zone; exits west (B Doors), north (Mid Doors), east (Long Doors). |
| Warden Spawn | -500…500 | -1800…-1250 | Buy zone; exits west (Market), south-east (Ticket), south (Window door). |
| B Doors | -1500…-1150 | 900…1250 | Choke from Raider spawn to Bazaar. |
| Bazaar | -1600…-1050 | -650…950 | Curved L lane: south leg, bend, north leg, two stone arches, crate nook. |
| B Site | -1600…-800 | -1500…-700 | Floor y=0; central Well, stall counter, crates. |
| Market | -1000…-550 | -1450…-950 | Warden spawn → B site shop route. |
| B Link | -800…-300 | -500…-100 | Underpass from Mid Plaza west, north to Connector/B site. |
| Mid Plaza | -300…300 | -350…700 | Main mid lane with two crates. |
| Mid Doors | -250…250 | 700…950 | Two penetrable wooden door slabs with a 100 u centre gap. |
| Mid North / Connector | -300…300 | -1000…-350 | Open mid top; window wall on the north edge. |
| Window | -100…350 | -1350…-1000 | At-grade room, 180 u window gap overlooking Mid North, door gap to Warden spawn. |
| Catwalk | 300…900 | -500…-100 | At-grade L from Mid Plaza east; ramp up to A plateau. |
| Ticket | 450…950 | -1600…-950 | Corridor from Warden spawn plus ramp up to A plateau. |
| A Site / Center Crates | 700…1500 | -1500…-700 | Plateau y=+24; Center Crates, Firebox, stone/crate cover. |
| Rambla (Long A) | 1050…1600 | -650…1250 | Long lane; Pit (-24) at z=100…450; ramp up to A plateau. |
| Long Doors | 1100…1550 | 950…1250 | Hall/choke from Raider spawn east to Rambla. |

Bombsites: `a` = x 900…1400, z -1400…-800; `b` = x -1500…-900, z -1400…-800.

## Validation

`go test ./internal/game` proves: map loads and validates, all 10 spawns are clear and
on a floor, every required callout has a cell reachable from both spawn teams on a
32 u walkable grid (hull width 32, step ≤ 18 u), the only non-zero walkable
surfaces are the Pit (-24) and the A plateau (+24) with ramp heights in between, and
the seven blade-speed routes hit their target times within ±1 s with clear hull
segments.
