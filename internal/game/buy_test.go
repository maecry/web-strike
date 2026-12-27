package game

import (
	"errors"
	"testing"
)

func startFreeze(t *testing.T, s *Sim, nR, nW int) (rIDs, wIDs []PlayerID) {
	t.Helper()
	rIDs, wIDs = setupTeams(t, s, nR, nW)
	evs := stepTicks(s, 1, nil)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase = %v after readying up, want PhaseFreeze", s.Phase())
	}
	if !hasEvent(evs, EvRoundStart) {
		t.Fatalf("no EvRoundStart")
	}
	return rIDs, wIDs
}

func TestBuyRules(t *testing.T) {
	s, _ := newTestSim(t, func(c *MatchConfig) {
		c.Freeze = 5
		c.BuyWindow = 20
		c.Round = 105
	})
	r, w := startFreeze(t, s, 2, 2)
	raider := s.Player(r[0])
	raider2 := s.Player(r[1])
	warden := s.Player(w[0])
	warden2 := s.Player(w[1])

	// During freeze inside the team's spawn buyzone purchases succeed and
	// deduct the exact data price.
	raider.Money = 6000
	if err := s.Buy(r[0], "marauder"); err != nil {
		t.Fatalf("Buy marauder: %v", err)
	}
	if raider.Money != 6000-2700 || raider.Loadout.Primary != "marauder" {
		t.Errorf("after marauder: money=%d primary=%q", raider.Money, raider.Loadout.Primary)
	}
	warden.Money = 6000
	if err := s.Buy(w[0], "sentinel"); err != nil {
		t.Fatalf("Buy sentinel: %v", err)
	}
	if warden.Money != 6000-3100 || warden.Loadout.Primary != "sentinel" {
		t.Errorf("after sentinel: money=%d primary=%q", warden.Money, warden.Loadout.Primary)
	}

	// Duplicate primary.
	before := raider.Money
	if err := s.Buy(r[0], "marauder"); !errors.Is(err, ErrAlreadyOwned) {
		t.Errorf("duplicate marauder err = %v, want ErrAlreadyOwned", err)
	}
	if raider.Money != before {
		t.Errorf("failed buy changed money %d -> %d", before, raider.Money)
	}
	if err := s.Buy(w[0], "sentinel"); !errors.Is(err, ErrAlreadyOwned) {
		t.Errorf("duplicate sentinel err = %v, want ErrAlreadyOwned", err)
	}

	// Wrong-team items.
	raider.Money = 6000
	for _, item := range []string{"sentinel", "wraith", "lynx", "hush", "defuse_kit", "incendiary"} {
		if err := s.Buy(r[0], item); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("Raider buying %q err = %v, want ErrNotAllowed", item, err)
		}
	}
	warden.Money = 6000
	for _, item := range []string{"marauder", "wasp", "sparrow", "firebomb"} {
		if err := s.Buy(w[0], item); !errors.Is(err, ErrNotAllowed) {
			t.Errorf("Warden buying %q err = %v, want ErrNotAllowed", item, err)
		}
	}
	if raider.Money != 6000 || warden.Money != 6000 {
		t.Errorf("rejected buys changed money: raider=%d warden=%d", raider.Money, warden.Money)
	}
	if err := s.Buy(r[0], "no_such_item"); !errors.Is(err, ErrNotAllowed) {
		t.Errorf("unknown item err = %v, want ErrNotAllowed", err)
	}

	// vest sets Armor=100; vest_helmet sets Helmet (and Armor=100).
	raider2.Money = 6000
	if err := s.Buy(r[1], "vest"); err != nil {
		t.Fatalf("Buy vest: %v", err)
	}
	if raider2.Armor != 100 || raider2.Helmet || raider2.Money != 6000-650 {
		t.Errorf("after vest: armor=%d helmet=%v money=%d", raider2.Armor, raider2.Helmet, raider2.Money)
	}
	if err := s.Buy(r[1], "vest"); !errors.Is(err, ErrAlreadyOwned) {
		t.Errorf("second vest err = %v, want ErrAlreadyOwned", err)
	}
	warden2.Money = 6000
	if err := s.Buy(w[1], "vest_helmet"); err != nil {
		t.Fatalf("Buy vest_helmet: %v", err)
	}
	if warden2.Armor != 100 || !warden2.Helmet || warden2.Money != 6000-1000 {
		t.Errorf("after vest_helmet: armor=%d helmet=%v money=%d", warden2.Armor, warden2.Helmet, warden2.Money)
	}
	if err := s.Buy(w[1], "vest_helmet"); !errors.Is(err, ErrAlreadyOwned) {
		t.Errorf("second vest_helmet err = %v, want ErrAlreadyOwned", err)
	}
	if err := s.Buy(w[1], "defuse_kit"); err != nil {
		t.Fatalf("Buy defuse_kit: %v", err)
	}
	if !warden2.Loadout.DefuseKit || warden2.Money != 6000-1000-400 {
		t.Errorf("after defuse_kit: kit=%v money=%d", warden2.Loadout.DefuseKit, warden2.Money)
	}
	if err := s.Buy(w[1], "defuse_kit"); !errors.Is(err, ErrAlreadyOwned) {
		t.Errorf("second defuse_kit err = %v, want ErrAlreadyOwned", err)
	}

	// Grenade limits: max 4 total, max 2 flashbangs.
	raider.Money = 6000
	for _, item := range []string{"frag", "frag", "smoke", "firebomb"} {
		if err := s.Buy(r[0], item); err != nil {
			t.Fatalf("Buy %s: %v", item, err)
		}
	}
	if got := raider.Loadout.Grenades["frag"]; got != 2 {
		t.Errorf("frag count = %d, want 2", got)
	}
	if raider.Money != 6000-300-300-300-400 {
		t.Errorf("grenade money = %d, want %d", raider.Money, 6000-1300)
	}
	before = raider.Money
	if err := s.Buy(r[0], "frag"); !errors.Is(err, ErrGrenadeLimit) {
		t.Errorf("5th grenade err = %v, want ErrGrenadeLimit", err)
	}
	if raider.Money != before {
		t.Errorf("rejected 5th grenade changed money")
	}
	warden.Money = 6000
	if err := s.Buy(w[0], "flashbang"); err != nil {
		t.Fatalf("flashbang 1: %v", err)
	}
	if err := s.Buy(w[0], "flashbang"); err != nil {
		t.Fatalf("flashbang 2: %v", err)
	}
	if err := s.Buy(w[0], "flashbang"); !errors.Is(err, ErrGrenadeLimit) {
		t.Errorf("3rd flashbang err = %v, want ErrGrenadeLimit", err)
	}
	if got := warden.Loadout.Grenades["flashbang"]; got != 2 || warden.Money != 6000-400 {
		t.Errorf("flashbang count=%d money=%d", got, warden.Money)
	}

	// Insufficient money.
	warden2.Money = 100
	if err := s.Buy(w[1], "sentinel"); !errors.Is(err, ErrNotEnoughMoney) {
		t.Errorf("insufficient funds err = %v, want ErrNotEnoughMoney", err)
	}
	if warden2.Money != 100 || warden2.Loadout.Primary != "" {
		t.Errorf("failed buy changed state: money=%d primary=%q", warden2.Money, warden2.Loadout.Primary)
	}

	t.Run("sell", testSellRules)
}

func testSellRules(t *testing.T) {
	s, _ := newTestSim(t, func(c *MatchConfig) {
		c.Freeze = 5
		c.BuyWindow = 20
		c.Round = 105
	})
	r, w := startFreeze(t, s, 1, 1)
	raider := s.Player(r[0])
	warden := s.Player(w[0])

	raider.Money = 10000
	if err := s.Buy(r[0], "marauder"); err != nil {
		t.Fatalf("Buy marauder: %v", err)
	}
	if err := s.Sell(r[0], "marauder"); err != nil {
		t.Fatalf("Sell marauder: %v", err)
	}
	if raider.Money != 10000 || raider.Loadout.Primary != "" {
		t.Errorf("after selling marauder: money=%d primary=%q, want 10000/empty", raider.Money, raider.Loadout.Primary)
	}
	if err := s.Sell(r[0], "marauder"); !errors.Is(err, ErrNotOwned) {
		t.Errorf("selling unowned marauder err = %v, want ErrNotOwned", err)
	}
	// Selling the default pistol is refused.
	if err := s.Sell(r[0], "sparrow"); !errors.Is(err, ErrNotOwned) {
		t.Errorf("selling default pistol err = %v, want ErrNotOwned", err)
	}
	if raider.Loadout.Secondary != "sparrow" {
		t.Errorf("default pistol removed")
	}
	// Buying another pistol replaces the secondary; selling restores the default.
	if err := s.Buy(r[0], "rook"); err != nil {
		t.Fatalf("Buy rook: %v", err)
	}
	if raider.Loadout.Secondary != "rook" || raider.Money != 10000-300 {
		t.Fatalf("after rook: secondary=%q money=%d", raider.Loadout.Secondary, raider.Money)
	}
	if err := s.Sell(r[0], "rook"); err != nil {
		t.Fatalf("Sell rook: %v", err)
	}
	if raider.Loadout.Secondary != "sparrow" || raider.Money != 10000 {
		t.Errorf("after selling rook: secondary=%q money=%d", raider.Loadout.Secondary, raider.Money)
	}
	// Grenades sell for exact price and decrement/remove the count.
	if err := s.Buy(r[0], "frag"); err != nil {
		t.Fatal(err)
	}
	if err := s.Buy(r[0], "frag"); err != nil {
		t.Fatal(err)
	}
	if err := s.Sell(r[0], "frag"); err != nil {
		t.Fatalf("Sell frag: %v", err)
	}
	if raider.Loadout.Grenades["frag"] != 1 || raider.Money != 10000-300 {
		t.Errorf("after selling one frag: count=%d money=%d", raider.Loadout.Grenades["frag"], raider.Money)
	}
	if err := s.Sell(r[0], "frag"); err != nil {
		t.Fatal(err)
	}
	if _, ok := raider.Loadout.Grenades["frag"]; ok || raider.Money != 10000 {
		t.Errorf("after selling last frag: grenades=%v money=%d", raider.Loadout.Grenades, raider.Money)
	}
	if err := s.Sell(r[0], "frag"); !errors.Is(err, ErrNotOwned) {
		t.Errorf("selling missing frag err = %v, want ErrNotOwned", err)
	}
	// Gear is not sellable.
	warden.Money = 5000
	if err := s.Buy(w[0], "vest"); err != nil {
		t.Fatal(err)
	}
	if err := s.Sell(w[0], "vest"); !errors.Is(err, ErrNotOwned) {
		t.Errorf("selling vest err = %v, want ErrNotOwned", err)
	}
	if warden.Armor != 100 {
		t.Errorf("failed vest sell changed armor")
	}
}

func TestBuyWindowAndZones(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.Freeze = 5
		c.BuyWindow = 20
		c.Round = 105
	})
	r, w := startFreeze(t, s, 2, 2)
	raider := s.Player(r[0])
	warden := s.Player(w[0])
	raider.Money = 5000
	warden.Money = 5000

	// Outside own buyzone (even during freeze) is refused.
	placePlayer(raider, Vec3{X: 0, Y: 0, Z: 0})
	if err := s.Buy(r[0], "marauder"); !errors.Is(err, ErrNotInBuyZone) {
		t.Errorf("outside buyzone err = %v, want ErrNotInBuyZone", err)
	}
	if err := s.Sell(r[0], "sparrow"); !errors.Is(err, ErrNotInBuyZone) {
		t.Errorf("sell outside buyzone err = %v, want ErrNotInBuyZone", err)
	}
	// Standing in the enemy buyzone is not one's own buyzone.
	placePlayer(raider, Vec3{X: -300, Y: 64, Z: 1400})
	placePlayer(warden, Vec3{X: -300, Y: 64, Z: 1400})
	if err := s.Buy(w[0], "sentinel"); !errors.Is(err, ErrNotInBuyZone) {
		t.Errorf("warden in Raider spawn err = %v, want ErrNotInBuyZone", err)
	}
	placePlayer(raider, Vec3{X: -300, Y: 64, Z: 1400})
	placePlayer(warden, Vec3{X: 0, Y: 48, Z: -1600})

	// Freeze ends after 5 s. Buying stays open for the first 20 s of live.
	advanceTo(t, s, PhaseLive, 100000)
	if s.Phase() != PhaseLive {
		t.Fatalf("not live")
	}
	if err := s.Buy(r[0], "vest"); err != nil {
		t.Fatalf("Buy early live in buyzone: %v", err)
	}
	stepTicks(s, ticksFor(cfg.BuyWindow)-1, nil) // first 20 s of live still open
	if err := s.Buy(w[0], "vest"); err != nil {
		t.Fatalf("Buy at 19.98 s live: %v", err)
	}
	stepTicks(s, 1, nil) // now 20 s of live elapsed
	if err := s.Buy(r[0], "marauder"); !errors.Is(err, ErrBuyClosed) {
		t.Errorf("Buy after 20 s live err = %v, want ErrBuyClosed", err)
	}
	if err := s.Sell(r[0], "vest"); !errors.Is(err, ErrBuyClosed) {
		t.Errorf("Sell after 20 s live err = %v, want ErrBuyClosed", err)
	}
	if raider.Money != 5000-650 || warden.Money != 5000-650 {
		t.Errorf("money = %d/%d, want %d", raider.Money, warden.Money, 5000-650)
	}
}

func TestLoadoutPersistenceWithinHalf(t *testing.T) {
	s, cfg := newTestSim(t, func(c *MatchConfig) {
		c.FirstTo = 8
		c.Freeze = 0.25
		c.RoundEndDelay = 0.25
		c.Plant = 0.25
		c.Defuse = 0.5
		c.DefuseKit = 0.1
	})
	r, w := startLive(t, s, 2, 2)
	raiderA, raiderB := s.Player(r[0]), s.Player(r[1])
	wardenA, wardenB := s.Player(w[0]), s.Player(w[1])
	if c := bombCarrier(s); c != r[0] {
		t.Fatalf("carrier = %d, want lowest-ID Raider %d", c, r[0])
	}

	// Buy during freeze: Raider A full-buys plus two frags; Warden B buys
	// rifle, vest+helmet, kit and a smoke.
	raiderA.Money = 10000
	for _, item := range []string{"marauder", "vest", "frag", "frag"} {
		if err := s.Buy(r[0], item); err != nil {
			t.Fatalf("Buy raider %s: %v", item, err)
		}
	}
	wardenB.Money = 10000
	for _, item := range []string{"sentinel", "vest_helmet", "defuse_kit", "smoke"} {
		if err := s.Buy(w[1], item); err != nil {
			t.Fatalf("Buy warden %s: %v", item, err)
		}
	}
	if err := s.Buy(r[0], "marauder"); !errors.Is(err, ErrAlreadyOwned) {
		t.Fatalf("sanity: duplicate buy err = %v", err)
	}

	advanceTo(t, s, PhaseLive, 100000)
	// Fire a few rounds so the round reset must refill magazines.
	shootUp := func(p *Player, ticks int) {
		for i := 0; i < ticks; i++ {
			s.Step(map[PlayerID]Input{p.ID: {Yaw: float32(p.Yaw), Pitch: 89, Buttons: BtnFire}})
		}
	}
	shootUp(raiderA, 15) // marauder cycle 0.1 s: shots at 0, 7, 14 ticks -> 3 shots
	shootUp(wardenB, 8)  // sentinel cycle 0.09 s: shots at 0, 6 ticks -> 2 shots
	if am := s.ActiveWeapon(raiderA); am == nil || am.ID != "marauder" || am.Ammo != 27 {
		t.Fatalf("raiderA marauder after firing = %+v, want 27 ammo", am)
	}
	if am := s.ActiveWeapon(wardenB); am == nil || am.ID != "sentinel" || am.Ammo != 28 {
		t.Fatalf("wardenB sentinel after firing = %+v, want 28 ammo", am)
	}
	// raiderB and wardenA (no purchases) die.
	killPlayer(t, s, r[1], w[1])
	killPlayer(t, s, w[0], r[0])
	if s.Phase() != PhaseLive {
		t.Fatalf("round ended too early: %v", s.Phase())
	}
	// Raider A takes some armor damage and survives.
	s.ApplyDamage(raiderA, 5, 30, w[1], "hush", false)
	if raiderA.Armor != 70 || raiderA.Health != 95 || !raiderA.Alive {
		t.Fatalf("after armor damage: armor=%d hp=%d alive=%v", raiderA.Armor, raiderA.Health, raiderA.Alive)
	}

	// Plant then let the kit-equipped Warden B defuse: Wardens win, Raider A
	// (carrier) and Warden B both survive.
	plantAt(t, s, cfg, r[0], testSiteB)
	placePlayer(wardenB, testSiteB.Add(Vec3{X: 12}))
	evs := stepTicks(s, ticksFor(cfg.DefuseKit), map[PlayerID]Input{w[1]: {Buttons: BtnUse}})
	if !hasEvent(evs, EvDefused) {
		t.Fatalf("no EvDefused")
	}
	if s.Phase() != PhaseRoundEnd || s.RoundWinner() != TeamWardens {
		t.Fatalf("phase=%v winner=%v, want RoundEnd/Wardens", s.Phase(), s.RoundWinner())
	}

	// Next freeze.
	advanceTo(t, s, PhaseFreeze, 100000)
	if s.Phase() != PhaseFreeze {
		t.Fatalf("phase = %v, want PhaseFreeze", s.Phase())
	}
	// Survivor Raider A keeps remaining armor, primary, grenades and Charge.
	if !raiderA.Alive || raiderA.Health != 100 {
		t.Errorf("raiderA respawn: alive=%v hp=%d", raiderA.Alive, raiderA.Health)
	}
	if raiderA.Armor != 70 || raiderA.Loadout.Primary != "marauder" ||
		raiderA.Loadout.Grenades["frag"] != 2 || raiderA.Loadout.Secondary != "sparrow" ||
		!raiderA.Loadout.HasBlade || !raiderA.Loadout.HasBomb {
		t.Errorf("raiderA loadout not persisted: armor=%d loadout=%+v", raiderA.Armor, raiderA.Loadout)
	}
	if s.Bomb.Phase != BombCarried || s.Bomb.Carrier != r[0] {
		t.Errorf("Charge not kept by surviving carrier: %+v", s.Bomb)
	}
	// raiderA spent 2700+650+600 = 3950 from 10000, killed wardenA (+300),
	// then +1400 loss +800 plant bonus.
	if raiderA.Money != 10000-3950+300+1400+800 {
		t.Errorf("raiderA money = %d, want %d", raiderA.Money, 10000-3950+300+1400+800)
	}
	// Survivor Warden B keeps rifle, armor+helmet, kit and smoke.
	if !wardenB.Alive || wardenB.Armor != 100 || !wardenB.Helmet || wardenB.Loadout.Primary != "sentinel" ||
		!wardenB.Loadout.DefuseKit || wardenB.Loadout.Grenades["smoke"] != 1 || wardenB.Loadout.Secondary != "hush" {
		t.Errorf("wardenB loadout not persisted: armor=%d helmet=%v loadout=%+v", wardenB.Armor, wardenB.Helmet, wardenB.Loadout)
	}
	if wardenB.Money != 10000-3100-1000-400-300+300+3250 {
		t.Errorf("wardenB money = %d, want %d", wardenB.Money, 10000-4800+300+3250)
	}
	// Dead players lose everything except default pistol + blade; they keep money.
	if !raiderB.Alive || raiderB.Health != 100 || raiderB.Armor != 0 || raiderB.Helmet ||
		raiderB.Loadout.Primary != "" || raiderB.Loadout.Secondary != "sparrow" || !raiderB.Loadout.HasBlade ||
		len(raiderB.Loadout.Grenades) != 0 || raiderB.Loadout.DefuseKit || raiderB.Loadout.HasBomb {
		t.Errorf("dead raiderB kept gear: %+v", raiderB)
	}
	// raiderB started with 800, lost the round (+1400) and got the plant bonus (+800).
	if raiderB.Money != 800+1400+800 {
		t.Errorf("dead raiderB money = %d, want %d", raiderB.Money, 800+1400+800)
	}
	if !wardenA.Alive || wardenA.Armor != 0 || wardenA.Helmet || wardenA.Loadout.Primary != "" ||
		wardenA.Loadout.Secondary != "hush" || !wardenA.Loadout.HasBlade ||
		len(wardenA.Loadout.Grenades) != 0 || wardenA.Loadout.DefuseKit || wardenA.Loadout.HasBomb {
		t.Errorf("dead wardenA kept gear: %+v", wardenA)
	}
	if wardenA.Money != 800+3250 {
		t.Errorf("dead wardenA money = %d, want %d", wardenA.Money, 800+3250)
	}
	// Survivors get full magazines/reserve for their kept weapons at round reset.
	if am := s.ActiveWeapon(raiderA); am == nil || am.ID != "marauder" || am.Ammo != 30 || am.Reserve != 90 {
		t.Errorf("raiderA ammo not refilled: %+v, want marauder 30/90", am)
	}
	if am := s.ActiveWeapon(wardenB); am == nil || am.ID != "sentinel" || am.Ammo != 30 || am.Reserve != 90 {
		t.Errorf("wardenB ammo not refilled: %+v, want sentinel 30/90", am)
	}
	// Dead players lose all weapons except a fresh default pistol and blade.
	for _, tc := range []struct {
		p      *Player
		pistol string
	}{
		{raiderB, "sparrow"},
		{wardenA, "hush"},
	} {
		pd := s.Data().Weapons[tc.pistol]
		if len(tc.p.Weapons) != 2 {
			t.Errorf("dead player %d weapons = %d entries, want pistol+blade only", tc.p.ID, len(tc.p.Weapons))
		}
		if _, ok := tc.p.Weapons["blade"]; !ok {
			t.Errorf("dead player %d missing blade", tc.p.ID)
		}
		if am := s.ActiveWeapon(tc.p); am == nil || am.ID != tc.pistol || am.Ammo != pd.MagSize || am.Reserve != pd.ReserveMax {
			t.Errorf("dead player %d weapon = %+v, want fresh %s %d/%d", tc.p.ID, am, tc.pistol, pd.MagSize, pd.ReserveMax)
		}
	}
}
