> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 1 section after the line of dashes.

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

### Task 1: Repository scaffold, embed and client build

**Files:**
- Create: `.gitignore`, `LICENSE`, `go.mod`, `embed.go`, `embed_test.go`, `cmd/server/main.go`
- Create: `generated/webroot/.keep`, `generated/assets/.keep`, `generated/data/.keep`
- Create: `client/package.json`, `client/tsconfig.json`, `client/vite.config.ts`, `client/index.html`, `client/src/main.ts`, `client/src/styles.css`, `client/src/env.d.ts`

**Interfaces:**
- Consumes: nothing.
- Produces: MIT-licensed repo `origin` = `https://github.com/maecry/web-strike.git` on `main`; package `webstrike` at the repo root exposing `var Generated embed.FS` with paths `generated/webroot`, `generated/assets`, `generated/data`; Vite client in `client/` building to `client/dist`; `cmd/server` binary able to serve a placeholder page.

- [ ] **Step 1: Initialize git, license and Go module**

Run, in order:
```powershell
git init -b main
git config user.name "maecry"
git config user.email "maecry@users.noreply.github.com"
git remote add origin https://github.com/maecry/web-strike.git
go mod init webstrike
go get github.com/coder/websocket@latest
```
Write `LICENSE` with the standard MIT text: `MIT License` / `Copyright (c) 2026 maecry` / permission and warranty paragraphs. Write `.gitignore` covering `/generated/assets/*` (negate `!.keep`), `/generated/data/*` (negate `!.keep`), `/generated/webroot/*` (negate `!.keep`), `/client/dist/`, `/dist/`, `**/node_modules/`, `/coverage/`, `/playwright-report/`, `/test-results/`, `/generated/import-report.json`, `*.exe`, `.env`. Verify `git config user.name` returns `maecry` and `git remote -v` shows the repo. Never add a `Co-Authored-By` trailer to any commit.

- [ ] **Step 2: Add embed + placeholder server**

`embed.go` exposes `//go:embed all:generated/webroot all:generated/assets all:generated/data` → `var Generated embed.FS`. `embed_test.go` test `TestGeneratedPlaceholdersExist` reads `generated/webroot/.keep`, `generated/assets/.keep`, `generated/data/.keep` from `Generated` and expects no error. `cmd/server/main.go` serves `Generated` at `/` on `-addr` (default `:8080`) and prints the listen URL. Run `go test ./... -run TestGeneratedPlaceholdersExist -v`; expect PASS.

- [ ] **Step 3: Scaffold the Vite client**

`client/package.json` scripts: `dev` (`vite`), `build` (`tsc --noEmit && vite build`), `test` (`vitest`), `test:e2e` (`playwright test`). Dependencies: `three`; devDependencies: `typescript`, `vite`, `vitest`, `@types/three`, `@playwright/test`. `vite.config.ts` uses `base: '/'` and build `outDir: 'dist'`. `index.html` loads `/src/main.ts`; `main.ts` renders a placeholder "WEB-STRIKE booting" element; `styles.css` resets margin and sets a dark full-viewport background. Run `npm --prefix client install` then `npm --prefix client run build`; expect `client/dist/index.html` to exist.

- [ ] **Step 4: Commit**

```powershell
git add .gitignore LICENSE go.mod go.sum embed.go embed_test.go cmd/server/main.go generated client/package.json client/package-lock.json client/tsconfig.json client/vite.config.ts client/index.html client/src docs
git commit -m "chore: scaffold go server and vite client"
git log -1 --format="%an <%ae> | %s"   # must show: maecry <maecry@users.noreply.github.com> | chore: scaffold go server and vite client
git show -s --format=%B HEAD            # must contain no Co-Authored-By
```

---

