package game

import (
	"encoding/json"
	"fmt"
	"math"
)

// Solid is a collidable axis-aligned box or a ramp rising along Axis from YMin
// at the minimum axis edge to YMax at the maximum axis edge.
type Solid struct {
	ID         string  `json:"id"`
	Kind       string  `json:"kind"`
	Min        Vec3    `json:"min"`
	Max        Vec3    `json:"max"`
	Axis       string  `json:"axis"`
	YMin       float64 `json:"ymin"`
	YMax       float64 `json:"ymax"`
	Material   string  `json:"material"`
	Penetrable bool    `json:"penetrable"`
	Thickness  float64 `json:"thickness"`
	Name       string  `json:"name"`
}

type Spawn struct {
	Pos Vec3    `json:"pos"`
	Yaw float64 `json:"yaw"`
}

type Callout struct {
	Name string `json:"name"`
	Rect Rect   `json:"rect"`
}

// Brush is an optional triangle-mesh world (BSP brush faces + displacements).
// Tris is a flat [ax,ay,az,bx,by,bz,cx,cy,cz,...] list in map space with one
// material key per triangle in Mats.
type Brush struct {
	Tris []float64 `json:"tris"`
	Mats []string  `json:"mats"`
}

type MapData struct {
	Version   int                `json:"version"`
	Name      string             `json:"name"`
	Solids    []Solid            `json:"solids"`
	Props     []json.RawMessage  `json:"props"`
	Spawns    map[string][]Spawn `json:"spawns"`
	Bombsites map[string]Rect    `json:"bombsites"`
	Buyzones  map[string]Rect    `json:"buyzones"`
	Callouts  []Callout          `json:"callouts"`
	Brush     *Brush             `json:"brush,omitempty"`
}

// RequiredCallouts are the HUD callout names the original siesta map defines.
var RequiredCallouts = []string{
	"Raider Spawn", "Warden Spawn", "Mid Plaza", "A Site", "B Site", "Window",
	"Catwalk", "Ticket", "Market", "Bazaar", "Rambla", "Long Doors", "Mid Doors", "Center Crates",
}

// BaseCallouts are the minimum callout names every other map must define.
var BaseCallouts = []string{"Raider Spawn", "Warden Spawn", "A Site", "B Site"}

func LoadMap(data []byte) (*MapData, error) {
	var m MapData
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("map JSON: %w", err)
	}
	return &m, nil
}

// Validate checks the static map contract. The reachability test in
// world_test.go is the real connectivity gate; this only catches structural
// breakage early.
func (m *MapData) Validate() error {
	if err := m.validateStatic(); err != nil {
		return err
	}
	w, err := buildWorld(m)
	if err != nil {
		return err
	}
	return validateSpawns(m, w)
}

func (m *MapData) validateStatic() error {
	if m.Version < 1 {
		return fmt.Errorf("map version = %d, want >= 1", m.Version)
	}
	if m.Name == "" {
		return fmt.Errorf("map name is empty")
	}
	for _, key := range []string{"a", "b"} {
		r, ok := m.Bombsites[key]
		if !ok {
			return fmt.Errorf("missing bombsite %q", key)
		}
		if !r.valid() {
			return fmt.Errorf("bombsite %q has invalid rect", key)
		}
	}
	for _, key := range []string{"raiders", "wardens"} {
		spawns := m.Spawns[key]
		if len(spawns) < 5 {
			return fmt.Errorf("spawns[%s] = %d, want >= 5", key, len(spawns))
		}
		r, ok := m.Buyzones[key]
		if !ok || !r.valid() {
			return fmt.Errorf("buyzone %q missing or invalid", key)
		}
	}
	callouts := map[string]bool{}
	for i, c := range m.Callouts {
		if c.Name == "" || !c.Rect.valid() {
			return fmt.Errorf("callout %d is invalid", i)
		}
		callouts[c.Name] = true
	}
	required := BaseCallouts
	if m.Name == "siesta" {
		required = RequiredCallouts
	}
	for _, name := range required {
		if !callouts[name] {
			return fmt.Errorf("missing callout %q", name)
		}
	}
	hasBrush := m.Brush != nil && len(m.Brush.Tris) > 0
	if len(m.Solids) == 0 && !hasBrush {
		return fmt.Errorf("map has no solids")
	}
	if _, err := buildTris(m); err != nil {
		return err
	}
	ids := map[string]bool{}
	hasRamp := false
	for i, s := range m.Solids {
		if s.ID == "" {
			return fmt.Errorf("solid %d has empty id", i)
		}
		if ids[s.ID] {
			return fmt.Errorf("duplicate solid id %q", s.ID)
		}
		ids[s.ID] = true
		for _, v := range []float64{s.Min.X, s.Min.Y, s.Min.Z, s.Max.X, s.Max.Y, s.Max.Z} {
			if !finite(v) {
				return fmt.Errorf("solid %q has non-finite extents", s.ID)
			}
		}
		if s.Min.X >= s.Max.X || s.Min.Z >= s.Max.Z || s.Min.Y >= s.Max.Y {
			return fmt.Errorf("solid %q has invalid extents", s.ID)
		}
		if s.Material == "" {
			return fmt.Errorf("solid %q has no material", s.ID)
		}
		switch s.Kind {
		case "box":
		case "ramp":
			hasRamp = true
			if s.Axis != "x" && s.Axis != "z" {
				return fmt.Errorf("ramp %q has invalid axis %q", s.ID, s.Axis)
			}
			if !finite(s.YMin) || !finite(s.YMax) || s.YMin == s.YMax {
				return fmt.Errorf("ramp %q has invalid ymin/ymax %.2f/%.2f", s.ID, s.YMin, s.YMax)
			}
			lo, hi := math.Min(s.YMin, s.YMax), math.Max(s.YMin, s.YMax)
			if lo < -128 || hi > 128 {
				return fmt.Errorf("ramp %q y %.2f..%.2f is outside the map vertical budget (-128..128)", s.ID, lo, hi)
			}
		default:
			return fmt.Errorf("solid %q has invalid kind %q", s.ID, s.Kind)
		}
	}
	if !hasRamp && !hasBrush {
		return fmt.Errorf("map has no ramps for elevated floors")
	}
	return nil
}

func validateSpawns(m *MapData, w *World) error {
	for _, key := range []string{"raiders", "wardens"} {
		for i, sp := range m.Spawns[key] {
			if !finite(sp.Pos.X) || !finite(sp.Pos.Y) || !finite(sp.Pos.Z) || !finite(sp.Yaw) {
				return fmt.Errorf("spawn %s[%d] is non-finite", key, i)
			}
			if w.OverlapHull(sp.Pos, 16, 72) {
				return fmt.Errorf("spawn %s[%d] at %+v overlaps a solid", key, i, sp.Pos)
			}
		}
	}
	return nil
}
