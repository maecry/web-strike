// zoco — original market-courtyard map for Web-Strike.
// Coordinates are Source/Hammer units: x east, y up, z south (datum y = 0 is
// Raider Spawn / Pozo bottom). Layout is original: a winding walled market
// lane (Zoco) climbs through two arches into the B courtyard with its central
// raised fountain kerb (Pila) and corner platform; A Site is a plateau with
// the sunken Pozo beside it and the raised Balcón overlook; Horno is the
// covered arcade passage, and Patio/Mirador form the covered upper route from
// Warden Spawn down to A. Inspired by measured research on reference market
// maps; all names, geometry and assets are original.
import { boundaryWalls, boxSolid, emitMap, FLOOR_PAD, prop, rampSolid, rect, vec } from './lib.mjs';

const FLOOR_THICK = 64;
const BOUNDS = { bx0: -2048, bx1: 2048, bz0: -2048, bz1: 2048 };

// Walkable floors: [id, x0, x1, z0, z1, topY, material, name]
const FLOORS = [
  ['floor_raider_spawn', -640, 420, 1260, 1720, 0, 'cobble_floor', 'Raider Spawn'],
  ['floor_zoco_a', -800, -400, 620, 900, 16, 'cobble_floor', 'Zoco Lower Bend'],
  ['floor_zoco_b', -800, -480, 0, 300, 32, 'cobble_floor', 'Zoco Arcade'],
  ['floor_zoco_c', -800, -480, -700, -280, 48, 'cobble_floor', 'Zoco Upper Lane'],
  ['floor_alameda', -80, 440, 60, 900, 48, 'cobble_floor', 'Alameda'],
  ['floor_pasarela', -200, 440, -700, 60, 48, 'cobble_floor', 'Pasarela'],
  ['floor_callejon', -160, 120, -1500, -1200, 96, 'cobble_floor', 'Callejón'],
  ['floor_warden_spawn', 120, 760, -1680, -1260, 112, 'cobble_floor', 'Warden Spawn'],
  ['floor_patio', 760, 1220, -1620, -1240, 112, 'cobble_floor', 'Patio'],
  ['floor_mirador', 840, 1220, -1240, -860, 112, 'cobble_floor', 'Mirador'],
  ['floor_horno', 600, 760, -380, -60, 64, 'cobble_floor', 'Horno'],
  ['floor_horno_step1', 760, 800, -380, -60, 80, 'cobble_floor', 'Horno Step One'],
  ['floor_horno_step2', 800, 840, -380, -60, 96, 'cobble_floor', 'Horno Step Two'],
  ['floor_a_site', 840, 1520, -520, 140, 96, 'sand_floor', 'A Site'],
  ['floor_pozo', 840, 1408, 140, 680, -16, 'dark_stone', 'Pozo'],
  ['floor_balcon', 1440, 1680, -300, 640, 128, 'cobble_floor', 'Balcón'],
  ['floor_b_site', -960, -80, -1660, -1020, 96, 'cobble_floor', 'B Site'],
  ['floor_b_platform', -960, -760, -1660, -1400, 128, 'cobble_floor', 'B Platform'],
];

// Ramps: [id, x0, x1, z0, z1, axis, yAtMinEdge, yAtMaxEdge, material, name]
const RAMPS = [
  ['ramp_zoco_s', -640, -400, 900, 1260, 'z', 16, 0, 'cobble_floor', 'Zoco South Ramp'],
  ['ramp_zoco_b', -800, -560, 300, 620, 'z', 32, 16, 'cobble_floor', 'Zoco Bend Ramp'],
  ['ramp_zoco_d', -800, -480, -280, 0, 'z', 48, 32, 'cobble_floor', 'Zoco Arcade Ramp'],
  ['ramp_zoco_b_site', -800, -480, -1020, -700, 'z', 96, 48, 'cobble_floor', 'Zoco to B Ramp'],
  ['ramp_raider_alameda', 100, 380, 900, 1260, 'z', 48, 0, 'cobble_floor', 'Raider to Alameda Ramp'],
  ['ramp_callejon_mid', -140, 100, -1200, -700, 'z', 96, 48, 'cobble_floor', 'Callejón to Pasarela Ramp'],
  ['ramp_patio_a', 880, 1120, -860, -520, 'z', 112, 96, 'cobble_floor', 'Mirador to A Ramp'],
  ['ramp_pasarela_horno', 440, 600, -380, -60, 'x', 48, 64, 'cobble_floor', 'Pasarela to Horno Ramp'],
  ['ramp_pozo', 1040, 1280, 140, 640, 'z', 96, -16, 'dark_stone', 'A to Pozo Ramp'],
  ['ramp_balcon', 1200, 1440, -300, -60, 'x', 96, 128, 'cobble_floor', 'A to Balcón Ramp'],
];

// Zone wall styling (first match wins). Wall centres sit ~64 u outside floor edges.
function wallStyle(cx, cz) {
  // Low stone parapet/divider along the Pozo-Balcón split: also fills the gap
  // between the two floors so no hull can pass under the Balcón slab.
  if (cx > 1200 && cx < 1620 && cz > 100 && cz < 700) return { material: 'stone_wall', top: 168 };
  if (cx > 1400 && cz > -400) return { material: 'stone_wall', top: 380 }; // Balcón
  if (cx > 800 && cz > 100) return { material: 'stone_wall', top: 320 }; // Pozo
  if (cx > 760 && cz < 200) return { material: 'stone_wall', top: 360 }; // A Site / patio
  if (cz < -1200) return { material: 'plaster_wall', top: 340 }; // Warden / Patio / Mirador
  if (cx < -300) return { material: 'plaster_wall', top: 300 }; // Zoco / B Site
  if (cz < -380 && cz > -1020) return { material: 'plaster_wall', top: 300 }; // Pasarela upper
  if (cz >= 1200) return { material: 'stone_wall', top: 320 }; // Raider Spawn
  return { material: 'sand_wall', top: 300 }; // Alameda / Pasarela / Horno
}

// Manual collidable boxes: [id, x0, x1, z0, z1, y0, y1, material, name, opts?]
// Ids starting "cover_" are counted as cover pieces by the map tests.
const MANUAL = [
  // Raider Spawn market stalls and portico columns.
  ['ceiling_raider_stalls', -520, -180, 1560, 1700, 140, 200, 'terracotta', 'Raider Stall Canopy'],
  ['cover_raider_col_w', -532, -492, 1640, 1680, 0, 140, 'stone_wall', 'Raider Stall Column West'],
  ['cover_raider_col_e', -168, -128, 1640, 1680, 0, 140, 'stone_wall', 'Raider Stall Column East'],
  ['cover_raider_stall_a', -600, -548, 1300, 1420, 0, 64, 'wood_crate', 'Raider Stall West'],
  ['cover_raider_stall_b', 330, 410, 1620, 1700, 0, 64, 'wood_crate', 'Raider Stall East'],

  // Zoco lane: two arches (colliding piers), covered arcade, stalls, crates, barrel.
  ['cover_zoco_arch1_w', -800, -752, 100, 144, 32, 168, 'stone_wall', 'Zoco Arch One Pier West'],
  ['cover_zoco_arch1_e', -528, -480, 100, 144, 32, 168, 'stone_wall', 'Zoco Arch One Pier East'],
  ['cover_zoco_arch2_w', -800, -752, -520, -476, 48, 192, 'stone_wall', 'Zoco Arch Two Pier West'],
  ['cover_zoco_arch2_e', -528, -480, -520, -476, 48, 192, 'stone_wall', 'Zoco Arch Two Pier East'],
  ['ceiling_zoco_arcade', -824, -456, -4, 320, 168, 228, 'terracotta', 'Zoco Arcade Ceiling'],
  ['cover_zoco_stall_a', -800, -752, 760, 880, 16, 72, 'wood_crate', 'Zoco Lower Stall'],
  ['cover_zoco_crate_a', -460, -404, 640, 700, 16, 64, 'wood_crate', 'Zoco Lower Crate'],
  ['cover_zoco_barrel', -480, -436, 840, 884, 16, 56, 'wood_crate', 'Zoco Barrels'],
  ['cover_zoco_stall_b', -536, -488, 190, 280, 32, 80, 'wood_crate', 'Zoco Arcade Stall'],
  ['cover_zoco_crate_b', -520, -468, -680, -628, 48, 96, 'wood_crate', 'Zoco Upper Crate'],
  ['cover_zoco_stall_c', -800, -752, -420, -300, 48, 104, 'wood_crate', 'Zoco Upper Stall'],

  // B Site courtyard: well kerb (Pila), corner platform + step, crates, sandbags, stall, block, barrels.
  ['b_well', -600, -440, -1420, -1260, 96, 112, 'stone_wall', 'Pila Well'],
  ['b_platform_step', -760, -724, -1580, -1460, 0, 112, 'cobble_floor', 'B Platform Step'],
  ['cover_b_plat_crate', -900, -840, -1560, -1500, 128, 192, 'wood_crate', 'B Platform Crate'],
  ['cover_b_crate_a', -160, -96, -1620, -1556, 96, 160, 'wood_crate', 'B Crate North East'],
  ['cover_b_crate_b', -260, -200, -1120, -1060, 96, 156, 'wood_crate', 'B Crate South East'],
  ['cover_b_sandbags', -700, -580, -1580, -1540, 96, 140, 'sand_wall', 'B Sandbags'],
  ['cover_b_stall', -340, -260, -1500, -1340, 96, 152, 'wood_crate', 'B Stall'],
  ['cover_b_block', -820, -740, -1180, -1120, 96, 152, 'stone_wall', 'B Stone Block'],
  ['cover_b_barrels', -700, -644, -1300, -1244, 96, 144, 'wood_crate', 'B Barrels'],

  // Callejón arch and crate.
  ['cover_callejon_arch_w', -140, -96, -1240, -1200, 96, 272, 'stone_wall', 'Callejón Arch Pier West'],
  ['cover_callejon_arch_e', 56, 100, -1240, -1200, 96, 272, 'stone_wall', 'Callejón Arch Pier East'],
  ['cover_callejon_crate', 40, 92, -1500, -1448, 96, 144, 'wood_crate', 'Callejón Crate'],

  // Warden Spawn portico and cover.
  ['ceiling_warden_portico', 140, 740, -1660, -1380, 248, 308, 'plaster_wall', 'Warden Portico Ceiling'],
  ['cover_warden_col_w', 160, 200, -1420, -1380, 112, 248, 'stone_wall', 'Warden Column West'],
  ['cover_warden_col_e', 680, 720, -1420, -1380, 112, 248, 'stone_wall', 'Warden Column East'],
  ['cover_warden_stall', 140, 220, -1660, -1560, 112, 176, 'wood_crate', 'Warden Stall'],
  ['cover_warden_crate', 500, 560, -1660, -1600, 112, 160, 'wood_crate', 'Warden Crate'],

  // Patio (upper hall) and Mirador (covered gallery overlooking A).
  ['ceiling_patio', 740, 1240, -1640, -840, 240, 300, 'terracotta', 'Patio Ceiling'],
  ['cover_patio_crate_a', 800, 864, -1600, -1536, 112, 176, 'wood_crate', 'Patio Crate West'],
  ['cover_patio_crate_b', 1120, 1184, -1600, -1536, 112, 176, 'wood_crate', 'Patio Crate East'],
  ['cover_patio_stall', 1100, 1184, -1480, -1360, 112, 176, 'wood_crate', 'Patio Stall'],
  ['cover_mira_col_w', 840, 880, -1240, -1200, 112, 240, 'stone_wall', 'Mirador Post West'],
  ['cover_mira_col_e', 1180, 1220, -1240, -1200, 112, 240, 'stone_wall', 'Mirador Post East'],
  ['cover_mira_crate', 900, 960, -1180, -1120, 112, 160, 'wood_crate', 'Mirador Crate'],

  // Horno covered passage: arcade ceiling, counter, crate.
  ['ceiling_horno', 420, 860, -400, -40, 200, 260, 'terracotta', 'Horno Ceiling'],
  ['cover_horno_counter', 680, 760, -380, -320, 64, 120, 'wood_crate', 'Horno Counter'],
  ['cover_horno_crate', 620, 676, -120, -64, 64, 104, 'wood_crate', 'Horno Crate'],

  // A Site plateau cover.
  ['cover_a_stand', 920, 1100, -360, -200, 96, 120, 'stone_wall', 'A Stand'],
  ['cover_a_crate_a', 940, 1010, -340, -270, 120, 184, 'wood_crate', 'A Stand Crate A'],
  ['cover_a_crate_b', 1020, 1080, -330, -260, 120, 184, 'wood_crate', 'A Stand Crate B'],
  ['cover_a_cart', 1280, 1400, -20, 60, 96, 152, 'metal', 'A Market Cart'],
  ['cover_a_sandbags', 1320, 1400, -500, -400, 96, 140, 'sand_wall', 'A Sandbags'],
  ['cover_a_stall', 840, 900, -500, -400, 96, 152, 'wood_crate', 'A Stall'],

  // Pozo (Pit) cover, A south-edge guard walls (ramp is the only lawful entry), Balcón planter.
  ['cover_pozo_crate', 1310, 1370, 200, 260, -16, 32, 'wood_crate', 'Pozo Crate'],
  ['cover_pozo_block', 940, 1010, 520, 590, -16, 32, 'stone_wall', 'Pozo Stone Block'],
  ['pozo_guard_w', 840, 1040, 128, 140, 96, 156, 'stone_wall', 'Pozo Guard West'],
  ['pozo_guard_e', 1280, 1440, 128, 140, 96, 156, 'stone_wall', 'Pozo Guard East'],
  ['pozo_balcon_wall', 1408, 1440, 140, 656, -128, 168, 'stone_wall', 'Pozo Balcón Wall'],
  ['cover_balcon_planter', 1580, 1640, 560, 620, 128, 168, 'sand_wall', 'Balcón Planter'],
];

// Decorative props (never collide). Kinds: awning | roof | arch | balcony | crate | palm | lamp | panel | well.
const PROPS = [
  // Awnings.
  prop('awning', 'Zoco Awning One', [-800, 100, 660], [-640, 132, 800], 'awning', { facing: 'e', floor: 16 }),
  prop('awning', 'Zoco Awning Two', [-560, 116, 40], [-480, 148, 190], 'awning', { facing: 'w', floor: 32 }),
  prop('awning', 'Zoco Awning Three', [-800, 132, -660], [-640, 164, -540], 'awning', { facing: 'e', floor: 48 }),
  prop('awning', 'B Awning West', [-960, 208, -1200], [-820, 240, -1060], 'awning', { facing: 'e', floor: 96 }),
  prop('awning', 'B Awning East', [-180, 208, -1560], [-80, 240, -1420], 'awning', { facing: 'w', floor: 96 }),
  prop('awning', 'A Awning West', [840, 218, -320], [940, 250, -180], 'awning', { facing: 'e', floor: 96 }),
  prop('awning', 'A Awning North', [1160, 218, -520], [1320, 250, -440], 'awning', { facing: 's', floor: 96 }),
  prop('awning', 'Alameda Awning', [360, 178, 620], [440, 210, 780], 'awning', { facing: 'w', floor: 48 }),
  prop('awning', 'Warden Awning', [140, 242, -1380], [280, 274, -1260], 'awning', { facing: 'w', floor: 112 }),

  // Hip roofs.
  prop('roof', 'Raider Stall Roof', [-560, 200, 1540], [-140, 256, 1720], 'terracotta'),
  prop('roof', 'Zoco Arcade Roof', [-844, 228, -24], [-436, 286, 340], 'terracotta'),
  prop('roof', 'Horno Roof', [400, 260, -420], [880, 318, -20], 'terracotta'),
  prop('roof', 'Warden Portico Roof', [120, 308, -1680], [760, 368, -1360], 'terracotta'),
  prop('roof', 'Patio Roof', [720, 300, -1660], [1260, 360, -820], 'terracotta'),
  prop('roof', 'B Platform Roof', [-980, 192, -1680], [-740, 246, -1380], 'terracotta'),

  // Arch rings over openings (collision is in the piers).
  prop('arch', 'Zoco Arch One', [-752, 32, 100], [-528, 168, 144], 'terracotta'),
  prop('arch', 'Zoco Arch Two', [-752, 48, -520], [-528, 192, -476], 'terracotta'),
  prop('arch', 'Callejón Arch', [-140, 96, -1240], [100, 272, -1200], 'terracotta'),

  // Balconies.
  prop('balcony', 'A Balcony', [1180, 140, -520], [1400, 164, -452], 'wood_door', { facing: 's' }),
  prop('balcony', 'Warden Balcony', [120, 190, -1540], [184, 214, -1400], 'wood_door', { facing: 'e' }),
  prop('balcony', 'B Balcony', [-960, 176, -1000], [-890, 200, -860], 'wood_door', { facing: 'e' }),

  // Decor crates.
  prop('crate', 'Raider Decor Crate', [300, 0, 1320], [364, 64, 1384], 'wood_crate'),
  prop('crate', 'B Decor Crate', [-400, 96, -1120], [-336, 160, -1056], 'wood_crate'),

  // Palms.
  prop('palm', 'Raider Palm One', [60, 0, 1600], [112, 160, 1652], 'terracotta'),
  prop('palm', 'Raider Palm Two', [160, 0, 1600], [212, 160, 1652], 'terracotta'),
  prop('palm', 'Alameda Palm', [390, 48, 320], [442, 208, 372], 'terracotta'),
  prop('palm', 'B Palm', [-900, 96, -1300], [-848, 256, -1248], 'terracotta'),

  // Lamps.
  prop('lamp', 'Zoco Lamp', [-780, 32, 20], [-760, 128, 40], 'metal'),
  prop('lamp', 'Pasarela Lamp', [400, 48, -620], [420, 144, -600], 'metal'),
  prop('lamp', 'B Lamp', [-120, 96, -1100], [-100, 192, -1080], 'metal'),
  prop('lamp', 'A Lamp', [1460, 96, -460], [1480, 192, -440], 'metal'),

  // Shutters / door panels.
  prop('panel', 'Zoco Shutter', [-488, 48, -640], [-480, 152, -540], 'shutter'),
  prop('panel', 'B Shutter', [-90, 112, -1180], [-82, 216, -1060], 'shutter'),

  // Well rim overlay on the colliding kerb solid.
  prop('well', 'Pila Basin', [-600, 96, -1420], [-440, 112, -1260], 'stone_wall'),
];

const SPAWNS = {
  raiders: [
    { pos: vec(-120, 0, 1360), yaw: 0 },
    { pos: vec(-300, 0, 1480), yaw: 0 },
    { pos: vec(-60, 0, 1520), yaw: 0 },
    { pos: vec(180, 0, 1460), yaw: 0 },
    { pos: vec(260, 0, 1560), yaw: 0 },
  ],
  wardens: [
    { pos: vec(460, 112, -1420), yaw: 180 },
    { pos: vec(300, 112, -1560), yaw: 180 },
    { pos: vec(420, 112, -1580), yaw: 180 },
    { pos: vec(580, 112, -1580), yaw: 180 },
    { pos: vec(600, 112, -1440), yaw: 180 },
  ],
};

const BOMBSITES = {
  a: rect(900, 1440, -460, 80),
  b: rect(-920, -160, -1600, -1080),
};

const BUYZONES = {
  raiders: rect(-480, 360, 1300, 1680),
  wardens: rect(200, 680, -1640, -1340),
};

// First-match callout lookup: specific rectangles first, base zones last.
const CALLOUTS = [
  ['Pila', -600, -440, -1420, -1260],
  ['Patio', 760, 1220, -1620, -1240],
  ['Mirador', 840, 1220, -1240, -860],
  ['Horno', 440, 840, -380, -60],
  ['Pozo', 840, 1440, 140, 680],
  ['Balcón', 1450, 1690, -300, 660],
  ['Callejón', -160, 120, -1500, -1200],
  ['Zoco', -820, -400, -702, 1260],
  ['Raider Spawn', -660, 440, 1240, 1740],
  ['Warden Spawn', 100, 780, -1700, -1240],
  ['Alameda', -80, 440, 60, 900],
  ['Pasarela', -200, 440, -700, 60],
  ['A Site', 840, 1520, -520, 140],
  ['B Site', -960, -80, -1660, -1020],
];

export function buildZoco() {
  const floorSolids = FLOORS.map(([id, x0, x1, z0, z1, top, material, name]) =>
    boxSolid(id, x0 - FLOOR_PAD, x1 + FLOOR_PAD, z0 - FLOOR_PAD, z1 + FLOOR_PAD, top - FLOOR_THICK, top, material, { name }),
  );
  const rampSolids = RAMPS.map(([id, x0, x1, z0, z1, axis, ymin, ymax, material, name]) =>
    rampSolid(id, x0, x1, z0, z1, axis, ymin, ymax, material, name),
  );
  const maskRects = [
    ...FLOORS.map(([, x0, x1, z0, z1]) => ({ x0, x1, z0, z1 })),
    ...RAMPS.map(([, x0, x1, z0, z1]) => ({ x0, x1, z0, z1 })),
  ];
  const walls = boundaryWalls(maskRects, BOUNDS, wallStyle);
  const manual = MANUAL.map(([id, x0, x1, z0, z1, y0, y1, material, name, opts]) =>
    boxSolid(id, x0, x1, z0, z1, y0, y1, material, { ...(opts ?? {}), name }),
  );
  const solids = [...walls, ...floorSolids, ...rampSolids, ...manual];
  return {
    version: 1,
    name: 'zoco',
    solids,
    props: PROPS,
    spawns: SPAWNS,
    bombsites: BOMBSITES,
    buyzones: BUYZONES,
    callouts: CALLOUTS.map(([name, x0, x1, z0, z1]) => ({ name, rect: rect(x0, x1, z0, z1) })),
  };
}

export function renderZoco() {
  return emitMap(buildZoco());
}
