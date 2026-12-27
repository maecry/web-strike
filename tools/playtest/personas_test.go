package main

import (
	"os"
	"testing"

	"webstrike/internal/game"
)

func testGameData(t *testing.T) *game.GameData {
	t.Helper()
	raw, err := os.ReadFile("../../internal/game/testdata/weapons.json")
	if err != nil {
		t.Fatalf("read weapons: %v", err)
	}
	gd, err := game.LoadGameData(raw)
	if err != nil {
		t.Fatalf("LoadGameData: %v", err)
	}
	return gd
}

func TestPreferredVoteAvoidsLastMapAndMajorities(t *testing.T) {
	all := []string{"siesta", "medina", "zoco"}
	tally := func(last string) map[string]int {
		counts := map[string]int{}
		for _, spec := range botSpecs {
			m, ok := PreferredVote(personas[spec.Role], last, all)
			if !ok {
				t.Fatalf("no vote for %s", spec.Name)
			}
			if m == last {
				t.Errorf("%s voted to replay last map %s", spec.Name, last)
			}
			counts[m]++
		}
		return counts
	}
	if got := tally("siesta"); got["medina"] != 6 || got["zoco"] != 4 || got["siesta"] != 0 {
		t.Errorf("votes with last=siesta: %v, want medina 6 zoco 4", got)
	}
	if got := tally("medina"); got["zoco"] != 10 || got["medina"] != 0 {
		t.Errorf("votes with last=medina: %v, want zoco 10", got)
	}
	if got := tally("zoco"); got["medina"] != 8 || got["siesta"] != 2 || got["zoco"] != 0 {
		t.Errorf("votes with last=zoco: %v, want medina 8 siesta 2", got)
	}
	// Last map is returned only when it is the sole option.
	if m, ok := PreferredVote(personas[RoleEntry], "siesta", []string{"siesta"}); !ok || m != "siesta" {
		t.Errorf("single option vote = %q %v, want siesta", m, ok)
	}
	// Options outside the preference list fall back to the first available.
	if m, ok := PreferredVote(personas[RoleEntry], "siesta", []string{"dust"}); !ok || m != "dust" {
		t.Errorf("unknown option vote = %q %v, want dust", m, ok)
	}
	if _, ok := PreferredVote(personas[RoleEntry], "siesta", nil); ok {
		t.Error("no options should yield no vote")
	}
}

func TestPickSiteDeterministicAndInRange(t *testing.T) {
	seenA, seenB := 0, 0
	for round := 1; round <= 20; round++ {
		for _, team := range []game.Team{game.TeamRaiders, game.TeamWardens} {
			for _, def := range []bool{false, true} {
				s1 := pickSite(7, round, team, def)
				s2 := pickSite(7, round, team, def)
				if s1 != s2 {
					t.Fatalf("pickSite not deterministic: %s vs %s", s1, s2)
				}
				if s1 != "a" && s1 != "b" {
					t.Fatalf("pickSite = %q", s1)
				}
				if s1 == "a" {
					seenA++
				} else {
					seenB++
				}
			}
		}
	}
	if seenA == 0 || seenB == 0 {
		t.Errorf("pickSite never varied: a=%d b=%d", seenA, seenB)
	}
}

func TestPlanBuysRespectsMoneyAndOwnership(t *testing.T) {
	gd := testGameData(t)
	checkPlan := func(label string, role Role, team game.Team, st BuyState) []BuyItem {
		t.Helper()
		plan := PlanBuys(role, team, st, gd)
		spent := 0
		seen := map[string]bool{}
		for _, it := range plan {
			if seen[it.Item] {
				t.Errorf("%s: duplicate item %s", label, it.Item)
			}
			seen[it.Item] = true
			if it.Price != itemPrice(gd, it.Item) || it.Price <= 0 {
				t.Errorf("%s: bad price for %s: %d", label, it.Item, it.Price)
			}
			spent += it.Price
		}
		if spent > st.Money {
			t.Errorf("%s: plan costs %d > money %d (%v)", label, spent, st.Money, plan)
		}
		return plan
	}
	has := func(plan []BuyItem, item string) bool {
		for _, it := range plan {
			if it.Item == item {
				return true
			}
		}
		return false
	}
	start := BuyState{Money: 800, Secondary: "sparrow"}
	// Entry raider on pistol round: vest only.
	if plan := checkPlan("entry start", RoleEntry, game.TeamRaiders, start); !has(plan, "vest") || has(plan, "wasp") {
		t.Errorf("entry start plan = %v, want vest", plan)
	}
	// Support raider on pistol round: smoke + flash, no frag (keeps reserve).
	if plan := checkPlan("support start", RoleSupport, game.TeamRaiders, start); !has(plan, "smoke") || !has(plan, "flashbang") || has(plan, "frag") || has(plan, "vest") {
		t.Errorf("support start plan = %v, want smoke+flash", plan)
	}
	// Anchor saves the pistol round and buys the bolt rifle next round.
	if plan := checkPlan("anchor start", RoleAnchor, game.TeamRaiders, start); len(plan) != 0 {
		t.Errorf("anchor start plan = %v, want empty (save)", plan)
	}
	rich := BuyState{Money: 2200, Secondary: "sparrow"}
	if plan := checkPlan("anchor 2200", RoleAnchor, game.TeamRaiders, rich); !has(plan, "kestrel") || has(plan, "vest") {
		t.Errorf("anchor 2200 plan = %v, want kestrel only", plan)
	}
	// Warden anchor with a rifle buys the defuse kit.
	wardenRich := BuyState{Money: 2400, Primary: "kestrel", Secondary: "hush", Armor: 100, Helmet: true}
	if plan := checkPlan("warden anchor kit", RoleAnchor, game.TeamWardens, wardenRich); !has(plan, "defuse_kit") {
		t.Errorf("warden anchor kit plan = %v, want defuse_kit", plan)
	}
	// Owned items are never re-bought.
	owned := BuyState{Money: 9000, Primary: "marauder", Secondary: "sparrow", Armor: 100, Helmet: true,
		Grenades: [5]int{1, 1, 1, 0, 0}}
	for _, role := range []Role{RoleEntry, RoleAnchor, RoleSupport, RoleLurker, RoleIGL} {
		for _, team := range []game.Team{game.TeamRaiders, game.TeamWardens} {
			st := owned
			if team == game.TeamWardens {
				st.Primary = "sentinel"
				st.Secondary = "hush"
				st.DefuseKit = true
			}
			if plan := checkPlan("owned "+string(role)+" "+team.String(), role, team, st); len(plan) != 0 {
				t.Errorf("owned %s %s: bought %v", role, team, plan)
			}
		}
	}
	// Every role/team can afford a plan at max money and never overspends.
	maxed := BuyState{Money: 16000, Secondary: "hush"}
	for _, role := range []Role{RoleEntry, RoleAnchor, RoleSupport, RoleLurker, RoleIGL} {
		plan := checkPlan("maxed "+string(role), role, game.TeamWardens, maxed)
		if len(plan) == 0 {
			t.Errorf("maxed %s bought nothing", role)
		}
	}
}
