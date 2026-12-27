package main

import (
	"webstrike/internal/game"
)

// Role is a bot persona. Every team fields one bot of each role.
type Role string

const (
	RoleEntry   Role = "entry"
	RoleAnchor  Role = "anchor"
	RoleSupport Role = "support"
	RoleLurker  Role = "lurker"
	RoleIGL     Role = "igl"
)

// Persona tunes one bot's senses, reactions and map vote preference.
type Persona struct {
	Role          Role
	FOVHalf       float64 // half-angle of horizontal vision cone in degrees
	ReactionTicks int     // ticks between first sighting and opening fire
	VoteOrder     []string
}

var personas = map[Role]Persona{
	// 6 of 10 bots (entry/support/igl on both teams) put medina first, 4 put zoco first.
	RoleEntry:   {Role: RoleEntry, FOVHalf: 58, ReactionTicks: 5, VoteOrder: []string{"medina", "zoco", "siesta"}},
	RoleAnchor:  {Role: RoleAnchor, FOVHalf: 50, ReactionTicks: 7, VoteOrder: []string{"zoco", "siesta", "medina"}},
	RoleSupport: {Role: RoleSupport, FOVHalf: 56, ReactionTicks: 7, VoteOrder: []string{"medina", "zoco", "siesta"}},
	RoleLurker:  {Role: RoleLurker, FOVHalf: 66, ReactionTicks: 6, VoteOrder: []string{"zoco", "medina", "siesta"}},
	RoleIGL:     {Role: RoleIGL, FOVHalf: 56, ReactionTicks: 6, VoteOrder: []string{"medina", "zoco", "siesta"}},
}

// BotSpec is the static definition of one of the ten bots.
type BotSpec struct {
	Index       int
	Name        string
	Role        Role
	DesiredTeam game.Team
}

var botSpecs = []BotSpec{
	{0, "Ada", RoleEntry, game.TeamRaiders},
	{1, "Bram", RoleAnchor, game.TeamRaiders},
	{2, "Cora", RoleSupport, game.TeamRaiders},
	{3, "Dax", RoleLurker, game.TeamRaiders},
	{4, "Elin", RoleIGL, game.TeamRaiders},
	{5, "Faye", RoleEntry, game.TeamWardens},
	{6, "Gil", RoleAnchor, game.TeamWardens},
	{7, "Hana", RoleSupport, game.TeamWardens},
	{8, "Ivo", RoleLurker, game.TeamWardens},
	{9, "Juno", RoleIGL, game.TeamWardens},
}

// PreferredVote picks the persona's favourite map among options that is not
// lastMap (so nobody votes to replay the map just played while alternatives
// exist). It returns the last map only when it is the sole option.
func PreferredVote(p Persona, lastMap string, options []string) (string, bool) {
	has := func(m string) bool {
		for _, o := range options {
			if o == m {
				return true
			}
		}
		return false
	}
	for _, m := range p.VoteOrder {
		if m != lastMap && has(m) {
			return m, true
		}
	}
	if has(lastMap) {
		return lastMap, true
	}
	if len(options) > 0 {
		return options[0], true
	}
	return "", false
}

// BuyState is the snapshot-derived loadout used to plan purchases.
type BuyState struct {
	Money     int
	Primary   string
	Secondary string
	Armor     int
	Helmet    bool
	DefuseKit bool
	Grenades  [5]int // game.GrenadeOrder: frag, flashbang, smoke, firebomb, incendiary
}

// BuyItem is one planned purchase.
type BuyItem struct {
	Item  string
	Price int
}

func itemPrice(gd *game.GameData, id string) int {
	if w, ok := gd.Weapons[id]; ok {
		return w.Price
	}
	if g, ok := gd.Gear[id]; ok {
		return g.Price
	}
	if g, ok := gd.Grenades[id]; ok {
		return g.Price
	}
	return 0
}

// PlanBuys returns the ordered purchases for one freeze period. It simulates
// spending on a local copy so the plan never exceeds Money and never repeats
// an owned item.
func PlanBuys(role Role, team game.Team, st BuyState, gd *game.GameData) []BuyItem {
	var plan []BuyItem
	buy := func(item string) bool {
		price := itemPrice(gd, item)
		if price <= 0 || st.Money < price {
			return false
		}
		st.Money -= price
		plan = append(plan, BuyItem{Item: item, Price: price})
		return true
	}
	teamKey := TeamKey(team)
	rifles := map[string]struct{ top, mid, cheap string }{
		"raiders": {"marauder", "jackal", "wasp"},
		"wardens": {"sentinel", "lynx", "veil"},
	}[teamKey]

	buyRifle := func() {
		if st.Primary != "" {
			return
		}
		topP, midP, cheapP := itemPrice(gd, rifles.top), itemPrice(gd, rifles.mid), itemPrice(gd, rifles.cheap)
		switch {
		case st.Money >= topP+650:
			buy(rifles.top)
		case st.Money >= midP:
			buy(rifles.mid)
		case st.Money >= cheapP:
			buy(rifles.cheap)
		}
	}
	buyArmor := func() {
		if st.Armor >= 100 {
			return
		}
		if st.Money >= 1000 {
			if buy("vest_helmet") {
				st.Armor, st.Helmet = 100, true
			}
			return
		}
		if st.Money >= 650 {
			if buy("vest") {
				st.Armor = 100
			}
		}
	}
	buyNade := func(item string, idx int, max int, needMoneyAfter int) {
		if st.Grenades[idx] >= max || st.Money-itemPrice(gd, item) < needMoneyAfter {
			return
		}
		if buy(item) {
			st.Grenades[idx]++
		}
	}

	switch role {
	case RoleEntry, RoleLurker:
		buyRifle()
		buyArmor()
		buyNade("flashbang", 1, 1, 0)
	case RoleAnchor:
		// AWPer saves for the bolt-action rifle before spending on armor;
		// wardens also carry the defuse kit.
		if team == game.TeamWardens && !st.DefuseKit && st.Money >= 800 && st.Primary != "" {
			if buy("defuse_kit") {
				st.DefuseKit = true
			}
		}
		if st.Primary == "" {
			if st.Money >= itemPrice(gd, "kestrel") {
				if buy("kestrel") {
					st.Primary = "kestrel"
				}
			}
		}
		if st.Primary != "" {
			buyArmor()
		}
		if team == game.TeamWardens && !st.DefuseKit && st.Money >= 400 {
			if buy("defuse_kit") {
				st.DefuseKit = true
			}
		}
	case RoleSupport:
		buyNade("smoke", 2, 1, 0)
		buyNade("flashbang", 1, 1, 0)
		buyNade("frag", 0, 1, 650) // keep vest money once possible
		buyArmor()
		buyRifle()
	case RoleIGL:
		buyRifle()
		buyArmor()
		if team == game.TeamWardens && !st.DefuseKit && st.Money >= 400 {
			if buy("defuse_kit") {
				st.DefuseKit = true
			}
		}
		buyNade("smoke", 2, 1, 0)
		buyNade("flashbang", 1, 1, 0)
		buyNade("frag", 0, 1, 0)
	}
	return plan
}
