// medina — original multi-level medina map for Web-Strike.
// Coordinates are Source/Hammer units: x east, y up, z south (datum y = 0 is
// the Plaza / B Site level). Layout is original: Raider Spawn sits on a high
// southern terrace, Warden Spawn on a northern plateau, the covered Souk
// arcade runs to the B courtyard, a sunken covered cistern (Aljibe) links B to
// Mid, Escalera steps climb from the Plaza, Mirador is the raised connector,
// and Riad is the covered hall above A reached by ramp. Inspired by measured
// research on dense multi-level reference maps; no Valve names, callouts or
// assets are used.
import { boundaryWalls, boxSolid, emitMap, FLOOR_PAD, prop, rampSolid, rect, vec } from './lib.mjs';

const FLOOR_THICK = 64;
const BOUNDS = { bx0: -2048, bx1: 2048, bz0: -2048, bz1: 2048 };

// Walkable floors: [id, x0, x1, z0, z1, topY, material, name]
const FLOORS = [
  ['floor_raider_spawn', -560, 560, 1260, 1700, 96, 'cobble_floor', 'Raider Spawn'],
  ['floor_escalera_land', -128, 128, 900, 1040, 48, 'sand_floor', 'Escalera Landing'],
  ['floor_plaza', -224, 224, -380, 640, 0, 'sand_floor', 'Plaza'],
  ['floor_mirador', -400, 480, -1080, -700, 48, 'cobble_floor', 'Mirador'],
  ['floor_warden_spawn', -480, 480, -1700, -1260, 32, 'cobble_floor', 'Warden Spawn'],
  ['floor_pasaje', -1040, -720, -1640, -1080, 24, 'cobble_floor', 'Pasaje'],
  ['floor_souk', -1360, -1040, -260, 1520, 0, 'cobble_floor', 'Souk'],
  ['floor_b_site', -1440, -800, -1080, -260, 0, 'cobble_floor', 'B Site'],
  ['floor_aljibe', -640, -320, -620, -180, -32, 'dark_stone', 'Aljibe'],
  ['floor_aljibe_foot', -640, -320, -180, 20, -32, 'dark_stone', 'Aljibe Foot'],
  ['floor_a_site', 640, 1440, -1080, -420, 64, 'sand_floor', 'A Site'],
  ['floor_riad', 800, 1400, -1520, -1120, 112, 'cobble_floor', 'Riad'],
  ['floor_arco', 1040, 1400, 1240, 1660, 16, 'cobble_floor', 'Arco'],
  ['floor_terraza', 1000, 1400, 40, 640, 48, 'cobble_floor', 'Terraza'],
];

// Ramps: [id, x0, x1, z0, z1, axis, yAtMinEdge, yAtMaxEdge, material, name]
const RAMPS = [
  ['ramp_raider_escalera_upper', -96, 96, 1040, 1260, 'z', 48, 96, 'sand_floor', 'Escalera Upper Ramp'],
  ['ramp_escalera_lower', -96, 96, 640, 900, 'z', 0, 48, 'sand_floor', 'Escalera Lower Ramp'],
  ['ramp_mid_north', -160, 160, -700, -380, 'z', 48, 0, 'sand_floor', 'Plaza to Mirador Ramp'],
  ['ramp_mirador_a', 480, 640, -940, -700, 'x', 48, 64, 'cobble_floor', 'Mirador to A Ramp'],
  ['ramp_mirador_warden', -120, 120, -1260, -1080, 'z', 32, 48, 'cobble_floor', 'Warden to Mirador Ramp'],
  ['ramp_warden_pasaje', -720, -480, -1580, -1320, 'x', 24, 32, 'cobble_floor', 'Warden to Pasaje Ramp'],
  ['ramp_souk', -1040, -560, 1260, 1520, 'x', 0, 96, 'cobble_floor', 'Raider to Souk Ramp'],
  ['ramp_aljibe_w', -800, -640, -620, -260, 'x', 0, -32, 'dark_stone', 'B to Aljibe Ramp'],
  ['ramp_aljibe_s', -560, -224, -180, 20, 'x', -32, 0, 'dark_stone', 'Aljibe to Plaza Ramp'],
  ['ramp_riad', 980, 1200, -1120, -880, 'z', 112, 64, 'cobble_floor', 'A to Riad Ramp'],
  ['ramp_arco_s', 560, 1040, 1380, 1660, 'x', 96, 16, 'cobble_floor', 'Raider to Arco Ramp'],
  ['ramp_arco_terrace', 1120, 1360, 640, 1240, 'z', 48, 16, 'cobble_floor', 'Arco to Terraza Ramp'],
  ['ramp_terraza_a', 1120, 1360, -420, 40, 'z', 64, 48, 'sand_floor', 'Terraza to A Ramp'],
];

// Zone wall styling (first match wins). Wall centres sit ~64 u outside floor edges.
function wallStyle(cx, cz) {
  if (cz >= 1150) return { material: 'stone_wall', top: 348 }; // Raider Spawn
  if (cx > 900 && cz < -300) return { material: 'stone_wall', top: 380 }; // A Site / Riad
  if (cx > 900) return { material: 'plaster_wall', top: 340 }; // Terraza / Arco
  if (cz < -1200) return { material: 'stone_wall', top: 308 }; // Warden Spawn
  if (cx < -700 && cz < -1060) return { material: 'plaster_wall', top: 292 }; // Pasaje
  if (cx < -600 && cz < 0) return { material: 'plaster_wall', top: 308 }; // B Site / Aljibe
  if (cx < -940) return { material: 'stone_wall', top: 348 }; // Souk
  if (cz < -600) return { material: 'plaster_wall', top: 328 }; // Mirador
  return { material: 'plaster_wall', top: 304 }; // Plaza / Escalera / mid
}

// Manual collidable boxes: [id, x0, x1, z0, z1, y0, y1, material, name, opts?]
// Ids starting "cover_" are counted as cover pieces by the map tests.
const MANUAL = [
  // Raider Spawn portico, columns, ticket booth.
  ['ceiling_raider_portico', -420, 420, 1340, 1520, 236, 296, 'plaster_wall', 'Raider Portico Ceiling'],
  ['cover_raider_col_w', -408, -368, 1356, 1396, 96, 236, 'stone_wall', 'Raider Portico Column West'],
  ['cover_raider_col_e', 368, 408, 1356, 1396, 96, 236, 'stone_wall', 'Raider Portico Column East'],
  ['cover_raider_booth', 320, 420, 1580, 1680, 96, 200, 'wood_crate', 'Raider Ticket Booth'],

  // Warden Spawn portico, columns, stall.
  ['ceiling_warden_portico', -420, 420, -1680, -1440, 168, 228, 'stone_wall', 'Warden Portico Ceiling'],
  ['cover_warden_col_w', -408, -368, -1636, -1596, 32, 168, 'stone_wall', 'Warden Portico Column West'],
  ['cover_warden_col_e', 368, 408, -1636, -1596, 32, 168, 'stone_wall', 'Warden Portico Column East'],
  ['cover_warden_stall', 300, 400, -1400, -1320, 32, 96, 'wood_crate', 'Warden Stall'],

  // Souk covered arcade: two covered bays, two arched piers, stalls and crate.
  ['ceiling_souk_a', -1380, -1020, 140, 720, 228, 288, 'terracotta', 'Souk Arcade Ceiling South'],
  ['ceiling_souk_b', -1380, -1020, 820, 1380, 228, 288, 'terracotta', 'Souk Arcade Ceiling North'],
  ['cover_souk_arch1_w', -1360, -1312, 300, 344, 0, 216, 'stone_wall', 'Souk Arch One Pier West'],
  ['cover_souk_arch1_e', -1088, -1040, 300, 344, 0, 216, 'stone_wall', 'Souk Arch One Pier East'],
  ['cover_souk_arch2_w', -1360, -1312, 980, 1024, 0, 216, 'stone_wall', 'Souk Arch Two Pier West'],
  ['cover_souk_arch2_e', -1088, -1040, 980, 1024, 0, 216, 'stone_wall', 'Souk Arch Two Pier East'],
  ['cover_souk_stall_a', -1360, -1312, 1220, 1400, 0, 72, 'wood_crate', 'Souk Stall West'],
  ['cover_souk_stall_b', -1088, -1040, 560, 740, 0, 72, 'wood_crate', 'Souk Stall East'],
  ['cover_souk_crate', -1096, -1048, 1420, 1470, 0, 48, 'wood_crate', 'Souk Crate'],
  ['cover_souk_barrels', -1352, -1304, 1450, 1500, 0, 48, 'wood_crate', 'Souk Barrels'],

  // B Site courtyard: plinth with crate stack, stalls, sandbags, stone block, barrels.
  ['cover_b_plinth', -1120, -920, -700, -520, 0, 24, 'stone_wall', 'B Plinth'],
  ['cover_b_crate_a', -1100, -1020, -680, -600, 24, 88, 'wood_crate', 'B Plinth Crate A'],
  ['cover_b_crate_b', -1000, -936, -660, -596, 24, 88, 'wood_crate', 'B Plinth Crate B'],
  ['cover_b_stall', -1440, -1376, -900, -720, 0, 72, 'wood_crate', 'B Stall'],
  ['cover_b_crates_east', -880, -816, -880, -816, 0, 64, 'wood_crate', 'B East Crates'],
  ['cover_b_sandbags', -1300, -1180, -1040, -1000, 0, 44, 'sand_wall', 'B Sandbags'],
  ['cover_b_block', -1304, -1224, -420, -340, 0, 64, 'stone_wall', 'B Stone Block'],
  ['cover_b_barrels', -860, -800, -1040, -980, 0, 48, 'wood_crate', 'B Barrels'],

  // Aljibe covered cistern: ceiling and two edge pieces.
  ['ceiling_aljibe', -664, -300, -644, -140, 144, 204, 'dark_stone', 'Aljibe Ceiling'],
  ['cover_aljibe_crate', -608, -552, -480, -424, -32, 16, 'wood_crate', 'Aljibe Crate'],
  ['cover_aljibe_block', -412, -356, -560, -500, -32, 16, 'stone_wall', 'Aljibe Stone Block'],

  // Pasaje covered corridor with two steps down to B Site.
  ['ceiling_pasaje', -1064, -696, -1664, -1060, 160, 220, 'terracotta', 'Pasaje Ceiling'],
  ['cover_pasaje_crate', -1040, -992, -1560, -1512, 24, 72, 'wood_crate', 'Pasaje Crate'],
  ['cover_pasaje_stall', -776, -724, -1300, -1160, 24, 80, 'wood_crate', 'Pasaje Stall'],
  ['pasaje_step_high', -1000, -800, -1080, -1048, 0, 16, 'cobble_floor', 'Pasaje Step High'],
  ['pasaje_step_low', -1000, -800, -1048, -1016, 0, 8, 'cobble_floor', 'Pasaje Step Low'],

  // Plaza (mid) cover.
  ['cover_mid_crate_low', -180, -120, 80, 140, 0, 48, 'wood_crate', 'Plaza Crate Low'],
  ['cover_mid_crate_high', -170, -130, 92, 132, 48, 96, 'wood_crate', 'Plaza Crate High'],
  ['cover_mid_crate_small', 140, 190, 420, 470, 0, 42, 'wood_crate', 'Plaza Small Crate'],
  ['cover_mid_stall', -224, -176, 500, 620, 0, 64, 'wood_crate', 'Plaza Stall'],
  ['cover_mid_planter', 176, 224, -300, -220, 0, 44, 'sand_wall', 'Plaza Planter'],

  // Mirador raised connector: corner pillars, crates, stall.
  ['cover_mira_pillar_nw', -400, -360, -1080, -1040, 48, 220, 'stone_wall', 'Mirador Pillar North West'],
  ['cover_mira_pillar_ne', 440, 480, -1080, -1040, 48, 220, 'stone_wall', 'Mirador Pillar North East'],
  ['cover_mira_crate_a', 380, 440, -1000, -940, 48, 112, 'wood_crate', 'Mirador Crate A'],
  ['cover_mira_crate_b', 380, 440, -1060, -1000, 48, 112, 'wood_crate', 'Mirador Crate B'],
  ['cover_mira_stall', -360, -300, -820, -760, 48, 104, 'wood_crate', 'Mirador Stall'],

  // A Site plateau cover: plinth crates, stall, sandbags, block, barrels, oven.
  ['cover_a_plinth', 940, 1140, -780, -620, 64, 88, 'stone_wall', 'A Plinth'],
  ['cover_a_crate_a', 960, 1040, -760, -680, 88, 152, 'wood_crate', 'A Plinth Crate A'],
  ['cover_a_crate_b', 1060, 1120, -750, -690, 88, 152, 'wood_crate', 'A Plinth Crate B'],
  ['cover_a_stall', 1360, 1440, -620, -500, 64, 128, 'wood_crate', 'A Stall'],
  ['cover_a_sandbags', 660, 740, -640, -520, 64, 108, 'sand_wall', 'A Sandbags'],
  ['cover_a_block', 1240, 1320, -960, -880, 64, 120, 'stone_wall', 'A Stone Block'],
  ['cover_a_barrels', 900, 960, -500, -440, 64, 104, 'wood_crate', 'A Barrels'],
  ['cover_a_oven', 1330, 1410, -1000, -920, 64, 124, 'metal', 'A Oven'],

  // Riad covered hall above A.
  ['ceiling_riad', 760, 1440, -1560, -1080, 240, 300, 'plaster_wall', 'Riad Ceiling'],
  ['cover_riad_crate_a', 840, 920, -1500, -1420, 112, 176, 'wood_crate', 'Riad Crate A'],
  ['cover_riad_crate_b', 1260, 1340, -1500, -1420, 112, 176, 'wood_crate', 'Riad Crate B'],
  ['cover_riad_table', 1050, 1150, -1340, -1280, 112, 148, 'wood_crate', 'Riad Table'],

  // Arco gatehouse: covered roof bay, arch piers, stall, crate.
  ['ceiling_arco', 1020, 1420, 1360, 1680, 176, 236, 'terracotta', 'Arco Ceiling'],
  ['cover_arco_pier_w', 1040, 1108, 1330, 1374, 16, 176, 'stone_wall', 'Arco Pier West'],
  ['cover_arco_pier_e', 1332, 1400, 1330, 1374, 16, 176, 'stone_wall', 'Arco Pier East'],
  ['cover_arco_stall', 1336, 1400, 1440, 1580, 16, 72, 'wood_crate', 'Arco Stall'],
  ['cover_arco_crate', 1072, 1130, 1560, 1620, 16, 64, 'wood_crate', 'Arco Crate'],

  // Terraza terrace cover.
  ['cover_terr_stall', 1320, 1400, 480, 600, 48, 104, 'wood_crate', 'Terraza Stall'],
  ['cover_terr_crate_a', 1024, 1084, 120, 180, 48, 112, 'wood_crate', 'Terraza Crate A'],
  ['cover_terr_planter', 1040, 1120, 360, 440, 48, 88, 'sand_wall', 'Terraza Planter'],
  ['cover_terr_table', 1180, 1250, 260, 340, 48, 92, 'wood_crate', 'Terraza Table'],
];

// Decorative props (never collide). Kinds: awning | roof | arch | balcony | crate | palm | lamp | panel.
const PROPS = [
  // Awnings.
  prop('awning', 'Souk Awning One', [-1360, 112, 1060], [-1210, 144, 1200], 'awning', { facing: 'e', floor: 0 }),
  prop('awning', 'Souk Awning Two', [-1360, 112, 760], [-1210, 144, 900], 'awning', { facing: 'e', floor: 0 }),
  prop('awning', 'Souk Awning Three', [-1190, 112, 380], [-1040, 144, 520], 'awning', { facing: 'w', floor: 0 }),
  prop('awning', 'B Awning West', [-1440, 112, -1100], [-1300, 144, -960], 'awning', { facing: 'e', floor: 0 }),
  prop('awning', 'B Awning North', [-1000, 112, -1100], [-830, 144, -960], 'awning', { facing: 's', floor: 0 }),
  prop('awning', 'A Awning East', [1350, 186, -820], [1450, 220, -660], 'awning', { facing: 'w', floor: 64 }),
  prop('awning', 'A Awning West', [640, 186, -860], [780, 220, -700], 'awning', { facing: 'e', floor: 64 }),
  prop('awning', 'Terraza Awning', [1330, 168, 180], [1440, 200, 360], 'awning', { facing: 'w', floor: 48 }),
  prop('awning', 'Arco Awning', [1336, 100, 1420], [1420, 130, 1620], 'awning', { facing: 'w', floor: 16 }),

  // Hip roofs.
  prop('roof', 'Raider Portico Roof', [-440, 296, 1320], [440, 356, 1540], 'terracotta'),
  prop('roof', 'Warden Portico Roof', [-440, 228, -1700], [440, 288, -1420], 'terracotta'),
  prop('roof', 'Souk Roof South', [-1400, 288, 120], [-1000, 348, 740], 'terracotta'),
  prop('roof', 'Souk Roof North', [-1400, 288, 800], [-1000, 348, 1400], 'terracotta'),
  prop('roof', 'Pasaje Roof', [-1084, 220, -1684], [-676, 278, -1040], 'terracotta'),
  prop('roof', 'Riad Roof', [740, 300, -1580], [1460, 362, -1060], 'terracotta'),

  // Arch rings over openings (collision is in the piers/ceilings).
  prop('arch', 'Souk Arch One', [-1312, 0, 300], [-1088, 216, 344], 'terracotta'),
  prop('arch', 'Souk Arch Two', [-1312, 0, 980], [-1088, 216, 1024], 'terracotta'),
  prop('arch', 'Arco Gate', [1108, 16, 1330], [1332, 176, 1374], 'terracotta'),
  prop('arch', 'Aljibe Arch West', [-804, -32, -596], [-780, 144, -284], 'stone_wall'),

  // Balconies (slab + rails + corbels).
  prop('balcony', 'Riad Balcony', [900, 152, -1088], [1140, 176, -1020], 'wood_door', { facing: 's' }),
  prop('balcony', 'Warden Balcony', [-512, 160, -1540], [-440, 184, -1400], 'wood_door', { facing: 'e' }),
  prop('balcony', 'B Balcony', [-1010, 140, -1100], [-840, 164, -1040], 'wood_door', { facing: 's' }),

  // Decorative framed crates.
  prop('crate', 'Raider Decor Crate', [470, 96, 1540], [534, 160, 1604], 'wood_crate'),
  prop('crate', 'Terraza Decor Crate', [1010, 48, 560], [1074, 112, 624], 'wood_crate'),

  // Palms.
  prop('palm', 'Raider Palm West', [-500, 96, 1580], [-448, 256, 1632], 'terracotta'),
  prop('palm', 'Raider Palm East', [-420, 96, 1580], [-368, 256, 1632], 'terracotta'),
  prop('palm', 'Plaza Palm West', [-210, 0, 200], [-158, 160, 252], 'terracotta'),
  prop('palm', 'Plaza Palm East', [180, 0, 240], [232, 160, 292], 'terracotta'),
  prop('palm', 'Warden Palm', [360, 32, -1340], [412, 192, -1288], 'terracotta'),

  // Lamps.
  prop('lamp', 'Souk Lamp', [-1060, 0, 1140], [-1040, 96, 1160], 'metal'),
  prop('lamp', 'Plaza Lamp', [210, 0, 560], [230, 96, 580], 'metal'),
  prop('lamp', 'Mirador Lamp', [-300, 48, -760], [-280, 144, -740], 'metal'),
  prop('lamp', 'A Lamp', [1310, 64, -500], [1330, 160, -480], 'metal'),

  // Shutters / door panels (local 0..1 UV).
  prop('panel', 'Souk Shutter One', [-1360, 0, 840], [-1352, 104, 960], 'shutter'),
  prop('panel', 'Pasaje Shutter', [-780, 24, -1600], [-772, 120, -1480], 'shutter'),
];

const SPAWNS = {
  raiders: [
    { pos: vec(0, 96, 1400), yaw: 0 },
    { pos: vec(-240, 96, 1480), yaw: 0 },
    { pos: vec(-120, 96, 1590), yaw: 0 },
    { pos: vec(120, 96, 1590), yaw: 0 },
    { pos: vec(240, 96, 1480), yaw: 0 },
  ],
  wardens: [
    { pos: vec(0, 32, -1540), yaw: 180 },
    { pos: vec(-220, 32, -1500), yaw: 180 },
    { pos: vec(-120, 32, -1420), yaw: 180 },
    { pos: vec(140, 32, -1490), yaw: 180 },
    { pos: vec(220, 32, -1580), yaw: 180 },
  ],
};

const BOMBSITES = {
  a: rect(760, 1360, -1040, -500),
  b: rect(-1360, -880, -1000, -380),
};

const BUYZONES = {
  raiders: rect(-460, 460, 1330, 1680),
  wardens: rect(-380, 380, -1660, -1300),
};

// First-match callout lookup: specific rectangles first, base zones last.
const CALLOUTS = [
  ['Riad', 800, 1400, -1520, -1120],
  ['Arco', 1000, 1420, 1240, 1700],
  ['Aljibe', -664, -300, -644, 20],
  ['Escalera', -140, 140, 640, 1260],
  ['Terraza', 980, 1420, 20, 660],
  ['Mirador', -400, 480, -1080, -700],
  ['Pasaje', -1064, -696, -1640, -1060],
  ['Souk', -1400, -1000, -260, 1520],
  ['Raider Spawn', -580, 580, 1240, 1720],
  ['Warden Spawn', -500, 500, -1720, -1240],
  ['Plaza', -240, 240, -380, 640],
  ['A Site', 640, 1440, -1080, -420],
  ['B Site', -1440, -800, -1080, -260],
];

export function buildMedina() {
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
    name: 'medina',
    solids,
    props: PROPS,
    spawns: SPAWNS,
    bombsites: BOMBSITES,
    buyzones: BUYZONES,
    callouts: CALLOUTS.map(([name, x0, x1, z0, z1]) => ({ name, rect: rect(x0, x1, z0, z1) })),
  };
}

export function renderMedina() {
  return emitMap(buildMedina());
}
