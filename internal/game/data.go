package game

import (
	"encoding/json"
	"fmt"
	"strings"
)

// GameData mirrors the Task 4 importer's generated weapons.json (camelCase).
type GameData struct {
	Weapons  map[string]WeaponDef  `json:"weapons"`
	Gear     map[string]GearDef    `json:"gear"`
	Grenades map[string]GrenadeDef `json:"grenades"`
	Economy  EconomyDef            `json:"economy"`
	Knives   []KnifeDef            `json:"knives"`
}

// KnifeDef is one selectable knife from the importer's top-level knives array.
// The default "blade" has no KnifeDef; its model lives at weapons["blade"].
type KnifeDef struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Team  string `json:"team"`
	Kind  string `json:"kind"`
	Model struct {
		View string `json:"view"`
	} `json:"model"`
}

// KnifeDefFor returns the selectable knife with the given id.
func (d *GameData) KnifeDefFor(id string) (KnifeDef, bool) {
	for _, k := range d.Knives {
		if k.ID == id {
			return k, true
		}
	}
	return KnifeDef{}, false
}

type ZoomLevel struct {
	FOV  float64 `json:"fov"`
	Time float64 `json:"time"`
}

type WeaponModel struct {
	View  string `json:"view"`
	World string `json:"world"`
	Icon  string `json:"icon"`
}

type WeaponSounds struct {
	Fire    string `json:"fire"`
	Reload  string `json:"reload"`
	Draw    string `json:"draw"`
	Clipout string `json:"clipout"`
	Clipin  string `json:"clipin"`
	Bolt    string `json:"bolt"`
	ZoomIn  string `json:"zoomIn"`
	ZoomOut string `json:"zoomOut"`
	Empty   string `json:"empty"`
}

type Inaccuracy struct {
	Stand       float64 `json:"stand"`
	Crouch      float64 `json:"crouch"`
	Move        float64 `json:"move"`
	Jump        float64 `json:"jump"`
	JumpInitial float64 `json:"jumpInitial"`
	Land        float64 `json:"land"`
	Fire        float64 `json:"fire"`
	Spread      float64 `json:"spread"`
}

type Recoil struct {
	Angle               float64 `json:"angle"`
	AngleVariance       float64 `json:"angleVariance"`
	Magnitude           float64 `json:"magnitude"`
	MagnitudeVariance   float64 `json:"magnitudeVariance"`
	Seed                float64 `json:"seed"`
	HeatPerShot         float64 `json:"heatPerShot"`
	RecoveryStand       float64 `json:"recoveryStand"`
	RecoveryStandFinal  float64 `json:"recoveryStandFinal"`
	RecoveryCrouch      float64 `json:"recoveryCrouch"`
	RecoveryCrouchFinal float64 `json:"recoveryCrouchFinal"`
}

type WeaponDef struct {
	ID            string       `json:"id"`
	Name          string       `json:"name"`
	Category      string       `json:"category"`
	Slot          string       `json:"slot"`
	Team          string       `json:"team"`
	Price         int          `json:"price"`
	Damage        float64      `json:"damage"`
	ArmorRatio    float64      `json:"armorRatio"`
	Penetration   float64      `json:"penetration"`
	Range         float64      `json:"range"`
	RangeModifier float64      `json:"rangeModifier"`
	CycleTime     float64      `json:"cycleTime"`
	MagSize       int          `json:"magSize"`
	ReserveMax    int          `json:"reserveMax"`
	ReloadTime    float64      `json:"reloadTime"`
	DrawTime      float64      `json:"drawTime"`
	MaxSpeed      float64      `json:"maxSpeed"`
	KillReward    int          `json:"killReward"`
	FireModes     []string     `json:"fireModes"`
	Zoom          []ZoomLevel  `json:"zoom"`
	Silencer      bool         `json:"silencer"`
	Inaccuracy    Inaccuracy   `json:"inaccuracy"`
	Recoil        Recoil       `json:"recoil"`
	Model         WeaponModel  `json:"model"`
	Sounds        WeaponSounds `json:"sounds"`
}

type GearDef struct {
	ID    string `json:"id"`
	Name  string `json:"name"`
	Price int    `json:"price"`
	Team  string `json:"team"`
	Icon  string `json:"icon"`
}

type GrenadeSpec struct {
	FuseSeconds     float64 `json:"fuseSeconds"`
	Radius          float64 `json:"radius"`
	DurationSeconds float64 `json:"durationSeconds"`
	MaxDamage       float64 `json:"maxDamage"`
	Dps             float64 `json:"dps"`
	ThrowSpeed      float64 `json:"throwSpeed"`
	UnderhandSpeed  float64 `json:"underhandSpeed"`
	Restitution     float64 `json:"restitution"`
	Friction        float64 `json:"friction"`
	FlashMaxSeconds float64 `json:"flashMaxSeconds"`
	FlashMinDot     float64 `json:"flashMinDot"`
}

type GrenadeDef struct {
	ID         string      `json:"id"`
	Name       string      `json:"name"`
	Price      int         `json:"price"`
	Team       string      `json:"team"`
	KillReward int         `json:"killReward"`
	Icon       string      `json:"icon"`
	Model      string      `json:"model"`
	Spec       GrenadeSpec `json:"spec"`
}

type EconomyDef struct {
	StartMoney     int     `json:"startMoney"`
	MaxMoney       int     `json:"maxMoney"`
	WinReward      int     `json:"winReward"`
	PlantBonus     int     `json:"plantBonus"`
	LossLadder     []int   `json:"lossLadder"`
	BuyTimeSeconds float64 `json:"buyTimeSeconds"`
}

var (
	requiredWeaponIDs  = []string{"blade", "sparrow", "hush", "rook", "hammer", "wasp", "veil", "jackal", "lynx", "marauder", "sentinel", "wraith", "kestrel", "titan"}
	requiredGrenadeIDs = []string{"frag", "flashbang", "smoke", "firebomb", "incendiary"}
	requiredGearIDs    = []string{"vest", "vest_helmet", "defuse_kit"}
)

func validItemTeam(team string) bool {
	return team == "raiders" || team == "wardens" || team == "both"
}

func LoadGameData(data []byte) (*GameData, error) {
	var gd GameData
	if err := json.Unmarshal(data, &gd); err != nil {
		return nil, fmt.Errorf("weapons JSON: %w", err)
	}
	for _, id := range requiredWeaponIDs {
		w, ok := gd.Weapons[id]
		if !ok {
			return nil, fmt.Errorf("missing weapon %q", id)
		}
		if w.ID != id {
			return nil, fmt.Errorf("weapon %q: id field is %q", id, w.ID)
		}
		if id != "blade" && w.Price <= 0 {
			return nil, fmt.Errorf("weapon %q: price must be positive, got %d", id, w.Price)
		}
		if w.Price < 0 {
			return nil, fmt.Errorf("weapon %q: price must not be negative, got %d", id, w.Price)
		}
		if w.Damage <= 0 {
			return nil, fmt.Errorf("weapon %q: damage must be positive, got %v", id, w.Damage)
		}
		if w.CycleTime <= 0 {
			return nil, fmt.Errorf("weapon %q: cycleTime must be positive, got %v", id, w.CycleTime)
		}
		if w.MaxSpeed <= 0 {
			return nil, fmt.Errorf("weapon %q: maxSpeed must be positive, got %v", id, w.MaxSpeed)
		}
		if w.MagSize < 0 || w.ReserveMax < 0 {
			return nil, fmt.Errorf("weapon %q: negative magazine/reserve", id)
		}
		if !validItemTeam(w.Team) {
			return nil, fmt.Errorf("weapon %q: invalid team %q", id, w.Team)
		}
		switch w.Slot {
		case "primary", "secondary", "melee":
		default:
			return nil, fmt.Errorf("weapon %q: invalid slot %q", id, w.Slot)
		}
	}
	// Authoritative Marauder reference values (mapped from the reference rifle).
	m := gd.Weapons["marauder"]
	ref := []struct {
		name string
		ok   bool
	}{
		{"price 2700", m.Price == 2700},
		{"damage 36", m.Damage == 36},
		{"armorRatio 1.55", m.ArmorRatio == 1.55},
		{"penetration 2", m.Penetration == 2},
		{"range 8192", m.Range == 8192},
		{"cycleTime 0.1", m.CycleTime == 0.1},
		{"magSize 30", m.MagSize == 30},
		{"reserveMax 90", m.ReserveMax == 90},
		{"maxSpeed 215", m.MaxSpeed == 215},
		{"killReward 300", m.KillReward == 300},
		{"team raiders", m.Team == "raiders"},
		{"slot primary", m.Slot == "primary"},
	}
	for _, r := range ref {
		if !r.ok {
			return nil, fmt.Errorf("weapon %q: reference value mismatch (%s)", "marauder", r.name)
		}
	}
	for _, id := range requiredGrenadeIDs {
		g, ok := gd.Grenades[id]
		if !ok {
			return nil, fmt.Errorf("missing grenade %q", id)
		}
		if g.ID != id {
			return nil, fmt.Errorf("grenade %q: id field is %q", id, g.ID)
		}
		if g.Price <= 0 {
			return nil, fmt.Errorf("grenade %q: price must be positive, got %d", id, g.Price)
		}
		if !validItemTeam(g.Team) {
			return nil, fmt.Errorf("grenade %q: invalid team %q", id, g.Team)
		}
	}
	for _, id := range requiredGearIDs {
		g, ok := gd.Gear[id]
		if !ok {
			return nil, fmt.Errorf("missing gear %q", id)
		}
		if g.ID != id {
			return nil, fmt.Errorf("gear %q: id field is %q", id, g.ID)
		}
		if g.Price <= 0 {
			return nil, fmt.Errorf("gear %q: price must be positive, got %d", id, g.Price)
		}
		if !validItemTeam(g.Team) {
			return nil, fmt.Errorf("gear %q: invalid team %q", id, g.Team)
		}
	}
	if len(gd.Knives) == 0 {
		return nil, fmt.Errorf("missing knives")
	}
	seenKnife := map[string]bool{}
	for i, k := range gd.Knives {
		if k.ID == "" {
			return nil, fmt.Errorf("knives[%d]: empty id", i)
		}
		if seenKnife[k.ID] {
			return nil, fmt.Errorf("knife %q: duplicate id", k.ID)
		}
		seenKnife[k.ID] = true
		if k.Name == "" {
			return nil, fmt.Errorf("knife %q: empty name", k.ID)
		}
		if k.Kind != "knife" {
			return nil, fmt.Errorf("knife %q: invalid kind %q", k.ID, k.Kind)
		}
		if !strings.HasPrefix(k.Model.View, "/assets/local/") {
			return nil, fmt.Errorf("knife %q: invalid model.view %q", k.ID, k.Model.View)
		}
	}
	e := gd.Economy
	if e.StartMoney <= 0 || e.MaxMoney < e.StartMoney || e.WinReward <= 0 || e.PlantBonus < 0 ||
		e.BuyTimeSeconds <= 0 || len(e.LossLadder) == 0 {
		return nil, fmt.Errorf("economy: invalid values %+v", e)
	}
	for i, v := range e.LossLadder {
		if v < 0 {
			return nil, fmt.Errorf("economy: lossLadder[%d] is negative", i)
		}
	}
	return &gd, nil
}
