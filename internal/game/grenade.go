package game

import (
	"math"
	"sort"
)

// Grenade physics constants. A thrown grenade is a 4 u sphere integrated in
// deterministic substeps at 64 Hz.
const (
	GrenadeRadius       = 4.0
	projectileSubsteps  = 4
	bounceEventMinSpeed = 10.0  // wall/ceiling |normal speed| above this emits EvGrenadeBounce
	groundSettleSpeed   = 200.0 // floor impact speed at/below which the sphere settles and rolls
	grenadeRestSpeed    = 6.0
	// groundProbeTolerance is how far a grounded sphere may drift above its
	// supporting floor before the probe snaps it back to contact.
	groundProbeTolerance = 0.75
	// fireAirFuseSeconds is the safety air burst for firebomb/incendiary
	// (their data fuse is 0 because they ignite on ground contact).
	fireAirFuseSeconds = 3.0
	// defaultThrowSpeed / defaultUnderhandSpeed are fallbacks if data is empty.
	defaultThrowSpeed     = 750.0
	defaultUnderhandSpeed = 450.0
)

// ProjectileState is one live thrown grenade. Exported for snapshots (Task 10).
// StartTick/EndTick fence the fuse; EndTick is 0 only for a projectile with no
// fuse at all (never produced by throw: fire grenades use an air-burst tick).
type ProjectileState struct {
	ID        uint32
	Kind      string // grenade id: frag, flashbang, smoke, firebomb, incendiary
	Pos       Vec3
	Vel       Vec3
	Owner     PlayerID
	StartTick uint32
	EndTick   uint32
	Radius    float64
	Grounded  bool
	Resting   bool
}

// Projectiles returns a copy of the live projectiles in ID order.
func (s *Sim) Projectiles() []ProjectileState {
	if len(s.projectiles) == 0 {
		return nil
	}
	out := make([]ProjectileState, len(s.projectiles))
	copy(out, s.projectiles)
	return out
}

// ownedGrenadeIDs returns the player's owned grenade ids sorted
// deterministically (the "charge" pseudo-entry is never throwable).
func (s *Sim) ownedGrenadeIDs(p *Player) []string {
	if p == nil || len(p.Loadout.Grenades) == 0 {
		return nil
	}
	ids := make([]string, 0, len(p.Loadout.Grenades))
	for id, n := range p.Loadout.Grenades {
		if n <= 0 || id == "charge" {
			continue
		}
		if s.data != nil {
			if _, ok := s.data.Grenades[id]; !ok {
				continue
			}
		}
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// slotAvailable reports whether the player has anything in the given slot.
func (s *Sim) slotAvailable(p *Player, slot uint8) bool {
	switch slot {
	case SlotPrimary:
		return p.Loadout.Primary != ""
	case SlotSecondary:
		return p.Loadout.Secondary != ""
	case SlotBlade:
		return p.Loadout.HasBlade
	case SlotGrenade:
		return len(s.ownedGrenadeIDs(p)) > 0
	case SlotCharge:
		return p.Loadout.HasBomb
	}
	return false
}

// cancelWeaponState clears transient firing state when a weapon is holstered.
func cancelWeaponState(w *WeaponInstance) {
	if w == nil {
		return
	}
	w.Reloading = false
	w.ReloadEndTick = 0
	w.Scoped = false
	w.ZoomLevel = 0
	w.ZoomEndTick = 0
	w.BurstLeft = 0
}

// selectGrenadeSlot enters slot 4 (picking the first owned grenade type) or,
// when cycle is true and the slot is already active, cycles to the next owned
// type in sorted order and wraps.
func (s *Sim) selectGrenadeSlot(p *Player, cycle bool) []Event {
	ids := s.ownedGrenadeIDs(p)
	if len(ids) == 0 {
		return nil
	}
	if p.ActiveSlot != SlotGrenade {
		cancelWeaponState(s.ActiveWeapon(p))
		p.PrevSlot = p.ActiveSlot
		p.ActiveSlot = SlotGrenade
		p.ActiveGrenade = ids[0]
		return []Event{{Type: EvSwitch, Actor: p.ID, Pos: p.Move.Pos, Weapon: ids[0]}}
	}
	if !cycle {
		return nil
	}
	idx := -1
	for i, id := range ids {
		if id == p.ActiveGrenade {
			idx = i
			break
		}
	}
	if idx < 0 {
		p.ActiveGrenade = ids[0]
		return []Event{{Type: EvSwitch, Actor: p.ID, Pos: p.Move.Pos, Weapon: ids[0]}}
	}
	next := ids[(idx+1)%len(ids)]
	if next == p.ActiveGrenade {
		return nil
	}
	p.ActiveGrenade = next
	return []Event{{Type: EvSwitch, Actor: p.ID, Pos: p.Move.Pos, Weapon: next}}
}

// restoreAfterGrenade clears the active grenade and selects the slot held
// before slot 4, falling back to pistol, blade, primary, then Charge.
func (s *Sim) restoreAfterGrenade(p *Player) []Event {
	prev := p.PrevSlot
	p.PrevSlot = 0
	p.ActiveGrenade = ""
	for _, slot := range []uint8{prev, SlotSecondary, SlotBlade, SlotPrimary, SlotCharge} {
		if slot < SlotPrimary || slot > SlotCharge || slot == SlotGrenade {
			continue
		}
		if !s.slotAvailable(p, slot) {
			continue
		}
		if evs := s.selectSlot(p, slot); len(evs) > 0 {
			return evs
		}
	}
	p.ActiveSlot = 0
	return nil
}

// handleGrenadeInput runs slot 4 controls: BtnCycleGrenade cycles owned types
// and edge-triggered BtnFire (full) / BtnAlt (underhand) throws the active one.
func (s *Sim) handleGrenadeInput(p *Player, in Input) []Event {
	if p.ActiveGrenade == "" || p.Loadout.Grenades[p.ActiveGrenade] <= 0 {
		return s.restoreAfterGrenade(p)
	}
	var evs []Event
	if in.Buttons&BtnCycleGrenade != 0 && p.prevButtons&BtnCycleGrenade == 0 {
		evs = append(evs, s.selectGrenadeSlot(p, true)...)
	}
	fire := in.Buttons&BtnFire != 0 && p.prevButtons&BtnFire == 0
	alt := in.Buttons&BtnAlt != 0 && p.prevButtons&BtnAlt == 0
	switch {
	case fire:
		evs = append(evs, s.throwGrenade(p, false)...)
	case alt:
		evs = append(evs, s.throwGrenade(p, true)...)
	}
	return evs
}

// throwGrenade spawns a projectile at the eye with a small forward offset.
// Its velocity is the aim direction times the data throw speed plus 50% of the
// player's velocity. Throwing consumes one grenade and holsters back to the
// previous weapon.
func (s *Sim) throwGrenade(p *Player, underhand bool) []Event {
	kind := p.ActiveGrenade
	if s.data == nil || kind == "" {
		return nil
	}
	count := p.Loadout.Grenades[kind]
	if count <= 0 {
		return nil
	}
	def, ok := s.data.Grenades[kind]
	if !ok {
		return nil
	}
	speed := def.Spec.ThrowSpeed
	var flags uint8
	if underhand {
		speed = def.Spec.UnderhandSpeed
		flags = FlagUnderhand
	}
	if speed <= 0 {
		if underhand {
			speed = defaultUnderhandSpeed
		} else {
			speed = defaultThrowSpeed
		}
	}
	dir := dirFromAngles(p.Yaw, clampF(p.Pitch, -89, 89))
	origin := p.Move.Pos.Add(Vec3{Y: EyeHeight(p.Move.DuckFrac)}).Add(dir.Mul(8))
	vel := dir.Mul(speed).Add(p.Move.Vel.Mul(0.5))
	fuse := def.Spec.FuseSeconds
	if fuse <= 0 {
		fuse = fireAirFuseSeconds
	}
	s.nextProjectileID++
	id := s.nextProjectileID
	s.projectiles = append(s.projectiles, ProjectileState{
		ID: id, Kind: kind, Pos: origin, Vel: vel, Owner: p.ID,
		StartTick: s.tick, EndTick: s.tick + uint32(ticksFor(fuse)), Radius: GrenadeRadius,
	})
	p.Loadout.Grenades[kind] = count - 1
	if p.Loadout.Grenades[kind] <= 0 {
		delete(p.Loadout.Grenades, kind)
	}
	evs := []Event{{
		Type: EvGrenadeThrown, Actor: p.ID, Pos: origin, Dir: dir,
		Weapon: kind, Value: int32(id), Flags: flags,
	}}
	return append(evs, s.restoreAfterGrenade(p)...)
}

// stepProjectiles advances all live projectiles and detonates expired fuses.
func (s *Sim) stepProjectiles() []Event {
	var evs []Event
	kept := s.projectiles[:0]
	for i := range s.projectiles {
		pr := s.projectiles[i]
		var pevs []Event
		var ignited bool
		pr, pevs, ignited = s.advanceProjectile(pr)
		evs = append(evs, pevs...)
		if ignited {
			continue
		}
		if pr.EndTick != 0 && s.tick >= pr.EndTick {
			evs = append(evs, s.detonateProjectile(pr)...)
			continue
		}
		kept = append(kept, pr)
	}
	for i := len(kept); i < len(s.projectiles); i++ {
		s.projectiles[i] = ProjectileState{}
	}
	s.projectiles = kept
	return evs
}

// groundBounceFriction scales the tangential velocity of a bouncing sphere
// by (1 - friction) for a floor contact.
func groundBounceFriction(v, n Vec3, friction float64) Vec3 {
	if friction <= 0 {
		return v
	}
	vn := v.Dot(n)
	tangent := v.Sub(n.Mul(vn))
	return n.Mul(vn).Add(tangent.Mul(clampF(1-friction, 0, 1)))
}

// rollingFriction bleeds horizontal speed while the sphere rolls on the ground.
func rollingFriction(v Vec3, friction float64) Vec3 {
	if friction <= 0 {
		return v
	}
	factor := math.Pow(clampF(1-friction, 1e-4, 1), 4*TickDT)
	return Vec3{X: v.X * factor, Y: v.Y, Z: v.Z * factor}
}

// advanceProjectile integrates one tick of sphere physics in two independent
// passes per substep: vertical probes (downward floor support and upward
// ceiling/overhang support) that snap a sphere to exactly Radius from the
// surface, and a swept horizontal ray against walls (so thin walls never
// tunnel). Floor impacts above groundSettleSpeed bounce once with restitution
// and emit EvGrenadeBounce; softer landings and rolling stay grounded without
// further bounce events, slow via rolling friction and come to rest. Ceiling
// hits reflect/bounce downward. Fire grenades ignite on first ground contact
// (ignited=true).
func (s *Sim) advanceProjectile(pr ProjectileState) (ProjectileState, []Event, bool) {
	if pr.Resting {
		return pr, nil, false
	}
	spec := s.grenadeSpec(pr.Kind)
	restitution := spec.Restitution
	if restitution < 0 {
		restitution = 0
	}
	friction := spec.Friction
	dtSub := TickDT / projectileSubsteps
	var evs []Event
	fireKind := pr.Kind == "firebomb" || pr.Kind == "incendiary"

	for sub := 0; sub < projectileSubsteps; sub++ {
		pr.Vel.Y -= Gravity * dtSub

		// Vertical support: probe downward far enough to reach the floor even
		// after this substep's fall. Grounded spheres also snap across the
		// tolerance band so sliding keeps them on the surface. A miss clears
		// Grounded so a sphere rolling off a ledge falls without rolling
		// friction.
		if s.world != nil {
			drop := 0.0
			if pr.Vel.Y < 0 {
				drop = -pr.Vel.Y * dtSub
			}
			tol := 0.0
			if pr.Grounded {
				tol = groundProbeTolerance
			}
			supported := false
			if hit, ok := s.world.Raycast(pr.Pos, Vec3{Y: -1}, pr.Radius*2+groundProbeTolerance+drop); ok && hit.Normal.Y > 0.5 {
				n := hit.Normal
				required := pr.Radius / n.Y
				if hit.T <= required+drop+tol+1e-9 {
					supported = true
					pr.Pos.Y += required - hit.T
					if fireKind {
						return pr, append(evs, s.igniteFire(hit.Point, pr.Kind, pr.Owner)...), true
					}
					if vn := pr.Vel.Dot(n); vn < 0 {
						if -vn > groundSettleSpeed {
							// Hard floor impact: one restitution bounce.
							pr.Vel = pr.Vel.Sub(n.Mul((1 + restitution) * vn))
							pr.Vel = groundBounceFriction(pr.Vel, n, friction)
							pr.Grounded = false
							evs = append(evs, Event{
								Type: EvGrenadeBounce, Actor: pr.Owner, Pos: pr.Pos, Pos2: n,
								Dir: pr.Vel, Weapon: pr.Kind, Value: int32(pr.ID),
							})
						} else {
							// Soft landing or rolling: cancel inward normal
							// velocity silently and stay on the surface.
							pr.Vel = pr.Vel.Sub(n.Mul(vn))
							pr.Grounded = true
						}
					} else {
						pr.Grounded = true
					}
				}
			}
			if !supported {
				pr.Grounded = false
			}
		}

		// Ceiling support: symmetric upward probe for overhang/ceiling
		// undersides. The reflected normal points down, so the sphere bounces
		// or stops below the surface instead of tunneling through.
		if s.world != nil && pr.Vel.Y > 0 {
			rise := pr.Vel.Y * dtSub
			if hit, ok := s.world.Raycast(pr.Pos, Vec3{Y: 1}, pr.Radius*2+groundProbeTolerance+rise); ok && hit.Normal.Y < -0.5 {
				n := hit.Normal
				required := pr.Radius / (-n.Y)
				if hit.T <= required+rise+1e-9 {
					pr.Pos.Y -= required - hit.T
					pr.Grounded = false
					if vn := pr.Vel.Dot(n); vn < 0 {
						if -vn > bounceEventMinSpeed {
							pr.Vel = pr.Vel.Sub(n.Mul((1 + restitution) * vn))
							evs = append(evs, Event{
								Type: EvGrenadeBounce, Actor: pr.Owner, Pos: pr.Pos, Pos2: n,
								Dir: pr.Vel, Weapon: pr.Kind, Value: int32(pr.ID),
							})
						} else {
							pr.Vel = pr.Vel.Sub(n.Mul(vn))
						}
					}
				}
			}
		}
		pr.Pos.Y += pr.Vel.Y * dtSub

		// Horizontal sweep against walls and other non-floor solids.
		disp := Vec3{X: pr.Vel.X * dtSub, Z: pr.Vel.Z * dtSub}
		dist := disp.Len2D()
		if dist <= 1e-12 {
			continue
		}
		dir := Vec3{X: disp.X / dist, Z: disp.Z / dist}
		moved := false
		if s.world != nil {
			if hit, ok := s.world.Raycast(pr.Pos, dir, dist+pr.Radius); ok && hit.Normal.Y <= 0.5 {
				n := hit.Normal
				cos := math.Abs(dir.Dot(n))
				if cos < 0.2 {
					cos = 0.2
				}
				contact := hit.T - pr.Radius/cos
				if contact < 0 {
					contact = 0
				}
				if contact <= dist+1e-9 {
					pr.Pos = pr.Pos.Add(dir.Mul(contact))
					moved = true
					if vn := pr.Vel.Dot(n); vn < 0 {
						if -vn > bounceEventMinSpeed {
							pr.Vel = pr.Vel.Sub(n.Mul((1 + restitution) * vn))
							evs = append(evs, Event{
								Type: EvGrenadeBounce, Actor: pr.Owner, Pos: pr.Pos, Pos2: n,
								Dir: pr.Vel, Weapon: pr.Kind, Value: int32(pr.ID),
							})
						} else {
							pr.Vel = pr.Vel.Sub(n.Mul(vn))
						}
					}
				}
			}
		}
		if !moved {
			pr.Pos = pr.Pos.Add(disp)
		}
	}

	if pr.Grounded {
		pr.Vel = rollingFriction(pr.Vel, friction)
		if pr.Vel.Len2D() <= grenadeRestSpeed && math.Abs(pr.Vel.Y) <= grenadeRestSpeed {
			pr.Vel = Vec3{}
			pr.Resting = true
		}
	}
	return pr, evs, false
}
