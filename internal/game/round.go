package game

// startMatch resets scores and players and enters the first freeze period.
func (s *Sim) startMatch() []Event {
	s.scoreRaiders, s.scoreWardens = 0, 0
	s.lossStreak = [3]int{}
	s.roundsPlayed = 0
	s.swapped = false
	s.roundWinner = 0
	s.bombPlanted = false
	s.exploding = false
	s.Bomb = BombInfo{}
	s.Drops = nil
	s.clearUtility()
	s.lastDamage = map[PlayerID]damageRecord{}
	for _, id := range s.sortedIDs() {
		p := s.players[id]
		s.resetPlayerFull(p)
		p.Ready = false
		p.Kills, p.Deaths, p.Assists = 0, 0, 0
	}
	s.assignCharge()
	s.phase = PhaseFreeze
	s.phaseTicks = 0
	return []Event{{Type: EvRoundStart}}
}

// finishRound ends a live round: scores, economy, halftime swap or round-end
// banner. Returns nil when the sim is not live.
func (s *Sim) finishRound(winner Team) []Event {
	if s.phase != PhaseLive {
		return nil
	}
	s.roundWinner = winner
	s.roundsPlayed++
	if winner == TeamRaiders {
		s.scoreRaiders++
	} else {
		s.scoreWardens++
	}
	s.phaseTicks = 0
	s.Bomb.PlantTicks = 0
	s.Bomb.DefuseTicks = 0
	s.Bomb.Defuser = 0
	s.applyRoundEconomy(winner)
	evs := []Event{{Type: EvRoundEnd, Value: int32(winner)}}
	switch {
	case s.scoreRaiders >= s.cfg.FirstTo || s.scoreWardens >= s.cfg.FirstTo:
		s.phase = PhaseRoundEnd
	case !s.swapped && s.roundsPlayed == s.cfg.FirstTo-1:
		// Sides swap after FirstTo-1 rounds with a full halftime reset.
		s.halftimeReset()
		s.phase = PhaseHalftime
	default:
		s.phase = PhaseRoundEnd
	}
	return evs
}

// afterRoundEnd runs when the round-end/halftime banner delay expires.
func (s *Sim) afterRoundEnd() []Event {
	if s.scoreRaiders >= s.cfg.FirstTo || s.scoreWardens >= s.cfg.FirstTo {
		winner := TeamRaiders
		if s.scoreWardens > s.scoreRaiders {
			winner = TeamWardens
		}
		s.phase = PhaseMatchEnd
		s.phaseTicks = 0
		return []Event{{Type: EvMatchEnd, Value: int32(winner)}}
	}
	return s.startNextRound()
}

func (s *Sim) startNextRound() []Event {
	s.resetRound()
	s.phase = PhaseFreeze
	s.phaseTicks = 0
	return []Event{{Type: EvRoundStart}}
}

// resetRound respawns everyone at their team spawn. Survivors keep their
// weapons, remaining armor, grenades, kit and Charge with full magazines and
// reserve; dead players fall back to the default pistol and blade. Ammo refill
// rebuilds every kept weapon runtime full.
func (s *Sim) resetRound() {
	s.Bomb = BombInfo{}
	s.bombPlanted = false
	s.roundWinner = 0
	s.exploding = false
	s.Drops = nil
	s.clearUtility()
	s.lastDamage = map[PlayerID]damageRecord{}
	for _, id := range s.sortedIDs() {
		p := s.players[id]
		if !p.Alive {
			s.giveDefaultLoadout(p) // rebuilds fresh default weapons
			p.Armor = 0
			p.Helmet = false
		} else {
			s.rebuildWeapons(p) // survivors keep loadout, full mag/reserve
		}
		p.Alive = true
		p.Health = 100
		s.placeAtSpawn(p)
		p.Pitch = 0
		p.prevButtons = 0
		p.ActiveGrenade = ""
		p.PrevSlot = 0
		switch {
		case p.Loadout.Primary != "":
			p.ActiveSlot = SlotPrimary
		case p.Loadout.Secondary != "":
			p.ActiveSlot = SlotSecondary
		default:
			p.ActiveSlot = SlotBlade
		}
	}
	s.assignCharge()
}

// assignCharge gives the Charge to the surviving Raider carrier if there is
// one, otherwise to the lowest-ID living Raider.
func (s *Sim) assignCharge() {
	var carrier PlayerID
	for _, id := range s.sortedIDs() {
		p := s.players[id]
		if p.Team == TeamRaiders && p.Alive && p.Loadout.HasBomb && carrier == 0 {
			carrier = id
			continue
		}
		p.Loadout.HasBomb = false
	}
	if carrier == 0 {
		for _, id := range s.sortedIDs() {
			p := s.players[id]
			if p.Team == TeamRaiders && p.Alive {
				carrier = id
				p.Loadout.HasBomb = true
				break
			}
		}
	}
	s.Bomb = BombInfo{Phase: BombNone}
	if carrier != 0 {
		s.Bomb.Phase = BombCarried
		s.Bomb.Carrier = carrier
	}
}

// halftimeReset swaps every player's team, swaps scores, clears loss streaks
// and performs the full loadout/money reset.
func (s *Sim) halftimeReset() {
	for _, id := range s.sortedIDs() {
		p := s.players[id]
		switch p.Team {
		case TeamRaiders:
			p.Team = TeamWardens
		case TeamWardens:
			p.Team = TeamRaiders
		}
	}
	s.scoreRaiders, s.scoreWardens = s.scoreWardens, s.scoreRaiders
	s.lossStreak = [3]int{}
	s.swapped = true
	s.reindexTeams()
	s.Bomb = BombInfo{}
	s.bombPlanted = false
	s.roundWinner = 0
	s.exploding = false
	s.Drops = nil
	s.clearUtility()
	for _, id := range s.sortedIDs() {
		s.resetPlayerFull(s.players[id])
	}
	s.assignCharge()
}

// returnToLobby ends a finished match: teams are kept, scores and loadouts
// reset and everyone is unready so a rematch can start.
func (s *Sim) returnToLobby() {
	s.phase = PhaseLobby
	s.phaseTicks = 0
	s.scoreRaiders, s.scoreWardens = 0, 0
	s.lossStreak = [3]int{}
	s.roundsPlayed = 0
	s.swapped = false
	s.roundWinner = 0
	s.exploding = false
	s.Bomb = BombInfo{}
	s.bombPlanted = false
	s.Drops = nil
	s.clearUtility()
	s.reindexTeams()
	for _, id := range s.sortedIDs() {
		p := s.players[id]
		s.resetPlayerFull(p)
		p.Ready = false
	}
}

// HoldMatchEnd keeps the simulation in PhaseMatchEnd until the caller rotates
// worlds with RotateWorld (multi-map vote). With false it returns to the lobby
// automatically after RoundEndDelay.
func (s *Sim) HoldMatchEnd(hold bool) { s.holdMatchEnd = hold }

// RotateWorld switches to another map's world and returns everyone to the
// lobby. Names, teams, knives, host and connected flags are kept; scores,
// rounds, loadouts and utility reset and players respawn at the new spawns.
func (s *Sim) RotateWorld(w *World) {
	if w == nil {
		return
	}
	s.world = w
	s.returnToLobby()
}

// ForceMatchEnd is a test-harness hook (only reachable through a server
// started with test hooks enabled): it sets the score so winner has reached
// FirstTo and fast-forwards the round-end banner so the next Step enters
// PhaseMatchEnd through the normal afterRoundEnd path.
func (s *Sim) ForceMatchEnd(winner Team) {
	if s.phase == PhaseLobby || s.phase == PhaseMatchEnd {
		return
	}
	if winner != TeamRaiders && winner != TeamWardens {
		return
	}
	if winner == TeamRaiders {
		s.scoreRaiders, s.scoreWardens = s.cfg.FirstTo, 0
	} else {
		s.scoreRaiders, s.scoreWardens = 0, s.cfg.FirstTo
	}
	s.phase = PhaseRoundEnd
	s.phaseTicks = ticksFor(s.cfg.RoundEndDelay) - 1
	if s.phaseTicks < 0 {
		s.phaseTicks = 0
	}
}

// checkElimination ends a live round when a team is wiped. All Raiders dead
// only loses the round when the Charge is not planted.
func (s *Sim) checkElimination() []Event {
	if s.phase != PhaseLive || s.exploding {
		return nil
	}
	raiders, wardens := 0, 0
	for _, p := range s.players {
		if !p.Alive || !p.Connected {
			continue
		}
		if p.Team == TeamRaiders {
			raiders++
		} else {
			wardens++
		}
	}
	if raiders == 0 && s.Bomb.Phase != BombPlanted {
		return s.finishRound(TeamWardens)
	}
	if wardens == 0 {
		return s.finishRound(TeamRaiders)
	}
	return nil
}
