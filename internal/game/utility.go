package game

import "math"

// Utility tuning constants.
const (
	// UtilityArmorRatio is the armor ratio used for frag and fire damage with
	// the Task 8 armor formula (health takes raw*ratio*0.5 with armor).
	UtilityArmorRatio = 1.0
	// fireTickInterval is 4 damage ticks per second at 64 Hz.
	fireTickInterval = TickRate / 4
	fireTickRateHz   = TickRate / fireTickInterval
)

// SmokeState is one active smoke cloud. Exported for snapshots (Task 10).
type SmokeState struct {
	ID        uint32
	Pos       Vec3
	Radius    float64
	Owner     PlayerID
	StartTick uint32
	EndTick   uint32
}

// FireState is one active fire pool. Exported for snapshots (Task 10).
// NextDamageTick is the next tick at which the 4 Hz damage tick fires.
type FireState struct {
	ID             uint32
	Kind           string // firebomb or incendiary
	Pos            Vec3
	Radius         float64
	Owner          PlayerID
	StartTick      uint32
	EndTick        uint32
	NextDamageTick uint32
}

// Smokes returns a copy of the active smoke clouds in ID order.
func (s *Sim) Smokes() []SmokeState {
	if len(s.smokes) == 0 {
		return nil
	}
	out := make([]SmokeState, len(s.smokes))
	copy(out, s.smokes)
	return out
}

// Fires returns a copy of the active fire pools in ID order.
func (s *Sim) Fires() []FireState {
	if len(s.fires) == 0 {
		return nil
	}
	out := make([]FireState, len(s.fires))
	copy(out, s.fires)
	return out
}

func (s *Sim) grenadeSpec(kind string) GrenadeSpec {
	if s.data != nil {
		if def, ok := s.data.Grenades[kind]; ok {
			return def.Spec
		}
	}
	return GrenadeSpec{}
}

func (s *Sim) flashSpec() GrenadeSpec {
	spec := s.grenadeSpec("flashbang")
	if spec.Radius <= 0 {
		spec.Radius = 1024
	}
	if spec.FlashMaxSeconds <= 0 {
		spec.FlashMaxSeconds = 5
	}
	if spec.FlashMinDot <= 0 {
		spec.FlashMinDot = 0.5
	}
	return spec
}

// clearUtility removes all live projectiles, smokes, fires and spotted state.
// Called on round start/reset, halftime and return to lobby.
func (s *Sim) clearUtility() {
	s.projectiles = nil
	s.smokes = nil
	s.fires = nil
	s.nextProjectileID, s.nextSmokeID, s.nextFireID = 0, 0, 0
	s.spottedUntil = nil
}

// addSmoke creates an active smoke cloud at pos for the data 18 s duration.
func (s *Sim) addSmoke(pos Vec3, radius float64, owner PlayerID) SmokeState {
	s.nextSmokeID++
	dur := s.grenadeSpec("smoke").DurationSeconds
	if dur <= 0 {
		dur = 18
	}
	sm := SmokeState{
		ID: s.nextSmokeID, Pos: pos, Radius: radius, Owner: owner,
		StartTick: s.tick, EndTick: s.tick + uint32(ticksFor(dur)),
	}
	s.smokes = append(s.smokes, sm)
	return sm
}

// igniteFire creates a fire pool at pos for the data duration (7 s) and emits
// EvFireStart. The first damage tick lands one interval after ignition.
func (s *Sim) igniteFire(pos Vec3, kind string, owner PlayerID) []Event {
	spec := s.grenadeSpec(kind)
	radius := spec.Radius
	if radius <= 0 {
		radius = 150
	}
	dur := spec.DurationSeconds
	if dur <= 0 {
		dur = 7
	}
	s.nextFireID++
	f := FireState{
		ID: s.nextFireID, Kind: kind, Pos: pos, Radius: radius, Owner: owner,
		StartTick: s.tick, EndTick: s.tick + uint32(ticksFor(dur)),
	}
	f.NextDamageTick = s.tick + fireTickInterval
	s.fires = append(s.fires, f)
	return []Event{{
		Type: EvFireStart, Actor: owner, Pos: pos, Weapon: kind,
		Value: int32(f.ID), Radius: radius,
	}}
}

// groundBelow projects an air-bursting fire grenade onto the floor below.
func (s *Sim) groundBelow(pos Vec3) Vec3 {
	if s.world == nil {
		return pos
	}
	if hit, ok := s.world.Raycast(pos, Vec3{Y: -1}, 1024); ok {
		return hit.Point
	}
	return pos
}

// segmentHitsSphere reports whether the segment a-b comes within radius r of
// center c (endpoints inside the sphere count).
func segmentHitsSphere(a, b, c Vec3, r float64) bool {
	if r <= 0 {
		return false
	}
	ab := b.Sub(a)
	l2 := ab.Dot(ab)
	t := 0.0
	if l2 > 0 {
		t = clampF(c.Sub(a).Dot(ab)/l2, 0, 1)
	}
	return a.Add(ab.Mul(t)).Distance(c) <= r
}

// SmokeBlocks reports whether the segment a-b intersects any active smoke
// sphere.
func (s *Sim) SmokeBlocks(a, b Vec3) bool {
	for _, sm := range s.smokes {
		if segmentHitsSphere(a, b, sm.Pos, sm.Radius) {
			return true
		}
	}
	return false
}

// worldBlocked reports whether world geometry intersects the segment a-b.
// Any solid (penetrable or not) blocks utility line of sight and spotting.
func (s *Sim) worldBlocked(a, b Vec3) bool {
	if s.world == nil {
		return false
	}
	d := b.Sub(a)
	dist := d.Len()
	if dist <= 1e-6 {
		return false
	}
	_, ok := s.world.Raycast(a, d.Mul(1/dist), dist)
	return ok
}

// FlashDurationFor returns the server-computed blind duration in seconds for
// one viewer: flashMaxSeconds x facing factor (linear from flashMinDot..1) x
// distance factor (linear to the data radius) x line of sight (world + smoke).
func (s *Sim) FlashDurationFor(viewer *Player, flashPos Vec3) float64 {
	if viewer == nil || !viewer.Alive || !viewer.Connected {
		return 0
	}
	spec := s.flashSpec()
	if spec.FlashMaxSeconds <= 0 {
		return 0
	}
	eye := viewer.Move.Pos.Add(Vec3{Y: EyeHeight(viewer.Move.DuckFrac)})
	to := flashPos.Sub(eye)
	dist := to.Len()
	if spec.Radius > 0 && dist >= spec.Radius {
		return 0
	}
	if s.worldBlocked(eye, flashPos) || s.SmokeBlocks(eye, flashPos) {
		return 0
	}
	dot := 1.0
	if dist > 1e-6 {
		dot = dirFromAngles(viewer.Yaw, clampF(viewer.Pitch, -89, 89)).Dot(to.Mul(1 / dist))
	}
	minDot := spec.FlashMinDot
	if dot <= minDot+1e-9 {
		return 0
	}
	facing := clampF((dot-minDot)/(1-minDot), 0, 1)
	distFactor := 1.0
	if spec.Radius > 0 {
		distFactor = clampF(1-dist/spec.Radius, 0, 1)
	}
	return spec.FlashMaxSeconds * facing * distFactor
}

// detonateProjectile resolves a projectile whose fuse expired.
func (s *Sim) detonateProjectile(pr ProjectileState) []Event {
	switch pr.Kind {
	case "frag":
		return s.explodeFrag(pr)
	case "flashbang":
		return s.detonateFlash(pr)
	case "smoke":
		return s.bloomSmoke(pr)
	case "firebomb", "incendiary":
		return s.igniteFire(s.groundBelow(pr.Pos), pr.Kind, pr.Owner)
	}
	return nil
}

// explodeFrag applies linear distance falloff inside the data radius with LOS
// from the blast to each chest. Friendly fire is ignored by ApplyDamage while
// self-damage applies; armor uses the Task 8 formula.
func (s *Sim) explodeFrag(pr ProjectileState) []Event {
	spec := s.grenadeSpec(pr.Kind)
	blast := pr.Pos
	radius := spec.Radius
	evs := []Event{{
		Type: EvExplosion, Actor: pr.Owner, Pos: blast, Weapon: pr.Kind,
		Value: int32(pr.ID), Radius: radius,
	}}
	if radius <= 0 || spec.MaxDamage <= 0 {
		return evs
	}
	for _, id := range s.sortedIDs() {
		q := s.players[id]
		if q == nil || !q.Alive || !q.Connected {
			continue
		}
		chest := q.Move.Pos.Add(Vec3{Y: HullHeight(q.Move.DuckFrac) * 0.66})
		dist := blast.Distance(chest)
		if dist >= radius {
			continue
		}
		if s.worldBlocked(blast, chest) {
			continue
		}
		raw := spec.MaxDamage * (1 - dist/radius)
		if raw <= 0 {
			continue
		}
		hd, ad := ComputeDamage(WeaponDef{Damage: raw, ArmorRatio: UtilityArmorRatio}, HitChest, 0, q.Armor, q.Helmet)
		evs = append(evs, s.ApplyDamage(q, hd, ad, pr.Owner, pr.Kind, false)...)
	}
	return evs
}

// detonateFlash emits one EvFlash per affected viewer (teammates included,
// including the thrower). Value is the blind duration in 64 Hz ticks.
func (s *Sim) detonateFlash(pr ProjectileState) []Event {
	spec := s.flashSpec()
	var evs []Event
	for _, id := range s.sortedIDs() {
		q := s.players[id]
		if q == nil || !q.Alive || !q.Connected {
			continue
		}
		dur := s.FlashDurationFor(q, pr.Pos)
		if dur <= 0 {
			continue
		}
		ticks := int32(math.Round(dur * TickRate))
		if ticks <= 0 {
			continue
		}
		evs = append(evs, Event{
			Type: EvFlash, Actor: pr.Owner, Target: q.ID, Pos: pr.Pos,
			Weapon: pr.Kind, Value: ticks, Radius: spec.Radius,
		})
	}
	return evs
}

// bloomSmoke creates the smoke cloud and extinguishes every fire whose center
// lies inside the new smoke radius.
func (s *Sim) bloomSmoke(pr ProjectileState) []Event {
	spec := s.grenadeSpec(pr.Kind)
	radius := spec.Radius
	if radius <= 0 {
		radius = 144
	}
	sm := s.addSmoke(pr.Pos, radius, pr.Owner)
	evs := []Event{{
		Type: EvSmokeBloom, Actor: pr.Owner, Pos: sm.Pos, Weapon: pr.Kind,
		Value: int32(sm.ID), Radius: sm.Radius,
	}}
	kept := s.fires[:0]
	for _, f := range s.fires {
		if f.Pos.Distance(sm.Pos) <= sm.Radius {
			evs = append(evs, Event{
				Type: EvFireEnd, Actor: f.Owner, Pos: f.Pos, Weapon: f.Kind,
				Value: int32(f.ID), Radius: f.Radius,
			})
			continue
		}
		kept = append(kept, f)
	}
	for i := len(kept); i < len(s.fires); i++ {
		s.fires[i] = FireState{}
	}
	s.fires = kept
	return evs
}

// playerInFire reports whether the player's hull overlaps the ground disc:
// horizontal distance from the pool center to the 32x32 hull footprint within
// the radius, with the feet on the pool's floor level (not on a higher box or
// a lower floor across a plateau).
func playerInFire(q *Player, f FireState) bool {
	dx := math.Max(math.Abs(q.Move.Pos.X-f.Pos.X)-PlayerHalfWidth, 0)
	dz := math.Max(math.Abs(q.Move.Pos.Z-f.Pos.Z)-PlayerHalfWidth, 0)
	if math.Hypot(dx, dz) > f.Radius {
		return false
	}
	dy := q.Move.Pos.Y - f.Pos.Y
	return dy >= -16 && dy <= 16
}

// stepSmokes expires smoke clouds at their EndTick and emits EvSmokeEnd.
func (s *Sim) stepSmokes() []Event {
	var evs []Event
	kept := s.smokes[:0]
	for _, sm := range s.smokes {
		if s.tick >= sm.EndTick {
			evs = append(evs, Event{
				Type: EvSmokeEnd, Actor: sm.Owner, Pos: sm.Pos, Weapon: "smoke",
				Value: int32(sm.ID), Radius: sm.Radius,
			})
			continue
		}
		kept = append(kept, sm)
	}
	for i := len(kept); i < len(s.smokes); i++ {
		s.smokes[i] = SmokeState{}
	}
	s.smokes = kept
	return evs
}

// stepFires applies the 4 Hz burn ticks to players overlapping each pool and
// expires pools at EndTick (emitting EvFireEnd).
func (s *Sim) stepFires() []Event {
	var evs []Event
	kept := s.fires[:0]
	for i := range s.fires {
		f := s.fires[i]
		for f.NextDamageTick != 0 && f.NextDamageTick <= s.tick && f.NextDamageTick <= f.EndTick {
			f.NextDamageTick += fireTickInterval
			raw := s.grenadeSpec(f.Kind).Dps / float64(fireTickRateHz)
			if raw <= 0 {
				continue
			}
			for _, id := range s.sortedIDs() {
				q := s.players[id]
				if q == nil || !q.Alive || !q.Connected || !playerInFire(q, f) {
					continue
				}
				hd, ad := ComputeDamage(WeaponDef{Damage: raw, ArmorRatio: UtilityArmorRatio}, HitChest, 0, q.Armor, q.Helmet)
				evs = append(evs, s.ApplyDamage(q, hd, ad, f.Owner, f.Kind, false)...)
			}
		}
		if s.tick >= f.EndTick {
			evs = append(evs, Event{
				Type: EvFireEnd, Actor: f.Owner, Pos: f.Pos, Weapon: f.Kind,
				Value: int32(f.ID), Radius: f.Radius,
			})
			continue
		}
		kept = append(kept, f)
	}
	for i := len(kept); i < len(s.fires); i++ {
		s.fires[i] = FireState{}
	}
	s.fires = kept
	return evs
}

// stepUtility advances projectiles, expires smokes and ticks fires once per
// live tick (called after player movement/weapons, before round checks).
func (s *Sim) stepUtility() []Event {
	var evs []Event
	evs = append(evs, s.stepProjectiles()...)
	evs = append(evs, s.stepSmokes()...)
	evs = append(evs, s.stepFires()...)
	return evs
}
