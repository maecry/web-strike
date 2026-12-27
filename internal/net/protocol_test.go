package net

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"webstrike/internal/game"
)

func TestInputRoundTrip(t *testing.T) {
	cases := []game.Input{
		{},
		{Seq: 1, Tick: 2, Buttons: game.BtnJump | game.BtnFire | game.BtnUse | game.BtnDrop, Yaw: 45.5, Pitch: -12.25, Forward: 1, Side: -1, Slot: 1},
		{Seq: 0xdeadbeef, Tick: 0x01020304, Buttons: game.BtnAlt | game.BtnReload | game.BtnWalk | game.BtnDuck | game.BtnCycleGrenade | game.BtnLastWeapon, Yaw: 0.1, Pitch: -89.75, Forward: -1, Side: 1, Slot: 5},
		{Seq: 7, Tick: 99, Buttons: 0xffffffff, Yaw: -179.5, Pitch: 89.5, Forward: -1, Side: -1, Slot: 4},
	}
	for i, in := range cases {
		b := EncodeInput(in)
		if len(b) != InputSize || InputSize != 24 {
			t.Fatalf("case %d: len(EncodeInput) = %d, want 24", i, len(b))
		}
		got, err := DecodeInput(b)
		if err != nil {
			t.Fatalf("case %d: DecodeInput: %v", i, err)
		}
		if got != in {
			t.Errorf("case %d: round trip = %+v, want %+v", i, got, in)
		}
	}

	// Pinned little-endian layout: seq u32, tick u32, buttons u32, yaw f32,
	// pitch f32, forward i8, side i8, slot u8, pad u8.
	in := game.Input{Seq: 0x01020304, Tick: 0x05060708, Buttons: 0x090a0b0c, Yaw: 1.5, Pitch: -2.25, Forward: -1, Side: 1, Slot: 5}
	want := []byte{
		0x04, 0x03, 0x02, 0x01,
		0x08, 0x07, 0x06, 0x05,
		0x0c, 0x0b, 0x0a, 0x09,
		0x00, 0x00, 0xc0, 0x3f, // 1.5 f32
		0x00, 0x00, 0x10, 0xc0, // -2.25 f32
		0xff, 0x01, 0x05, 0x00,
	}
	if got := EncodeInput(in); !reflect.DeepEqual(got, want) {
		t.Errorf("EncodeInput bytes = % x, want % x", got, want)
	}

	for _, n := range []int{0, 1, 23, 25, 48} {
		if _, err := DecodeInput(make([]byte, n)); err == nil {
			t.Errorf("DecodeInput(%d bytes) succeeded, want error", n)
		}
	}
}

func TestSnapshotRoundTrip(t *testing.T) {
	snaps := []game.Snapshot{
		{},
		fixtureSnapshot(),
		{
			Tick: 64, AckSeq: 9, Self: 2, Phase: game.PhaseRoundEnd, PhaseEndsAt: 12.125,
			Round: 13, ScoreRaiders: 7, ScoreWardens: 6, FirstTo: 13,
			Players: []game.PlayerState{{ID: 2, Team: game.TeamWardens, Flags: game.PlayerFlagAlive, Health: 100, ActiveSlot: game.SlotBlade, WeaponID: "blade"}},
			Bomb:    game.BombState{Planted: true, Pos: game.Vec3{X: 1150, Y: 24, Z: -1100}, PlantTick: 10, ExplodeTick: 2570},
		},
	}
	for i, want := range snaps {
		enc := EncodeSnapshot(want)
		if len(enc) < 5 || string(enc[:4]) != SnapshotMagic || enc[4] != SnapshotVersion {
			t.Fatalf("case %d: header = % x, want magic WSS1 + version %d", i, enc[:min(5, len(enc))], SnapshotVersion)
		}
		got, err := DecodeSnapshot(enc)
		if err != nil {
			t.Fatalf("case %d: DecodeSnapshot: %v", i, err)
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("case %d: round trip mismatch\n got = %+v\nwant = %+v", i, got, want)
		}
	}

	// Malformed frames are rejected.
	valid := EncodeSnapshot(fixtureSnapshot())
	bad := map[string][]byte{
		"empty":     nil,
		"short":     []byte("WSS"),
		"bad magic": append([]byte("WSS2"), valid[4:]...),
		"bad ver":   append(append([]byte{}, valid[:4]...), append([]byte{SnapshotVersion + 1}, valid[5:]...)...),
		"truncated": valid[:len(valid)-1],
		"trailing":  append(append([]byte{}, valid...), 0),
	}
	for name, b := range bad {
		if _, err := DecodeSnapshot(b); err == nil {
			t.Errorf("DecodeSnapshot(%s) succeeded, want error", name)
		}
	}
}

func fixtureSnapshot() game.Snapshot {
	flags := game.PlayerFlagAlive | game.PlayerFlagOnGround | game.PlayerFlagScoped | game.PlayerFlagSilenced
	return game.Snapshot{
		Tick: 7488, AckSeq: 314, Self: 1, Phase: game.PhaseLive, PhaseEndsAt: 175.5,
		Round: 3, ScoreRaiders: 1, ScoreWardens: 1, FirstTo: 8,
		You: game.PlayerPrivate{
			Money: 3250, Primary: "marauder", Secondary: "sparrow",
			Grenades:   [5]uint8{1, 2, 1, 0, 0},
			HasBomb:    false,
			DefuseKit:  false,
			OwnedSlots: game.OwnedSlotPrimary | game.OwnedSlotSecondary | game.OwnedSlotBlade | game.OwnedSlotGrenade,
		},
		Players: []game.PlayerState{
			{
				ID: 1, Team: game.TeamRaiders,
				Pos: game.Vec3{X: 1024.5, Y: 0, Z: -512.25}, Vel: game.Vec3{X: -128.5, Y: 0, Z: 64.25},
				OnGround: true, DuckFrac: 0.25, Stamina: 48.5, Yaw: 45.5, Pitch: -12.25,
				Flags:  game.PlayerFlagAlive | game.PlayerFlagOnGround,
				Health: 86, Armor: 92, Helmet: true, ActiveSlot: game.SlotPrimary,
				WeaponID: "marauder", Ammo: 27, Reserve: 90, ZoomLevel: 0,
				Kills: 2, Deaths: 1, Assists: 1,
			},
			{
				ID: 2, Team: game.TeamWardens,
				Pos: game.Vec3{X: -256.25, Y: 0, Z: 1536.75}, Vel: game.Vec3{},
				OnGround: true, DuckFrac: 0, Stamina: 0, Yaw: -90, Pitch: 3.5,
				Flags:  flags,
				Health: 74, Armor: 88, Helmet: false, ActiveSlot: game.SlotPrimary,
				WeaponID: "kestrel", Ammo: 5, Reserve: 30, ZoomLevel: 1,
				Kills: 1, Deaths: 2, Assists: 0,
			},
		},
		Projectiles: []game.ProjectileState{{
			ID: 1, Kind: "frag", Pos: game.Vec3{X: 128.5, Y: 40.25, Z: -64.5}, Vel: game.Vec3{X: -100.5, Y: 40.25, Z: -200},
			Owner: 1, StartTick: 7400, EndTick: 7496, Radius: 4, Grounded: false, Resting: false,
		}},
		Smokes: []game.SmokeState{{
			ID: 1, Pos: game.Vec3{X: -512.5, Y: 8, Z: 1024.25}, Radius: 144, Owner: 2, StartTick: 7200, EndTick: 8352,
		}},
		Fires: []game.FireState{{
			ID: 1, Kind: "incendiary", Pos: game.Vec3{X: -1370, Y: 0, Z: -1200}, Radius: 150,
			Owner: 2, StartTick: 7450, EndTick: 7898, NextDamageTick: 7482,
		}},
		Bomb: game.BombState{
			Carrier: 0, Planted: true, Pos: game.Vec3{X: 1150, Y: 24, Z: -1100},
			PlantTick: 7480, ExplodeTick: 10040, Defuser: 2, DefuseEndTick: 8088,
			PlantProgress: 0, DefuseProgress: 0.0625,
		},
		Spotted: []game.PlayerID{2},
		Events: []game.Event{
			{
				Type: game.EvShot, Actor: 1, Target: 2,
				Pos: game.Vec3{X: 1024.5, Y: 64, Z: -512.25}, Pos2: game.Vec3{X: -256.25, Y: 56, Z: 1536.75},
				Weapon: "marauder", Value: 28, Flags: 0, Dir: game.Vec3{X: 0.5, Y: 0, Z: -0.5}, Group: game.HitChest,
			},
			{
				Type: game.EvKill, Actor: 1, Target: 2, Pos: game.Vec3{X: -256.25, Y: 0, Z: 1536.75},
				Weapon: "marauder", Value: 300, Flags: game.FlagHeadshot, Group: game.HitHead,
			},
			{
				Type: game.EvGrenadeThrown, Actor: 2, Pos: game.Vec3{X: -480.25, Y: 56, Z: 1180.5},
				Dir: game.Vec3{X: 0.25, Y: 0.5, Z: -0.75}, Weapon: "smoke", Value: 2, Flags: game.FlagUnderhand,
			},
			{Type: game.EvSmokeBloom, Actor: 2, Pos: game.Vec3{X: -512.5, Y: 8, Z: 1024.25}, Weapon: "smoke", Value: 1, Radius: 144},
			{Type: game.EvFlash, Actor: 2, Target: 1, Pos: game.Vec3{X: -500, Y: 20, Z: 1000}, Weapon: "flashbang", Value: 192, Radius: 1024},
			{Type: game.EvExplosion, Actor: 1, Pos: game.Vec3{X: 128.5, Y: 0, Z: -64.5}, Weapon: "frag", Value: 1, Radius: 350},
			{Type: game.EvRoundStart},
			{Type: game.EvRoundEnd, Value: 1},
			{Type: game.EvZoom, Actor: 2, Pos: game.Vec3{X: -256.25, Y: 0, Z: 1536.75}, Weapon: "kestrel", Value: 1},
		},
	}
}

// ---- JSON fixture view (documented lowerCamelCase shape) ----

type jsonVec struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

// jvec widens the f32 that the binary format stores so JSON numbers equal what
// a decoder (Go or TypeScript) produces from the bytes.
func jvec(v game.Vec3) jsonVec {
	return jsonVec{X: float64(float32(v.X)), Y: float64(float32(v.Y)), Z: float64(float32(v.Z))}
}

type jsonPlayerPrivate struct {
	Money      int32    `json:"money"`
	Primary    string   `json:"primary"`
	Secondary  string   `json:"secondary"`
	Grenades   [5]uint8 `json:"grenades"`
	HasBomb    bool     `json:"hasBomb"`
	DefuseKit  bool     `json:"defuseKit"`
	OwnedSlots uint8    `json:"ownedSlots"`
}

type jsonPlayer struct {
	ID         uint32  `json:"id"`
	Team       string  `json:"team"`
	Pos        jsonVec `json:"pos"`
	Vel        jsonVec `json:"vel"`
	OnGround   bool    `json:"onGround"`
	DuckFrac   float64 `json:"duckFrac"`
	Stamina    float64 `json:"stamina"`
	Yaw        float64 `json:"yaw"`
	Pitch      float64 `json:"pitch"`
	Flags      uint8   `json:"flags"`
	Health     uint16  `json:"health"`
	Armor      uint16  `json:"armor"`
	Helmet     bool    `json:"helmet"`
	ActiveSlot uint8   `json:"activeSlot"`
	WeaponID   string  `json:"weaponId"`
	Ammo       uint16  `json:"ammo"`
	Reserve    uint16  `json:"reserve"`
	ZoomLevel  uint8   `json:"zoomLevel"`
	Kills      uint16  `json:"kills"`
	Deaths     uint16  `json:"deaths"`
	Assists    uint16  `json:"assists"`
}

type jsonProjectile struct {
	ID        uint32  `json:"id"`
	Kind      string  `json:"kind"`
	Pos       jsonVec `json:"pos"`
	Vel       jsonVec `json:"vel"`
	Owner     uint32  `json:"owner"`
	StartTick uint32  `json:"startTick"`
	EndTick   uint32  `json:"endTick"`
	Radius    float64 `json:"radius"`
	Grounded  bool    `json:"grounded"`
	Resting   bool    `json:"resting"`
}

type jsonSmoke struct {
	ID        uint32  `json:"id"`
	Pos       jsonVec `json:"pos"`
	Radius    float64 `json:"radius"`
	Owner     uint32  `json:"owner"`
	StartTick uint32  `json:"startTick"`
	EndTick   uint32  `json:"endTick"`
}

type jsonFire struct {
	ID             uint32  `json:"id"`
	Kind           string  `json:"kind"`
	Pos            jsonVec `json:"pos"`
	Radius         float64 `json:"radius"`
	Owner          uint32  `json:"owner"`
	StartTick      uint32  `json:"startTick"`
	EndTick        uint32  `json:"endTick"`
	NextDamageTick uint32  `json:"nextDamageTick"`
}

type jsonBomb struct {
	Carrier        uint32  `json:"carrier"`
	Planted        bool    `json:"planted"`
	Pos            jsonVec `json:"pos"`
	PlantTick      uint32  `json:"plantTick"`
	ExplodeTick    uint32  `json:"explodeTick"`
	Defuser        uint32  `json:"defuser"`
	DefuseEndTick  uint32  `json:"defuseEndTick"`
	PlantProgress  float64 `json:"plantProgress"`
	DefuseProgress float64 `json:"defuseProgress"`
}

type jsonEvent struct {
	Type   string  `json:"type"`
	Actor  uint32  `json:"actor"`
	Target uint32  `json:"target"`
	Pos    jsonVec `json:"pos"`
	Pos2   jsonVec `json:"pos2"`
	Weapon string  `json:"weapon"`
	Value  int32   `json:"value"`
	Flags  uint8   `json:"flags"`
	Dir    jsonVec `json:"dir"`
	Group  string  `json:"group"`
	Radius float64 `json:"radius"`
}

type jsonSnapshot struct {
	Tick         uint32            `json:"tick"`
	AckSeq       uint32            `json:"ackSeq"`
	Self         uint32            `json:"self"`
	Phase        string            `json:"phase"`
	PhaseEndsAt  float64           `json:"phaseEndsAt"`
	Round        int               `json:"round"`
	ScoreRaiders int               `json:"scoreRaiders"`
	ScoreWardens int               `json:"scoreWardens"`
	FirstTo      int               `json:"firstTo"`
	You          jsonPlayerPrivate `json:"you"`
	Players      []jsonPlayer      `json:"players"`
	Projectiles  []jsonProjectile  `json:"projectiles"`
	Smokes       []jsonSmoke       `json:"smokes"`
	Fires        []jsonFire        `json:"fires"`
	Bomb         jsonBomb          `json:"bomb"`
	Spotted      []uint32          `json:"spotted"`
	Events       []jsonEvent       `json:"events"`
}

var eventTypeNames = map[game.EventType]string{
	game.EvShot: "shot", game.EvImpact: "impact", game.EvDryFire: "dry-fire",
	game.EvReloadStart: "reload-start", game.EvReloadEnd: "reload-end", game.EvSwitch: "switch",
	game.EvZoom: "zoom", game.EvHitConfirm: "hit-confirm", game.EvDamage: "damage",
	game.EvKill: "kill", game.EvFootstep: "footstep", game.EvLanded: "landed",
	game.EvJumped: "jumped", game.EvGrenadeThrown: "grenade-thrown", game.EvGrenadeBounce: "grenade-bounce",
	game.EvExplosion: "explosion", game.EvFlash: "flash", game.EvSmokeBloom: "smoke-bloom",
	game.EvSmokeEnd: "smoke-end", game.EvFireStart: "fire-start", game.EvFireEnd: "fire-end",
	game.EvPlantStart: "plant-start", game.EvPlanted: "planted", game.EvDefuseStart: "defuse-start",
	game.EvDefused: "defused", game.EvBombPickup: "bomb-pickup", game.EvBombDrop: "bomb-drop",
	game.EvRoundStart: "round-start", game.EvRoundEnd: "round-end", game.EvMatchEnd: "match-end",
	game.EvBuy: "buy", game.EvSell: "sell", game.EvPickup: "pickup", game.EvDrop: "drop",
}

func hitGroupName(g game.HitGroup) string {
	switch g {
	case game.HitChest:
		return "chest"
	case game.HitHead:
		return "head"
	case game.HitStomach:
		return "stomach"
	case game.HitLeg:
		return "legs"
	}
	return "unknown"
}

func snapshotJSONView(s game.Snapshot) jsonSnapshot {
	out := jsonSnapshot{
		Tick: s.Tick, AckSeq: s.AckSeq, Self: uint32(s.Self), Phase: s.Phase.String(),
		PhaseEndsAt: s.PhaseEndsAt, Round: s.Round, ScoreRaiders: s.ScoreRaiders,
		ScoreWardens: s.ScoreWardens, FirstTo: s.FirstTo,
		You: jsonPlayerPrivate{
			Money: s.You.Money, Primary: s.You.Primary, Secondary: s.You.Secondary,
			Grenades: s.You.Grenades, HasBomb: s.You.HasBomb, DefuseKit: s.You.DefuseKit,
			OwnedSlots: s.You.OwnedSlots,
		},
		Players:     make([]jsonPlayer, 0, len(s.Players)),
		Projectiles: make([]jsonProjectile, 0, len(s.Projectiles)),
		Smokes:      make([]jsonSmoke, 0, len(s.Smokes)),
		Fires:       make([]jsonFire, 0, len(s.Fires)),
		Bomb: jsonBomb{
			Carrier: uint32(s.Bomb.Carrier), Planted: s.Bomb.Planted, Pos: jvec(s.Bomb.Pos),
			PlantTick: s.Bomb.PlantTick, ExplodeTick: s.Bomb.ExplodeTick, Defuser: uint32(s.Bomb.Defuser),
			DefuseEndTick: s.Bomb.DefuseEndTick, PlantProgress: float64(s.Bomb.PlantProgress),
			DefuseProgress: float64(s.Bomb.DefuseProgress),
		},
		Spotted: make([]uint32, 0, len(s.Spotted)),
		Events:  make([]jsonEvent, 0, len(s.Events)),
	}
	for _, p := range s.Players {
		out.Players = append(out.Players, jsonPlayer{
			ID: uint32(p.ID), Team: p.Team.String(), Pos: jvec(p.Pos), Vel: jvec(p.Vel),
			OnGround: p.OnGround, DuckFrac: float64(p.DuckFrac), Stamina: float64(p.Stamina),
			Yaw: float64(p.Yaw), Pitch: float64(p.Pitch), Flags: p.Flags, Health: p.Health,
			Armor: p.Armor, Helmet: p.Helmet, ActiveSlot: p.ActiveSlot, WeaponID: p.WeaponID,
			Ammo: p.Ammo, Reserve: p.Reserve, ZoomLevel: p.ZoomLevel,
			Kills: p.Kills, Deaths: p.Deaths, Assists: p.Assists,
		})
	}
	for _, p := range s.Projectiles {
		out.Projectiles = append(out.Projectiles, jsonProjectile{
			ID: p.ID, Kind: p.Kind, Pos: jvec(p.Pos), Vel: jvec(p.Vel), Owner: uint32(p.Owner),
			StartTick: p.StartTick, EndTick: p.EndTick, Radius: float64(float32(p.Radius)),
			Grounded: p.Grounded, Resting: p.Resting,
		})
	}
	for _, sm := range s.Smokes {
		out.Smokes = append(out.Smokes, jsonSmoke{
			ID: sm.ID, Pos: jvec(sm.Pos), Radius: float64(float32(sm.Radius)), Owner: uint32(sm.Owner),
			StartTick: sm.StartTick, EndTick: sm.EndTick,
		})
	}
	for _, f := range s.Fires {
		out.Fires = append(out.Fires, jsonFire{
			ID: f.ID, Kind: f.Kind, Pos: jvec(f.Pos), Radius: float64(float32(f.Radius)),
			Owner: uint32(f.Owner), StartTick: f.StartTick, EndTick: f.EndTick, NextDamageTick: f.NextDamageTick,
		})
	}
	for _, id := range s.Spotted {
		out.Spotted = append(out.Spotted, uint32(id))
	}
	for _, e := range s.Events {
		out.Events = append(out.Events, jsonEvent{
			Type: eventTypeNames[e.Type], Actor: uint32(e.Actor), Target: uint32(e.Target),
			Pos: jvec(e.Pos), Pos2: jvec(e.Pos2), Weapon: e.Weapon, Value: e.Value,
			Flags: e.Flags, Dir: jvec(e.Dir), Group: hitGroupName(e.Group), Radius: float64(float32(e.Radius)),
		})
	}
	return out
}

func TestSnapshotFixture(t *testing.T) {
	want := fixtureSnapshot()
	internalDir := "testdata"
	sharedDir := filepath.Join("..", "..", "shared", "testdata")
	names := []string{"snapshot_v1.bin", "snapshot_v1.json"}

	if os.Getenv("UPDATE_FIXTURES") == "1" {
		bin := EncodeSnapshot(want)
		dec, err := DecodeSnapshot(bin)
		if err != nil {
			t.Fatalf("DecodeSnapshot(fixture): %v", err)
		}
		if !reflect.DeepEqual(dec, want) {
			t.Fatalf("fixture does not survive the binary round trip; use f32-exact values")
		}
		js, err := json.MarshalIndent(snapshotJSONView(dec), "", "  ")
		if err != nil {
			t.Fatal(err)
		}
		js = append(js, '\n')
		for _, dir := range []string{internalDir, sharedDir} {
			if err := os.MkdirAll(dir, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, names[0]), bin, 0o644); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(dir, names[1]), js, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		t.Logf("wrote %s and %s to %s and %s (%d binary bytes)", names[0], names[1], internalDir, sharedDir, len(bin))
		return
	}

	read := func(dir, name string) []byte {
		b, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatalf("read %s: %v (run UPDATE_FIXTURES=1 go test ./internal/net -run TestSnapshotFixture)", filepath.Join(dir, name), err)
		}
		return b
	}
	bin := read(internalDir, names[0])
	js := read(internalDir, names[1])
	for _, name := range names {
		if got := read(sharedDir, name); !reflect.DeepEqual(got, read(internalDir, name)) {
			t.Errorf("shared/testdata/%s differs from internal/net/testdata/%s", name, name)
		}
	}
	dec, err := DecodeSnapshot(bin)
	if err != nil {
		t.Fatalf("DecodeSnapshot(testdata/snapshot_v1.bin): %v", err)
	}
	if !reflect.DeepEqual(dec, want) {
		t.Errorf("decoded fixture differs from fixtureSnapshot()")
	}
	canonical, err := json.MarshalIndent(snapshotJSONView(dec), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	canonical = append(canonical, '\n')
	// Git checkouts on Windows may rewrite JSON fixtures to CRLF; compare line-ending-neutral.
	normEOL := func(b []byte) []byte { return bytes.ReplaceAll(b, []byte("\r\n"), []byte("\n")) }
	if !reflect.DeepEqual(normEOL(js), normEOL(canonical)) {
		t.Errorf("snapshot_v1.json does not match the decoded snapshot; regenerate with UPDATE_FIXTURES=1")
	}
	// Every event type and hit group has a JSON name.
	for et := game.EvShot; et <= game.EvDrop; et++ {
		if _, ok := eventTypeNames[et]; !ok {
			t.Errorf("no JSON name for event type %d", et)
		}
	}
	if len(eventTypeNames) != int(game.EvDrop)+1 {
		t.Errorf("eventTypeNames has %d entries, want %d", len(eventTypeNames), int(game.EvDrop)+1)
	}
}
