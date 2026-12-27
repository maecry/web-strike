package game

import "math"

// WeaponInstance is the per-weapon runtime carried by a player. Timers are
// 64 Hz ticks; RecoilPitch/RecoilYaw are view-punch offsets in degrees
// (positive pitch looks up).
type WeaponInstance struct {
	ID        string
	Slot      uint8
	Ammo      int
	Reserve   int
	Scoped    bool
	ZoomLevel int
	Silencer  bool

	NextFireTick  uint32
	ReloadEndTick uint32
	DrawEndTick   uint32
	LastFireTick  uint32
	ShotsFired    int
	Reloading     bool

	ZoomEndTick    uint32
	Burst          bool
	BurstLeft      int
	SprayIndex     int
	FireInaccuracy float64
	RecoilPitch    float64
	RecoilYaw      float64
	RecoilHeat     float64
}

// DroppedWeapon is a weapon lying on the ground (value copy of its runtime).
type DroppedWeapon struct {
	Instance WeaponInstance
	Pos      Vec3
}

const (
	// InaccuracyUnitRadians is the Source/CS:GO accuracy-penalty unit: the
	// spread cone half-angle is atan(inaccuracy * 0.0005).
	InaccuracyUnitRadians = 0.0005
	// ScopedSpeedFactor slows movement while zoomed.
	// shortcut: weapons.json has no scoped speed field, so scoped speed is
	// maxSpeed * 0.75; upgrade if the importer adds a real scoped speed.
	ScopedSpeedFactor = 0.75
	// WeaponPickupRange is how close a living player must be to a drop.
	WeaponPickupRange = 64.0

	burstRounds                 = 3
	fireInaccuracyRecoveryTicks = 24.0 // 0.375 s exponential decay
	sprayResetTicks             = 32   // 0.5 s without firing resets the spray
	recoilRecoveryDelayTicks    = 26   // 0.4 s before recoil recovers
	RecoilRecoveryScale         = 0.1  // degrees per tick per rate unit
	RecoilPitchScale            = 0.02 // degrees per shot per recoil magnitude unit
	RecoilYawScale              = 0.005
)

func newWeaponInstance(def *WeaponDef, slot uint8) *WeaponInstance {
	return &WeaponInstance{
		ID: def.ID, Slot: slot, Ammo: def.MagSize, Reserve: def.ReserveMax, Silencer: def.Silencer,
	}
}

func slotForDef(def *WeaponDef) uint8 {
	switch def.Slot {
	case "primary":
		return SlotPrimary
	case "secondary":
		return SlotSecondary
	default:
		return SlotBlade
	}
}

func hasFireMode(def *WeaponDef, mode string) bool {
	for _, m := range def.FireModes {
		if m == mode {
			return true
		}
	}
	return false
}

func isMeleeWeapon(def *WeaponDef) bool {
	if def == nil {
		return false
	}
	return def.Slot == "melee" || hasFireMode(def, "melee")
}

func isBoltWeapon(def *WeaponDef) bool { return hasFireMode(def, "bolt-action") }

func (s *Sim) ensureWeapon(p *Player, id string, slot uint8) *WeaponInstance {
	if p == nil || id == "" || s.data == nil {
		return nil
	}
	if p.Weapons == nil {
		p.Weapons = map[string]*WeaponInstance{}
	}
	if w, ok := p.Weapons[id]; ok && w != nil {
		return w
	}
	def, ok := s.data.Weapons[id]
	if !ok {
		return nil
	}
	w := newWeaponInstance(&def, slot)
	p.Weapons[id] = w
	return w
}

// installWeapon stores a fresh full-ammo instance for id in p.Weapons.
func (s *Sim) installWeapon(p *Player, id string, slot uint8) *WeaponInstance {
	if p == nil || s.data == nil {
		return nil
	}
	def, ok := s.data.Weapons[id]
	if !ok {
		return nil
	}
	if p.Weapons == nil {
		p.Weapons = map[string]*WeaponInstance{}
	}
	w := newWeaponInstance(&def, slot)
	p.Weapons[id] = w
	return w
}

// rebuildWeapons replaces every runtime with a fresh full-ammo instance for
// each weapon in the current loadout.
func (s *Sim) rebuildWeapons(p *Player) {
	p.Weapons = map[string]*WeaponInstance{}
	if s.data == nil {
		return
	}
	add := func(id string, slot uint8) {
		if id == "" {
			return
		}
		def, ok := s.data.Weapons[id]
		if !ok {
			return
		}
		p.Weapons[id] = newWeaponInstance(&def, slot)
	}
	add(p.Loadout.Primary, SlotPrimary)
	add(p.Loadout.Secondary, SlotSecondary)
	if p.Loadout.HasBlade {
		add("blade", SlotBlade)
	}
}

// equipWeapon hands p a full weapon in the loadout slot defined by the data.
func (s *Sim) equipWeapon(p *Player, id string) *WeaponInstance {
	if p == nil || s.data == nil {
		return nil
	}
	def, ok := s.data.Weapons[id]
	if !ok {
		return nil
	}
	if p.Weapons == nil {
		p.Weapons = map[string]*WeaponInstance{}
	}
	slot := slotForDef(&def)
	switch slot {
	case SlotPrimary:
		if old := p.Loadout.Primary; old != "" && old != id {
			delete(p.Weapons, old)
		}
		p.Loadout.Primary = id
	case SlotSecondary:
		if old := p.Loadout.Secondary; old != "" && old != id {
			delete(p.Weapons, old)
		}
		p.Loadout.Secondary = id
	case SlotBlade:
		p.Loadout.HasBlade = true
	}
	w := newWeaponInstance(&def, slot)
	p.Weapons[id] = w
	p.ActiveSlot = slot
	p.ActiveGrenade = ""
	p.PrevSlot = 0
	return w
}

// ActiveWeapon returns the runtime for the player's selected slot, creating a
// full-ammo instance if the loadout weapon has none yet.
func (s *Sim) ActiveWeapon(p *Player) *WeaponInstance {
	if p == nil {
		return nil
	}
	var id string
	switch p.ActiveSlot {
	case SlotPrimary:
		id = p.Loadout.Primary
	case SlotSecondary:
		id = p.Loadout.Secondary
	case SlotBlade:
		if p.Loadout.HasBlade {
			id = "blade"
		}
	default:
		return nil
	}
	if id == "" {
		return nil
	}
	return s.ensureWeapon(p, id, p.ActiveSlot)
}

// WeaponDefFor returns the static definition backing a weapon runtime.
func (s *Sim) WeaponDefFor(w *WeaponInstance) *WeaponDef {
	if w == nil || s.data == nil {
		return nil
	}
	def, ok := s.data.Weapons[w.ID]
	if !ok {
		return nil
	}
	return &def
}

// inaccuracyToRadians converts weapon inaccuracy units to a spread cone
// half-angle in radians.
func inaccuracyToRadians(units float64) float64 {
	if units < 0 {
		units = 0
	}
	return math.Atan(units * InaccuracyUnitRadians)
}

// CurrentInaccuracy returns the weapon's inaccuracy in data units: crouch or
// stand base, movement (or air jump) penalty and decaying fire penalty.
func CurrentInaccuracy(def WeaponDef, st *MoveState, duckFrac float64, w *WeaponInstance, sinceFireTicks uint32) float64 {
	duck := clampF(duckFrac, 0, 1)
	base := def.Inaccuracy.Crouch + (def.Inaccuracy.Stand-def.Inaccuracy.Crouch)*(1-duck)
	if st != nil {
		if !st.OnGround {
			// shortcut: jumpInitial/land penalties need jump/land timing that
			// this signature does not carry; air adds the jump penalty.
			base += def.Inaccuracy.Jump
		} else if def.MaxSpeed > 0 {
			speedFrac := clampF(st.Vel.Len2D()/def.MaxSpeed, 0, 1)
			base += def.Inaccuracy.Move * speedFrac
		}
	}
	if w != nil && w.FireInaccuracy > 0 {
		base += w.FireInaccuracy * math.Exp(-float64(sinceFireTicks)/fireInaccuracyRecoveryTicks)
	}
	return base
}

func dirFromAngles(yawDeg, pitchDeg float64) Vec3 {
	fwd := ForwardFromYaw(yawDeg)
	pr := pitchDeg * math.Pi / 180
	cp := math.Cos(pr)
	return Vec3{X: fwd.X * cp, Y: math.Sin(pr), Z: fwd.Z * cp}.Normalize()
}

func hashString64(str string) uint64 {
	h := uint64(14695981039346656037)
	for i := 0; i < len(str); i++ {
		h ^= uint64(str[i])
		h *= 1099511628211
	}
	return h
}

func splitmix64(x uint64) uint64 {
	x += 0x9e3779b97f4a7c15
	x = (x ^ (x >> 30)) * 0xbf58476d1ce4e5b9
	x = (x ^ (x >> 27)) * 0x94d049bb133111eb
	return x ^ (x >> 31)
}

// shotRand returns a deterministic uniform [0,1) value from the sim seed,
// player, weapon, shot counter and salt.
func (s *Sim) shotRand(p *Player, w *WeaponInstance, shotNo int, salt uint64) float64 {
	h := uint64(s.cfg.Seed)
	h = splitmix64(h ^ (uint64(p.ID) * 0x9e3779b97f4a7c15))
	h = splitmix64(h ^ hashString64(w.ID))
	h = splitmix64(h ^ (uint64(shotNo+1) * 0x100000001b3))
	h = splitmix64(h ^ salt)
	return float64(h>>11) / float64(1<<53)
}

// fireMode returns the active fire mode for a weapon, honouring the burst
// toggle ("burst" when toggled, otherwise the first non-burst data mode).
func (s *Sim) fireMode(def *WeaponDef, w *WeaponInstance) string {
	if w.Burst && hasFireMode(def, "burst") {
		return "burst"
	}
	for _, m := range def.FireModes {
		if m == "burst" {
			continue
		}
		return m
	}
	return "semi-auto"
}

var recoilYawPattern = [...]float64{1, -0.6, 1.2, -0.8, 1.0, -0.7}

func (s *Sim) applyRecoil(p *Player, def *WeaponDef, w *WeaponInstance, shotIdx int) {
	r := def.Recoil
	curve := 0.55 + 0.05*float64(min(shotIdx, 6))
	if shotIdx > 6 {
		curve = math.Max(0.25, curve*math.Pow(0.85, float64(shotIdx-6)))
	}
	jitter := (s.shotRand(p, w, shotIdx, 3) - 0.5) * 2 * r.MagnitudeVariance * 0.01
	w.RecoilPitch += r.Magnitude*RecoilPitchScale*curve + jitter
	if shotIdx >= 5 {
		k := shotIdx - 5
		yaw := r.AngleVariance * RecoilYawScale * recoilYawPattern[k%len(recoilYawPattern)]
		yaw += (s.shotRand(p, w, shotIdx, 4) - 0.5) * 2 * r.AngleVariance * 0.0005
		w.RecoilYaw += yaw
	}
	w.RecoilHeat = clampF(w.RecoilHeat+r.HeatPerShot, 0, 1)
}

func (s *Sim) updateWeaponTimers(p *Player, w *WeaponInstance) []Event {
	def := s.WeaponDefFor(w)
	if def == nil {
		return nil
	}
	var evs []Event
	if w.Reloading && s.tick >= w.ReloadEndTick {
		need := def.MagSize - w.Ammo
		if need > 0 && w.Reserve > 0 {
			take := min(need, w.Reserve)
			w.Ammo += take
			w.Reserve -= take
		}
		w.Reloading = false
		w.ReloadEndTick = 0
		evs = append(evs, Event{Type: EvReloadEnd, Actor: p.ID, Pos: p.Move.Pos, Weapon: w.ID})
	}
	if w.LastFireTick > 0 {
		since := s.tick - w.LastFireTick
		if since > recoilRecoveryDelayTicks {
			rate := def.Recoil.RecoveryStand
			if p.Move.DuckFrac > 0.5 {
				rate = def.Recoil.RecoveryCrouch
			}
			if rate <= 0 {
				rate = def.Recoil.RecoveryStand
			}
			if step := rate * RecoilRecoveryScale; step > 0 {
				w.RecoilPitch = approachF(w.RecoilPitch, 0, step)
				w.RecoilYaw = approachF(w.RecoilYaw, 0, step)
			}
			w.RecoilHeat = approachF(w.RecoilHeat, 0, def.Recoil.HeatPerShot*RecoilRecoveryScale)
		}
	}
	return evs
}

func (s *Sim) selectSlot(p *Player, slot uint8) []Event {
	if slot < SlotPrimary || slot > SlotCharge {
		return nil
	}
	if slot == SlotGrenade {
		// Slot re-selection is idempotent; only entering from another slot
		// picks a grenade, and BtnCycleGrenade is the cycle control.
		if slot == p.ActiveSlot {
			return nil
		}
		return s.selectGrenadeSlot(p, false)
	}
	if slot == p.ActiveSlot {
		return nil
	}
	var id string
	switch slot {
	case SlotPrimary:
		id = p.Loadout.Primary
	case SlotSecondary:
		id = p.Loadout.Secondary
	case SlotBlade:
		if p.Loadout.HasBlade {
			id = "blade"
		}
	case SlotCharge:
		if p.Loadout.HasBomb {
			id = "charge"
		}
	}
	if id == "" {
		return nil
	}
	cancelWeaponState(s.ActiveWeapon(p))
	p.ActiveGrenade = ""
	p.ActiveSlot = slot
	if slot != SlotCharge {
		if w := s.ensureWeapon(p, id, slot); w != nil {
			w.Scoped = false
			w.ZoomLevel = 0
			w.ZoomEndTick = 0
			w.BurstLeft = 0
			if def := s.WeaponDefFor(w); def != nil {
				w.DrawEndTick = s.tick + uint32(ticksFor(def.DrawTime))
			}
		}
	}
	return []Event{{Type: EvSwitch, Actor: p.ID, Pos: p.Move.Pos, Weapon: id}}
}

func (s *Sim) handleAlt(p *Player, def *WeaponDef, w *WeaponInstance) []Event {
	switch {
	case def.Silencer:
		w.Silencer = !w.Silencer
		var flags uint8
		if w.Silencer {
			flags = FlagSilenced
		}
		return []Event{{Type: EvSwitch, Actor: p.ID, Pos: p.Move.Pos, Weapon: w.ID, Flags: flags}}
	case len(def.Zoom) > 0:
		if s.tick < w.DrawEndTick || w.Reloading {
			return nil
		}
		if isBoltWeapon(def) && s.tick < w.NextFireTick {
			return nil
		}
		if w.Scoped {
			if w.ZoomLevel < len(def.Zoom) {
				w.ZoomLevel++
			} else {
				w.ZoomLevel = 0
				w.Scoped = false
			}
		} else {
			w.ZoomLevel = 1
			w.Scoped = true
		}
		if w.Scoped {
			w.ZoomEndTick = s.tick + uint32(ticksFor(def.Zoom[w.ZoomLevel-1].Time))
		} else {
			w.ZoomEndTick = 0
		}
		return []Event{{Type: EvZoom, Actor: p.ID, Pos: p.Move.Pos, Weapon: w.ID, Value: int32(w.ZoomLevel)}}
	case hasFireMode(def, "burst"):
		w.Burst = !w.Burst
		w.BurstLeft = 0
		v := int32(0)
		if w.Burst {
			v = 1
		}
		return []Event{{Type: EvSwitch, Actor: p.ID, Pos: p.Move.Pos, Weapon: w.ID, Value: v}}
	}
	return nil
}

func (s *Sim) startReload(p *Player, def *WeaponDef, w *WeaponInstance) ([]Event, bool) {
	if isMeleeWeapon(def) || def.MagSize <= 0 || w.Reloading {
		return nil, false
	}
	if s.tick < w.DrawEndTick || w.Ammo >= def.MagSize || w.Reserve <= 0 {
		return nil, false
	}
	if w.Scoped {
		w.Scoped = false
		w.ZoomLevel = 0
		w.ZoomEndTick = 0
	}
	w.BurstLeft = 0
	w.Reloading = true
	w.ReloadEndTick = s.tick + uint32(ticksFor(def.ReloadTime))
	return []Event{{Type: EvReloadStart, Actor: p.ID, Pos: p.Move.Pos, Weapon: w.ID}}, true
}

func (s *Sim) handleFire(p *Player, in Input, def *WeaponDef, w *WeaponInstance) []Event {
	if s.tick < w.DrawEndTick || w.Reloading || s.tick < w.NextFireTick {
		return nil
	}
	held := in.Buttons&BtnFire != 0
	pressed := held && p.prevButtons&BtnFire == 0
	if w.BurstLeft == 0 {
		mode := s.fireMode(def, w)
		switch mode {
		case "full-auto":
			if !held {
				return nil
			}
		case "burst":
			if !pressed {
				return nil
			}
			w.BurstLeft = burstRounds
		default: // semi-auto, bolt-action, melee
			if !pressed {
				return nil
			}
		}
	}
	if !isMeleeWeapon(def) && w.Ammo <= 0 {
		w.BurstLeft = 0
		w.NextFireTick = s.tick + uint32(ticksFor(def.CycleTime))
		return []Event{{Type: EvDryFire, Actor: p.ID, Pos: p.Move.Pos, Weapon: w.ID}}
	}
	evs := s.fireShot(p, in, def, w)
	if w.BurstLeft > 0 {
		w.BurstLeft--
	}
	return evs
}

func (s *Sim) fireShot(p *Player, in Input, def *WeaponDef, w *WeaponInstance) []Event {
	var evs []Event
	origin := p.Move.Pos.Add(Vec3{Y: EyeHeight(p.Move.DuckFrac)})
	shotNo := w.ShotsFired

	sinceFire := ^uint32(0)
	if w.LastFireTick > 0 {
		sinceFire = s.tick - w.LastFireTick
	}
	if w.SprayIndex == 0 || sinceFire > sprayResetTicks {
		w.FireInaccuracy = 0
		w.SprayIndex = 0
		if sinceFire > sprayResetTicks {
			w.RecoilHeat = 0
		}
	}

	melee := isMeleeWeapon(def)
	inacc := CurrentInaccuracy(*def, &p.Move, p.Move.DuckFrac, w, sinceFire)
	if melee {
		inacc = 0
	}
	yawEff := p.Yaw + w.RecoilYaw
	pitchEff := clampF(p.Pitch+w.RecoilPitch, -89, 89)
	dir := dirFromAngles(yawEff, pitchEff)
	if cone := inaccuracyToRadians(inacc); cone > 0 {
		ang := 2 * math.Pi * s.shotRand(p, w, shotNo, 1)
		rad := math.Sqrt(s.shotRand(p, w, shotNo, 2)) * cone
		right := RightFromYaw(yawEff)
		up := right.Cross(dir)
		dir = dir.Add(right.Mul(math.Tan(rad) * math.Cos(ang))).Add(up.Mul(math.Tan(rad) * math.Sin(ang))).Normalize()
	}

	maxDist := def.Range
	if melee {
		maxDist = MeleeRange
	}
	if maxDist <= 0 {
		maxDist = 8192
	}
	hasView := in.Tick != 0
	res := s.traceHitscan(p, def, origin, dir, maxDist, in.Tick, hasView)

	for _, im := range res.Impacts {
		evs = append(evs, Event{Type: EvImpact, Actor: p.ID, Pos: im.Point, Pos2: im.Normal, Weapon: w.ID, Flags: im.Surface})
	}

	var flags uint8
	if def.Silencer && w.Silencer {
		flags |= FlagSilenced
	}
	if res.Target != nil && res.Group == HitHead {
		flags |= FlagHeadshot
	}
	shot := Event{
		Type: EvShot, Actor: p.ID, Target: 0, Pos: origin, Pos2: res.HitPoint, Dir: dir,
		Weapon: w.ID, Flags: flags, Group: res.Group,
	}
	if res.Target != nil {
		healthDmg, armorDmg := ComputeDamage(*def, res.Group, res.Distance, res.Target.Armor, res.Target.Helmet)
		healthDmg, armorDmg = scaleDamageForLayers(healthDmg, armorDmg, res.Layers)
		shot.Target = res.Target.ID
		shot.Value = int32(healthDmg)
		evs = append(evs, shot)
		dmgEvs := s.ApplyDamage(res.Target, healthDmg, armorDmg, p.ID, w.ID, res.Group == HitHead)
		if len(dmgEvs) > 0 {
			evs = append(evs, Event{
				Type: EvHitConfirm, Actor: p.ID, Target: res.Target.ID, Pos: res.HitPoint,
				Weapon: w.ID, Value: int32(healthDmg), Flags: flags, Group: res.Group,
			})
			evs = append(evs, dmgEvs...)
		}
	} else {
		evs = append(evs, shot)
	}

	if !melee {
		w.Ammo--
	}
	w.ShotsFired++
	w.LastFireTick = s.tick
	w.NextFireTick = s.tick + uint32(ticksFor(def.CycleTime))
	if !melee {
		s.applyRecoil(p, def, w, w.SprayIndex)
		w.SprayIndex++
		w.FireInaccuracy += def.Inaccuracy.Fire
	}
	if w.Scoped {
		w.Scoped = false
		w.ZoomLevel = 0
		w.ZoomEndTick = 0
		evs = append(evs, Event{Type: EvZoom, Actor: p.ID, Pos: p.Move.Pos, Weapon: w.ID})
	}
	return evs
}

func (s *Sim) appendDrop(w *WeaponInstance, slot uint8, pos Vec3) {
	cp := *w
	cp.Slot = slot
	cp.Reloading = false
	cp.ReloadEndTick = 0
	cp.Scoped = false
	cp.ZoomLevel = 0
	cp.ZoomEndTick = 0
	cp.BurstLeft = 0
	s.Drops = append(s.Drops, DroppedWeapon{Instance: cp, Pos: pos})
}

// dropPrimaryOnDeath removes and drops a dead player's primary with its
// carried ammo.
func (s *Sim) dropPrimaryOnDeath(p *Player) []Event {
	id := p.Loadout.Primary
	if id == "" {
		return nil
	}
	w := p.Weapons[id]
	if w == nil {
		w = s.ensureWeapon(p, id, SlotPrimary)
	}
	p.Loadout.Primary = ""
	if w != nil {
		s.appendDrop(w, SlotPrimary, p.Move.Pos)
	}
	delete(p.Weapons, id)
	if w == nil {
		return nil
	}
	return []Event{{Type: EvDrop, Actor: p.ID, Pos: p.Move.Pos, Weapon: id}}
}

// dropActiveWeapon drops the active primary or secondary and swaps to the next
// available weapon (pistol, else blade).
func (s *Sim) dropActiveWeapon(p *Player) []Event {
	var id string
	var slot uint8
	switch p.ActiveSlot {
	case SlotPrimary:
		id, slot = p.Loadout.Primary, SlotPrimary
	case SlotSecondary:
		id, slot = p.Loadout.Secondary, SlotSecondary
	default:
		return nil
	}
	if id == "" {
		return nil
	}
	w := p.Weapons[id]
	if w == nil {
		w = s.ensureWeapon(p, id, slot)
	}
	if slot == SlotPrimary {
		p.Loadout.Primary = ""
	} else {
		p.Loadout.Secondary = ""
	}
	if w != nil {
		s.appendDrop(w, slot, p.Move.Pos)
	}
	delete(p.Weapons, id)
	if slot == SlotPrimary && p.Loadout.Secondary != "" {
		p.ActiveSlot = SlotSecondary
	} else if p.Loadout.HasBlade {
		p.ActiveSlot = SlotBlade
	} else {
		p.ActiveSlot = 0
	}
	evs := []Event{{Type: EvDrop, Actor: p.ID, Pos: p.Move.Pos, Weapon: id}}
	if nw := s.ActiveWeapon(p); nw != nil {
		if def := s.WeaponDefFor(nw); def != nil {
			nw.DrawEndTick = s.tick + uint32(ticksFor(def.DrawTime))
			evs = append(evs, Event{Type: EvSwitch, Actor: p.ID, Pos: p.Move.Pos, Weapon: nw.ID})
		}
	}
	return evs
}

func (s *Sim) canPickupSlot(p *Player, slot uint8) bool {
	switch slot {
	case SlotPrimary:
		return p.Loadout.Primary == ""
	case SlotSecondary:
		return p.Loadout.Secondary == "" || p.Loadout.Secondary == defaultPistol(p.Team)
	}
	return false
}

func (s *Sim) tryPickupWeapon(p *Player) []Event {
	best := -1
	bestDist := WeaponPickupRange + 1e-9
	for i := range s.Drops {
		d := &s.Drops[i]
		if !s.canPickupSlot(p, d.Instance.Slot) {
			continue
		}
		if _, ok := s.data.Weapons[d.Instance.ID]; !ok {
			continue
		}
		dist := p.Move.Pos.Distance(d.Pos)
		if dist <= WeaponPickupRange && dist < bestDist {
			best, bestDist = i, dist
		}
	}
	if best < 0 {
		return nil
	}
	d := s.Drops[best]
	s.Drops = append(s.Drops[:best], s.Drops[best+1:]...)
	inst := d.Instance
	def := s.data.Weapons[inst.ID]
	var oldID string
	switch inst.Slot {
	case SlotPrimary:
		oldID = p.Loadout.Primary
		p.Loadout.Primary = inst.ID
	case SlotSecondary:
		oldID = p.Loadout.Secondary
		p.Loadout.Secondary = inst.ID
	default:
		return nil
	}
	if oldID != "" {
		delete(p.Weapons, oldID)
	}
	if p.Weapons == nil {
		p.Weapons = map[string]*WeaponInstance{}
	}
	inst.Scoped = false
	inst.ZoomLevel = 0
	inst.ZoomEndTick = 0
	inst.Reloading = false
	inst.ReloadEndTick = 0
	inst.BurstLeft = 0
	inst.DrawEndTick = s.tick + uint32(ticksFor(def.DrawTime))
	p.Weapons[inst.ID] = &inst
	p.ActiveSlot = inst.Slot
	p.ActiveGrenade = ""
	p.PrevSlot = 0
	return []Event{{Type: EvPickup, Actor: p.ID, Pos: d.Pos, Weapon: inst.ID}}
}

// stepWeapon runs timers, slot selection, pickup, drop, alt toggles, reload
// and firing for one living player tick.
func (s *Sim) stepWeapon(p *Player, in Input) []Event {
	var evs []Event
	if w := s.ActiveWeapon(p); w != nil {
		evs = append(evs, s.updateWeaponTimers(p, w)...)
	}
	if in.Slot >= SlotPrimary && in.Slot <= SlotCharge {
		evs = append(evs, s.selectSlot(p, in.Slot)...)
	}
	if in.Buttons&BtnUse != 0 {
		evs = append(evs, s.tryPickupWeapon(p)...)
	}
	if p.ActiveSlot == SlotGrenade {
		return append(evs, s.handleGrenadeInput(p, in)...)
	}
	w := s.ActiveWeapon(p)
	if w == nil {
		return evs
	}
	def := s.WeaponDefFor(w)
	if def == nil {
		return evs
	}
	alt := in.Buttons&BtnAlt != 0 && p.prevButtons&BtnAlt == 0
	reloadPress := in.Buttons&BtnReload != 0 && p.prevButtons&BtnReload == 0
	dropPress := in.Buttons&BtnDrop != 0 && p.prevButtons&BtnDrop == 0
	if dropPress {
		evs = append(evs, s.dropActiveWeapon(p)...)
		return evs
	}
	if alt {
		evs = append(evs, s.handleAlt(p, def, w)...)
	}
	if reloadPress {
		if revs, ok := s.startReload(p, def, w); ok {
			evs = append(evs, revs...)
		}
	}
	evs = append(evs, s.handleFire(p, in, def, w)...)
	return evs
}
