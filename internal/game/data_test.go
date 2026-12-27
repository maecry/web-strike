package game

import (
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func testData(t *testing.T) *GameData {
	t.Helper()
	raw, err := os.ReadFile("testdata/weapons.json")
	if err != nil {
		t.Fatalf("read testdata: %v", err)
	}
	gd, err := LoadGameData(raw)
	if err != nil {
		t.Fatalf("LoadGameData(testdata): %v", err)
	}
	return gd
}

func TestLoadGameData(t *testing.T) {
	raw, err := os.ReadFile("testdata/weapons.json")
	if err != nil {
		t.Fatalf("read testdata: %v", err)
	}
	gd, err := LoadGameData(raw)
	if err != nil {
		t.Fatalf("LoadGameData: %v", err)
	}
	if len(gd.Weapons) != 14 {
		t.Errorf("weapons = %d, want 14", len(gd.Weapons))
	}
	for _, id := range []string{
		"blade", "sparrow", "hush", "rook", "hammer", "wasp", "veil", "jackal",
		"lynx", "marauder", "sentinel", "wraith", "kestrel", "titan",
	} {
		if _, ok := gd.Weapons[id]; !ok {
			t.Errorf("missing weapon %q", id)
		}
	}
	for _, id := range []string{"frag", "flashbang", "smoke", "firebomb", "incendiary"} {
		if _, ok := gd.Grenades[id]; !ok {
			t.Errorf("missing grenade %q", id)
		}
	}
	for _, id := range []string{"vest", "vest_helmet", "defuse_kit"} {
		if _, ok := gd.Gear[id]; !ok {
			t.Errorf("missing gear %q", id)
		}
	}

	m := gd.Weapons["marauder"]
	if m.Price != 2700 || m.Damage != 36 || m.ArmorRatio != 1.55 || m.Penetration != 2 ||
		m.Range != 8192 || m.CycleTime != 0.1 || m.MagSize != 30 || m.ReserveMax != 90 ||
		m.MaxSpeed != 215 || m.KillReward != 300 || m.Team != "raiders" || m.Slot != "primary" {
		t.Errorf("marauder = %+v, does not match reference values", m)
	}
	if m.ReloadTime != 2.5 || m.Model.View == "" || m.Sounds.Fire == "" || len(m.FireModes) == 0 {
		t.Errorf("marauder tuning fields not parsed: %+v", m)
	}
	if gd.Weapons["blade"].KillReward != 1500 {
		t.Errorf("blade killReward = %d, want 1500", gd.Weapons["blade"].KillReward)
	}
	if gd.Weapons["wasp"].KillReward != 600 || gd.Weapons["titan"].KillReward != 100 {
		t.Errorf("wasp/titan killReward = %d/%d, want 600/100", gd.Weapons["wasp"].KillReward, gd.Weapons["titan"].KillReward)
	}
	if gd.Weapons["sentinel"].Team != "wardens" || gd.Weapons["sparrow"].Team != "raiders" || gd.Weapons["hush"].Team != "wardens" {
		t.Errorf("weapon teams not parsed: sentinel=%q sparrow=%q hush=%q",
			gd.Weapons["sentinel"].Team, gd.Weapons["sparrow"].Team, gd.Weapons["hush"].Team)
	}
	if gd.Gear["defuse_kit"].Team != "wardens" || gd.Gear["defuse_kit"].Price != 400 ||
		gd.Gear["vest"].Price != 650 || gd.Gear["vest_helmet"].Price != 1000 {
		t.Errorf("gear not parsed: %+v", gd.Gear)
	}
	if gd.Grenades["flashbang"].Price != 200 || gd.Grenades["firebomb"].Team != "raiders" ||
		gd.Grenades["incendiary"].Team != "wardens" || gd.Grenades["frag"].Spec.Radius != 350 {
		t.Errorf("grenades not parsed: %+v", gd.Grenades)
	}
	e := gd.Economy
	if e.StartMoney != 800 || e.MaxMoney != 16000 || e.WinReward != 3250 || e.PlantBonus != 800 || e.BuyTimeSeconds != 20 {
		t.Errorf("economy = %+v", e)
	}
	if len(e.LossLadder) != 5 || e.LossLadder[0] != 1400 || e.LossLadder[4] != 3400 {
		t.Errorf("lossLadder = %v", e.LossLadder)
	}

	mutate := func(t *testing.T, fn func(root map[string]any)) error {
		t.Helper()
		var root map[string]any
		if err := json.Unmarshal(raw, &root); err != nil {
			t.Fatalf("unmarshal raw: %v", err)
		}
		fn(root)
		out, err := json.Marshal(root)
		if err != nil {
			t.Fatalf("marshal mutated: %v", err)
		}
		_, err = LoadGameData(out)
		return err
	}

	t.Run("missing weapon", func(t *testing.T) {
		err := mutate(t, func(root map[string]any) {
			delete(root["weapons"].(map[string]any), "titan")
		})
		if err == nil || !strings.Contains(err.Error(), "titan") {
			t.Errorf("err = %v, want error naming titan", err)
		}
	})
	t.Run("zero damage", func(t *testing.T) {
		err := mutate(t, func(root map[string]any) {
			root["weapons"].(map[string]any)["marauder"].(map[string]any)["damage"] = 0
		})
		if err == nil || !strings.Contains(err.Error(), "marauder") {
			t.Errorf("err = %v, want error naming marauder", err)
		}
	})
	t.Run("zero cycleTime", func(t *testing.T) {
		err := mutate(t, func(root map[string]any) {
			root["weapons"].(map[string]any)["wasp"].(map[string]any)["cycleTime"] = 0
		})
		if err == nil || !strings.Contains(err.Error(), "wasp") {
			t.Errorf("err = %v, want error naming wasp", err)
		}
	})
	t.Run("marauder wrong price", func(t *testing.T) {
		err := mutate(t, func(root map[string]any) {
			root["weapons"].(map[string]any)["marauder"].(map[string]any)["price"] = 2500
		})
		if err == nil || !strings.Contains(err.Error(), "marauder") {
			t.Errorf("err = %v, want error naming marauder", err)
		}
	})
	t.Run("missing grenade", func(t *testing.T) {
		err := mutate(t, func(root map[string]any) {
			delete(root["grenades"].(map[string]any), "flashbang")
		})
		if err == nil || !strings.Contains(err.Error(), "flashbang") {
			t.Errorf("err = %v, want error naming flashbang", err)
		}
	})
	t.Run("missing gear", func(t *testing.T) {
		err := mutate(t, func(root map[string]any) {
			delete(root["gear"].(map[string]any), "vest")
		})
		if err == nil || !strings.Contains(err.Error(), "vest") {
			t.Errorf("err = %v, want error naming vest", err)
		}
	})
	if _, err := LoadGameData([]byte("{")); err == nil {
		t.Errorf("invalid JSON accepted")
	}
}

func TestDefaultConfig(t *testing.T) {
	cfg := DefaultMatchConfig()
	want := MatchConfig{
		FirstTo: 8, Freeze: 5, Round: 105, Bomb: 40, Plant: 3.2,
		Defuse: 10, DefuseKit: 5, BuyWindow: 20, RoundEndDelay: 5, Seed: 1,
	}
	if cfg != want {
		t.Errorf("DefaultMatchConfig() = %+v, want %+v", cfg, want)
	}
}
