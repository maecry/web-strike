package lobby

import (
	"testing"
	"time"

	"webstrike/internal/game"
)

func TestHarnessConfigOverrides(t *testing.T) {
	mapJSON, weaponsJSON, manifestJSON := testData(t)
	srv, err := NewServer(Config{
		FS: testFS(), MapJSON: mapJSON, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON,
		FirstTo: 5, Seed: 3,
		Harness: &HarnessConfig{
			Match:        game.MatchConfig{Freeze: 1, Round: 30, Bomb: 10, Plant: 1.2, Defuse: 1.2, DefuseKit: 0.8, BuyWindow: 5, RoundEndDelay: 1},
			VoteDuration: 2 * time.Second, TickInterval: 5 * time.Millisecond, RateLimit: 512,
		},
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	cfg := srv.sim.Config()
	if cfg.FirstTo != 5 || cfg.Freeze != 1 || cfg.Round != 30 || cfg.Bomb != 10 || cfg.Plant != 1.2 || cfg.DefuseKit != 0.8 || cfg.Seed != 3 {
		t.Errorf("harness match config = %+v", cfg)
	}
	if srv.voteTicks != 128 || srv.tickEvery != 5*time.Millisecond || srv.rateLimit != 512 {
		t.Errorf("harness overrides = voteTicks %d tickEvery %v rateLimit %d", srv.voteTicks, srv.tickEvery, srv.rateLimit)
	}

	def := newTestLobby(t, 8)
	dcfg := def.sim.Config()
	if dcfg.FirstTo != 8 || dcfg.Freeze != game.DefaultMatchConfig().Freeze || def.voteTicks != 15*game.TickRate ||
		def.tickEvery != time.Second/game.TickRate || def.rateLimit != maxMessagesPerSecond {
		t.Errorf("defaults changed: cfg %+v voteTicks %d tickEvery %v rateLimit %d", dcfg, def.voteTicks, def.tickEvery, def.rateLimit)
	}

	// Invalid FirstTo in the harness block falls back to the default 8.
	srv3, err := NewServer(Config{
		FS: testFS(), MapJSON: mapJSON, WeaponsJSON: weaponsJSON, ManifestJSON: manifestJSON,
		Harness: &HarnessConfig{Match: game.MatchConfig{Freeze: 2}},
	})
	if err != nil {
		t.Fatalf("NewServer: %v", err)
	}
	if got := srv3.sim.Config(); got.FirstTo != 8 || got.Freeze != 2 || got.Round != game.DefaultMatchConfig().Round {
		t.Errorf("partial harness config = %+v", got)
	}
}
