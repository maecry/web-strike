package game

import (
	"math"
	"testing"
)

func TestSpottedRule(t *testing.T) {
	newCase := func(t *testing.T) (*Sim, []PlayerID, []PlayerID) {
		t.Helper()
		s, _ := newArenaSim(t, nil)
		r, w := startLive(t, s, 2, 1)
		// Drop any spotting computed while stacked at the spawnless arena origin.
		s.spottedUntil = nil
		return s, r, w
	}

	t.Run("teammate always visible not spotted", func(t *testing.T) {
		s, r, w := newCase(t)
		obs := s.Player(r[0])
		obs.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		obs.Yaw = 270 // +X
		mate := s.Player(r[1])
		mate.Move.Pos = Vec3{X: 100, Y: 0, Z: 0}
		enemy := s.Player(w[0])
		enemy.Move.Pos = Vec3{X: 300, Y: 0, Z: 0}
		enemy.Yaw = 270 // also faces +X, away from raiders at lower x
		stepTicks(s, 1, nil)
		for _, id := range s.SpottedFor(TeamRaiders) {
			if id == mate.ID || id == obs.ID {
				t.Errorf("teammate/self %d appears in SpottedFor(raiders)", id)
			}
		}
		// The warden is spotted by the raider, so it is not returned for its own team.
		for _, id := range s.SpottedFor(TeamWardens) {
			if id == enemy.ID {
				t.Errorf("own-team player appears in SpottedFor(wardens)")
			}
		}
	})

	t.Run("fov 100 degrees and clear los", func(t *testing.T) {
		s, r, w := newCase(t)
		obs := s.Player(r[0])
		obs.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		obs.Yaw = 270                // +X
		s.Player(r[1]).Alive = false // isolate one observer
		enemy := s.Player(w[0])
		enemy.Yaw = 90 // faces away (-X)

		// 49 degrees off the forward axis: inside the 100 degree FOV.
		a49 := 49 * math.Pi / 180
		enemy.Move.Pos = Vec3{X: 300 * math.Cos(a49), Y: 0, Z: 300 * math.Sin(a49)}
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 1 || got[0] != enemy.ID {
			t.Fatalf("49 deg off-axis: spotted = %v, want [%d]", got, enemy.ID)
		}
		// 51 degrees off: outside the FOV; wait past linger -> unspotted.
		a51 := 51 * math.Pi / 180
		enemy.Move.Pos = Vec3{X: 300 * math.Cos(a51), Y: 0, Z: 300 * math.Sin(a51)}
		stepTicks(s, 65, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 0 {
			t.Fatalf("51 deg off-axis: spotted = %v, want none", got)
		}
		// Enemy behind the observer: not spotted.
		enemy.Move.Pos = Vec3{X: -300, Y: 0, Z: 0}
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 0 {
			t.Fatalf("behind observer: spotted = %v, want none", got)
		}
		// Directly ahead with clear LOS: spotted.
		enemy.Move.Pos = Vec3{X: 300, Y: 0, Z: 0}
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 1 || got[0] != enemy.ID {
			t.Fatalf("ahead: spotted = %v, want [%d]", got, enemy.ID)
		}
	})

	t.Run("seen by either teammate", func(t *testing.T) {
		s, r, w := newCase(t)
		enemy := s.Player(w[0])
		enemy.Move.Pos = Vec3{X: 300, Y: 0, Z: 0}
		enemy.Yaw = 90
		// r0 faces away, r1 is not looking yet.
		r0 := s.Player(r[0])
		r0.Move.Pos = Vec3{X: 100, Y: 0, Z: 0}
		r0.Yaw = 90 // faces -X, away from the enemy at +X
		r1 := s.Player(r[1])
		r1.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		r1.Yaw = 90 // faces -X, also away
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 0 {
			t.Fatalf("both facing away: spotted = %v, want none", got)
		}
		// Only r1 turns toward the enemy -> spotted for the whole team.
		r1.Yaw = 270
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 1 || got[0] != enemy.ID {
			t.Fatalf("r1 sees enemy: spotted = %v, want [%d]", got, enemy.ID)
		}
		// r1 looks away again, r0 keeps facing away: lingers 64 ticks then clears.
		r1.Yaw = 90
		stepTicks(s, 64, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 1 || got[0] != enemy.ID {
			t.Fatalf("linger tick 64: spotted = %v, want [%d]", got, enemy.ID)
		}
		// r0 turns toward the enemy exactly as linger should expire -> refreshed.
		r0.Yaw = 270
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 1 || got[0] != enemy.ID {
			t.Fatalf("r0 takes over at tick 65: spotted = %v, want [%d]", got, enemy.ID)
		}
	})

	t.Run("smoke blocked los lingers 64 ticks", func(t *testing.T) {
		s, r, w := newCase(t)
		obs := s.Player(r[0])
		obs.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		obs.Yaw = 270
		s.Player(r[1]).Alive = false
		enemy := s.Player(w[0])
		enemy.Move.Pos = Vec3{X: 300, Y: 0, Z: 0}
		enemy.Yaw = 90
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 1 {
			t.Fatalf("clear LOS: spotted = %v, want enemy", got)
		}
		// Smoke between observer and enemy (at eye height).
		s.addSmoke(Vec3{X: 150, Y: 64, Z: 0}, 144, 0)
		stepTicks(s, 64, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 1 || got[0] != enemy.ID {
			t.Fatalf("after 64 ticks without LOS: spotted = %v, want lingering [%d]", got, enemy.ID)
		}
		stepTicks(s, 1, nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 0 {
			t.Fatalf("after 65 ticks without LOS: spotted = %v, want none", got)
		}
	})

	t.Run("no living teammates nobody spotted", func(t *testing.T) {
		s, r, w := newCase(t)
		obs := s.Player(r[0])
		obs.Move.Pos = Vec3{X: 0, Y: 0, Z: 0}
		obs.Yaw = 270
		s.Player(r[1]).Alive = false
		enemy := s.Player(w[0])
		enemy.Move.Pos = Vec3{X: 300, Y: 0, Z: 0}
		stepTicks(s, 1, nil)
		if len(s.SpottedFor(TeamRaiders)) != 1 {
			t.Fatalf("setup: enemy not spotted")
		}
		// Last living raider is gone: even lingering entries disappear.
		s.Player(r[0]).Alive = false
		s.ComputeSpotted()
		if got := s.SpottedFor(TeamRaiders); len(got) != 0 {
			t.Errorf("no living raiders after ComputeSpotted: %v, want none", got)
		}
		// Restore and spot again, then clear via the Step path too.
		s.Player(r[0]).Alive = true
		stepTicks(s, 1, nil)
		if len(s.SpottedFor(TeamRaiders)) != 1 {
			t.Fatalf("restored observer: enemy not spotted")
		}
		s.Player(r[0]).Alive = false
		s.Step(nil)
		if got := s.SpottedFor(TeamRaiders); len(got) != 0 {
			t.Errorf("no living raiders after Step: %v, want none", got)
		}
	})
}
