package game

const (
	// HistoryTicks is the size of the per-tick position ring buffer.
	HistoryTicks = 64
	// LagCompMaxTicks caps rewinds at 200 ms (13 ticks at 64 Hz).
	LagCompMaxTicks = 13
)

type historySample struct {
	ID       PlayerID
	Pos      Vec3
	DuckFrac float64
	Alive    bool
}

type historyFrame struct {
	Tick    uint32
	Valid   bool
	Samples []historySample
}

// RecordHistory snapshots every player's feet position and crouch fraction
// for tick now into the history ring. It is called at the end of each Step.
func (s *Sim) RecordHistory(now uint32) {
	ids := s.sortedIDs()
	f := historyFrame{Tick: now, Valid: true, Samples: make([]historySample, 0, len(ids))}
	for _, id := range ids {
		p := s.players[id]
		f.Samples = append(f.Samples, historySample{ID: id, Pos: p.Move.Pos, DuckFrac: p.Move.DuckFrac, Alive: p.Alive})
	}
	s.history[now%HistoryTicks] = f
}

// rewindSample returns the recorded feet position and crouch fraction for id
// at viewTick, clamped to [now-LagCompMaxTicks, now]. Falls back to the nearest
// recorded earlier frame, then to the player's current state.
func (s *Sim) rewindSample(id PlayerID, viewTick, now uint32) (Vec3, float64) {
	clamped := viewTick
	if clamped > now {
		clamped = now
	}
	if now > LagCompMaxTicks && clamped < now-LagCompMaxTicks {
		clamped = now - LagCompMaxTicks
	}
	for _, f := range []*historyFrame{&s.history[clamped%HistoryTicks]} {
		if f.Valid && f.Tick == clamped {
			for _, sm := range f.Samples {
				if sm.ID == id {
					return sm.Pos, sm.DuckFrac
				}
			}
		}
	}
	bestAge := ^uint32(0)
	var best *historyFrame
	for i := range s.history {
		cand := &s.history[i]
		if !cand.Valid || cand.Tick > clamped {
			continue
		}
		if age := clamped - cand.Tick; age < bestAge {
			bestAge, best = age, cand
		}
	}
	if best != nil {
		for _, sm := range best.Samples {
			if sm.ID == id {
				return sm.Pos, sm.DuckFrac
			}
		}
	}
	if p := s.players[id]; p != nil {
		return p.Move.Pos, p.Move.DuckFrac
	}
	return Vec3{}, 0
}

// RewindPos returns player id's feet position at viewTick, clamped to the
// 200 ms lag-compensation window [now-LagCompMaxTicks, now].
func (s *Sim) RewindPos(id PlayerID, viewTick, now uint32) Vec3 {
	pos, _ := s.rewindSample(id, viewTick, now)
	return pos
}
