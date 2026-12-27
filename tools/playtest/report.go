package main

import (
	"fmt"
	"sort"
	"strings"
)

// RenderMarkdown turns a RunReport into the human-readable QA report printed
// to stdout and written next to the JSON output.
func RenderMarkdown(r *RunReport) string {
	var b strings.Builder
	fmt.Fprintf(&b, "# Web-Strike 5v5 persona playtest report\n\n")
	status := "PASS"
	if !r.OK {
		status = "FAIL"
	}
	fmt.Fprintf(&b, "- Generated: %s\n- Result: **%s** (%d violations, %d errors)\n- Total wall time: %.1fs\n- Real timings: %v\n\n",
		r.GeneratedAt, status, r.TotalViolations, len(r.Errors), r.TotalDurationSec, r.RealTimings)

	fmt.Fprintf(&b, "## Invariant totals (all scenarios)\n\n")
	c := r.ViolationCounts
	fmt.Fprintf(&b, "| Void | Out of bounds | Long fall | Clipping | Teleport/jump | Stuck >3s | Stuck recovered | Non-finite | Velocity | Snapshot order | Vote | Rotation | Buy money | No path | Bad spawn | Other |\n")
	fmt.Fprintf(&b, "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n")
	fmt.Fprintf(&b, "| %d | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d | %d |\n\n",
		c.Void, c.OutOfBounds, c.LongFall, c.Clipping, c.Jump, c.StuckViolations, c.StuckRecovered, c.NonFinite,
		c.Velocity, c.SnapshotOrder, c.Vote, c.Rotation, c.BuyMoney, c.NoPath, c.BadSpawn, c.Other)

	for _, sc := range r.Scenarios {
		fmt.Fprintf(&b, "## Scenario `%s` (seed %d, speed %.2fx, vote %s, target matches %d)\n\n", sc.Name, sc.Seed, sc.Speed, sc.VoteMode, sc.TargetMatches)
		fmt.Fprintf(&b, "Timings (s): freeze %.2f, round %.1f, bomb %.1f, plant %.2f, defuse %.2f, kit %.2f, buyWindow %.1f, roundEnd %.2f. FirstTo %d.\n\n",
			sc.Timings["freeze"], sc.Timings["round"], sc.Timings["bomb"], sc.Timings["plant"], sc.Timings["defuse"],
			sc.Timings["defuseKit"], sc.Timings["buyWindow"], sc.Timings["roundEndDelay"], sc.FirstTo)
		fmt.Fprintf(&b, "Wall time %.1fs, sim ticks %d (%.1f ticks/s vs %.1f expected), tick coverage %.2f%%.\n\n",
			sc.DurationSec, sc.Metrics.SnapshotTicks, sc.Metrics.SimTicksPerSec, sc.Metrics.ExpectedTicksSec, sc.Metrics.TickCoverage*100)

		fmt.Fprintf(&b, "### Matches\n\n")
		fmt.Fprintf(&b, "| # | Map | Score R-W | Winner | Rounds | Kills | Plants | Defuses | Detonations | Buys | Spend | Nades thrown | Smokes | Flashes | Frag blasts | Fires | Sim time | Spawn OK |\n")
		fmt.Fprintf(&b, "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|\n")
		for _, m := range sc.Matches {
			nades := nadeSummary(m.NadeThrown)
			fmt.Fprintf(&b, "| %d | %s | %d-%d | %s | %d | %d | %d | %d | %d | %d | $%d | %s | %d | %d | %d | %d | %.1fs | %v |\n",
				m.Index, m.Map, m.ScoreRaiders, m.ScoreWardens, m.Winner, m.RoundsPlayed, m.Kills, m.Plants, m.Defuses,
				m.Detonations, m.Buys, m.BuySpend, nades, m.Smokes, m.Flashes, m.FragExplosions, m.Fires, m.DurationSec, m.SpawnOK)
		}
		if len(sc.Matches) == 0 {
			fmt.Fprintf(&b, "| - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - | - |\n")
		}
		fmt.Fprintf(&b, "\n")

		for _, m := range sc.Matches {
			if len(m.Rounds) == 0 {
				continue
			}
			fmt.Fprintf(&b, "**Match %d (%s) rounds:** ", m.Index, m.Map)
			parts := make([]string, 0, len(m.Rounds))
			for _, rd := range m.Rounds {
				plant := ""
				if rd.Planted {
					plant = fmt.Sprintf(" plant@%s", rd.Site)
				}
				parts = append(parts, fmt.Sprintf("R%d %s %s (%d kills, %.0fs live%s)", rd.Round, rd.Winner, rd.Reason, rd.Kills, rd.LiveSec, plant))
			}
			fmt.Fprintf(&b, "%s\n\n", strings.Join(parts, "; "))
		}

		fmt.Fprintf(&b, "### Votes & rotation\n\n")
		if len(sc.Votes) > 0 {
			fmt.Fprintf(&b, "| # | Last map | Votes | Total | Winner | Excluded last | Top tally | Checks |\n|---|---|---|---|---|---|---|---|\n")
			for i, v := range sc.Votes {
				checks := "ok"
				if len(v.Checks) > 0 {
					checks = strings.Join(v.Checks, "; ")
				}
				fmt.Fprintf(&b, "| %d | %s | %s | %d | %s | %v | %v | %s |\n", i+1, v.LastMap, tallyString(v.Votes), v.TotalVotes, v.Winner, v.WinnerExcludedLastMap, v.WinnerWasTop, checks)
			}
			fmt.Fprintf(&b, "\n")
		} else {
			fmt.Fprintf(&b, "No vote observed.\n\n")
		}
		if len(sc.Rotations) > 0 {
			fmt.Fprintf(&b, "| From | Winner | Zero votes | Lobby map matched | Lobby spawns OK | Next match | Next map spawns OK |\n|---|---|---|---|---|---|---|\n")
			for _, rot := range sc.Rotations {
				nextMap := rot.NextMatchMap
				if !rot.NextMatchStarted {
					nextMap = "(not played: last match of run)"
				}
				fmt.Fprintf(&b, "| %s | %s | %v | %v | %v | %s | %v |\n", rot.FromMap, rot.Winner, rot.ZeroVotes, rot.LobbyMapMatched, rot.LobbySpawnOK, nextMap, rot.NextMatchSpawnOK)
				if rot.SpawnDetail != "" {
					fmt.Fprintf(&b, "|  |  |  |  | detail: %s |  |  |\n", strings.ReplaceAll(rot.SpawnDetail, "|", "/"))
				}
			}
			fmt.Fprintf(&b, "\n")
		}

		fmt.Fprintf(&b, "### Invariants (`%s` seed %d)\n\n", sc.Name, sc.Seed)
		cc := sc.Counts
		fmt.Fprintf(&b, "void %d, out-of-bounds %d, long-fall %d, clipping %d, teleport/jump %d, stuck>3s %d, stuck recovered %d, non-finite %d, velocity %d, snapshot-order %d, vote %d, rotation %d, buy-money %d, no-path %d, bad-spawn %d, other %d.\n\n",
			cc.Void, cc.OutOfBounds, cc.LongFall, cc.Clipping, cc.Jump, cc.StuckViolations, cc.StuckRecovered, cc.NonFinite,
			cc.Velocity, cc.SnapshotOrder, cc.Vote, cc.Rotation, cc.BuyMoney, cc.NoPath, cc.BadSpawn, cc.Other)

		if len(sc.StuckLogs) > 0 {
			fmt.Fprintf(&b, "Stuck episodes (%d):\n\n| Map | Round | Bot | Callout | Pos | Target | Duration | Attempts | Recovered |\n|---|---|---|---|---|---|---|---|---|\n", len(sc.StuckLogs))
			for i, s := range sc.StuckLogs {
				if i >= 40 {
					fmt.Fprintf(&b, "| ... | | | | | | | | %d more |\n", len(sc.StuckLogs)-i)
					break
				}
				fmt.Fprintf(&b, "| %s | %d | %s | %s | (%.0f,%.0f,%.0f) | (%.0f,%.0f,%.0f) | %.2fs | %d | %v |\n",
					s.Map, s.Round, s.Name, s.Callout, s.Pos.X, s.Pos.Y, s.Pos.Z, s.Target.X, s.Target.Y, s.Target.Z, s.DurationSec, s.Attempts, s.Recovered)
			}
			fmt.Fprintf(&b, "\n")
		}
		if len(sc.Violations) > 0 {
			fmt.Fprintf(&b, "Violations (%d shown of %d):\n\n| Kind | Map | Round | Tick | Player | Callout | Pos | Detail |\n|---|---|---|---|---|---|---|---|\n", min(len(sc.Violations), 60), len(sc.Violations))
			for i, v := range sc.Violations {
				if i >= 60 {
					fmt.Fprintf(&b, "| ... | | | | | | | %d more |\n", len(sc.Violations)-i)
					break
				}
				fmt.Fprintf(&b, "| %s | %s | %d | %d | %s (#%d) | %s | (%.0f,%.0f,%.0f) | %s |\n",
					v.Kind, v.Map, v.Round, v.Tick, v.Name, v.PlayerID, v.Callout, v.Pos.X, v.Pos.Y, v.Pos.Z, strings.ReplaceAll(v.Detail, "|", "/"))
			}
			fmt.Fprintf(&b, "\n")
		}
		if len(sc.Notices) > 0 {
			fmt.Fprintf(&b, "Server notices to bots: ")
			parts := make([]string, 0, len(sc.Notices))
			for _, n := range sc.Notices {
				parts = append(parts, fmt.Sprintf("%s=%d", n.Code, n.Count))
			}
			fmt.Fprintf(&b, "%s\n\n", strings.Join(parts, ", "))
		}
		if len(sc.Errors) > 0 {
			fmt.Fprintf(&b, "Errors: %s\n\n", strings.Join(sc.Errors, "; "))
		}

		fmt.Fprintf(&b, "### Performance (`%s` seed %d)\n\n", sc.Name, sc.Seed)
		pm := sc.Metrics
		fmt.Fprintf(&b, "- Snapshot ticks processed: %d, coverage %.2f%%, snapshots delivered to clients: %d\n", pm.SnapshotTicks, pm.TickCoverage*100, pm.SnapshotsDelivered)
		fmt.Fprintf(&b, "- Sim throughput: %.1f ticks/s (expected %.1f)\n", pm.SimTicksPerSec, pm.ExpectedTicksSec)
		fmt.Fprintf(&b, "- Input ack round-trip: median %.2f ms, p95 %.2f ms\n", pm.RTTMedianMs, pm.RTTP95Ms)
		fmt.Fprintf(&b, "- Bot AI step: median %.3f ms, p95 %.3f ms\n\n", pm.AIStepMedianMs, pm.AIStepP95Ms)
		fmt.Fprintf(&b, "| Bot | Role | Snapshots | Inputs | Deaths | RTT med ms | RTT p95 ms | AI med ms | AI p95 ms |\n|---|---|---|---|---|---|---|---|---|\n")
		for _, bm := range sc.Bots {
			fmt.Fprintf(&b, "| %s | %s | %d | %d | %d | %.2f | %.2f | %.3f | %.3f |\n",
				bm.Name, bm.Role, bm.Snapshots, bm.InputsSent, bm.DeathCount, bm.RTTMedianMs, bm.RTTP95Ms, bm.AIStepMedianMs, bm.AIStepP95Ms)
		}
		fmt.Fprintf(&b, "\n")
	}
	if len(r.Errors) > 0 {
		fmt.Fprintf(&b, "## Errors\n\n")
		for _, e := range r.Errors {
			fmt.Fprintf(&b, "- %s\n", e)
		}
	}
	return b.String()
}

func nadeSummary(m map[string]int) string {
	if len(m) == 0 {
		return "-"
	}
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s %d", k, m[k]))
	}
	return strings.Join(parts, ", ")
}

func tallyString(v map[string]int) string {
	if len(v) == 0 {
		return "-"
	}
	keys := make([]string, 0, len(v))
	for k := range v {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	parts := make([]string, 0, len(keys))
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf("%s %d", k, v[k]))
	}
	return strings.Join(parts, ", ")
}
