// Maps Web-Strike's original item ids to reference prefab/model/icon/sound names.
// Reference names are functional mappings only and never appear in game-facing data.

export const WEAPON_IDS = [
  'blade',
  'sparrow',
  'hush',
  'rook',
  'hammer',
  'wasp',
  'veil',
  'jackal',
  'lynx',
  'marauder',
  'sentinel',
  'wraith',
  'kestrel',
  'titan',
] as const;

export const GRENADE_IDS = ['frag', 'flashbang', 'smoke', 'firebomb', 'incendiary', 'charge'] as const;

export const GEAR_IDS = ['vest', 'vest_helmet', 'defuse_kit'] as const;

export const KNIFE_IDS = [
  'blade_butterfly',
  'blade_karambit',
  'blade_m9',
  'blade_flip',
  'blade_huntsman',
  'blade_falchion',
  'blade_bowie',
  'blade_stiletto',
  'blade_talon',
  'blade_ursus',
  'blade_navaja',
  'blade_gut',
] as const;

export type WeaponId = (typeof WEAPON_IDS)[number];
export type GrenadeId = (typeof GRENADE_IDS)[number];
export type GearId = (typeof GEAR_IDS)[number];
export type KnifeId = (typeof KNIFE_IDS)[number];
export type Team = 'raiders' | 'wardens' | 'both';

/** First-person arm/sleeve models, one per team, bone-merged onto the weapon viewmodel. */
export type ArmsId = 'arms_raiders' | 'arms_wardens';

export interface ArmsRosterEntry {
  kind: 'arms';
  id: ArmsId;
  team: 'raiders' | 'wardens';
  /** Reference arms viewmodel base (VPK path without extension). */
  referenceModelBase: string;
  /** Public URL base where the bundle is extracted. */
  model: { view: string };
}
export type WeaponCategory = 'pistol' | 'smg' | 'rifle' | 'sniper' | 'melee';
export type WeaponSlot = 'primary' | 'secondary' | 'melee';

export interface WeaponRosterEntry {
  kind: 'weapon';
  id: WeaponId;
  /** Original Web-Strike display name. */
  name: string;
  category: WeaponCategory;
  slot: WeaponSlot;
  team: Team;
  /** Reference prefab in items_game.txt. */
  prefab: string;
  /** Reference viewmodel base (VPK path without extension). */
  viewModel: string;
  /** Reference world model base (VPK path without extension). */
  worldModel: string;
  /** Reference inventory icon VTF path. */
  icon: string;
  /** Spec-table price, asserted against the prefab's `in game price`. */
  price: number;
}

export interface ItemRosterEntry {
  kind: 'grenade' | 'gear';
  id: GrenadeId | GearId;
  /** Original Web-Strike display name. */
  name: string;
  team: Team;
  /** Item entry name under `items` in items_game.txt. */
  itemName: string;
  /** Reference `item_class`, asserted against items_game.txt. */
  itemClass: string;
  /** Reference world model base (VPK path without extension). */
  model: string;
  /** Reference icon VTF path. */
  icon: string;
  /** Spec-table price, asserted against the item's `in game price`. */
  price: number;
}

export interface KnifeRosterEntry {
  kind: 'knife';
  id: KnifeId;
  /** Original Web-Strike display name. */
  name: string;
  team: 'both';
  /** Reference viewmodel base (VPK path without extension). */
  referenceModelBase: string;
  model: { view: string };
}

type Roster = { [K in WeaponId]: WeaponRosterEntry } & { [K in GrenadeId]: ItemRosterEntry } & {
  [K in GearId]: ItemRosterEntry;
};

export const ROSTER: Roster = {
  blade: {
    kind: 'weapon',
    id: 'blade',
    name: 'Ranger Blade',
    category: 'melee',
    slot: 'melee',
    team: 'both',
    prefab: 'melee',
    viewModel: 'models/weapons/v_knife_default_ct',
    worldModel: 'models/weapons/w_knife_default_ct',
    icon: 'materials/icons/inventory_icon_weapon_knife.vtf',
    price: 0,
  },
  sparrow: {
    kind: 'weapon',
    id: 'sparrow',
    name: 'Sparrow',
    category: 'pistol',
    slot: 'secondary',
    team: 'raiders',
    prefab: 'weapon_glock_prefab',
    viewModel: 'models/weapons/v_pist_glock18',
    worldModel: 'models/weapons/w_pist_glock18',
    icon: 'materials/icons/inventory_icon_weapon_glock.vtf',
    price: 200,
  },
  hush: {
    kind: 'weapon',
    id: 'hush',
    name: 'Hush',
    category: 'pistol',
    slot: 'secondary',
    team: 'wardens',
    prefab: 'weapon_usp_silencer_prefab',
    // The prefab's model_player is v_pist_223.mdl; the install has no v_pist_usp_silencer.
    viewModel: 'models/weapons/v_pist_223',
    worldModel: 'models/weapons/w_pist_223',
    icon: 'materials/icons/inventory_icon_weapon_usp_silencer.vtf',
    price: 200,
  },
  rook: {
    kind: 'weapon',
    id: 'rook',
    name: 'Rook',
    category: 'pistol',
    slot: 'secondary',
    team: 'both',
    prefab: 'weapon_p250_prefab',
    viewModel: 'models/weapons/v_pist_p250',
    worldModel: 'models/weapons/w_pist_p250',
    icon: 'materials/icons/inventory_icon_weapon_p250.vtf',
    price: 300,
  },
  hammer: {
    kind: 'weapon',
    id: 'hammer',
    name: 'Hammer',
    category: 'pistol',
    slot: 'secondary',
    team: 'both',
    prefab: 'weapon_deagle_prefab',
    viewModel: 'models/weapons/v_pist_deagle',
    worldModel: 'models/weapons/w_pist_deagle',
    icon: 'materials/icons/inventory_icon_weapon_deagle.vtf',
    price: 700,
  },
  wasp: {
    kind: 'weapon',
    id: 'wasp',
    name: 'Wasp',
    category: 'smg',
    slot: 'primary',
    team: 'raiders',
    prefab: 'weapon_mac10_prefab',
    viewModel: 'models/weapons/v_smg_mac10',
    worldModel: 'models/weapons/w_smg_mac10',
    icon: 'materials/icons/inventory_icon_weapon_mac10.vtf',
    price: 1050,
  },
  veil: {
    kind: 'weapon',
    id: 'veil',
    name: 'Veil',
    category: 'smg',
    slot: 'primary',
    team: 'wardens',
    prefab: 'weapon_mp9_prefab',
    viewModel: 'models/weapons/v_smg_mp9',
    worldModel: 'models/weapons/w_smg_mp9',
    icon: 'materials/icons/inventory_icon_weapon_mp9.vtf',
    price: 1250,
  },
  jackal: {
    kind: 'weapon',
    id: 'jackal',
    name: 'Jackal',
    category: 'rifle',
    slot: 'primary',
    team: 'raiders',
    prefab: 'weapon_galilar_prefab',
    viewModel: 'models/weapons/v_rif_galilar',
    worldModel: 'models/weapons/w_rif_galilar',
    icon: 'materials/icons/inventory_icon_weapon_galilar.vtf',
    price: 1800,
  },
  lynx: {
    kind: 'weapon',
    id: 'lynx',
    name: 'Lynx',
    category: 'rifle',
    slot: 'primary',
    team: 'wardens',
    prefab: 'weapon_famas_prefab',
    viewModel: 'models/weapons/v_rif_famas',
    worldModel: 'models/weapons/w_rif_famas',
    icon: 'materials/icons/inventory_icon_weapon_famas.vtf',
    price: 2050,
  },
  marauder: {
    kind: 'weapon',
    id: 'marauder',
    name: 'Marauder',
    category: 'rifle',
    slot: 'primary',
    team: 'raiders',
    prefab: 'weapon_ak47_prefab',
    viewModel: 'models/weapons/v_rif_ak47',
    worldModel: 'models/weapons/w_rif_ak47',
    icon: 'materials/icons/inventory_icon_weapon_ak47.vtf',
    price: 2700,
  },
  sentinel: {
    kind: 'weapon',
    id: 'sentinel',
    name: 'Sentinel',
    category: 'rifle',
    slot: 'primary',
    team: 'wardens',
    prefab: 'weapon_m4a1_prefab',
    viewModel: 'models/weapons/v_rif_m4a1',
    worldModel: 'models/weapons/w_rif_m4a1',
    icon: 'materials/icons/inventory_icon_weapon_m4a1.vtf',
    price: 3100,
  },
  wraith: {
    kind: 'weapon',
    id: 'wraith',
    name: 'Wraith',
    category: 'rifle',
    slot: 'primary',
    team: 'wardens',
    prefab: 'weapon_m4a1_silencer_prefab',
    viewModel: 'models/weapons/v_rif_m4a1_s',
    worldModel: 'models/weapons/w_rif_m4a1_s',
    icon: 'materials/icons/inventory_icon_weapon_m4a1_silencer.vtf',
    price: 2900,
  },
  kestrel: {
    kind: 'weapon',
    id: 'kestrel',
    name: 'Kestrel',
    category: 'sniper',
    slot: 'primary',
    team: 'both',
    prefab: 'weapon_ssg08_prefab',
    viewModel: 'models/weapons/v_snip_ssg08',
    worldModel: 'models/weapons/w_snip_ssg08',
    icon: 'materials/icons/inventory_icon_weapon_ssg08.vtf',
    price: 1700,
  },
  titan: {
    kind: 'weapon',
    id: 'titan',
    name: 'Titan',
    category: 'sniper',
    slot: 'primary',
    team: 'both',
    prefab: 'weapon_awp_prefab',
    viewModel: 'models/weapons/v_snip_awp',
    worldModel: 'models/weapons/w_snip_awp',
    icon: 'materials/icons/inventory_icon_weapon_awp.vtf',
    price: 4750,
  },

  frag: {
    kind: 'grenade',
    id: 'frag',
    name: 'Frag Grenade',
    team: 'both',
    itemName: 'weapon_hegrenade',
    itemClass: 'weapon_hegrenade',
    model: 'models/weapons/w_eq_fraggrenade',
    icon: 'materials/icons/inventory_icon_weapon_hegrenade.vtf',
    price: 300,
  },
  flashbang: {
    kind: 'grenade',
    id: 'flashbang',
    name: 'Flashbang',
    team: 'both',
    itemName: 'weapon_flashbang',
    itemClass: 'weapon_flashbang',
    model: 'models/weapons/w_eq_flashbang',
    icon: 'materials/icons/inventory_icon_weapon_flashbang.vtf',
    price: 200,
  },
  smoke: {
    kind: 'grenade',
    id: 'smoke',
    name: 'Smoke Grenade',
    team: 'both',
    itemName: 'weapon_smokegrenade',
    itemClass: 'weapon_smokegrenade',
    model: 'models/weapons/w_eq_smokegrenade',
    icon: 'materials/icons/inventory_icon_weapon_smokegrenade.vtf',
    price: 300,
  },
  firebomb: {
    kind: 'grenade',
    id: 'firebomb',
    name: 'Firebomb',
    team: 'raiders',
    itemName: 'weapon_molotov',
    itemClass: 'weapon_molotov',
    model: 'models/weapons/w_eq_molotov',
    icon: 'materials/icons/inventory_icon_weapon_molotov.vtf',
    price: 400,
  },
  incendiary: {
    kind: 'grenade',
    id: 'incendiary',
    name: 'Incendiary',
    team: 'wardens',
    itemName: 'weapon_incgrenade',
    itemClass: 'weapon_incgrenade',
    model: 'models/weapons/w_eq_incendiarygrenade',
    icon: 'materials/icons/inventory_icon_weapon_incgrenade.vtf',
    price: 600,
  },
  charge: {
    kind: 'grenade',
    id: 'charge',
    name: 'Charge',
    team: 'raiders',
    itemName: 'weapon_c4',
    itemClass: 'weapon_c4',
    model: 'models/weapons/w_ied',
    icon: 'materials/icons/inventory_icon_weapon_c4.vtf',
    price: 0,
  },

  vest: {
    kind: 'gear',
    id: 'vest',
    name: 'Armor Vest',
    team: 'both',
    // The install names these items item_* (not weapon_kevlar / weapon_assaultsuit).
    itemName: 'item_kevlar',
    itemClass: 'item_kevlar',
    model: 'models/weapons/w_eq_armor',
    // Gear has no icon_default_image in items_game.txt; these VGUI VTF icons exist in the VPK.
    icon: 'materials/vgui/gfx/vgui/kevlar.vtf',
    price: 650,
  },
  vest_helmet: {
    kind: 'gear',
    id: 'vest_helmet',
    name: 'Vest + Helmet',
    team: 'both',
    itemName: 'item_assaultsuit',
    itemClass: 'item_assaultsuit',
    model: 'models/weapons/w_eq_armor_helmet',
    icon: 'materials/vgui/gfx/vgui/kevlar_helmet.vtf',
    price: 1000,
  },
  defuse_kit: {
    kind: 'gear',
    id: 'defuse_kit',
    name: 'Defuse Kit',
    team: 'wardens',
    itemName: 'item_defuser',
    itemClass: 'item_defuser',
    model: 'models/weapons/w_defuser',
    icon: 'materials/vgui/gfx/vgui/defuser.vtf',
    price: 400,
  },
};

function knife(id: KnifeId, name: string, referenceModelBase: string): KnifeRosterEntry {
  return {
    kind: 'knife',
    id,
    name,
    team: 'both',
    referenceModelBase,
    model: { view: `/assets/local/${referenceModelBase}` },
  };
}

function arms(id: ArmsId, team: 'raiders' | 'wardens', referenceModelBase: string, outName: string): ArmsRosterEntry {
  return {
    kind: 'arms',
    id,
    team,
    referenceModelBase,
    model: { view: `/assets/local/models/weapons/${outName}` },
  };
}

// Reference arms viewmodels: khaki sleeves with bare hands for raiders, blue-grey tactical sleeves for wardens.
export const ARMS: { [K in ArmsId]: ArmsRosterEntry } = {
  arms_raiders: arms(
    'arms_raiders',
    'raiders',
    'models/weapons/v_models/arms/idf/v_sleeve_idf',
    'v_sleeve_idf',
  ),
  arms_wardens: arms(
    'arms_wardens',
    'wardens',
    'models/weapons/v_models/arms/gsg9/v_sleeve_gsg9',
    'v_sleeve_gsg9',
  ),
};

// Reference knife viewmodels, mapped to original Web-Strike ids/names inside the importer only.
export const KNIVES: { [K in KnifeId]: KnifeRosterEntry } = {
  blade_butterfly: knife('blade_butterfly', 'Butterfly Blade', 'models/weapons/v_knife_butterfly'),
  blade_karambit: knife('blade_karambit', 'Karambit Blade', 'models/weapons/v_knife_karam'),
  blade_m9: knife('blade_m9', 'M9 Blade', 'models/weapons/v_knife_m9_bay'),
  blade_flip: knife('blade_flip', 'Flip Blade', 'models/weapons/v_knife_flip'),
  blade_huntsman: knife('blade_huntsman', 'Huntsman Blade', 'models/weapons/v_knife_tactical'),
  blade_falchion: knife('blade_falchion', 'Falchion Blade', 'models/weapons/v_knife_falchion_advanced'),
  blade_bowie: knife('blade_bowie', 'Bowie Blade', 'models/weapons/v_knife_survival_bowie'),
  blade_stiletto: knife('blade_stiletto', 'Stiletto Blade', 'models/weapons/v_knife_stiletto'),
  blade_talon: knife('blade_talon', 'Talon Blade', 'models/weapons/v_knife_widowmaker'),
  blade_ursus: knife('blade_ursus', 'Ursus Blade', 'models/weapons/v_knife_ursus'),
  blade_navaja: knife('blade_navaja', 'Navaja Blade', 'models/weapons/v_knife_gypsy_jackknife'),
  blade_gut: knife('blade_gut', 'Gut Blade', 'models/weapons/v_knife_gut'),
};
