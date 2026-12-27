> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 10 section after the line of dashes.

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

### Task 10: Snapshots, binary protocol, WebSocket server and lobby

**Files:**
- Create: `internal/game/snapshot.go`, `internal/game/snapshot_test.go`
- Create: `internal/net/protocol.go`, `internal/net/protocol_test.go`, `internal/net/testdata/snapshot_v1.bin`, `internal/net/testdata/snapshot_v1.json`
- Create: `shared/testdata/snapshot_v1.bin`, `shared/testdata/snapshot_v1.json` (copies of the net fixtures for the TypeScript client)
- Create: `internal/lobby/server.go`, `internal/lobby/server_test.go`
- Modify: `cmd/server/main.go`, `embed.go`, `embed_test.go`

**Interfaces:**
- Consumes: `Sim` from Tasks 7–9, `Input` from Task 3, `Event` from Task 7.
- Produces:
  - `type Snapshot struct { Tick uint32; AckSeq uint32; Self PlayerID; Phase Phase; PhaseEndsAt float64; Round int; ScoreRaiders, ScoreWardens int; FirstTo int; You PlayerPrivate; Players []PlayerState; Projectiles []ProjectileState; Smokes []SmokeState; Fires []FireState; Bomb BombState; Spotted []PlayerID; Events []Event }`; `func (s *Sim) BuildSnapshot(self PlayerID) Snapshot` — per-recipient `Spotted` for `self`'s team, includes all living/dead players, timers correct for late joiners. Field types detailed in `snapshot.go` and mirrored by the fixture.
  - `func EncodeSnapshot(Snapshot) []byte`, `func DecodeSnapshot([]byte) (Snapshot, error)`, `func EncodeInput(Input) []byte`, `func DecodeInput([]byte) (Input, error)` in `internal/net`. Input wire format (24 bytes, little-endian): `seq u32, tick u32, buttons u32, yaw f32, pitch f32, forward i8, side i8, slot u8, pad u8`. Snapshots: versioned binary with magic `"WSS1"`, u8 version, then fields in struct order; snapshot fixtures generated by `UPDATE_FIXTURES=1 go test ./internal/net -run TestSnapshotFixture` and committed to both `internal/net/testdata` and `shared/testdata`.
  - `type Config struct { FS fs.FS; MapJSON, WeaponsJSON, ManifestJSON []byte; FirstTo int; Seed int64 }`; `type Server struct`; `func NewServer(cfg Config) (*Server, error)`; `func (srv *Server) Handler() http.Handler`; `func (srv *Server) Run(ctx context.Context) error`; `func (srv *Server) stepOnce()` (test hook).
  - HTTP routes: `GET /`, static files from `FS` (webroot; `generated/webroot`), `GET /api/health` → 200 `{"ok":true}`, `GET /api/map` → `MapJSON`, `GET /api/weapons` → `WeaponsJSON`, `GET /api/manifest` → `ManifestJSON`, `GET /ws` WebSocket upgrade; unknown `/api/*` → 404 JSON; path traversal rejected; no directory listing.
  - JSON messages. Client→server: `{"type":"hello","protocol":1,"name":"..."}`; `{"type":"team","team":"raiders"|"wardens"}`; `{"type":"ready","ready":bool}`; `{"type":"setting","firstTo":5|8|13}`; `{"type":"buy","item":"marauder"}`; `{"type":"sell","item":"marauder"}`. Server→client: `welcome {type, playerId, protocol:1, tickRate:64, host:bool}`; `lobby {type, host, firstTo, phase, round, scoreRaiders, scoreWardens, players:[{id,name,team,ready,connected}]}`; `notice {type, code, message}`; `error {type, message}`. Binary client→server frames are inputs (24 bytes); binary server→client frames are snapshots. Send `lobby` broadcast whenever membership/team/ready/setting/phase/host changes.
  - Server loop: 64 Hz ticker; each tick drains latest queued input per client (at most one applied), calls `sim.Step`, broadcasts snapshot to every client (drop a client whose write queue is full or send blocks beyond 2 s); logs errors only. Join auto-assigns to the smaller team (tie → Raider), max 10 players. Name: trim, remove control chars, max 24 runes, empty → `Player`, duplicate → append ` (2)`, ` (3)`... Host: first connected player; if host disconnects or leaves, pass host to lowest-ID connected player. Team/ready/setting/buy/sell only before/after conditions per sim; errors → `notice`. Binary frame ≠ 24 bytes ignored; JSON > 1 KB or invalid → `notice`/ignore; > 128 messages/s per client → drop frames (rate limit); full server or protocol ≠ 1 → `error` then close code 1008. Client disconnect → `sim.RemovePlayer`; lobby broadcast.
  - `cmd/server/main.go`: flags `-addr :8080`, `-seed 1`; start checks: `generated/webroot/index.html` exists and is not placeholder, `generated/data/weapons.json`, `generated/assets/manifest.json` exist; otherwise print exact fix (`pwsh -File scripts/prepare.ps1 -SourceDir "<SOURCE_GAME_DIR>"`) and exit 1. Prints `Local: http://localhost:<port>` and every non-loopback IPv4 `LAN: http://<ip>:<port>`. Loads `MapJSON`, `Generated` data, creates Server, serves until SIGINT.

- [ ] **Step 1: Write failing protocol tests**

- `protocol_test.go`: `TestInputRoundTrip` for several inputs (negative axes, button bits, slot 5, yaw/pitch decimals) via encode→decode equality and len 24; `DecodeInput` rejects wrong length; `TestSnapshotRoundTrip` builds a populated `Snapshot` (2 players, projectile/smoke/fire/bomb, spotted set, several events), encode→decode deep-equal; `TestSnapshotFixture` writes/compares `shared/testdata/snapshot_v1.{bin,json}`. Run `go test ./internal/net -v`; expect FAIL.

- [ ] **Step 2: Write failing server tests**

`internal/lobby/server_test.go` (use `httptest.NewServer(srv.Handler())`, fake WS clients, tiny synthetic FS `fstest.MapFS`, test map/weapons/manifest; call `srv.stepOnce()` after sending to avoid ticker flakiness, plus one real-time test that waits 200 ms for ≥ 5 snapshots):
- `TestStaticAndAPIRoutes`: `/api/health` 200, `/api/map` returns bytes, `/api/weapons`, `/api/manifest`, `/` serves index, `/../embed.go`/`/api/nope` 404; no directory listing.
- `TestLobbyFlowAndSettings`: 2 clients hello; auto-assignment one Raider one Warden; both Ready → PhaseFreeze; welcome host true only for the first client; non-host `setting` → notice `not_host`; host sets 5 → lobby broadcast firstTo 5; buy invalid item → notice; valid buy during freeze → money deducted in snapshot.
- `TestSnapshotsAndPredictionAck`: after start, send input seq 1..3; call stepOnce; receive binary snapshot with `AckSeq == 3`; remote players present; events included.
- `TestMalformedAndRateLimit`: send 23-byte binary, garbage JSON, 10 KB name, 200 messages instantly; server stays up and next valid input still gets a snapshot; name trimmed/sanitized and XSS characters kept inert as data; malformed frames do not disconnect.
- `TestFullServerHostPassAndDisconnect`: 10 clients join; 11th receives `error` + close; host disconnects → next lowest-ID client becomes host and lobby broadcast says host; reconnecting client joins; disconnect of bomb carrier during live round → snapshot shows bomb dropped; reconnect is placed on smaller team as spectator until next round.
- `TestTickLoopRuns64Hz`: real `Run(ctx)` loop for ~400 ms; client receives ≥ 20 snapshots and tick values strictly increase.

- [ ] **Step 3: Implement snapshots, codec, server and main; run all tests**

Snapshot field specifics: `PlayerState { ID, Team, Pos, Vel, OnGround, DuckFrac, Stamina, Yaw, Pitch, Flags(bit0 alive, bit1 onGround, bit2 ducking, bit3 scoped, bit4 silenced), Health, Armor, Helmet, ActiveSlot, WeaponID, Ammo, Reserve, ZoomLevel }`; `PlayerPrivate { Money, Primary, Secondary, Grenades [5]uint8, HasBomb, DefuseKit, OwnedSlots }`; Task 15 adds `Kills, Deaths, Assists` to `PlayerState`; `BombState { Carrier PlayerID; Planted bool; Pos Vec3; PlantTick, ExplodeTick uint32; Defuser PlayerID; DefuseEndTick uint32; PlantProgress, DefuseProgress float32 }`; events encoded as generic field records by type. Run `$env:UPDATE_FIXTURES='1'; go test ./internal/net -run TestSnapshotFixture -v; Remove-Item Env:UPDATE_FIXTURES`, copy fixtures to `shared/testdata`, then `go test ./internal/net ./internal/lobby ./internal/game -v`; expect PASS. Wire `cmd/server/main.go` and run `go run ./cmd/server -addr 127.0.0.1:18080` after `prepare.ps1`; `curl http://127.0.0.1:18080/api/health` returns OK.

- [ ] **Step 4: Commit**

```powershell
git add internal/game/snapshot.go internal/game/snapshot_test.go internal/net internal/lobby shared/testdata cmd/server/main.go embed.go embed_test.go
git commit -m "feat: add snapshots websocket protocol and lobby server"
```

---

