# Task 11 Report — Client protocol codec, connection and lobby UI

**Status:** DONE
**Commit:** `1143eff feat: add client protocol lobby ui and matchmaking flow` (branch `main`, author `maecry <maecry@users.noreply.github.com>`, plain message, no co-author trailer)
**Tests:** `npm --prefix client test -- --run` → 1 file / 8 tests PASS; `npm --prefix client run build` → clean; `npm --prefix client run test:e2e -- tests/lobby.spec.ts` → 1 passed; `npm --prefix client run test:e2e -- tests/model-proof.spec.ts` → 3 passed.

## Files changed

- New: `client/src/net/protocol.ts`, `client/src/net/connection.ts`, `client/src/ui/lobby.ts`, `client/src/net/protocol.test.ts`, `client/tests/lobby.spec.ts`
- Modified: `client/src/main.ts`, `client/src/styles.css`, `client/index.html`, `client/package.json` (`"test": "vitest src"`), `client/src/env.d.ts` (global `AppState`, `window.__appState`, `window.__bootstrap` declarations)
- No new dependencies; `package-lock.json` unchanged; nothing under `generated/`, `client/dist/` or `node_modules/` committed.

## Implementation

- **`protocol.ts`** — exact mirror of `internal/net/protocol.go` and the Task 10 wire spec. Types `Team`, `Phase` (string union: `lobby|freeze|live|round-end|halftime|match-end`), `InputFrame`, `PlayerPrivate`, `PlayerState`, `ProjectileState`, `SmokeState`, `FireState`, `BombState`, `Event` (kebab `EventType` names, `HitGroup`), `Snapshot`, `LobbyPlayer`, `LobbyState`, `Welcome`, `Notice`. `encodeInput` writes the pinned 24-byte LE layout; `decodeSnapshot` uses `DataView` LE, validates magic `WSS1`/version 1, bounds-checks every read (readable `snapshot: truncated frame while reading <field> at byte N`), rejects trailing bytes, maps phase/team/event-type/group ids to JSON names, zero-fills unmasked event fields (all 11 keys always present), and returns arrays for all lists. `decodeJSON<T>` wraps `JSON.parse` with `invalid JSON message: ...`. Input-bit and player-flag constants exported for later tasks.
- **`connection.ts`** — `Connection` with the brief's exact callbacks/methods (`connect(name)`, `sendInput`, `sendTeam`, `sendReady`, `sendSetting`, `sendBuy`, `sendSell`, `get connected`). `binaryType='arraybuffer'`; open → sends `{"type":"hello","protocol":1,"name":...}`; text frames dispatch `welcome`/`lobby`/`notice`, `error` frames are stashed and surfaced as the `onClose` reason; binary frames go through `decodeSnapshot`; malformed text/binary frames are ignored rather than thrown. `defaultWsUrl()` builds `ws:`/`wss:` + `location.host` + `/ws`. On close: sets `window.__appState='error'` only when it was `loading`/`match`, then calls `onClose(reason)` (server error text > close reason > generic). Never auto-reconnects. `visibilitychange` listener records the hidden timestamp; returning after ≥ 30 s with the last snapshot phase not `lobby` closes the socket and reports `Disconnected — reload to rejoin`.
- **`lobby.ts`** — `LobbyView` owns the static overlay markup in `index.html`. Menu/connect form (prefill + persist name in `localStorage` under `webstrike.name`, empty → `Player`), team buttons `[data-team=raiders|wardens]` with counts (disabled when locked, own team, or team at 5/5), ready button showing `Ready` / `Ready ✓` via text/`aria-pressed`/`data-ready`, `#first-to` (5/8/13) enabled only for the host in lobby and disabled-but-mirroring for everyone else, `#lobby-players` card grid (team tags, name, You/Host/Ready/Offline badges), `#lobby-status` notices auto-hiding after 4 s, persistent errors for disconnects. Every wire string is written with `textContent` only (no `innerHTML`); player cards use `data-player-team` so team buttons keep unique `[data-team]` selectors. `setOverlay('match')` hides `#lobby` and shows `#match-placeholder`; `showDisconnected` restores the overlay read-only.
- **`main.ts`** — keeps `?debugModel=` routing (clears the lobby markup, then starts the model viewer as before). Default route starts the lobby flow: `__appState` starts `menu`; clicking Connect creates one `Connection` and opens the socket; on `welcome` → state `lobby`, fetch `/api/map`, `/api/weapons`, `/api/manifest` in parallel into `window.__bootstrap = { map, weapons, manifest }` (cached promise, retried if it failed); `lobby` → `LobbyView.setLobby`; `notice` → status; snapshots with phase `lobby` show the overlay, any other phase runs `enterMatch()`: state `loading`, hide lobby/show placeholder, after bootstrap resolves state `match` (Task 13 hook point marked in the comment before `setState('match')`). Disconnect while `loading`/`match` → `error` + `Disconnected — reload to rejoin`; disconnect in menu/lobby → read-only overlay with the server's reason (server full, etc.).
- **`styles.css` / `index.html`** — dark slate gradient overlay, sand title and teal accents, condensed uppercase headings (`Bahnschrift SemiCondensed`/`Arial Narrow`/system stack, no external fonts/assets), 3-column grid at ≥1280 px, 2-column at 1024–1279 px, single column below 1024 px; player-card grid `auto-fill minmax(210px, 1fr)`; Raider amber and Warden cool-blue tags/borders; keybind cheat sheet; `#match-placeholder` full-screen with `siesta — loading world…`. Base `html, body, #app` background stays `#4a505c` so the model-proof pixel test is unaffected.
- **`protocol.test.ts`** — decode `shared/testdata/snapshot_v1.bin` and `toStrictEqual` `JSON.parse(snapshot_v1.json)`; header/phase/events checks; magic/version/truncated/trailing errors; `encodeInput` hardcoded hex for the brief vector (`0100000040000000010200000000b4c20000484101ff0300`), the Go cross-language vector, and masking/pad; `decodeJSON` valid/invalid. Node environment, no jsdom. Fixture loaded through a computed dynamic `import('node:' + 'fs')` because the client tsconfig has no `@types/node` (build stays clean without adding a dependency or touching tsconfig).
- **`lobby.spec.ts`** — two isolated browser contexts (A first so A is host id 1): join → names in roster; A picks Wardens, B picks Raiders and each sees the other's tag; A sets `#first-to` to 5 and B's select mirrors `5` and is disabled; A ready → B sees Alice `Ready`; B ready → both `#lobby` hidden, `__appState === 'match'` and `#match-placeholder` visible within 8 s; zero console/page errors.

## Tests and results

- **RED (codec tests before implementation):** `npm --prefix client test -- --run src/net/protocol.test.ts` → `Test Files 1 failed (1)`, `Tests no tests`: `src/net/protocol.test.ts:2` failed to resolve `./protocol` (file not yet created).
- **GREEN unit:** `npm --prefix client test -- --run` → `Test Files 1 passed (1)`, `Tests 8 passed (8)` (~0.1 s).
- **Build:** `npm --prefix client run build` → exit 0 (`tsc --noEmit && vite build`; only the pre-existing >500 kB chunk warning for the Three.js bundle).
- **GREEN e2e lobby:** `npm --prefix client run test:e2e -- tests/lobby.spec.ts` → `1 passed (1.7s)` (test body 663 ms), both pages reached `match` placeholder, no console errors.
- **Regression e2e:** `npm --prefix client run test:e2e -- tests/model-proof.spec.ts` → `3 passed (2.5s)` (debug routing intact).
- Visual sanity: lobby rendered at 1280×720 and 1024×768, zero horizontal overflow (screenshots checked).
- Setup: copied `generated/{assets,data}` from `web-strike-t4`, built client, copied `client/dist/*` into `generated/webroot`; killed a stale `server.exe` left on 127.0.0.1:18080 from an earlier run (Playwright `reuseExistingServer: true` would otherwise have reused the old embedded build).

## Protocol mismatches found vs Task 10 report

None in the binary layout, field order, magic/version, event mask/type/group tables, JSON fixture shape or JSON message shapes; `snapshot_v1.bin` decodes to the JSON fixture field-for-field on the first green run. Notes:
- `error` JSON frames are not one of the listed callbacks; `Connection` stores the message and passes it as the `onClose(reason)` string (the server follows it with close 1008).
- `Welcome`/`LobbyState`/`Notice` TS types carry the wire `type` discriminator field; the binary `phase` byte is mapped to the JSON phase string names (`round-end`, `match-end` with hyphens).
- Zero-length lists decode as `[]` (matches the JSON view structs which always emit `[]`; Go's internal nil-vs-empty distinction is not visible through the fixture JSON).

## Rulings / deviations

1. `package.json` test script is `vitest src` because Vitest's default include picked up `tests/lobby.spec.ts` and the existing `tests/model-proof.spec.ts` (Playwright `test()` calls fail under Vitest). Watch mode is preserved; `npm --prefix client test -- --run src/net/protocol.test.ts` still works.
2. Non-host `#first-to` stays visible and mirrors the host value but is disabled (host sees it enabled, with a "You are host" note); this matches the brief's "expects B's select to show 5 (or disabled value)".
3. `Connection.connected` means the WebSocket is `OPEN` (transport-level).
4. Hidden-tab rule: "phase is live" is implemented as "last snapshot phase is not `lobby`" (covers freeze/live/round-end/halftime/match-end, not menu/lobby).
5. `client/src/env.d.ts` was extended with the global `AppState`/`window.__appState`/`window.__bootstrap` declarations (no new file).

## Self-review

- Every caller checked: `main.ts` keeps `?debugModel=` working; `LobbyView` is the only DOM writer for the overlay; `Connection` is created once per page load and `main.ts` guards duplicate connects.
- Security: names/notices/server strings only via `textContent`; `decodeSnapshot` bounds-checks every field and rejects trailing bytes; malformed server frames are swallowed; `snapshot_v1.bin` treated as untrusted input. No `innerHTML`, no `eval`, no hardcoded LAN IP.
- Edge cases: duplicate/long/hostile names (server-sanitized, rendered as text, `overflow-wrap: anywhere`); empty name defaults to `Player`; server-full/protocol-error close surfaces the server message; reconnect never happens automatically; returning to lobby phase after a match re-shows the overlay; bootstrap fetch failure sets `error` + status instead of leaving a blank screen; notice timer cleared on each new status.
- CSS: `#lobby[hidden]`/`#match-placeholder[hidden]` force `display: none` because `#lobby` sets `display: flex`; model-proof background color preserved.
- E2E determinism: A connects and is confirmed in the roster before B connects, so host ownership is deterministic; separate contexts isolate `localStorage` and tab visibility.

## Concerns

1. **Spectator handling** (from Task 10): no separate spectator flag exists; the client should treat a joined player with the `alive` flag (bit 0) clear / `health === 0` during freeze/live/round-end as a spectator. Task 11 only defines `PLAYER_FLAG_ALIVE` and the snapshot types; rendering/spectator follow-cam is left to Tasks 13/17.
2. **Task 13 hook point:** `enterMatch()` in `main.ts` currently flips to `match` as soon as `window.__bootstrap` resolves and shows `#match-placeholder`. Task 13 must build the scene inside that `.then` before `setState('match')` (and replace/hide the placeholder); `window.__bootstrap` is `{ map, weapons, manifest }` with `unknown` value types until Task 13 types them.
3. Disconnecting mid-match is terminal in v1 (no auto-reconnect; reload required), and the hidden-tab close path closes only after the tab becomes visible again, so the server may keep the zombie player until that point or its slow-client timeout.
4. Stale `server.exe` child processes from `go run` can survive Playwright runs and hold 127.0.0.1:18080; kill them before re-running e2e or `reuseExistingServer: true` may reuse an old embedded webroot.
5. E2E ready-state assertion: after the second player readies, the server flips to freeze almost immediately, so the ready button is already disabled/hidden; the test therefore asserts ready state on the first click and then waits for the lobby hidden + `match` transition.
