> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 17 section after the line of dashes.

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

### Task 17: Integration hardening, performance, build script, README and final verification

**Files:**
- Create: `scripts/build.ps1`, `README.md`, `client/tests/final-smoke.spec.ts`
- Create: `internal/lobby/integration_test.go`
- Modify: `client/src/main.ts` (debug stats), `scripts/prepare.ps1` (idempotent, clear errors), any files needed for fixes

**Interfaces:**
- Consumes: every previous task.
- Produces:
  - `scripts/build.ps1` parameters `-SourceDir <path>` (required unless `-SkipImport`), `-SkipE2E`, `-SkipTests`; steps: `scripts/prepare.ps1` → `go test ./...` → optional `npm --prefix client test -- --run` + `npm --prefix client run test:e2e` → `go build -trimpath -ldflags "-s -w" -o dist/webstrike.exe ./cmd/server`; prints final exe path and sizes. Must run from any working directory (resolve repo root via `$PSScriptRoot`).
  - `internal/lobby/integration_test.go`: `TestHeadlessFullMatchWithTenClients` — 10 fake WS clients join, 5 per team, host sets firstTo 5; test server uses a short config (freeze 0.2 s, round 10 s, plant 0.5 s, defuse 0.5 s, bomb 2 s, round end 0.2 s); drive `stepOnce` while clients send inputs; script at least: buy during freeze, movement, a Raider plants and Wardens defuse, a Raider plants and bomb explodes, round time expires, halftime swap at 4 rounds, match ends at 5; assert every client receives monotonically increasing snapshots, score totals, host/setting, no goroutine leaks/timeouts. Also `TestTenClientTickBudget`: 10 clients × 1000 ticks of `stepOnce` completes with median < 2 ms/tick and never panics.
  - `client/tests/final-smoke.spec.ts`: two pages on the built server; complete a full quick round loop using real UI where feasible: start match (firstTo 5), buy smoke + flash + Frag via buy menu, throw smoke, fire/reload, open/close scoreboard/buy/pause, radar renders, no console errors; take screenshots at lobby, live Raider spawn with HUD, smoke bloomed, buy menu open. `window.__debug.perf()` returns `{avgFps, p95FrameMs, drawCalls, triangles, smokeAndFireSprites, transientSprites}` over the last 5 s; assert `drawCalls <= 200`, `triangles <= 500000`, `smokeAndFireSprites <= 64`, `transientSprites <= 32`, and report measured FPS (record in README; do not fail headless on FPS if software GPU — report it honestly).
  - Asset budget: build/prepare prints total raw and gzip size of served files (`generated/webroot` + `generated/assets`) using a small inline PowerShell/Node step; record measured raw/gzip in README; if gzip > 40 MB, reduce map texture/max icon dimensions or sound set in importer and re-run.
  - `README.md`: overview, quick start for host (build once with the local reference-game install path; players need only a browser), LAN/firewall notes, controls, match rules, weapon/utility list under original names, map description + callouts, architecture, **MIT license (`Copyright (c) 2026 maecry`) and repo URL `https://github.com/maecry/web-strike`**, asset/legal note with the no-affiliation disclaimer ("Web-Strike is an independent open-source project, not affiliated with or endorsed by Valve. No game assets are included; the optional local importer reads files from a user-supplied installation and keeps its output out of version control."), troubleshooting (WebGL2, missing assets, firewall), measured performance/download sizes, dev/test commands, known limits (real second physical PC not verified here; no bots/voice/full arsenal).

- [ ] **Step 1: Write failing integration and final-smoke tests**

Add `TestHeadlessFullMatchWithTenClients` and `TestTenClientTickBudget`; run `go test ./internal/lobby -run 'TestHeadlessFullMatchWithTenClients|TestTenClientTickBudget' -v`; expect FAIL or missing script. Add `final-smoke.spec.ts` and `perf` debug hook; run; expect FAIL until hook/build.

- [ ] **Step 2: Implement build script, perf hook, README**

`perf` hook in main loop accumulates frame `dt`, `renderer.info.render.calls`, `renderer.info.render.triangles`, pool counts; resets every 5 s; exposes snapshot. Build script handles spaces in paths, `$LASTEXITCODE` checks, failure stops execution, prints clear summary. README as above.

- [ ] **Step 3: Run full verification and fix everything**

Run in order:
1. `go test ./... -v` and `go test -race ./internal/game ./internal/net ./internal/lobby` — PASS.
2. `$env:SOURCE_GAME_DIR='G:\SteamLibrary\steamapps\common\csgo legacy\csgo'; npm --prefix tools/importer test -- --run` — PASS.
3. `npm --prefix client test -- --run` — PASS.
4. `pwsh -File scripts/build.ps1 -SourceDir "$env:SOURCE_GAME_DIR"` — PASS, produces `dist/webstrike.exe`.
5. Run `dist/webstrike.exe -addr 127.0.0.1:18080` in background; open `http://127.0.0.1:18080` with two browser contexts (Playwright `final-smoke.spec.ts` plus manual browser check) — lobby, match, buy, fire, utility, radar, scoreboard, pause all work, zero console errors; manually exercise a plant + defuse with the two windows (or note explicitly if that manual step was not exercised).
6. Measure served asset size and record numbers; if > 40 MB gzip, optimize importer outputs and repeat.
7. Start `dist/webstrike.exe -addr :8080`, open `http://<this-PC-LAN-IP>:8080` in a browser context to verify LAN binding; note in final report that a second physical PC was not available unless the user tests it.
8. Open-source hygiene check: `git status --short` is clean; `git ls-files generated` lists only `.keep` placeholders; `git ls-files | Select-String -Pattern '\.(mdl|vvd|vtx|vtf|vmt|wav|webp|bsp|vpk|png|jpg)$'` shows no generated reference assets (only intentional generated FX checked in, if any); `LICENSE` starts with `MIT License` and `Copyright (c) 2026 maecry`; `git log --format='%an <%ae> | %s%n%b'` shows every commit authored/committed as `maecry <maecry@users.noreply.github.com>` with no `Co-Authored-By`; `git remote -v` points at `https://github.com/maecry/web-strike.git`. Then push: `git push -u origin main` (if GitHub credentials are unavailable in this environment, leave the commit local and report that push is pending).

- [ ] **Step 4: Commit**

```powershell
git add scripts/build.ps1 scripts/prepare.ps1 README.md LICENSE client/tests/final-smoke.spec.ts internal/lobby/integration_test.go client/src docs
git commit -m "chore: add build script docs integration tests and final polish"
git push -u origin main
```

---

