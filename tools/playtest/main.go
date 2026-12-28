// Command playtest runs 10 persona bots against an in-process Web-Strike
// server: full 5v5 matches, post-match map votes, map rotation and invariant
// checks (void, clipping, stuck, teleports, spawns, votes), then writes a QA
// report (JSON + Markdown + stdout).
package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"io/fs"
	"math/rand"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"webstrike"
	"webstrike/internal/game"
	"webstrike/internal/lobby"
)

type scenarioOpts struct {
	Name          string
	Seed          int64
	Speed         float64
	Timings       game.MatchConfig
	VoteMode      string
	TargetMatches int
	VoteWindow    time.Duration
	Timeout       time.Duration
}

func shortTimings() game.MatchConfig {
	return game.MatchConfig{
		FirstTo: 5, Freeze: 1.0, Round: 28, Bomb: 12, Plant: 1.2, Defuse: 1.5,
		DefuseKit: 1.0, BuyWindow: 5, RoundEndDelay: 1.0,
	}
}

type assets struct {
	mapSources []lobby.MapSource
	maps       map[string]*MapInfo
	weapons    []byte
	manifest   []byte
	webroot    fs.FS
	gd         *game.GameData
}

func loadAssets() (*assets, error) {
	a := &assets{maps: map[string]*MapInfo{}}
	for _, id := range webstrike.MapIDs {
		// Same preference as cmd/server: the generated BSP world when present,
		// otherwise the original JSON blockout in shared/map/.
		raw, err := fs.ReadFile(webstrike.Generated, "generated/data/maps/"+id+".json")
		if err != nil {
			raw, err = fs.ReadFile(webstrike.MapsFS, "shared/map/"+id+".json")
		}
		if err != nil {
			return nil, fmt.Errorf("embedded map %s: %w", id, err)
		}
		mi, err := BuildMapInfo(id, raw)
		if err != nil {
			return nil, err
		}
		a.maps[id] = mi
		a.mapSources = append(a.mapSources, lobby.MapSource{ID: id, JSON: raw})
	}
	var err error
	if a.weapons, err = fs.ReadFile(webstrike.Generated, "generated/data/weapons.json"); err != nil {
		return nil, fmt.Errorf("generated/data/weapons.json: %w", err)
	}
	if a.manifest, err = fs.ReadFile(webstrike.Generated, "generated/assets/manifest.json"); err != nil {
		return nil, fmt.Errorf("generated/assets/manifest.json: %w", err)
	}
	if a.gd, err = game.LoadGameData(a.weapons); err != nil {
		return nil, err
	}
	if a.webroot, err = fs.Sub(webstrike.Generated, "generated/webroot"); err != nil {
		return nil, err
	}
	return a, nil
}

const maxPlayers = 10

func runScenario(a *assets, opts scenarioOpts, logf func(string, ...interface{})) (*ScenarioResult, error) {
	rng := rand.New(rand.NewSource(opts.Seed*7919 + 17))
	tickInterval := time.Duration(float64(time.Second) / (float64(game.TickRate) * opts.Speed))
	rateLimit := 0
	if opts.Speed > 1.01 {
		rateLimit = int(200*opts.Speed) + 256
	}
	mcfg := opts.Timings
	mcfg.FirstTo = 5
	mcfg.Seed = opts.Seed
	srv, err := lobby.NewServer(lobby.Config{
		FS: a.webroot, Maps: a.mapSources, WeaponsJSON: a.weapons, ManifestJSON: a.manifest,
		FirstTo: 5, Seed: opts.Seed, Rand: rng.Intn,
		Harness: &lobby.HarnessConfig{
			Match: mcfg, VoteDuration: opts.VoteWindow, TickInterval: tickInterval, RateLimit: rateLimit,
		},
	})
	if err != nil {
		return nil, fmt.Errorf("lobby.NewServer: %w", err)
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return nil, fmt.Errorf("listen: %w", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	httpSrv := &http.Server{Handler: srv.Handler(), ReadHeaderTimeout: 5 * time.Second}
	serverDone := make(chan struct{})
	go func() {
		defer close(serverDone)
		_ = srv.Run(ctx)
	}()
	go func() { _ = httpSrv.Serve(ln) }()
	wsURL := "ws://" + ln.Addr().String() + "/ws"

	mon := NewMonitor(a.maps)
	planner := NewPlanner()
	allowReady := func() bool { return mon.MatchStarts() < opts.TargetMatches }
	bots := make([]*Bot, 0, maxPlayers)
	for _, spec := range botSpecs {
		b := NewBot(spec, mon, planner, a.maps, a.gd, opts.Seed, opts.VoteMode, allowReady, 2*time.Second)
		bots = append(bots, b)
	}
	errCh := make(chan error, len(bots))
	var wg sync.WaitGroup
	for i, b := range bots {
		wg.Add(1)
		go func(b *Bot) {
			defer wg.Done()
			if err := b.run(ctx, wsURL); err != nil {
				select {
				case errCh <- err:
				default:
				}
			}
		}(b)
		// Wait until the bot is registered (welcome received) before the next
		// dials so teams are assigned deterministically: raiders first.
		deadline := time.Now().Add(3 * time.Second)
		for mon.KnownPlayers() < i+1 && time.Now().Before(deadline) {
			time.Sleep(time.Millisecond)
		}
	}
	var errs []string
	timeout := time.NewTimer(opts.Timeout)
	defer timeout.Stop()
	poll := time.NewTicker(10 * time.Millisecond)
	defer poll.Stop()
	deadlineHit := false
loop:
	for {
		if mon.Done(opts.TargetMatches) {
			break
		}
		select {
		case <-poll.C:
		case err := <-errCh:
			errs = append(errs, err.Error())
			break loop
		case <-timeout.C:
			errs = append(errs, fmt.Sprintf("scenario %s timed out after %s", opts.Name, opts.Timeout))
			deadlineHit = true
			break loop
		}
	}
	if deadlineHit {
		// Record where the scenario got stuck for debugging.
		var lines []string
		for _, b := range bots {
			lines = append(lines, fmt.Sprintf("%s(id=%d) phase=%v round=%d lastTick=%d", b.spec.Name, b.id, b.phase, b.round, b.lastTick))
		}
		errs = append(errs, strings.Join(lines, "; "))
	}
	cancel()
	_ = httpSrv.Close()
	_ = ln.Close()
	closed := make(chan struct{})
	go func() { wg.Wait(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(3 * time.Second):
		for _, b := range bots {
			if b.conn != nil {
				_ = b.conn.CloseNow()
			}
		}
		<-closed
	}
	<-serverDone

	var bms []BotMetrics
	for _, b := range bots {
		bm := BotMetrics{Name: b.spec.Name, Role: string(b.spec.Role), Snapshots: b.snapshots, InputsSent: b.inputsSent, DeathCount: b.deaths}
		bm.RTTMedianMs, bm.RTTP95Ms = medianP95(b.rtt)
		bm.AIStepMedianMs, bm.AIStepP95Ms = medianP95(b.aiMs)
		if b.fatalErr != nil {
			errs = append(errs, b.spec.Name+": "+b.fatalErr.Error())
		}
		bms = append(bms, bm)
	}
	res := mon.Finalize(bms, errs)
	res.Metrics.ExpectedTicksSec = float64(game.TickRate) * opts.Speed
	res.Name, res.Seed, res.Speed, res.VoteMode, res.TargetMatches = opts.Name, opts.Seed, opts.Speed, opts.VoteMode, opts.TargetMatches
	res.FirstTo = 5
	res.Timings = map[string]float64{
		"freeze": opts.Timings.Freeze, "round": opts.Timings.Round, "bomb": opts.Timings.Bomb,
		"plant": opts.Timings.Plant, "defuse": opts.Timings.Defuse, "defuseKit": opts.Timings.DefuseKit,
		"buyWindow": opts.Timings.BuyWindow, "roundEndDelay": opts.Timings.RoundEndDelay,
	}
	if len(res.Matches) > opts.TargetMatches {
		res.Violations = append(res.Violations, Violation{
			Kind: "unexpected_match", Map: res.Matches[opts.TargetMatches].Map,
			Detail: fmt.Sprintf("match %d started after the final vote (allowReady gate failed)", opts.TargetMatches+1),
		})
		res.Counts.Other++
	}
	if logf != nil {
		logf("[%s seed=%d] matches=%d votes=%d violations=%d duration=%.1fs", opts.Name, opts.Seed, len(res.Matches), len(res.Votes), len(res.Violations), res.DurationSec)
	}
	return res, nil
}

func medianP95(samples []float64) (float64, float64) {
	if len(samples) == 0 {
		return 0, 0
	}
	cp := append([]float64(nil), samples...)
	sort.Float64s(cp)
	return percentile(cp, 0.5), percentile(cp, 0.95)
}

// RunReport is the combined JSON output of one harness invocation.
type RunReport struct {
	GeneratedAt      string            `json:"generatedAt"`
	RealTimings      bool              `json:"realTimings"`
	Scenarios        []*ScenarioResult `json:"scenarios"`
	TotalDurationSec float64           `json:"totalDurationSec"`
	TotalViolations  int               `json:"totalViolations"`
	ViolationCounts  Counts            `json:"violationCounts"`
	Errors           []string          `json:"errors,omitempty"`
	OK               bool              `json:"ok"`
}

func sumCounts(a, b Counts) Counts {
	return Counts{
		Void: a.Void + b.Void, OutOfBounds: a.OutOfBounds + b.OutOfBounds, LongFall: a.LongFall + b.LongFall,
		Clipping: a.Clipping + b.Clipping, Jump: a.Jump + b.Jump, StuckViolations: a.StuckViolations + b.StuckViolations,
		StuckRecovered: a.StuckRecovered + b.StuckRecovered, NonFinite: a.NonFinite + b.NonFinite,
		Velocity: a.Velocity + b.Velocity, SnapshotOrder: a.SnapshotOrder + b.SnapshotOrder,
		Vote: a.Vote + b.Vote, Rotation: a.Rotation + b.Rotation, BuyMoney: a.BuyMoney + b.BuyMoney,
		NoPath: a.NoPath + b.NoPath, BadSpawn: a.BadSpawn + b.BadSpawn, Other: a.Other + b.Other,
	}
}

func main() {
	seed := flag.Int64("seed", 1, "base simulation/planner seed")
	seedsFlag := flag.String("seeds", "", "comma-separated seeds (overrides -seed)")
	speed := flag.Float64("speed", 5, "tick loop acceleration (1 = real time)")
	realTimings := flag.Bool("real-timings", false, "run one production-timing match at real time")
	quick := flag.Bool("quick", false, "run one short match + vote rotation (skip zero-vote fallback)")
	outPath := flag.String("out", filepath.Join("tools", "playtest", "out", "last-run.json"), "JSON output path")
	mdPath := flag.String("md", "", "Markdown output path (default: next to -out with .md)")
	timeout := flag.Duration("timeout", 15*time.Minute, "per-scenario timeout")
	flag.Parse()

	var seeds []int64
	if *seedsFlag != "" {
		for _, part := range strings.Split(*seedsFlag, ",") {
			part = strings.TrimSpace(part)
			if part == "" {
				continue
			}
			v, err := strconv.ParseInt(part, 10, 64)
			if err != nil {
				fmt.Fprintf(os.Stderr, "bad -seeds value %q: %v\n", part, err)
				os.Exit(2)
			}
			seeds = append(seeds, v)
		}
	}
	if len(seeds) == 0 {
		seeds = []int64{*seed}
	}
	if *speed <= 0 {
		*speed = 1
	}

	a, err := loadAssets()
	if err != nil {
		fmt.Fprintf(os.Stderr, "playtest setup: %v\n", err)
		os.Exit(2)
	}

	report := &RunReport{GeneratedAt: time.Now().Format(time.RFC3339)}
	start := time.Now()
	if *realTimings {
		seeds = seeds[:1]
		timings := game.DefaultMatchConfig()
		timings.FirstTo = 5
		opts := scenarioOpts{
			Name: "production-timings", Seed: seeds[0], Speed: 1, Timings: timings,
			VoteMode: "normal", TargetMatches: 1, VoteWindow: 15 * time.Second, Timeout: *timeout,
		}
		res, err := runScenario(a, opts, func(f string, args ...interface{}) { fmt.Fprintf(os.Stderr, f+"\n", args...) })
		if err != nil {
			report.Errors = append(report.Errors, err.Error())
		} else {
			report.Scenarios = append(report.Scenarios, res)
		}
		report.RealTimings = true
	} else {
		for _, s := range seeds {
			opts := scenarioOpts{
				Name: "main", Seed: s, Speed: *speed, Timings: shortTimings(),
				VoteMode: "normal", TargetMatches: 3, VoteWindow: 2 * time.Second, Timeout: *timeout,
			}
			if *quick {
				opts.TargetMatches = 1
			}
			res, err := runScenario(a, opts, func(f string, args ...interface{}) { fmt.Fprintf(os.Stderr, f+"\n", args...) })
			if err != nil {
				report.Errors = append(report.Errors, err.Error())
			} else {
				report.Scenarios = append(report.Scenarios, res)
			}
			if *quick {
				continue
			}
			// Zero-vote fallback run on a fresh server: nobody votes, so the
			// random fallback must pick a map other than the one just played.
			zopts := scenarioOpts{
				Name: "zero-vote", Seed: s, Speed: *speed, Timings: shortTimings(),
				VoteMode: "abstain", TargetMatches: 1, VoteWindow: 2 * time.Second, Timeout: *timeout,
			}
			zres, zerr := runScenario(a, zopts, func(f string, args ...interface{}) { fmt.Fprintf(os.Stderr, f+"\n", args...) })
			if zerr != nil {
				report.Errors = append(report.Errors, zerr.Error())
			} else {
				report.Scenarios = append(report.Scenarios, zres)
			}
		}
	}
	report.TotalDurationSec = time.Since(start).Seconds()
	for _, sc := range report.Scenarios {
		report.TotalViolations += len(sc.Violations)
		report.ViolationCounts = sumCounts(report.ViolationCounts, sc.Counts)
		if len(sc.Errors) > 0 {
			report.Errors = append(report.Errors, sc.Errors...)
		}
	}
	sort.Strings(report.Errors)
	report.OK = report.TotalViolations == 0 && len(report.Errors) == 0

	if *mdPath == "" {
		*mdPath = strings.TrimSuffix(*outPath, filepath.Ext(*outPath)) + ".md"
	}
	if err := os.MkdirAll(filepath.Dir(*outPath), 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "mkdir output: %v\n", err)
		os.Exit(2)
	}
	jsonData, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		fmt.Fprintf(os.Stderr, "marshal report: %v\n", err)
		os.Exit(2)
	}
	if err := os.WriteFile(*outPath, jsonData, 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "write json: %v\n", err)
		os.Exit(2)
	}
	md := RenderMarkdown(report)
	if err := os.MkdirAll(filepath.Dir(*mdPath), 0o755); err != nil {
		fmt.Fprintf(os.Stderr, "mkdir md: %v\n", err)
		os.Exit(2)
	}
	if err := os.WriteFile(*mdPath, []byte(md), 0o644); err != nil {
		fmt.Fprintf(os.Stderr, "write markdown: %v\n", err)
		os.Exit(2)
	}
	fmt.Print(md)
	if !report.OK {
		os.Exit(1)
	}
}
