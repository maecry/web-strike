package game

import "math"

// Vec3 is a point or direction in Source/Hammer units (x east, y up, z south).
type Vec3 struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

func (v Vec3) Add(o Vec3) Vec3    { return Vec3{v.X + o.X, v.Y + o.Y, v.Z + o.Z} }
func (v Vec3) Sub(o Vec3) Vec3    { return Vec3{v.X - o.X, v.Y - o.Y, v.Z - o.Z} }
func (v Vec3) Mul(s float64) Vec3 { return Vec3{v.X * s, v.Y * s, v.Z * s} }
func (v Vec3) Dot(o Vec3) float64 { return v.X*o.X + v.Y*o.Y + v.Z*o.Z }

func (v Vec3) Cross(o Vec3) Vec3 {
	return Vec3{v.Y*o.Z - v.Z*o.Y, v.Z*o.X - v.X*o.Z, v.X*o.Y - v.Y*o.X}
}

func (v Vec3) Len() float64   { return math.Sqrt(v.X*v.X + v.Y*v.Y + v.Z*v.Z) }
func (v Vec3) Len2D() float64 { return math.Hypot(v.X, v.Z) }

func (v Vec3) Normalize() Vec3 {
	l := v.Len()
	if l == 0 {
		return Vec3{}
	}
	return v.Mul(1 / l)
}

func (v Vec3) Distance(o Vec3) float64 { return v.Sub(o).Len() }

// Rect is an axis-aligned XZ rectangle.
type Rect struct {
	MinX float64 `json:"minx"`
	MaxX float64 `json:"maxx"`
	MinZ float64 `json:"minz"`
	MaxZ float64 `json:"maxz"`
}

func (r Rect) Contains(x, z float64) bool {
	return x >= r.MinX && x <= r.MaxX && z >= r.MinZ && z <= r.MaxZ
}

func (r Rect) valid() bool {
	return finite(r.MinX) && finite(r.MaxX) && finite(r.MinZ) && finite(r.MaxZ) &&
		r.MinX < r.MaxX && r.MinZ < r.MaxZ
}

func finite(v float64) bool { return !math.IsNaN(v) && !math.IsInf(v, 0) }
