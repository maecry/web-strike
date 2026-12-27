package game

const defaultKillReward = 300

// addMoney credits a player and clamps to the data money cap.
func (s *Sim) addMoney(p *Player, amount int) {
	if p == nil || amount <= 0 {
		return
	}
	p.Money += amount
	if max := s.data.Economy.MaxMoney; max > 0 && p.Money > max {
		p.Money = max
	}
}

// killReward returns the data killReward for a weapon or grenade id, or the
// standard 300 for unknown/empty weapons (blade 1500 comes from the data).
func (s *Sim) killReward(weapon string) int {
	if weapon != "" {
		if w, ok := s.data.Weapons[weapon]; ok {
			return w.KillReward
		}
		if g, ok := s.data.Grenades[weapon]; ok {
			return g.KillReward
		}
	}
	return defaultKillReward
}

// lossReward is the ladder step for the losing team's current loss streak.
func (s *Sim) lossReward(team Team) int {
	ladder := s.data.Economy.LossLadder
	if len(ladder) == 0 {
		return 0
	}
	i := s.lossStreak[team]
	if i >= len(ladder) {
		i = len(ladder) - 1
	}
	return ladder[i]
}

// applyRoundEconomy pays the winner, the loser's ladder step and the $800
// plant bonus to every Raider when the Charge was planted this round
// (whether the Raiders won or lost). The winning team's loss streak resets.
func (s *Sim) applyRoundEconomy(winner Team) {
	e := s.data.Economy
	loser := TeamWardens
	if winner == TeamWardens {
		loser = TeamRaiders
	}
	s.lossStreak[winner] = 0
	loss := s.lossReward(loser)
	s.lossStreak[loser]++
	for _, id := range s.sortedIDs() {
		p := s.players[id]
		switch p.Team {
		case winner:
			s.addMoney(p, e.WinReward)
		case loser:
			s.addMoney(p, loss)
		}
	}
	if s.bombPlanted {
		for _, id := range s.sortedIDs() {
			p := s.players[id]
			if p.Team == TeamRaiders {
				s.addMoney(p, e.PlantBonus)
			}
		}
	}
}
