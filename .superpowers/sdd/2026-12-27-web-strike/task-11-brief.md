> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 11 section after the line of dashes.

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

### Task 11: Client protocol codec, connection and lobby UI

**Files:**
- Create: `client/src/net/protocol.ts`, `client/src/net/connection.ts`, `client/src/ui/lobby.ts`, `client/src/net/protocol.test.ts`, `client/tests/lobby.spec.ts`
- Modify: `client/src/main.ts`, `client/src/styles.css`, `client/index.html`, `client/package.json` (add jsdom-free tests only; no new runtime deps)

**Interfaces:**
- Consumes: `shared/testdata/snapshot_v1.{bin,json}` from Task 10; server text/binary protocol from Task 10.
- Produces:
  - TS types `Team = 'raiders' | 'wardens'`, `Phase`, `InputFrame { seq, tick, buttons, yaw, pitch, forward, side, slot }`, `Snapshot` (exact mirror of Go `Snapshot`, including `PlayerPrivate`), `LobbyState`, `Welcome`, `Notice`, `Event`.
  - `encodeInput(i: InputFrame): ArrayBuffer` (24-byte little-endian layout pinned in Task 10), `decodeSnapshot(buf: ArrayBuffer): Snapshot`, `decodeJSON<T>(data: string): T`.
  - `class Connection { constructor(url: string); onWelcome?: (w: Welcome) => void; onLobby?: (l: LobbyState) => void; onSnapshot?: (s: Snapshot) => void; onNotice?: (n: Notice) => void; onClose?: (reason: string) => void; connect(name: string): void; sendInput(i: InputFrame): void; sendTeam(team: Team): void; sendReady(ready: boolean): void; sendSetting(firstTo: 5 | 8 | 13): void; sendBuy(item: string): void; sendSell(item: string): void; get connected(): boolean; }` — WebSocket binaryType `arraybuffer`; JSON sent as text; `window.location` host with `ws://` (or `wss://` if https) + `/ws`.
  - Lobby DOM (ids/data-role for tests): `#lobby` overlay with name input, connect button, team buttons `[data-team=raiders]` / `[data-team=wardens]`, ready button, player list `#lobby-players`, host-only first-to `<select id="first-to">` (5/8/13), notice/error line `#lobby-status`, keybind cheat sheet. Exposes `window.__appState: 'menu'|'lobby'|'loading'|'match'|'error'`; when a snapshot with phase ≠ `PhaseLobby` arrives, sets `loading`, then `match` once the Task 13 scene hook is ready (before Task 13 it sets `match` and shows the placeholder).
  - Server URLs are same-origin; no hardcoded LAN IP in client.

- [ ] **Step 1: Write failing codec tests**

`protocol.test.ts`: `decodeSnapshot` on the bytes of `shared/testdata/snapshot_v1.bin` deep-equals `snapshot_v1.json` (import JSON via `fs.readFileSync`); `encodeInput({seq:1,tick:64,buttons:0x201,yaw:-90,pitch:12.5,forward:1,side:-1,slot:3})` returns exactly the 24 little-endian bytes pinned in Task 10 (use a hardcoded hex expectation computed from the layout); unknown snapshot magic/version throws. Run `npm --prefix client test -- --run src/net/protocol.test.ts`; expect FAIL.

- [ ] **Step 2: Implement codec and Connection**

Use `DataView` little-endian; strings length-prefixed u16 + UTF-8 with TextEncoder/TextDecoder; validate buffer length and magic, throw readable errors. `Connection` wires open → send hello; message → text JSON handlers or binary snapshot decode; close → onClose(reason) and `window.__appState='error'` when mid-match (lobby UI shows "Disconnected — reload to rejoin"). It never auto-reconnects in v1. Browser tab visibility: on `visibilitychange`, record the hidden timestamp; when the tab becomes visible again after ≥ 30 s while the phase is live, close the socket and show the same disconnected message (matches the spec's hidden-tab rule).

- [ ] **Step 3: Build the lobby UI and app flow**

`lobby.ts` renders/updates lobby state with `textContent` only for names (no innerHTML), tracks local player id from welcome, disables team change when full/impossible, shows host controls only for host, shows Ready state on button, keeps error/notice line visible 4 s, stores name in `localStorage`. CSS: dark slate background with sand/teal accents, condensed uppercase headings, grid player list with Raider amber / Warden cool blue tags, responsive down to 1024 px, no external fonts/assets. Clicking canvas will later request pointer lock. `main.ts`: instantiate Connection on connect; fetch `/api/map` + `/api/weapons` + `/api/manifest` in parallel after welcome and cache in `window.__bootstrap`-shaped app state; on match phase set `window.__appState='match'` and show a placeholder element `#match-placeholder` ("siesta — loading world…") until Task 13.

- [ ] **Step 4: Add Playwright lobby test and run**

`tests/lobby.spec.ts`: page A and page B open `/`; enter names, click connect; each waits for `#lobby` visible and own name in player list; A clicks Wardens, B clicks Raiders (or whichever balances); A sets `#first-to` to 5 and expects B's select to show 5 (or disabled value); both click Ready; both wait for `#lobby` hidden and `window.__appState === 'match'` within 8 s; no console errors. Run `pwsh -File scripts/prepare.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` then `npm --prefix client run test:e2e -- tests/lobby.spec.ts`; expect PASS. Run `npm --prefix client test -- --run`.

- [ ] **Step 5: Commit**

```powershell
git add client/src client/tests/lobby.spec.ts client/index.html client/package.json
git commit -m "feat: add client protocol lobby ui and matchmaking flow"
```

---

