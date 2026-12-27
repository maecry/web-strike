# Task 1 Report — Repository scaffold, embed and client build

**Status:** DONE
**Commit:** `54a451f` `chore: scaffold go server and vite client` (author/committer `maecry <maecry@users.noreply.github.com>`, body contains only the subject, no `Co-Authored-By`)

## What I implemented

Pre-done Step 1 items (git init on `main`, local identity, `origin` remote) were already in place and were left untouched.

- **`LICENSE`** — standard MIT text, `Copyright (c) 2026 maecry`.
- **`.gitignore`** — ignores `/generated/{assets,data,webroot}/*` with `!.keep` negations, `/generated/import-report.json`, `/client/dist/`, `/dist/`, `**/node_modules/`, `/coverage/`, `/playwright-report/`, `/test-results/`, `*.exe`, `.env`.
- **`go.mod` / `go.sum`** — module `webstrike`, Go 1.27.4, `github.com/coder/websocket v1.8.17` added via `go get ...@latest`.
- **`embed.go`** — package `webstrike`, `//go:embed all:generated/webroot all:generated/assets all:generated/data` → `var Generated embed.FS`.
- **`embed_test.go`** — `TestGeneratedPlaceholdersExist` reads `generated/{webroot,assets,data}/.keep` from `Generated`.
- **`generated/{webroot,assets,data}/.keep`** — zero-byte placeholders (the only files tracked under `generated/`).
- **`cmd/server/main.go`** — `-addr` flag (default `:8080`), serves embedded `generated/webroot` at `/` via `fs.Sub` + `http.FileServer`, and prints `web-strike listening on http://<addr>` (prepends `localhost` when the address starts with `:`). When `generated/webroot/index.html` does not exist yet, `/` serves a small built-in placeholder HTML page ("WEB-STRIKE booting ...") and other paths return 404, so the binary is usable before the client is built into the embed tree.
- **`client/`** — `package.json` (scripts `dev`, `build` = `tsc --noEmit && vite build`, `test`, `test:e2e`), `tsconfig.json` (strict, `moduleResolution: bundler`, `noEmit`, `types: ["vite/client"]`), `vite.config.ts` (`base: '/'`, `build.outDir: 'dist'`), `index.html` (loads `/src/main.ts`), `src/main.ts` (sets `#app` text to `WEB-STRIKE booting`), `src/styles.css` (margin reset, dark `#0b0f14` full-viewport background), `src/env.d.ts` (`/// <reference types="vite/client" />`), and generated `package-lock.json`.
- Installed latest stable at time of work: `three@0.188.0`, `@types/three@0.188.0`, `typescript@7.1.2`, `vite@8.4.6`, `vitest@5.1.2`, `@playwright/test@1.66.1`.

## What I tested and results

| Check | Command | Result |
|---|---|---|
| TDD RED | `go test ./... -run TestGeneratedPlaceholdersExist -v` (before `.keep` files) | FAIL: `embed.go:9:34: pattern all:generated/assets: no matching files found` |
| TDD GREEN | same command after creating `.keep` files and `cmd/server/main.go` | PASS: `--- PASS: TestGeneratedPlaceholdersExist (0.00s)`, `ok webstrike`; `cmd/server [no test files]` |
| Go vet / fmt / build | `gofmt -l .` (empty), `go vet ./...`, `go build ./...` | clean, exit 0 |
| Placeholder server smoke | built temp exe, `-addr 127.0.0.1:18099`, `Invoke-WebRequest http://127.0.0.1:18099/` | `200 text/html; charset=utf-8` with placeholder body; stderr `web-strike listening on http://127.0.0.1:18099` |
| Client install | `npm --prefix client install` | added 49 packages, 0 vulnerabilities |
| Client build | `npm --prefix client run build` | `tsc --noEmit` clean, `vite v8.4.6` built `dist/index.html`, `dist/assets/index-*.css`, `dist/assets/index-*.js` in 56 ms; `client/dist/index.html` exists |
| Ignore rules | `git check-ignore -v` on dist, node_modules, generated outputs, import-report; `git ls-files -o --exclude-standard` | only intended files untracked; `generated/x.bin` and `client/dist` ignored, `.keep` files not ignored |
| Commit checks | `git log -1 --format="%an <%ae> \| %s"`, `git show -s --format=%B HEAD`, `git status --short --branch`, `git ls-files generated` | `maecry <maecry@users.noreply.github.com> \| chore: scaffold go server and vite client`; subject-only body; clean `## main`; only the three `.keep` files tracked under `generated/` |

## Files changed (all added in `54a451f`)

- `.gitignore`, `LICENSE`, `go.mod`, `go.sum`, `embed.go`, `embed_test.go`
- `cmd/server/main.go`
- `generated/webroot/.keep`, `generated/assets/.keep`, `generated/data/.keep`
- `client/package.json`, `client/package-lock.json`, `client/tsconfig.json`, `client/vite.config.ts`, `client/index.html`, `client/src/main.ts`, `client/src/styles.css`, `client/src/env.d.ts`
- `docs/` unchanged (already committed in `ae8b421`).

## Self-review findings

- Scope matches the brief; no extra files beyond the listed ones. `client/dist` and `client/node_modules` exist on disk but are ignored and not committed.
- `go.mod` marks `github.com/coder/websocket` as `// indirect` because nothing imports it yet; this is what `go get` produced and what `go mod tidy` will keep until Task 10 imports it. Left as-is per plan Step 1.
- Directory listing of the `.keep`-only webroot is avoided by the placeholder fallback; once `generated/webroot/index.html` exists (copied from `client/dist` by `prepare.ps1` in a later task) the standard `http.FileServer` path takes over.
- Git printed LF→CRLF conversion warnings on `git add` (Windows `core.autocrlf=true`); cosmetic only, files are stored with LF in the index.

## Concerns

- None blocking. Notes for later tasks: (1) `cmd/server/main.go` is intentionally minimal and will be replaced/extended by Task 10's router and startup checks; (2) `npm --prefix client test` / `test:e2e` were not run because no Vitest/Playwright tests or `playwright.config.ts` exist yet (not part of Task 1); (3) `client/dist` was not copied into `generated/webroot` in this task — the brief assigns that to `scripts/prepare.ps1` later; (4) nothing was pushed to `origin` (plan pushes only at the end).
