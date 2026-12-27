> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 12 section after the line of dashes.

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

### Task 12: TypeScript movement parity and client-side prediction

**Files:**
- Create: `client/src/sim/constants.ts`, `client/src/sim/vec3.ts`, `client/src/sim/world.ts`, `client/src/sim/movement.ts`, `client/src/sim/movement.test.ts`, `client/src/prediction/predictor.ts`, `client/src/prediction/predictor.test.ts`
- Modify: `client/src/net/protocol.ts` and `shared/testdata/snapshot_v1.json` if Task 10 fixture shape needs the Task 12 test helpers (no new snapshot fields expected)

**Interfaces:**
- Consumes: `shared/testdata/movement_vectors.json` and `siesta.json` from Tasks 2–3; snapshot `PlayerState` fields.
- Produces:
  - Constants mirroring Go (`BtnJump=1, BtnDuck=2, BtnWalk=4, BtnFire=8, BtnAlt=16, BtnReload=32, BtnUse=64, BtnCycleGrenade=128, BtnLastWeapon=256, BtnDrop=512`; speeds; exported `TICK_DT = 1/64`).
  - `type MoveState { pos: Vec3; vel: Vec3; onGround: boolean; duckFrac: number; stamina: number; duckHeld: boolean; jumpHeld: boolean; lastDuckReleaseTick: number; lastJumpTick: number; lastLandTick: number; fallSpeed: number }`.
  - `class ClientWorld { constructor(map: MapData); raycast(origin: Vec3, dir: Vec3, maxDist: number): RayHit | null; overlapHull(pos: Vec3, halfWidth: number, height: number): boolean; }`.
  - `stepMovement(world: ClientWorld, st: MoveState, input: InputFrame, weaponMaxSpeed: number, tick: number, dt = TICK_DT): MoveEvent[]`; `hullHeight(duckFrac)`, `eyeHeight(duckFrac)`, `forwardFromYaw(yawDeg)`, `rightFromYaw(yawDeg)`, `stateFromPlayer(p: PlayerState): MoveState`.
  - `class Predictor { constructor(world: ClientWorld, selfId: number); readonly state: MoveState; pendingCount: number; predict(input: InputFrame, weaponMaxSpeed: number): void; reconcile(snapshot: Snapshot): void; }` — predicts only when `PhaseLive` and the local player is alive; drops acked inputs (`seq <= AckSeq`), resets the predicted move state to the local `PlayerState` (`Pos, Vel, OnGround, DuckFrac, Stamina`) from `snapshot.Players`, replays unacked inputs; ignores stale snapshots (`Tick` ≤ last).

- [ ] **Step 1: Add snapshot fields and write failing parity tests**

Use `PlayerState.DuckFrac`/`Stamina` added in Task 10; if they are missing, add them to the Go codec and regenerate fixtures (`$env:UPDATE_FIXTURES='1'; go test ./internal/net -run TestSnapshotFixture -v; Remove-Item Env:UPDATE_FIXTURES`), copy fixtures to `shared/testdata`, update `protocol.ts` decode + JSON fixture, rerun Task 11 tests. `movement.test.ts`: for every case in `movement_vectors.json`, construct `ClientWorld` from `fixture.course`, initialize state from case spawn, replay ticks exactly like the Go test (buttons, axes, yaw, weaponMaxSpeed) and assert final `pos/vel` within 0.01 u, `onGround` equal, `duckFrac/stamina` within 1e-3, event counts equal. `predictor.test.ts`: 5 predicted inputs, snapshot acking first 3 with matching authoritative state leaves `pendingCount === 2` and state equal to replay; a deliberately offset server position (10 u) snaps predicted state to server and replays remaining inputs; stale snapshot ignored; no prediction during freeze/dead. Run `npm --prefix client test -- --run src/sim/movement.test.ts src/prediction/predictor.test.ts`; expect FAIL.

- [ ] **Step 2: Port collision and movement to TypeScript**

Mirror the Go algorithms and math (Source units, float64-equivalent JS numbers): AABB boxes, ramp top planes, broadphase grid optional (map has < 150 solids, brute force fine), swept hull collision + 18 u step-up, 0.2 s duck interpolation, friction/accel/air accel/stamina. Keep function names and constants identical to Go; add comments only where the Source algorithm is non-obvious. Iterate until all vector cases pass exactly within tolerance. Any intentional divergence must be fixed in both languages, not papered over in tests.

- [ ] **Step 3: Implement Predictor and reconcile rules**

Client keeps pending inputs `{input, weaponMaxSpeed}`; `reconcile` uses `snapshot.AckSeq`, the local `PlayerState` (move fields and alive flag) and `snapshot.Phase`; if the server says dead/freeze, clear pending and adopt. Out-of-order/duplicate snapshots are ignored by tick.

- [ ] **Step 4: Run tests**

Run `go test ./internal/net ./internal/game -v` and `npm --prefix client test -- --run`; expect PASS. Commit:

```powershell
git add client/src/sim client/src/prediction client/src/net/protocol.ts shared/testdata internal/game/snapshot.go internal/net
git commit -m "feat: mirror reference movement in typescript with prediction reconciliation"
```

---

