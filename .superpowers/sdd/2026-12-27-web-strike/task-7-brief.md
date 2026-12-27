> **From the plan header.** Its Global Constraints bind this task. The
> rest is context for the whole plan, not work for this task: your
> requirements are the Task 7 section after the line of dashes.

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

### Task 7: Game data loader, lobby/round state machine, economy, buy/sell and Charge

**Files:**
- Create: `internal/game/data.go`, `internal/game/sim.go`, `internal/game/round.go`, `internal/game/economy.go`, `internal/game/buy.go`, `internal/game/bomb.go`
- Create: `internal/game/testdata/weapons.json` (copy of generated/data/weapons.json; numbers/URLs only, no binaries), `internal/game/data_test.go`, `internal/game/round_test.go`, `internal/game/buy_test.go`, `internal/game/economy_test.go`, `internal/game/bomb_test.go`

**Interfaces:**
- Consumes: `World`, `MapJSON`, `MoveState`, `StepMovement`, `Input` from Tasks 2–3; data schema from Task 4.
- Produces:
  - `type GameData struct { Weapons map[string]WeaponDef; Gear map[string]GearDef; Grenades map[string]GrenadeDef; Economy EconomyDef }` mirroring Task 4 JSON (camelCase JSON tags); `func LoadGameData(data []byte) (*GameData, error)` validating all 14 weapon ids, 5 grenade ids, 3 gear ids, Marauder reference values and positive prices/damage/cycle time.
  - `type Team uint8` (`TeamRaiders=1`, `TeamWardens=2`), `type Phase uint8` (`PhaseLobby, PhaseFreeze, PhaseLive, PhaseRoundEnd, PhaseHalftime, PhaseMatchEnd`), `type PlayerID uint32`.
  - `type MatchConfig struct { FirstTo int; Freeze, Round, Bomb, Plant, Defuse, DefuseKit, BuyWindow, RoundEndDelay float64; Seed int64 }`; `func DefaultMatchConfig() MatchConfig` (firstTo 8, freeze 5, round 105, bomb 40, plant 3.2, defuse 10, defuseKit 5, buyWindow 20, roundEndDelay 5, seed 1). `firstTo` must be 5, 8 or 13.
  - `type Loadout struct { Primary, Secondary string; HasBlade, DefuseKit, HasBomb bool; Grenades map[string]int }`.
  - `type Player struct { ID PlayerID; Name string; Team Team; Slot int; Connected, Ready, Host, Alive bool; Move MoveState; Yaw, Pitch float64; Health, Armor int; Helmet bool; Money int; Loadout Loadout; ActiveSlot uint8; ... }` (Task 8 adds weapon runtimes).
  - `func NewSim(w *World, data *GameData, cfg MatchConfig) *Sim`; `func (s *Sim) AddPlayer(name string, team Team) PlayerID`; `func (s *Sim) RemovePlayer(id PlayerID)`; `func (s *Sim) SetTeam(id PlayerID, team Team) error` (lobby only, target team < 5; resets Ready); `func (s *Sim) SetReady(id PlayerID, ready bool) error`; `func (s *Sim) SetHost(id PlayerID)`; `func (s *Sim) SetFirstTo(id PlayerID, firstTo int) error` (host only, lobby only); `func (s *Sim) Buy(id PlayerID, item string) error`; `func (s *Sim) Sell(id PlayerID, item string) error`; `func (s *Sim) Step(inputs map[PlayerID]Input) []Event`; `func (s *Sim) ApplyDamage(target *Player, healthDmg, armorDmg int, attacker PlayerID, weapon string, headshot bool) []Event`; `func (s *Sim) Phase() Phase`, `Tick() uint32`, `Scores() (int, int)`.
  - Sentinel errors: `ErrNotEnoughMoney, ErrBuyClosed, ErrNotInBuyZone, ErrNotAllowed, ErrAlreadyOwned, ErrGrenadeLimit, ErrNotOwned, ErrTeamFull, ErrLobbyOnly, ErrNotHost, ErrBadSetting`.
  - `type Event struct { Type EventType; Actor, Target PlayerID; Pos, Pos2 Vec3; Weapon string; Value int32; Flags uint8 }` plus `EventType` constants: `EvShot, EvImpact, EvDryFire, EvReloadStart, EvReloadEnd, EvSwitch, EvZoom, EvHitConfirm, EvDamage, EvKill, EvFootstep, EvLanded, EvJumped, EvGrenadeThrown, EvGrenadeBounce, EvExplosion, EvFlash, EvSmokeBloom, EvSmokeEnd, EvFireStart, EvFireEnd, EvPlantStart, EvPlanted, EvDefuseStart, EvDefused, EvBombPickup, EvBombDrop, EvRoundStart, EvRoundEnd, EvMatchEnd, EvBuy, EvSell, EvPickup`.

- [ ] **Step 1: Copy the generated weapon data and write failing tests**

Run the Task 4 importer if needed and copy `generated/data/weapons.json` → `internal/game/testdata/weapons.json`. Tests:
- `data_test.go`: `TestLoadGameData` loads testdata; Marauder values equal spec; removing `weapons["titan"]` or setting `damage:0` returns error naming the id. `TestDefaultConfig`: exact defaults above.
- `round_test.go`: `TestLobbyStartConditions` (AddPlayer auto-balances to smaller team; needs ≥1 per team and all connected Ready; `SetTeam` fails once team has 5; non-host `SetFirstTo` returns `ErrNotHost`; valid host setting 5/8/13 accepted, others `ErrBadSetting`; Start moves to `PhaseFreeze`, freeze ends after 5 s to `PhaseLive`). `TestRoundWinConditions` using `ApplyDamage` kills and a short test config: all Wardens dead → Raider; all Raiders dead before plant → Warden; all Raiders dead after plant does NOT end round; bomb explosion → Raider; defuse → Warden; time expiry before plant → Warden; time never expires after plant. `TestHalftimeSwapAndReset`: with FirstTo=5 (swap after 4 rounds), after round 4 scores swap with teams, every player is Alive with default pistol+blade, `Money == 800`, `Armor == 0`, no primary/grenades/kit, loss streaks reset, Charge assigned to a Raider; match ends at 5 with `PhaseMatchEnd`. `TestRematchResetsToLobby`: after `PhaseMatchEnd` + 5 s, the sim returns to `PhaseLobby` with scores 0-0, teams kept, everyone unready, loadouts/armor/money reset, and Ready-ing up again starts a fresh match. `TestPlayerDisconnectDropsBomb`: removing the Raider carrier drops Charge at their feet; another Raider holding `BtnUse` nearby picks it up.
- `buy_test.go`: `TestBuyRules` — `Sim.Buy` during freeze inside Raiders/Wardens spawn succeeds and deducts exact price; live after 20 s returns `ErrBuyClosed`; outside own buyzone returns `ErrNotInBuyZone`; wrong-team item `ErrNotAllowed` (marauder for Wardens, sentinel for Raiders, defuse_kit for Raiders); duplicate primary returns `ErrAlreadyOwned`; 5th grenade `ErrGrenadeLimit`; 3rd flashbang `ErrGrenadeLimit`; insufficient money `ErrNotEnoughMoney`; `Sell` refunds exact price and removes item; `vest` sets Armor=100, `vest_helmet` sets Helmet; `TestLoadoutPersistenceWithinHalf` survives with remaining armor/primary/grenades and full ammo next round, dead player loses everything except default pistol+blade; surviving Raider keeps Charge if carrier. 
- `economy_test.go`: `TestEconomyRewards` — win 3250 for all players; loss ladder 1400→1900→2400→2900→3400→3400; reset on win; plant gives 800 to every Raider at round end whether won or lost; `ApplyDamage` kill awards from weapon data (blade 1500, wasp 600, marauder 300, titan 100, default 300); cap 16000.
- `bomb_test.go`: `TestBombPlantDefuseAndExplode` — Raider carrier inside bombsite holds `BtnUse` for 3.2 s → EvPlanted, movement locked during plant, releasing early cancels with no plant; BtnUse outside site does nothing; Warden within 64 u holds BtnUse 10 s (5 s with kit) → EvDefused + Warden win, releasing resets progress; bomb explodes at 40 s → Raider win; planted timer survives carrier death.

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./internal/game -run 'TestLoadGameData|TestDefaultConfig|TestLobbyStartConditions|TestRoundWinConditions|TestHalftimeSwapAndReset|TestPlayerDisconnectDropsBomb|TestBuyRules|TestLoadoutPersistenceWithinHalf|TestEconomyRewards|TestBombPlantDefuseAndExplode' -v`; expect FAIL.

- [ ] **Step 3: Implement the sim core**

`Sim.Step`: handle lobby auto-start; phase timers in ticks; movement for live connected players (freeze/lobby/bomb-plant lock skip movement; dead skip); `BtnUse` bomb plant/defuse/pickup; round-end detection; economy at round end; halftime swap/reset; round reset (respawn at team spawn slot, `sparrow` + `blade` for Raiders, `hush` + `blade` for Wardens, 100 HP, keep loadout for survivors, Charge assignment, ammo/armor semantics); match end. Economy and buy logic in their files. `ApplyDamage` subtracts health, kills when ≤ 0, marks `Alive=false`, drops primary/secondary? (primary/pistol drop handled in Task 8; Charge drops here), emits EvDamage/EvKill, awards killer money from `GameData` killReward for that weapon (default 300; blade 1500 if blade id), checks round end. All timing uses ticks (`dt=1/64`) not wall clock.

- [ ] **Step 4: Run tests until green, commit**

```powershell
go test ./internal/game -run 'TestLoadGameData|TestDefaultConfig|TestLobbyStartConditions|TestRoundWinConditions|TestHalftimeSwapAndReset|TestPlayerDisconnectDropsBomb|TestBuyRules|TestLoadoutPersistenceWithinHalf|TestEconomyRewards|TestBombPlantDefuseAndExplode' -v
git add internal/game
git commit -m "feat: add match rules economy buying and bomb logic"
```

---

