package game

import "fmt"

const (
	maxGrenades   = 4
	maxFlashbangs = 2
)

type itemKind uint8

const (
	kindWeapon itemKind = iota
	kindGear
	kindGrenade
)

type itemDef struct {
	kind  itemKind
	price int
	team  string
	slot  string
}

func (s *Sim) lookupItem(id string) (itemDef, bool) {
	if id == "" || id == "charge" {
		return itemDef{}, false // the Charge is never bought or sold
	}
	if w, ok := s.data.Weapons[id]; ok {
		return itemDef{kindWeapon, w.Price, w.Team, w.Slot}, true
	}
	if g, ok := s.data.Gear[id]; ok {
		return itemDef{kindGear, g.Price, g.Team, ""}, true
	}
	if g, ok := s.data.Grenades[id]; ok {
		return itemDef{kindGrenade, g.Price, g.Team, ""}, true
	}
	return itemDef{}, false
}

// buyOpen reports whether the buy window is open: all of freeze and the
// first BuyWindow seconds of the live round.
func (s *Sim) buyOpen() bool {
	switch s.phase {
	case PhaseFreeze:
		return true
	case PhaseLive:
		return s.phaseTicks < ticksFor(s.cfg.BuyWindow)
	}
	return false
}

func (s *Sim) inOwnBuyZone(p *Player) bool {
	if s.world == nil {
		return false
	}
	r, ok := s.world.Map().Buyzones[teamKey(p.Team)]
	return ok && r.Contains(p.Move.Pos.X, p.Move.Pos.Z)
}

func totalGrenades(p *Player) int {
	n := 0
	for _, c := range p.Loadout.Grenades {
		n += c
	}
	return n
}

// Buy purchases an item during the buy window inside the player's own buyzone.
// Validation order: ownership/limits, then money. The Charge cannot be bought.
func (s *Sim) Buy(id PlayerID, item string) error {
	p := s.players[id]
	if p == nil {
		return fmt.Errorf("%w: unknown player", ErrNotAllowed)
	}
	it, ok := s.lookupItem(item)
	if !ok {
		return fmt.Errorf("%w: unknown item %q", ErrNotAllowed, item)
	}
	if !s.buyOpen() || !p.Alive {
		return ErrBuyClosed
	}
	if !s.inOwnBuyZone(p) {
		return ErrNotInBuyZone
	}
	if it.team != "both" && it.team != teamKey(p.Team) {
		return fmt.Errorf("%w: %s for %s", ErrNotAllowed, item, p.Team)
	}
	switch it.kind {
	case kindWeapon:
		switch it.slot {
		case "primary":
			if p.Loadout.Primary != "" {
				return ErrAlreadyOwned
			}
		case "secondary":
			if p.Loadout.Secondary == item {
				return ErrAlreadyOwned
			}
		case "melee":
			return ErrAlreadyOwned // the blade is always issued and not purchasable
		default:
			return ErrNotAllowed
		}
	case kindGear:
		switch item {
		case "vest":
			if p.Armor >= 100 {
				return ErrAlreadyOwned
			}
		case "vest_helmet":
			if p.Helmet && p.Armor >= 100 {
				return ErrAlreadyOwned
			}
		case "defuse_kit":
			if p.Loadout.DefuseKit {
				return ErrAlreadyOwned
			}
		default:
			return ErrNotAllowed
		}
	case kindGrenade:
		if item == "flashbang" && p.Loadout.Grenades["flashbang"] >= maxFlashbangs {
			return ErrGrenadeLimit
		}
		if totalGrenades(p) >= maxGrenades {
			return ErrGrenadeLimit
		}
	}
	if p.Money < it.price {
		return ErrNotEnoughMoney
	}
	p.Money -= it.price
	if it.kind == kindGrenade && p.Loadout.Grenades == nil {
		p.Loadout.Grenades = map[string]int{}
	}
	switch it.kind {
	case kindWeapon:
		switch it.slot {
		case "primary":
			p.Loadout.Primary = item
			p.ActiveSlot = SlotPrimary
			s.installWeapon(p, item, SlotPrimary)
		case "secondary":
			if old := p.Loadout.Secondary; old != "" && old != item {
				delete(p.Weapons, old)
			}
			p.Loadout.Secondary = item
			p.ActiveSlot = SlotSecondary
			s.installWeapon(p, item, SlotSecondary)
		}
	case kindGear:
		switch item {
		case "vest":
			p.Armor = 100
		case "vest_helmet":
			p.Armor = 100
			p.Helmet = true
		case "defuse_kit":
			p.Loadout.DefuseKit = true
		}
	case kindGrenade:
		p.Loadout.Grenades[item]++
	}
	s.push(Event{Type: EvBuy, Actor: id, Pos: p.Move.Pos, Weapon: item, Value: int32(it.price)})
	return nil
}

// Sell refunds the data price inside the same buy window and buyzone. Primary,
// purchased secondary (reverts to the default pistol, which itself cannot be
// sold) and grenades are sellable; gear (armor/kit) and the blade are not.
func (s *Sim) Sell(id PlayerID, item string) error {
	p := s.players[id]
	if p == nil {
		return fmt.Errorf("%w: unknown player", ErrNotAllowed)
	}
	it, ok := s.lookupItem(item)
	if !ok {
		return fmt.Errorf("%w: unknown item %q", ErrNotAllowed, item)
	}
	if !s.buyOpen() || !p.Alive {
		return ErrBuyClosed
	}
	if !s.inOwnBuyZone(p) {
		return ErrNotInBuyZone
	}
	switch it.kind {
	case kindWeapon:
		switch {
		case it.slot == "primary" && p.Loadout.Primary == item:
			p.Loadout.Primary = ""
			delete(p.Weapons, item)
			if p.ActiveSlot == SlotPrimary {
				p.ActiveSlot = SlotSecondary
			}
			if p.Loadout.Secondary != "" {
				s.ensureWeapon(p, p.Loadout.Secondary, SlotSecondary)
			}
		case it.slot == "secondary" && p.Loadout.Secondary == item && item != defaultPistol(p.Team):
			delete(p.Weapons, item)
			p.Loadout.Secondary = defaultPistol(p.Team)
			s.installWeapon(p, p.Loadout.Secondary, SlotSecondary)
		default:
			return ErrNotOwned
		}
	case kindGrenade:
		if p.Loadout.Grenades[item] <= 0 {
			return ErrNotOwned
		}
		p.Loadout.Grenades[item]--
		if p.Loadout.Grenades[item] <= 0 {
			delete(p.Loadout.Grenades, item)
		}
	default:
		return ErrNotOwned
	}
	// Refund the exact price, respecting the money cap.
	p.Money += it.price
	if max := s.data.Economy.MaxMoney; max > 0 && p.Money > max {
		p.Money = max
	}
	s.push(Event{Type: EvSell, Actor: id, Pos: p.Move.Pos, Weapon: item, Value: int32(it.price)})
	return nil
}
