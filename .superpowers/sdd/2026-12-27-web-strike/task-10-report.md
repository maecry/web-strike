# Task 10 Report — Snapshots, binary protocol, WebSocket server and lobby

**Status:** DONE_WITH_CONCERNS (all brief tests and existing suites green; `-race` not runnable here: cgo/gcc unavailable, same as Tasks 8/9)
**Commit:** `f120b24 feat: add snapshots websocket protocol and lobby server` (branch `task-10-net`, base `e8be989`, author `maecry <maecry@users.noreply.github.com>`, plain message, no co-author trailer)
**Worktree:** `G:\Projects\web-strike-t10`

## Files changed

- New: `internal/game/snapshot.go`, `internal/game/snapshot_test.go`
- New: `internal/net/protocol.go`, `internal/net/protocol_test.go`, `internal/net/testdata/snapshot_v1.{bin,json}`
- New: `shared/testdata/snapshot_v1.{bin,json}` (byte-identical copies of the net fixtures; 680 B binary, 6250 B JSON)
- New: `internal/lobby/server.go`, `internal/lobby/server_test.go`
- Modified: `cmd/server/main.go`, `embed.go`, `embed_test.go`, `go.mod` (`github.com/coder/websocket v1.8.17` now direct; `go.sum` unchanged), `internal/game/sim.go` (**2 lines**: `lastEvents []Event` field + `s.lastEvents = evs` before `Step` returns — needed because `BuildSnapshot(self)` has no events argument and events are produced by `Step`). No other existing `internal/game` file touched, so Task 9's grenade fix (grenade/weapon/utility.go) cherry-picks without overlap.

---

# WIRE PROTOCOL SPEC (for Task 11 — mirror byte-for-byte)

Fixtures: `shared/testdata/snapshot_v1.bin` + `snapshot_v1.json`. Regenerate with `$env:UPDATE_FIXTURES='1'; go test ./internal/net -run TestSnapshotFixture; Remove-Item Env:UPDATE_FIXTURES` (writes both `internal/net/testdata` and `shared/testdata`). All multi-byte numbers are **little-endian**. Types used below:

- `u8/i8`, `u16/i16`, `u32/i32`, `f32` (IEEE-754 single), `f64` (IEEE-754 double).
- `bool` = `u8` `0`/`1`.
- `str` = `u16` byte length + UTF-8 bytes (no NUL). Max 65535 bytes.
- `vec3` = `x f32, y f32, z f32` (Hammer units; Go `Vec3` is float64 internally and is narrowed to f32 on the wire; decoded value is the f32 widened to double).
- "count" = number of following records (see widths below). Zero count = empty list.

## 1. Binary client→server frame: Input (exactly 24 bytes)

| offset | size | type | field |
|---|---|---|---|
| 0 | 4 | u32 | `seq` |
| 4 | 4 | u32 | `tick` (client's last received server tick; lag-comp view tick, 0 = none) |
| 8 | 4 | u32 | `buttons` (bitmask below) |
| 12 | 4 | f32 | `yaw` (degrees; yaw 0 faces −Z, positive turns left) |
| 16 | 4 | f32 | `pitch` (degrees, positive looks up) |
| 20 | 1 | i8 | `forward` (−1/0/1) |
| 21 | 1 | i8 | `side` (−1/0/1) |
| 22 | 1 | u8 | `slot` (0 = no change, 1..5 slot select) |
| 23 | 1 | u8 | pad (0) |

`buttons` bits: 0 jump, 1 duck, 2 walk, 3 fire, 4 alt, 5 reload, 6 use, 7 cycle-grenade, 8 last-weapon, 9 drop.
Any binary frame whose length ≠ 24 is ignored (no notice, no disconnect). Duplicate/stale `seq` (`seq != 0 && int32(seq - maxSeq) <= 0`) is ignored; `seq == 0` bypasses the ordering check.

## 2. Binary server→client frame: Snapshot

Header: magic 4 bytes `"WSS1"` (`57 53 53 31`), `version u8 = 1`. Decoder rejects wrong magic (`ErrBadMagic`), wrong version (`ErrBadVersion`), truncation (`ErrTruncated`), trailing bytes (`ErrTrailingData`). Fields follow **in this exact order**:

### 2.1 Snapshot header + `You`

| # | type | field | notes |
|---|---|---|---|
| 1 | u32 | tick | sim tick (64 Hz clock, starts at 1) |
| 2 | u32 | ackSeq | latest input `seq` drained for this recipient (0 if none) |
| 3 | u32 | self | recipient's `PlayerID` |
| 4 | u8 | phase | 0 lobby, 1 freeze, 2 live, 3 round-end, 4 halftime, 5 match-end |
| 5 | f64 | phaseEndsAt | **sim-clock seconds** = `endTick / 64`; 0 in lobby. remaining = `max(0, phaseEndsAt - tick/64)` |
| 6 | u16 | round | 0 in lobby, else 1-based round number |
| 7 | u16 | scoreRaiders | |
| 8 | u16 | scoreWardens | |
| 9 | u8 | firstTo | 5, 8 or 13 |
| 10a | i32 | you.money | |
| 10b | str | you.primary | weapon id or "" |
| 10c | str | you.secondary | weapon id (defaults: raiders `sparrow`, wardens `hush`) |
| 10d | 5×u8 | you.grenades | fixed order `[frag, flashbang, smoke, firebomb, incendiary]` counts |
| 10e | bool | you.hasBomb | carries Charge |
| 10f | bool | you.defuseKit | |
| 10g | u8 | you.ownedSlots | bitmask: bit0 primary, bit1 secondary, bit2 blade, bit3 any grenade, bit4 Charge |

### 2.2 `players` — `u8 count`, then `count` × PlayerState (sorted ascending id, **all** players living and dead, max 10)

| type | field | notes |
|---|---|---|
| u32 | id | |
| u8 | team | 1 raiders, 2 wardens |
| vec3 | pos | feet position |
| vec3 | vel | units/s |
| bool | onGround | mirrors flags bit1 |
| f32 | duckFrac | 0 standing .. 1 crouched |
| f32 | stamina | 0..80 |
| f32 | yaw | degrees |
| f32 | pitch | degrees |
| u8 | flags | bit0 alive, bit1 onGround, bit2 ducking (duck held or duckFrac > 0), bit3 scoped, bit4 silenced |
| u16 | health | 0..100 (0 for dead/spectator) |
| u16 | armor | 0..100 |
| bool | helmet | |
| u8 | activeSlot | 1 primary, 2 secondary, 3 blade, 4 grenade, 5 Charge |
| str | weaponId | active weapon id; in slot 4 the selected grenade id; in slot 5 `"charge"`; "" if none |
| u16 | ammo | active weapon magazine (0 for grenade/Charge) |
| u16 | reserve | active weapon reserve |
| u8 | zoomLevel | 0 = not zoomed, 1..N zoom step |

### 2.3 `projectiles` — `u16 count`, then `count` ×:

`id u32, kind str (frag|flashbang|smoke|firebomb|incendiary), pos vec3, vel vec3, owner u32, startTick u32, endTick u32, radius f32, grounded bool, resting bool`

### 2.4 `smokes` — `u16 count`, then `count` ×:

`id u32, pos vec3, radius f32, owner u32, startTick u32, endTick u32`

### 2.5 `fires` — `u16 count`, then `count` ×:

`id u32, kind str (firebomb|incendiary), pos vec3, radius f32, owner u32, startTick u32, endTick u32, nextDamageTick u32`

(All `startTick/endTick/nextDamageTick/explodeTick/...` are absolute sim ticks; remaining = `endTick - snapshot.tick`. Utilities have NO per-recipient filtering; late joiners see the same absolute timers.)

### 2.6 `bomb`:

`carrier u32, planted bool, pos vec3, plantTick u32, explodeTick u32, defuser u32, defuseEndTick u32, plantProgress f32, defuseProgress f32`

- `carrier`: PlayerID while carried, else 0.
- `planted`: true only while the Charge is planted and ticking (phase == planted). Defused/exploded both report `planted=false` (pos/plantTick/explodeTick still filled during the round-end banner).
- **Dropped Charge** = `planted=false && carrier==0 && pos != {0,0,0}` (also announced by `bomb-drop` event). Carried = `carrier!=0 && planted==false`.
- `plantTick/explodeTick`: valid when planted (and while defused/exploded banner); `explodeTick = plantTick + 2560` (40 s × 64). 0 otherwise.
- `defuser`: PlayerID currently defusing (0 none). `defuseEndTick`: absolute tick the defuse would complete (0 if nobody defusing). `defuseProgress`: `elapsedDefuseTicks / totalDefuseTicks` (0..1, total 640 or 320 with kit), 0 otherwise. `plantProgress`: `plantTicks / 205` (0..1) while planting, else 0.

### 2.7 `spotted` — `u8 count`, then `count` × `u32` PlayerID

Enemy IDs spotted for **self's team** (sorted ascending). Own-team teammates are never listed; dead/disconnected players are never listed.

### 2.8 `events` — `u16 count`, then `count` × Event record

Each event = `type u8` + `mask u16` + only the fields whose mask bit is set, **in bit order**. The encoder sets a bit iff the field is non-zero (so decoding produces exactly the original struct; empty fields default to 0/""/false):

| bit | mask | field | type |
|---|---|---|---|
| 0 | 0x0001 | actor | u32 PlayerID |
| 1 | 0x0002 | target | u32 PlayerID |
| 2 | 0x0004 | pos | vec3 |
| 3 | 0x0008 | pos2 | vec3 |
| 4 | 0x0010 | weapon | str |
| 5 | 0x0020 | value | i32 |
| 6 | 0x0040 | flags | u8 |
| 7 | 0x0080 | dir | vec3 |
| 8 | 0x0100 | group | u8 (0 chest, 1 head, 2 stomach, 3 legs) |
| 9 | 0x0200 | radius | f32 |

**Event type ids** (u8; kebab names are the JSON fixture strings):

| id | name | id | name | id | name |
|---|---|---|---|---|---|
| 0 | shot | 12 | jumped | 24 | defused |
| 1 | impact | 13 | grenade-thrown | 25 | bomb-pickup |
| 2 | dry-fire | 14 | grenade-bounce | 26 | bomb-drop |
| 3 | reload-start | 15 | explosion | 27 | round-start |
| 4 | reload-end | 16 | flash | 28 | round-end |
| 5 | switch | 17 | smoke-bloom | 29 | match-end |
| 6 | zoom | 18 | smoke-end | 30 | buy |
| 7 | hit-confirm | 19 | fire-start | 31 | sell |
| 8 | damage | 20 | fire-end | 32 | pickup |
| 9 | kill | 21 | plant-start | 33 | drop |
| 10 | footstep | 22 | planted | | |
| 11 | landed | 23 | defuse-start | | |

**Event `flags` bits:** bit0 headshot (EvShot/EvDamage/EvKill), bit1 silenced (EvShot, EvSwitch on silencer toggle), bit2 underhand (EvGrenadeThrown underhand only).
**Generic field meanings:** `actor` thrower/shooter/owner; `target` victim/viewer; `pos` origin/impact/detonation/feet; `pos2` hit point or bounce normal; `dir` aim/throw direction or post-bounce velocity; `weapon` weapon/grenade/item id; `value` damage/health damage, kill reward, money, team (1/2), zoom level, projectile/smoke/fire id, blind ticks (EvFlash), burst on/off (EvSwitch); `group` hit region (EvShot/EvHitConfirm); `radius` effect radius (EvExplosion frag 350, EvFlash 1024, EvSmoke* 144, EvFire* 150; 0 on Charge explosion). All events produced by a tick are sent to **every** client in that tick's snapshot (the same list for all recipients). Events queue from `Buy`/`Sell`/`RemovePlayer` are delivered on the next tick's snapshot.

## 3. JSON fixture shape (`snapshot_v1.json`) — lowerCamelCase mirror of Snapshot

Top-level keys in order: `tick, ackSeq, self, phase, phaseEndsAt, round, scoreRaiders, scoreWardens, firstTo, you, players, projectiles, smokes, fires, bomb, spotted, events`.

- `tick,ackSeq,self,round,firstTo,scoreRaiders,scoreWardens` — numbers.
- `phase` — string: `"lobby" | "freeze" | "live" | "round-end" | "halftime" | "match-end"` (note the hyphen in `round-end`, `match-end`).
- `phaseEndsAt` — number (f64, sim-clock seconds; see 2.1).
- `you` — `{money, primary, secondary, grenades:[5 numbers in frag,flashbang,smoke,firebomb,incendiary order], hasBomb:bool, defuseKit:bool, ownedSlots:number(bitmask 0..31)}`.
- `players[]` — `{id:number, team:"raiders"|"wardens", pos:{x,y,z}, vel:{x,y,z}, onGround:bool, duckFrac:number, stamina:number, yaw:number, pitch:number, flags:number, health:number, armor:number, helmet:bool, activeSlot:number, weaponId:string, ammo:number, reserve:number, zoomLevel:number}`. `players[].flags` same bits as binary (1 alive, 2 onGround, 4 ducking, 8 scoped, 16 silenced).
- `projectiles[]` — `{id, kind, pos, vel, owner, startTick, endTick, radius, grounded, resting}`.
- `smokes[]` — `{id, pos, radius, owner, startTick, endTick}`.
- `fires[]` — `{id, kind, pos, radius, owner, startTick, endTick, nextDamageTick}`.
- `bomb` — `{carrier, planted:bool, pos, plantTick, explodeTick, defuser, defuseEndTick, plantProgress, defuseProgress}`.
- `spotted` — array of numbers (enemy PlayerIDs).
- `events[]` — **always all 11 keys**, in this order: `{type:string (kebab name from table in 2.8), actor:number, target:number, pos:{x,y,z}, pos2:{x,y,z}, weapon:string, value:number, flags:number, dir:{x,y,z}, group:"chest"|"head"|"stomach"|"legs", radius:number}`. Omitted binary fields appear as their zero value (`0`, `""`, `{x:0,y:0,z:0}`, `"chest"`).

**Float exactness:** every f32 on the wire is represented in JSON as the exact double value `float64(float32(x))` (Go `json.Marshal` of that double). In TypeScript, `DataView.getFloat32(off, true)` returns that same double, so `decoded` deep-equals `JSON.parse(snapshot_v1.json)` for numbers. The fixture uses dyadic values (multiples of 0.25 etc.) so they are clean. Fixture contents: 2 players, 1 projectile, 1 smoke, 1 fire, planted bomb with defuser in progress, spotted `[2]`, 9 events covering actor/target/pos/pos2/weapon/value/flags/dir/group/radius, zero-field `round-start`, value-only `round-end`. It is a codec vector, not a live sim state (e.g. `phaseEndsAt`/`tick` need not match the timer math).

---

## 4. JSON text messages (protocol 1)

Client→server:

| type | shape | effect |
|---|---|---|
| hello | `{"type":"hello","protocol":1,"name":"..."}` | join; must be first message (non-hello before hello is ignored). Only valid once per connection. |
| team | `{"type":"team","team":"raiders"\|"wardens"}` | lobby only (`SetTeam`); invalid string → notice `bad_team`; error → notice; success → lobby broadcast |
| ready | `{"type":"ready","ready":bool}` | lobby only; error → notice; success → lobby broadcast |
| setting | `{"type":"setting","firstTo":5\|8\|13}` | host only, lobby only; errors `not_host` / `lobby_only` / `bad_setting` → notice; success → lobby broadcast |
| buy | `{"type":"buy","item":"marauder"}` | sim.Buy; error → notice; success: no lobby broadcast, `EvBuy` in next snapshot, `you.money` updated in next snapshot |
| sell | `{"type":"sell","item":"marauder"}` | sim.Sell; same pattern |

Server→client:

- `welcome`: `{"type":"welcome","playerId":1,"protocol":1,"tickRate":64,"host":true}` — sent to the joining client before the lobby broadcast.
- `lobby`: `{"type":"lobby","host":1,"firstTo":8,"phase":"lobby","round":0,"scoreRaiders":0,"scoreWardens":0,"players":[{"id":1,"name":"Alice","team":"raiders","ready":false,"connected":true}]}` — `host` is the host's PlayerID (0 if nobody is host); `players` sorted by id, always `[]` never null. Broadcast to every joined client on: join, disconnect, team change, ready change, accepted setting, phase change, host change.
- `notice`: `{"type":"notice","code":"not_host","message":"not host"}` — non-fatal; connection stays open. Codes: `message_too_large`, `bad_json`, `unknown_type`, `bad_team`, `not_host`, `bad_setting`, `lobby_only`, `team_full`, `not_allowed`, `not_enough_money`, `buy_closed`, `not_in_buy_zone`, `already_owned`, `grenade_limit`, `not_owned`, `error` (fallback). `message` is the Go error text (e.g. `not allowed: unknown item "laser"`).
- `error`: `{"type":"error","message":"..."}` — fatal; written once then the socket is closed with WebSocket close code **1008** (`StatusPolicyViolation`), reason `"protocol mismatch"` or `"server full"`. Sent for `protocol != 1` (message mentions refresh/rebuild) and for the 11th connection (`server full (max 10 players)`).

Transport: one WebSocket at `GET /ws`; text frames = JSON above; binary client→server = 24-byte inputs; binary server→client = snapshots. Snapshots are sent **every tick to every joined client** in every phase (lobby/freeze/live/etc.), each recipient gets its own `self`, `you`, `spotted`, `ackSeq`. Origin: `websocket.Accept` default check — requests without `Origin` (tests, Node) pass; browsers must be same-origin with `Host` (true for localhost and LAN URLs served by the same process; no `InsecureSkipVerify`).

---

# Implementation notes

## `internal/game/snapshot.go`
- Types: `Snapshot`, `PlayerState`, `PlayerPrivate`, `BombState` (fields exactly as brief); reuses existing Task 9 `ProjectileState`, `SmokeState`, `FireState` and Task 7 `Event`.
- Constants: `PlayerFlagAlive/OnGround/Ducking/Scoped/Silenced`, `OwnedSlotPrimary/Secondary/Blade/Grenade/Charge`, `GrenadeOrder = [5]string{"frag","flashbang","smoke","firebomb","incendiary"}`.
- `(*Sim).BuildSnapshot(self PlayerID) Snapshot`: tick, Self, Phase, PhaseEndsAt (`phaseEndsAtTicks()/64`), Round, scores, FirstTo, You (money/loadout/grenades/ownedSlots), all players sorted by id (pos/vel/duck/stamina/yaw/pitch/flags/health/armor/helmet/activeSlot/weaponId/ammo/reserve/zoom), projectiles/smokes/fires copies, Bomb state, `Spotted = SpottedFor(self.Team)` (nil if self unknown), `Events = copy(s.lastEvents)`.
  - `phaseEndsAtTicks`: lobby → 0; freeze → `tick + freezeTicks - phaseTicks`; live → planted ? `tick + Bomb.TicksLeft` : `tick + roundTicks - phaseTicks`; round-end/halftime/match-end → `tick + roundEndDelayTicks - phaseTicks`; clamped ≥ tick.
  - `weaponId/ammo/reserve/zoom/scoped/silenced` come from `ActiveWeapon(p)` for slots 1–3; slot 4 uses `p.ActiveGrenade` with zero ammo; slot 5 uses `"charge"` with zero ammo.
  - Bomb derived fields: planted → `explodeTick = tick + Bomb.TicksLeft`, `plantTick = explodeTick - bombTicks`; defused keeps the frozen timer; exploded → `explodeTick = tick`, `plantTick = tick - bombTicks`; defuse end tick/progress from `Bomb.TicksLeft/DefuseTicks` and kit-dependent total (640/320); plant progress from `PlantTicks/205` while `BombCarried`.
- `(*Sim).AddJoiningPlayer(name string) PlayerID`: calls `AddPlayer(name, 0)` (auto-balanced smaller team, tie → Raiders); if `phase != PhaseLobby` it then marks the player `Alive=false, Health=0, Loadout.HasBomb=false` — a spectator revived by the next round reset (including halftime/match-end resets). In lobby it is a normal join.
- `sim.go`: `lastEvents` field + assignment in `Step` (the only return path).

## `internal/net/protocol.go` (`package net`)
- `InputSize = 24`, `SnapshotMagic = "WSS1"`, `SnapshotVersion = 1`; `EncodeInput`, `DecodeInput` (rejects any length ≠ 24 with `ErrBadInputSize`), `EncodeSnapshot`, `DecodeSnapshot` (errors: `ErrBadMagic`, `ErrBadVersion`, `ErrTruncated`, `ErrTrailingData`).
- Zero-count lists decode as `nil` so `Snapshot{}` round-trips to itself; non-empty lists are non-nil slices.
- Counts are clamped on encode (players/spotted u8; lists/events u16); the sim caps players at 10.
- Event encoding: type u8 + mask u16 + non-zero fields in bit order (see 2.8), lossless and generic for any event type (Task 15 additions need only new fields/bits or new type ids).
- Package name is `net` (aliased `proto "webstrike/internal/net"` where the stdlib `net` is also needed).

## `internal/lobby/server.go`
- `Config{FS, MapJSON, WeaponsJSON, ManifestJSON, FirstTo, Seed}` exactly as brief. `NewServer` errors on nil FS, invalid weapons JSON (`game.LoadGameData`), invalid map JSON (`game.LoadMap`/`NewWorld`). `FirstTo` other than 5/8/13 falls back to default 8; `Seed` passed to `MatchConfig.Seed`.
- Routes via Go 1.22 `ServeMux` method patterns: `GET /api/health` → 200 `{"ok":true}` (application/json; charset=utf-8); `GET /api/map|weapons|manifest` → config bytes as application/json; `GET /api/...` unknown → 404 `{"error":"not found"}` JSON; `GET /ws` upgrade; `GET /` static from `FS`. Non-GET → 405 from ServeMux. Traversal guard wraps the mux before `ServeMux` can clean/redirect: any path with a `..` segment, backslash or NUL (raw or unescaped) → 404 (JSON under `/api/`, plain otherwise). Static handler: `/` → `index.html`, every other path must be a concrete file (`fs.ValidPath`, not a directory, no trailing slash) → directories/trailing slash/unknown → 404 (no listing); files served through `http.ServeContent` (content type from extension, range support).
- `/assets/` is **not** part of the lobby server (Config is exact). `cmd/server/main.go` wraps `srv.Handler()` in a mux with `GET`-agnostic `/assets/` → `filesOnly(http.StripPrefix("/assets/", http.FileServer(http.FS(assetsFS))))` where `assetsFS = fs.Sub(webstrike.Generated, "generated/assets")`; `filesOnly` 404s trailing slash / `..` / backslash so assets never list directories. All other paths fall through to `srv.Handler()`.
- WebSocket connection: `websocket.Accept(w, r, nil)` (default same-origin policy), `SetReadLimit(1 MiB)`, reader goroutine + writer goroutine per connection, buffered write queue of 64 frames. A client is dropped when its queue is full (non-blocking enqueue) or a `Write` blocks for more than 2 s (write context timeout; coder/websocket closes the socket on expiry). Drop → cancel ctx, `CloseNow`, remove player from sim, lobby broadcast (lobby changes only if the client had joined; pre-hello connections are only closed). Write errors also trigger the same drop path. Fatal rejections enqueue an `error` frame marked `closeAfter`, the writer writes it and then performs a graceful `Close(1008, reason)`.
- Read loop per frame: rate limit first, then dispatch. Rate limit: fixed 1 s window per connection starting at its first frame, max 128 frames accepted, the rest dropped silently until the window restarts (all frames count: JSON and binary, including hello).
- Text handling: `len > 1024` → notice `message_too_large` (no disconnect, even for 10 KB names); invalid JSON → notice `bad_json`; before hello only `hello` is acted on; after join dispatch by `type` (table above); unknown type → notice `unknown_type`; `hello` after join is ignored; bad JSON shapes for known types → `bad_json`; `team` with a non-raiders/wardens string → `bad_team`; sim errors mapped via `errors.Is` to notice codes (above) with `err.Error()` as message.
- Hello: `protocol != 1` → error + close 1008; already 10 players → error `server full (max 10 players)` + close 1008; name sanitized; `AddJoiningPlayer`; welcome to joiner (`host` from sim); lobby broadcast to all.
- Name sanitization: remove all `unicode.IsControl` runes, `TrimSpace`, truncate to 24 runes, empty → `"Player"`; duplicates → suffix `" (2)"`, `" (3)"`… with the base truncated so the final name stays ≤ 24 runes. Markup characters (`<`, `>`, `&`, quotes) are kept verbatim as data; `encoding/json` HTML-escapes them on the wire and the TS client must escape on render.
- Binary handling: length ≠ 24 ignored; decode error ignored; pre-hello ignored; stale/duplicate seq ignored; otherwise stored as the client's single `pending` input (latest wins, coalesced), `maxSeq` updated.
- `stepOnce()` (test hook, also Run's tick body): under the mutex, for each joined client drains `pending` into `inputs[id]` and sets `ackSeq = in.Seq` (latest drained input, even if the sim ignores it in lobby/freeze or when dead — client prediction resets on ack); `sim.Step(inputs)`; if phase or host changed → lobby broadcast; then for each client `BuildSnapshot(id)` + `AckSeq = ackSeq` → `EncodeSnapshot` → enqueue binary frame; clients whose enqueue fails are dropped after the loop. Errors are logged only (Run wraps the tick in a panic guard that logs).
- `Run(ctx)`: `time.NewTicker(time.Second/64)` → `stepOnce()` each tick; on `ctx.Done()` closes every connection (marked closed, joined flags cleared, `CloseNow`) and returns `nil`. New `/ws` upgrades after shutdown are closed immediately. A nil `logf` is fine.
- Ordering notes: `lobby` is always broadcast before the snapshot of the tick that changed the phase; on disconnect, `sim.RemovePlayer` queues `EvBombDrop`, which appears in the next tick's snapshot Events, and the lobby broadcast goes out immediately from the drop path.

## `cmd/server/main.go`, `embed.go`, `embed_test.go`
- `embed.go`: added `ValidateGenerated(fsys fs.FS) error` — checks `generated/webroot/index.html` exists and is not a placeholder (empty, non-HTML, or containing the old `WEB-STRIKE booting` / `build the client into generated/webroot` text) and that `generated/data/weapons.json` and `generated/assets/manifest.json` exist; errors name the offending file. `embed_test.go` adds `TestValidateGenerated` (valid MapFS, 3 placeholder variants, each missing file).
- `cmd/server/main.go`: flags `-addr :8080`, `-seed 1`. Startup: `ValidateGenerated(webstrike.Generated)`; on failure prints `missing generated assets: <reason>` plus the exact fix `powershell -ExecutionPolicy Bypass -File scripts/prepare.ps1 -SourceDir "<SOURCE_GAME_DIR>"` and `PowerShell 7: pwsh -File scripts/prepare.ps1 -SourceDir "<SOURCE_GAME_DIR>"` to stderr and exits 1. Loads weapons/manifest from the embedded FS, webroot/assets via `fs.Sub`, builds `lobby.Server` (`FirstTo: 8`, `Seed: *seed`), wraps the handler with the `/assets/` mount, `net.Listen` (so the real port is known for `:0`/`:8080`), `http.Server` with `ReadHeaderTimeout: 10s`, `IdleTimeout: 120s` (no `WriteTimeout` so hijacked WebSockets are unaffected). Prints `Local: http://localhost:<port>` and one `LAN: http://<ip>:<port>` per non-loopback IPv4 on an up, non-loopback interface (link-local 169.254 skipped). Runs `srv.Run(ctx)` until SIGINT/SIGTERM (`signal.NotifyContext`), then `http.Server.Shutdown` with a 5 s timeout.
- `go.mod`: `github.com/coder/websocket v1.8.17` moved from indirect to direct via `go mod tidy`; `go.sum` unchanged.

---

# Tests and results

New tests (all from the brief):
- `internal/game/snapshot_test.go`: `TestBuildSnapshotPlayerStateAndSpotted` (header, phaseEndsAt, You/ownedSlots/grenade order, player fields, duck/scoped/silenced flags, per-recipient spotted, dead player kept with alive bit cleared and no spot), `TestBuildSnapshotTimersBombAndUtility` (freeze/live phaseEndsAt, planting progress, planted tick + explode tick + phaseEndsAt, defuser/defuseEndTick/defuseProgress, late-joiner absolute utility timers and all players), `TestAddJoiningPlayerSpectatesUntilNextRound` (lobby join normal; mid-round join → smaller team, dead spectator, Buy → `ErrBuyClosed`; revived with 100 hp at next round).
- `internal/net/protocol_test.go`: `TestInputRoundTrip` (4 cases incl. negative axes/button bits/slot 5/decimals, pinned 24-byte layout bytes, wrong lengths 0/1/23/25/48 rejected), `TestSnapshotRoundTrip` (zero snapshot + populated fixture + a third variant deep-equal; magic/version header; bad magic/version/truncated/trailing rejected), `TestSnapshotFixture` (UPDATE_FIXTURES=1 writes both fixture pairs; otherwise decodes `snapshot_v1.bin`, deep-equals the fixture snapshot, checks `snapshot_v1.json` equals the canonical JSON view of the decoded snapshot, checks `shared/testdata` copies are byte-identical, checks every event type has a JSON name).
- `internal/lobby/server_test.go` (fake WS clients with background reader goroutines, `fstest.MapFS` webroot, real siesta map + `internal/game/testdata/weapons.json`): `TestStaticAndAPIRoutes` (health/map/weapons/manifest bodies + content types, `/` index, `/static/app.js`, nested file, 404 for `/api/nope`, `/api/`, `/../embed.go`, `/%2e%2e/embed.go`, `/static/../embed.go`, `/static/`, `/nested/`, `/missing.html`, `/ws/extra`, JSON 404 body, POST → 405, `NewServer` config validation), `TestLobbyFlowAndSettings` (welcome fields/host true only first, auto teams raiders/wardens, non-host `setting` → `not_host`, host sets 5 → lobby broadcast, lobby-only during freeze → `lobby_only`, invalid buy → `not_allowed`, buy `vest` → `you.money` 150 and armor 100 in snapshot + `EvBuy` event, team change in freeze → `lobby_only`, duplicate buy → `already_owned`), `TestSnapshotsAndPredictionAck` (freeze snapshot with `EvRoundStart`, live snapshot, inputs seq 1…3 → snapshot `AckSeq == 3`, self moved forward at yaw 0, remote player present, per-client `Self`/`AckSeq`, jump input → `EvJumped` in the same snapshot and airborne state), `TestMalformedAndRateLimit` (name trim/control-strip/XSS kept as data, 10 KB hello → `message_too_large` without disconnect then valid hello joins, duplicate suffix `Bob (2)`, 40-rune name → 24, duplicate 24-rune name → 20+` (2)`, 23/25-byte binary ignored, garbage JSON → `bad_json`, unknown type → `unknown_type`, bad team → `bad_team`, oversized JSON → `message_too_large`, 200-frame instant spam → exactly first 128 accepted incl. dropped in-window `ready`, connection survives and later input seq 999 is acked; second client still gets snapshots), `TestFullServerHostPassAndDisconnect` (10 joins 5/5 alternate teams, 11th → `error` "server full" then close status 1008, host (id 1) leaves → id 2 host via lobby broadcast to all 9, new joiner id 11 on smaller team raiders, all ready → live, bomb carrier disconnects → `EvBombDrop` event + snapshot bomb `Carrier 0/Planted false/Pos at carrier feet`, carrier absent, reconnect id 12 joins smaller team raiders and is a dead spectator in live snapshots, wipe wardens → round-end → next freeze revives spectator alive at 100 hp), `TestTickLoopRuns64Hz` (real `Run(ctx)`: ≥ 20 snapshots with strictly increasing ticks in ~312 ms, well under 1.2 s, lobby phase, `Run` returns nil on cancel, sim tick ≥ 20).

Test helper note: long phase advances in lobby tests use `stepPaced(t, srv, …)` which waits for per-client write queues to drop below half before calling `stepOnce()` — tight `stepOnce` loops otherwise overflow the 64-frame write queue and legitimately trip the slow-client drop. The real `Run` ticker at 64 Hz is not paced by tests and is covered by `TestTickLoopRuns64Hz`.

### RED evidence (tests written before implementation)
`go test ./internal/game ./internal/net ./internal/lobby` →
- `webstrike/internal/net: no non-test Go files`
- `internal\game\snapshot_test.go:8:40: undefined: Snapshot`, `undefined: PlayerState`, `s.BuildSnapshot undefined`, `undefined: PlayerPrivate`, `undefined: OwnedSlotPrimary`, `too many errors`, `FAIL webstrike/internal/game [build failed]`
- `internal\net\protocol_test.go:21:8: undefined: EncodeInput`, `undefined: InputSize`, `undefined: DecodeInput`, `undefined: game.Snapshot`, `undefined: game.PlayerFlagAlive`, `FAIL webstrike/internal/net [build failed]`
- `FAIL webstrike/internal/lobby [build failed]` (the lobby test file references the not-yet-existing `NewServer`, `Config`, `Server`, `outQueueSize`, `lobbyMsg`, `welcomeMsg`, etc.; `go test` reported the package as build-failed).

(During iteration the game snapshot test also caught a real test-setup subtlety: lingering spotted entries from spawn positions carry for 64 ticks by design, so the test clears `spottedUntil` before repositioning.)

### GREEN evidence
- `go test ./... -count=1` → `ok webstrike 0.715s`, `? webstrike/cmd/server [no test files]`, `ok webstrike/internal/game 0.958s`, `ok webstrike/internal/lobby 3.740s`, `ok webstrike/internal/net 0.467s`.
- `go test ./internal/lobby -count=3` → `ok webstrike/internal/lobby 9.027s` (no flakes).
- Targeted verbose: `TestInputRoundTrip`, `TestSnapshotRoundTrip`, `TestSnapshotFixture` PASS; `TestBuildSnapshotPlayerStateAndSpotted`, `TestBuildSnapshotTimersBombAndUtility`, `TestAddJoiningPlayerSpectatesUntilNextRound` PASS; all 6 lobby tests PASS.
- `go vet ./...` exit 0. `gofmt -l` is empty for every file in this commit (the repo's pre-existing `internal/game/*.go` files from earlier tasks still show up under a whole-tree `gofmt -l` because of CRLF endings; untouched).
- Live smoke test: copied `G:\Projects\web-strike-t4\generated\{assets,data,webroot}` into the worktree's `generated\` (gitignored, then removed again; only `.keep` files remain), built `cmd/server`, ran `-addr 127.0.0.1:18099` on the real embedded files: stdout `Local: http://localhost:18099` + `LAN: http://192.168.1.3:18099`; `/api/health` → `{"ok":true}`, `/api/map` 29362 B, `/api/weapons` 29297 B, `/api/manifest` 43266 B, `/` 200, `/assets/manifest.json` 43266 B, `/assets/` → 404. (Port 18080 was already occupied by another process, so 18099 was used.) Also ran `go run ./cmd/server -addr 127.0.0.1:18080` without generated files → printed `missing generated assets: generated/webroot/index.html is missing`, the `powershell -ExecutionPolicy Bypass -File scripts/prepare.ps1 -SourceDir "<SOURCE_GAME_DIR>"` line and the `pwsh -File …` line, exit 1.

---

# Rulings / assumptions

1. Snapshot floats: `vec3` fields, `duckFrac`, `stamina`, `yaw`, `pitch`, projective/smoke/fire `radius`, bomb progress and event `pos/pos2/dir/radius` are f32 on the wire; only `phaseEndsAt` is f64. Decoded values are f32 widened to double (precision ~0.0002 u at 4096 u; irrelevant for prediction correction which only uses the snapshot as truth).
2. `phaseEndsAt` is an absolute sim-clock timestamp in seconds (`endTick/64`), not remaining time; 0 in lobby. Remaining = `phaseEndsAt - tick/64`. When the Charge is planted during live, it reports the explosion tick (unless defused earlier, which ends the phase).
3. `BombState.Planted` is true only while the Charge is planted and ticking. Dropped is `!planted && carrier == 0 && pos != 0`; carried is `carrier != 0 && !planted`.
4. `PlantProgress` is only non-zero while the plant is in progress (it reaches the plant-complete tick and resets to 0 when `planted` flips true). `DefuseProgress` is 0 unless a Warden is actively defusing.
5. `BuildSnapshot` reads `ActiveSlot == 4` as `WeaponID = ActiveGrenade` and `ActiveSlot == 5` as `WeaponID = "charge"` (both with zero ammo/reserve/zoom/scoped/silenced); slots 1–3 use `ActiveWeapon` (which lazily creates a full-ammo runtime if missing, as the sim already does).
6. Events are generic field records with an auto-derived mask (no per-type tables); this is lossless for zero values and needs no table for Task 11: decode mask bits in order, default everything else. All events go to all clients; only `Spotted` is per-team. Friendly-fire-off means damage/kill events only ever name valid attackers; `EvFlash` is emitted per affected viewer with `target` = viewer.
7. `AckSeq` = sequence of the last input drained for that client (even in lobby/freeze/dead, where the sim does not apply it). At most one (the latest) queued input per client is passed to `sim.Step` per tick; the server-side input queue holds only the newest pending frame.
8. Mid-match joins: `AddJoiningPlayer` adds the player to the smaller team (tie → Raiders) as a dead, 0-hp spectator with no Charge until the next round reset. There is no separate spectator flag: the client should render a joined player with `alive` clear (flags bit0) during freeze/live/round-end as a spectator. Joining during halftime/round-end/match-end is also treated as spectator until the reset/lobby return. `Buy` by a spectator returns `buy_closed`.
9. Host: `sim.AddPlayer` makes the first player host; `sim.RemovePlayer` passes host to the lowest-ID connected player. The server never changes host otherwise. `lobby.host` is a PlayerID number (0 = none), not a boolean.
10. Settings (`setting`) work only in `PhaseLobby`; during freeze a host gets notice `lobby_only` (this is the Task 7 sim rule). Tests therefore set `firstTo` before readying up.
11. Rate limit is a fixed 1-second window per connection (starting at the first frame) allowing 128 frames, rest dropped silently; the window restarts 1 s after its start. JSON > 1024 bytes → notice `message_too_large` (not disconnect); oversized frames beyond the 1 MiB transport read limit close the socket via coder/websocket.
12. Notice codes are the snake_case names listed in section 4; `message` is the Go error string. Unknown JSON types get `unknown_type`; malformed JSON gets `bad_json`; non-hello frames before hello are ignored (so a client that sends garbage before hello may see notices for bad JSON/size but nothing else).
13. Protocol mismatch / server full: an `error` JSON frame is written and then the server performs a normal WebSocket close with code 1008 (so clients see `CloseStatus == 1008`).
14. Origin handling: default `coder/websocket` check (no `InsecureSkipVerify`). LAN clients load the page from the same server, so their `Origin` host equals the `Host` header. Non-browser clients (Go tests, Node) send no `Origin` and pass.
15. `/assets/` is mounted in `cmd/server/main.go` around `lobby.Server.Handler()` (Config kept exactly as the brief); `/assets/` blocks trailing-slash directory listing and `..`.
16. Startup validation lives in `webstrike.ValidateGenerated(fs.FS)` so it is unit-testable with `fstest.MapFS`; `index.html` is a placeholder when empty/non-HTML or containing the old placeholder strings.
17. `Config.FirstTo` values other than 5/8/13 fall back to 8; `Seed` is passed straight through (`-seed` default 1).

# Self-review

- Checked all callers of the new/changed symbols: `AddPlayer` untouched (only called by `AddJoiningPlayer` and game tests); `Sim.Step` single return path sets `lastEvents` (lobby tests confirm `EvRoundStart`, `EvBuy`, `EvJumped`, `EvBombDrop` arrive in snapshots); `EncodeInput/DecodeInput/EncodeSnapshot/DecodeSnapshot` used by lobby and both net tests.
- Locking: all sim and client-state access (clients map, `all` map, `joined/id/ackSeq/maxSeq/pending`, `closed`) is under `srv.mu`; the only fields touched outside it are `conn` methods (coder/websocket is concurrency-safe except concurrent Read/Reader — only the read loop reads) and the read-loop-only rate fields. Non-blocking queue sends are done under the mutex; drops close the socket under the mutex but never call back into server code synchronously (`CloseNow` does not wait for our goroutines), and the recursive lobby broadcast from a failed enqueue strictly shrinks `srv.clients`.
- Resource bounds: per client one reader + one writer goroutine, 64-frame queue, 1 MiB read limit, 10 clients, 1024-byte JSON limit; snapshot size for 10 players is roughly 10 × ~70 B + header ≈ 800 B (fixture 680 B), within the < 2 KB expectation.
- Security review focus: traversal checked before ServeMux cleaning; `/api/*` returns JSON 404 only; no directory listing for webroot or `/assets/`; hostile names stripped/truncated/stored as data (JSON-escaped on the wire), duplicate-suffixed; input binary length checked; wrong-size binary/garbage JSON/oversized JSON/spam never crash or disconnect the client (except fatal protocol/full cases), covered by `TestMalformedAndRateLimit`; snapshots only expose the recipient's own `you`/`spotted`; tick loop wrapped in a panic-log guard.
- Edge cases covered: zero snapshot round-trip; nil vs empty lists; trailing bytes; empty-queue/spam window boundary; 11th player (10 joined incl. spectators); host disconnect when others remain; bomb carrier disconnect mid-live; reconnect spectator then next-round revive; team switch/ready/setting/buy/sell errors; duplicate names at the 24-rune boundary.
- Determinism: snapshot player order sorted by ID; spotted sorted; event order is sim emission order; no wall-clock in sim/snapshot/codec; fixture generation is deterministic.

# Concerns

1. **`-race` not run** — cgo/gcc unavailable in this environment (same as Tasks 8/9). Concurrency was reviewed manually; `go vet` and `-count=3` lobby runs are clean.
2. **Tight `stepOnce()` loops overflow the 64-frame write queue** because a burst of hundreds of ticks is faster than the writer goroutines; lobby tests pace long advances with `stepPaced`. In the real 64 Hz `Run` loop this is the intended slow-client drop (queue ≈ 1 s of snapshots, or a single write blocked > 2 s).
3. **Spectator representation** is implicit (joined player, on a team, `alive` bit clear / hp 0 until next round reset). Task 11 should treat that as spectator during freeze/live/round-end; Task 17 may add richer reconnect/activation semantics (scores/loadout are fresh).
4. **Fixture is hand-built codec data**, not a live sim snapshot (`tick`/`phaseEndsAt`/`bomb` timers are arbitrary but internally plausible); Task 11 tests should compare decoder output against `snapshot_v1.json` field-for-field, not feed the fixture into gameplay logic.
5. **`snapshot_v1.json` key order/format** is whatever `json.MarshalIndent` + the view structs in `protocol_test.go` produce; Task 11 should parse by key, not by byte comparison against the file. Floats are exact f32-widened doubles so JS number equality holds.
6. `internal/game/sim.go` got the 2-line `lastEvents` addition (allowed as "tiny"; Task 9's grenade fix touches grenade/weapon/utility.go only, so no cherry-pick overlap).
