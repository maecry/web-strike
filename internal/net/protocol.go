// Package net holds the Web-Strike wire formats: 24-byte input frames and
// versioned binary snapshots ("WSS1"). All multi-byte values are little-endian.
package net

import (
	"encoding/binary"
	"errors"
	"fmt"
	"math"

	"webstrike/internal/game"
)

const (
	// InputSize is the exact size of a binary client input frame.
	InputSize = 24
	// SnapshotMagic prefixes every binary snapshot frame.
	SnapshotMagic = "WSS1"
	// SnapshotVersion is the snapshot format version byte after the magic.
	SnapshotVersion = 1
)

var (
	ErrBadInputSize = errors.New("input: frame must be 24 bytes")
	ErrBadMagic     = errors.New("snapshot: bad magic (want WSS1)")
	ErrBadVersion   = errors.New("snapshot: unsupported version")
	ErrTruncated    = errors.New("snapshot: truncated frame")
	ErrTrailingData = errors.New("snapshot: trailing bytes")
)

// EncodeInput encodes one tick of input into the pinned 24-byte layout:
// seq u32, tick u32, buttons u32, yaw f32, pitch f32, forward i8, side i8,
// slot u8, pad u8.
func EncodeInput(in game.Input) []byte {
	b := make([]byte, InputSize)
	le := binary.LittleEndian
	le.PutUint32(b[0:4], in.Seq)
	le.PutUint32(b[4:8], in.Tick)
	le.PutUint32(b[8:12], in.Buttons)
	le.PutUint32(b[12:16], math.Float32bits(in.Yaw))
	le.PutUint32(b[16:20], math.Float32bits(in.Pitch))
	b[20] = byte(in.Forward)
	b[21] = byte(in.Side)
	b[22] = in.Slot
	b[23] = 0
	return b
}

// DecodeInput decodes a 24-byte input frame; any other length is rejected.
func DecodeInput(b []byte) (game.Input, error) {
	if len(b) != InputSize {
		return game.Input{}, fmt.Errorf("%w: got %d", ErrBadInputSize, len(b))
	}
	le := binary.LittleEndian
	return game.Input{
		Seq:     le.Uint32(b[0:4]),
		Tick:    le.Uint32(b[4:8]),
		Buttons: le.Uint32(b[8:12]),
		Yaw:     math.Float32frombits(le.Uint32(b[12:16])),
		Pitch:   math.Float32frombits(le.Uint32(b[16:20])),
		Forward: int8(b[20]),
		Side:    int8(b[21]),
		Slot:    b[22],
	}, nil
}

// ---- encoding buffer ----

type bufWriter struct{ b []byte }

func (w *bufWriter) u8(v uint8)   { w.b = append(w.b, v) }
func (w *bufWriter) u16(v uint16) { w.b = binary.LittleEndian.AppendUint16(w.b, v) }
func (w *bufWriter) u32(v uint32) { w.b = binary.LittleEndian.AppendUint32(w.b, v) }
func (w *bufWriter) i32(v int32)  { w.u32(uint32(v)) }
func (w *bufWriter) f32(v float32) {
	w.u32(math.Float32bits(v))
}
func (w *bufWriter) f64(v float64) {
	w.b = binary.LittleEndian.AppendUint64(w.b, math.Float64bits(v))
}
func (w *bufWriter) bool(v bool) {
	if v {
		w.u8(1)
	} else {
		w.u8(0)
	}
}

// str writes a u16 byte length followed by the UTF-8 bytes (max 65535 bytes).
func (w *bufWriter) str(s string) {
	if len(s) > math.MaxUint16 {
		s = s[:math.MaxUint16]
	}
	w.u16(uint16(len(s)))
	w.b = append(w.b, s...)
}

func (w *bufWriter) vec(v game.Vec3) {
	w.f32(float32(v.X))
	w.f32(float32(v.Y))
	w.f32(float32(v.Z))
}

func clamp16(v int) uint16 {
	if v <= 0 {
		return 0
	}
	if v > math.MaxUint16 {
		return math.MaxUint16
	}
	return uint16(v)
}

func clamp8(v int) uint8 {
	if v <= 0 {
		return 0
	}
	if v > math.MaxUint8 {
		return math.MaxUint8
	}
	return uint8(v)
}

// ---- decoding buffer ----

type bufReader struct {
	b   []byte
	off int
	err error
}

func (r *bufReader) need(n int) bool {
	if r.err != nil {
		return false
	}
	if n < 0 || len(r.b)-r.off < n {
		r.err = ErrTruncated
		return false
	}
	return true
}

func (r *bufReader) u8() uint8 {
	if !r.need(1) {
		return 0
	}
	v := r.b[r.off]
	r.off++
	return v
}

func (r *bufReader) u16() uint16 {
	if !r.need(2) {
		return 0
	}
	v := binary.LittleEndian.Uint16(r.b[r.off:])
	r.off += 2
	return v
}

func (r *bufReader) u32() uint32 {
	if !r.need(4) {
		return 0
	}
	v := binary.LittleEndian.Uint32(r.b[r.off:])
	r.off += 4
	return v
}

func (r *bufReader) i32() int32 { return int32(r.u32()) }

func (r *bufReader) f32() float32 { return math.Float32frombits(r.u32()) }

func (r *bufReader) f64() float64 {
	if !r.need(8) {
		return 0
	}
	v := math.Float64frombits(binary.LittleEndian.Uint64(r.b[r.off:]))
	r.off += 8
	return v
}

func (r *bufReader) bool() bool { return r.u8() != 0 }

func (r *bufReader) str() string {
	n := int(r.u16())
	if !r.need(n) {
		return ""
	}
	s := string(r.b[r.off : r.off+n])
	r.off += n
	return s
}

func (r *bufReader) bytes(n int) []byte {
	if !r.need(n) {
		return nil
	}
	v := r.b[r.off : r.off+n]
	r.off += n
	return v
}

func (r *bufReader) vec() game.Vec3 {
	x := r.f32()
	y := r.f32()
	z := r.f32()
	return game.Vec3{X: float64(x), Y: float64(y), Z: float64(z)}
}

// ---- snapshot codec ----

// Event field mask bits: an event is a u8 type, a u16 mask and then only the
// fields whose bit is set, in bit order.
const (
	evMaskActor uint16 = 1 << iota
	evMaskTarget
	evMaskPos
	evMaskPos2
	evMaskWeapon
	evMaskValue
	evMaskFlags
	evMaskDir
	evMaskGroup
	evMaskRadius
)

func (w *bufWriter) event(e game.Event) {
	var mask uint16
	if e.Actor != 0 {
		mask |= evMaskActor
	}
	if e.Target != 0 {
		mask |= evMaskTarget
	}
	if e.Pos != (game.Vec3{}) {
		mask |= evMaskPos
	}
	if e.Pos2 != (game.Vec3{}) {
		mask |= evMaskPos2
	}
	if e.Weapon != "" {
		mask |= evMaskWeapon
	}
	if e.Value != 0 {
		mask |= evMaskValue
	}
	if e.Flags != 0 {
		mask |= evMaskFlags
	}
	if e.Dir != (game.Vec3{}) {
		mask |= evMaskDir
	}
	if e.Group != 0 {
		mask |= evMaskGroup
	}
	if e.Radius != 0 {
		mask |= evMaskRadius
	}
	w.u8(uint8(e.Type))
	w.u16(mask)
	if mask&evMaskActor != 0 {
		w.u32(uint32(e.Actor))
	}
	if mask&evMaskTarget != 0 {
		w.u32(uint32(e.Target))
	}
	if mask&evMaskPos != 0 {
		w.vec(e.Pos)
	}
	if mask&evMaskPos2 != 0 {
		w.vec(e.Pos2)
	}
	if mask&evMaskWeapon != 0 {
		w.str(e.Weapon)
	}
	if mask&evMaskValue != 0 {
		w.i32(e.Value)
	}
	if mask&evMaskFlags != 0 {
		w.u8(e.Flags)
	}
	if mask&evMaskDir != 0 {
		w.vec(e.Dir)
	}
	if mask&evMaskGroup != 0 {
		w.u8(uint8(e.Group))
	}
	if mask&evMaskRadius != 0 {
		w.f32(float32(e.Radius))
	}
}

func (r *bufReader) event() game.Event {
	var e game.Event
	e.Type = game.EventType(r.u8())
	mask := r.u16()
	if r.err != nil {
		return e
	}
	// Unknown higher mask bits are never produced by this version; the fields
	// below are read in bit order.
	if mask&evMaskActor != 0 {
		e.Actor = game.PlayerID(r.u32())
	}
	if mask&evMaskTarget != 0 {
		e.Target = game.PlayerID(r.u32())
	}
	if mask&evMaskPos != 0 {
		e.Pos = r.vec()
	}
	if mask&evMaskPos2 != 0 {
		e.Pos2 = r.vec()
	}
	if mask&evMaskWeapon != 0 {
		e.Weapon = r.str()
	}
	if mask&evMaskValue != 0 {
		e.Value = r.i32()
	}
	if mask&evMaskFlags != 0 {
		e.Flags = r.u8()
	}
	if mask&evMaskDir != 0 {
		e.Dir = r.vec()
	}
	if mask&evMaskGroup != 0 {
		e.Group = game.HitGroup(r.u8())
	}
	if mask&evMaskRadius != 0 {
		e.Radius = float64(r.f32())
	}
	return e
}

func (r *bufReader) player() game.PlayerState {
	var p game.PlayerState
	p.ID = game.PlayerID(r.u32())
	p.Team = game.Team(r.u8())
	p.Pos = r.vec()
	p.Vel = r.vec()
	p.OnGround = r.bool()
	p.DuckFrac = r.f32()
	p.Stamina = r.f32()
	p.Yaw = r.f32()
	p.Pitch = r.f32()
	p.Flags = r.u8()
	p.Health = r.u16()
	p.Armor = r.u16()
	p.Helmet = r.bool()
	p.ActiveSlot = r.u8()
	p.WeaponID = r.str()
	p.Ammo = r.u16()
	p.Reserve = r.u16()
	p.ZoomLevel = r.u8()
	p.Kills = r.u16()
	p.Deaths = r.u16()
	p.Assists = r.u16()
	return p
}

// EncodeSnapshot encodes a snapshot as: magic "WSS1" (4 bytes), version u8,
// then the fields of game.Snapshot in struct order. Integer counts are clamped
// to their wire width (players/spotted u8, everything else u16).
func EncodeSnapshot(s game.Snapshot) []byte {
	w := &bufWriter{b: make([]byte, 0, 512)}
	w.b = append(w.b, SnapshotMagic...)
	w.u8(SnapshotVersion)
	w.u32(s.Tick)
	w.u32(s.AckSeq)
	w.u32(uint32(s.Self))
	w.u8(uint8(s.Phase))
	w.f64(s.PhaseEndsAt)
	w.u16(clamp16(s.Round))
	w.u16(clamp16(s.ScoreRaiders))
	w.u16(clamp16(s.ScoreWardens))
	w.u8(clamp8(s.FirstTo))

	// You: PlayerPrivate
	w.i32(s.You.Money)
	w.str(s.You.Primary)
	w.str(s.You.Secondary)
	w.b = append(w.b, s.You.Grenades[:]...)
	w.bool(s.You.HasBomb)
	w.bool(s.You.DefuseKit)
	w.u8(s.You.OwnedSlots)

	// Players
	w.u8(clamp8(len(s.Players)))
	for _, p := range s.Players {
		w.u32(uint32(p.ID))
		w.u8(uint8(p.Team))
		w.vec(p.Pos)
		w.vec(p.Vel)
		w.bool(p.OnGround)
		w.f32(p.DuckFrac)
		w.f32(p.Stamina)
		w.f32(p.Yaw)
		w.f32(p.Pitch)
		w.u8(p.Flags)
		w.u16(p.Health)
		w.u16(p.Armor)
		w.bool(p.Helmet)
		w.u8(p.ActiveSlot)
		w.str(p.WeaponID)
		w.u16(p.Ammo)
		w.u16(p.Reserve)
		w.u8(p.ZoomLevel)
		w.u16(p.Kills)
		w.u16(p.Deaths)
		w.u16(p.Assists)
	}

	// Projectiles
	w.u16(clamp16(len(s.Projectiles)))
	for _, p := range s.Projectiles {
		w.u32(p.ID)
		w.str(p.Kind)
		w.vec(p.Pos)
		w.vec(p.Vel)
		w.u32(uint32(p.Owner))
		w.u32(p.StartTick)
		w.u32(p.EndTick)
		w.f32(float32(p.Radius))
		w.bool(p.Grounded)
		w.bool(p.Resting)
	}

	// Smokes
	w.u16(clamp16(len(s.Smokes)))
	for _, sm := range s.Smokes {
		w.u32(sm.ID)
		w.vec(sm.Pos)
		w.f32(float32(sm.Radius))
		w.u32(uint32(sm.Owner))
		w.u32(sm.StartTick)
		w.u32(sm.EndTick)
	}

	// Fires
	w.u16(clamp16(len(s.Fires)))
	for _, f := range s.Fires {
		w.u32(f.ID)
		w.str(f.Kind)
		w.vec(f.Pos)
		w.f32(float32(f.Radius))
		w.u32(uint32(f.Owner))
		w.u32(f.StartTick)
		w.u32(f.EndTick)
		w.u32(f.NextDamageTick)
	}

	// Bomb
	w.u32(uint32(s.Bomb.Carrier))
	w.bool(s.Bomb.Planted)
	w.vec(s.Bomb.Pos)
	w.u32(s.Bomb.PlantTick)
	w.u32(s.Bomb.ExplodeTick)
	w.u32(uint32(s.Bomb.Defuser))
	w.u32(s.Bomb.DefuseEndTick)
	w.f32(s.Bomb.PlantProgress)
	w.f32(s.Bomb.DefuseProgress)

	// Spotted enemy IDs for the recipient's team
	w.u8(clamp8(len(s.Spotted)))
	for _, id := range s.Spotted {
		w.u32(uint32(id))
	}

	// Events
	w.u16(clamp16(len(s.Events)))
	for _, e := range s.Events {
		w.event(e)
	}
	return w.b
}

// DecodeSnapshot decodes and validates a binary snapshot frame. Zero-length
// lists decode as nil slices; trailing bytes are rejected.
func DecodeSnapshot(data []byte) (game.Snapshot, error) {
	if len(data) < 5 {
		return game.Snapshot{}, ErrTruncated
	}
	if string(data[:4]) != SnapshotMagic {
		return game.Snapshot{}, ErrBadMagic
	}
	if data[4] != SnapshotVersion {
		return game.Snapshot{}, fmt.Errorf("%w: %d", ErrBadVersion, data[4])
	}
	r := &bufReader{b: data, off: 5}
	var s game.Snapshot
	s.Tick = r.u32()
	s.AckSeq = r.u32()
	s.Self = game.PlayerID(r.u32())
	s.Phase = game.Phase(r.u8())
	s.PhaseEndsAt = r.f64()
	s.Round = int(r.u16())
	s.ScoreRaiders = int(r.u16())
	s.ScoreWardens = int(r.u16())
	s.FirstTo = int(r.u8())

	s.You.Money = r.i32()
	s.You.Primary = r.str()
	s.You.Secondary = r.str()
	if g := r.bytes(5); g != nil {
		copy(s.You.Grenades[:], g)
	}
	s.You.HasBomb = r.bool()
	s.You.DefuseKit = r.bool()
	s.You.OwnedSlots = r.u8()

	if n := int(r.u8()); n > 0 && r.err == nil {
		s.Players = make([]game.PlayerState, 0, n)
		for i := 0; i < n && r.err == nil; i++ {
			s.Players = append(s.Players, r.player())
		}
	}

	if n := int(r.u16()); n > 0 && r.err == nil {
		s.Projectiles = make([]game.ProjectileState, 0, n)
		for i := 0; i < n && r.err == nil; i++ {
			s.Projectiles = append(s.Projectiles, game.ProjectileState{
				ID: r.u32(), Kind: r.str(), Pos: r.vec(), Vel: r.vec(),
				Owner: game.PlayerID(r.u32()), StartTick: r.u32(), EndTick: r.u32(),
				Radius: float64(r.f32()), Grounded: r.bool(), Resting: r.bool(),
			})
		}
	}

	if n := int(r.u16()); n > 0 && r.err == nil {
		s.Smokes = make([]game.SmokeState, 0, n)
		for i := 0; i < n && r.err == nil; i++ {
			s.Smokes = append(s.Smokes, game.SmokeState{
				ID: r.u32(), Pos: r.vec(), Radius: float64(r.f32()), Owner: game.PlayerID(r.u32()),
				StartTick: r.u32(), EndTick: r.u32(),
			})
		}
	}

	if n := int(r.u16()); n > 0 && r.err == nil {
		s.Fires = make([]game.FireState, 0, n)
		for i := 0; i < n && r.err == nil; i++ {
			s.Fires = append(s.Fires, game.FireState{
				ID: r.u32(), Kind: r.str(), Pos: r.vec(), Radius: float64(r.f32()),
				Owner: game.PlayerID(r.u32()), StartTick: r.u32(), EndTick: r.u32(), NextDamageTick: r.u32(),
			})
		}
	}

	s.Bomb.Carrier = game.PlayerID(r.u32())
	s.Bomb.Planted = r.bool()
	s.Bomb.Pos = r.vec()
	s.Bomb.PlantTick = r.u32()
	s.Bomb.ExplodeTick = r.u32()
	s.Bomb.Defuser = game.PlayerID(r.u32())
	s.Bomb.DefuseEndTick = r.u32()
	s.Bomb.PlantProgress = r.f32()
	s.Bomb.DefuseProgress = r.f32()

	if n := int(r.u8()); n > 0 && r.err == nil {
		s.Spotted = make([]game.PlayerID, 0, n)
		for i := 0; i < n && r.err == nil; i++ {
			s.Spotted = append(s.Spotted, game.PlayerID(r.u32()))
		}
	}

	if n := int(r.u16()); n > 0 && r.err == nil {
		s.Events = make([]game.Event, 0, n)
		for i := 0; i < n && r.err == nil; i++ {
			s.Events = append(s.Events, r.event())
		}
	}
	if r.err != nil {
		return game.Snapshot{}, r.err
	}
	if r.off != len(data) {
		return game.Snapshot{}, ErrTrailingData
	}
	return s, nil
}
