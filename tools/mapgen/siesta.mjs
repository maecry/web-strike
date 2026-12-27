// siesta v2 — original multi-tier desert market town map for Web-Strike.
// Coordinates are Source/Hammer units: x east, y up, z south (datum y = 0 is
// Mid Plaza). Layout and elevation tiers are original; the elevation/cover
// budget was informed by measured CS2/CS:GO reference maps (see
// shared/map/README.md), with no Valve names, assets or callouts used here.
import { boundaryWalls, boxSolid, emitMap, FLOOR_PAD, prop, rampSolid, rect, vec } from './lib.mjs';

const FLOOR_THICK = 64;
const BOUNDS = { bx0: -2048, bx1: 2048, bz0: -2176, bz1: 2048 };

// Walkable floors: [id, x0, x1, z0, z1, topY, material, name]
const FLOORS = [
  ['floor_raider_spawn', -850, 850, 1300, 1900, 64, 'cobble_floor', 'Raider Spawn'],
  ['floor_b_doors', -1300, -500, 800, 1000, 16, 'cobble_floor', 'B Doors'],
  ['floor_bazaar_south', -1300, -800, 200, 800, 24, 'cobble_floor', 'Bazaar South'],
  ['floor_bazaar_north', -1450, -1120, -550, 0, 32, 'cobble_floor', 'Bazaar North'],
  ['floor_b_site', -1600, -800, -1450, -550, 40, 'cobble_floor', 'B Site'],
  ['floor_market', -1000, -500, -1750, -1450, 48, 'cobble_floor', 'Market'],
  ['floor_b_connector', -1000, -700, -650, -350, 24, 'dark_stone', 'B Connector'],
  ['floor_b_link', -600, -400, -600, -350, 8, 'dark_stone', 'B Link'],
  ['floor_mid_north', -300, 300, -1050, -350, 16, 'sand_floor', 'Mid North'],
  ['floor_window_room', -100, 350, -1400, -1050, 32, 'cobble_floor', 'Window Room'],
  ['floor_mid_plaza', -300, 300, -100, 550, 0, 'sand_floor', 'Mid Plaza'],
  ['floor_mid_doors', -250, 250, 700, 1000, 24, 'sand_floor', 'Mid Doors'],
  ['floor_long_doors', 400, 1300, 850, 1000, 16, 'cobble_floor', 'Long Doors'],
  ['floor_rambla_south', 900, 1300, 600, 650, 0, 'sand_floor', 'Rambla South'],
  ['floor_pit', 900, 1300, 160, 360, -48, 'dark_stone', 'Pit'],
  ['floor_rambla_north', 900, 1300, -400, -40, 0, 'sand_floor', 'Rambla North'],
  ['floor_a_plateau', 700, 1500, -1450, -800, 96, 'sand_floor', 'A Plateau'],
  ['floor_a_terrace', 1000, 1460, -1466, -1300, 120, 'cobble_floor', 'A Back Terrace'],
  ['floor_catwalk_south', 300, 900, -200, 50, 0, 'sand_floor', 'Catwalk South'],
  ['floor_catwalk_landing', 560, 920, -600, -400, 48, 'cobble_floor', 'Catwalk Landing'],
  ['floor_warden_spawn', -500, 500, -1900, -1550, 48, 'cobble_floor', 'Warden Spawn'],
  ['floor_ticket_arcade', 500, 960, -1900, -1750, 48, 'cobble_floor', 'Ticket Arcade'],
];

// Ramps: [id, x0, x1, z0, z1, axis, yAtMinEdge, yAtMaxEdge, material, name]
// yAtMinEdge applies at min(axis), yAtMaxEdge at max(axis).
const RAMPS = [
  ['ramp_raider_bdoors', -850, -400, 1000, 1300, 'z', 16, 64, 'cobble_floor', 'Raider to B Doors Ramp'],
  ['ramp_raider_middoors', -200, 200, 1000, 1300, 'z', 24, 64, 'sand_floor', 'Raider to Mid Doors Ramp'],
  ['ramp_raider_longdoors', 450, 850, 1000, 1300, 'z', 16, 64, 'cobble_floor', 'Raider to Long Doors Ramp'],
  ['ramp_longdoors_rambla', 900, 1300, 650, 850, 'z', 0, 16, 'cobble_floor', 'Long Doors to Rambla Ramp'],
  ['ramp_pit_south', 900, 1300, 360, 600, 'z', -48, 0, 'cobble_floor', 'Pit South Ramp'],
  ['ramp_pit_north', 900, 1300, -40, 160, 'z', 0, -48, 'cobble_floor', 'Pit North Ramp'],
  ['ramp_rambla_a', 900, 1300, -800, -400, 'z', 96, 0, 'sand_floor', 'Rambla to A Ramp'],
  ['ramp_mid_doors', -250, 250, 550, 700, 'z', 0, 24, 'sand_floor', 'Mid Doors Ramp'],
  ['ramp_mid_north', -250, 250, -350, -100, 'z', 16, 0, 'sand_floor', 'Mid North Ramp'],
  ['ramp_window_warden', 60, 240, -1550, -1400, 'z', 48, 32, 'cobble_floor', 'Window to Warden Ramp'],
  ['ramp_ticket', 700, 960, -1750, -1450, 'z', 48, 96, 'cobble_floor', 'Ticket Ramp'],
  ['ramp_catwalk_lower', 640, 840, -400, -200, 'z', 48, 0, 'sand_floor', 'Catwalk Lower Ramp'],
  ['ramp_catwalk_upper', 640, 840, -800, -600, 'z', 96, 48, 'cobble_floor', 'Catwalk Upper Ramp'],
  ['ramp_bazaar_bend', -1300, -1120, 0, 200, 'z', 32, 24, 'cobble_floor', 'Bazaar Bend Ramp'],
  ['ramp_market_b', -1000, -800, -1450, -1250, 'z', 48, 40, 'cobble_floor', 'Market to B Ramp'],
  ['ramp_b_connector_b', -1000, -800, -650, -400, 'z', 40, 24, 'dark_stone', 'B Connector Ramp'],
  ['ramp_b_link_w', -700, -600, -600, -350, 'x', 24, 8, 'dark_stone', 'B Link West Ramp'],
  ['ramp_b_link_e', -400, -300, -600, -350, 'x', 8, 16, 'dark_stone', 'B Link East Ramp'],
];

// Zone wall styling (first match wins). Wall centres are offset ~64 u from the court edges.
function wallStyle(cx, cz) {
  if (cx > 600 && cz > -1600) return { material: 'stone_wall', top: 400 }; // A Site
  if (cz <= -1470 && cx > 440) return { material: 'terracotta', top: 300 }; // Ticket arcade
  if (cz <= -1440 && cx > -440) return { material: 'stone_wall', top: 320 }; // Warden Spawn
  if (cz <= -1380 && cx > -1120 && cx <= -440) return { material: 'plaster_wall', top: 276 }; // Market
  if (cz <= -620 && cx <= -440) {
    return cz > -1080 ? { material: 'plaster_wall', top: 272 } : { material: 'dark_stone', top: 300 }; // B Site
  }
  if (cz < 900 && cx < -1000) {
    return cz >= 150 ? { material: 'terracotta', top: 256 } : { material: 'stone_wall', top: 244 }; // Bazaar
  }
  if (cz >= 1260) return { material: 'stone_wall', top: 336 }; // Raider Spawn
  if (cx > 900) return { material: 'stone_wall', top: 300 }; // Long / Rambla east
  if (cz < -340) return { material: 'plaster_wall', top: 288 }; // Mid North / Window
  return { material: 'sand_wall', top: 300 }; // Mid Plaza / halls
}

// Manual collidable boxes (ceilings, frames, platforms, steps, cover, poster props with collision):
// [id, x0, x1, z0, z1, y0, y1, material, name, opts?]
const MANUAL = [
  // Raider Spawn terrace: portico, ticket booth, balustrades.
  ['ceiling_raider_portico', -480, 480, 1360, 1580, 264, 330, 'plaster_wall', 'Raider Portico Ceiling'],
  ['raider_portico_col_sw', -460, -420, 1380, 1420, 64, 264, 'stone_wall', 'Raider Portico Column SW'],
  ['raider_portico_col_se', 420, 460, 1380, 1420, 64, 264, 'stone_wall', 'Raider Portico Column SE'],
  ['raider_portico_col_nw', -460, -420, 1520, 1560, 64, 264, 'stone_wall', 'Raider Portico Column NW'],
  ['raider_portico_col_ne', 420, 460, 1520, 1560, 64, 264, 'stone_wall', 'Raider Portico Column NE'],
  ['raider_ticket_booth', 560, 700, 1600, 1720, 64, 184, 'wood_crate', 'Raider Ticket Booth'],
  ['raider_balustrade_w', -700, -350, 1850, 1878, 64, 96, 'terracotta', 'Raider Balustrade West'],
  ['raider_balustrade_e', 350, 700, 1850, 1878, 64, 96, 'terracotta', 'Raider Balustrade East'],

  // Warden Spawn plateau portico.
  ['ceiling_warden_portico', -480, 480, -1880, -1620, 248, 320, 'stone_wall', 'Warden Portico Ceiling'],
  ['warden_portico_col_sw', -460, -420, -1700, -1660, 48, 248, 'stone_wall', 'Warden Portico Column West'],
  ['warden_portico_col_se', 420, 460, -1700, -1660, 48, 248, 'stone_wall', 'Warden Portico Column East'],

  // Window room: penetrable plaster window wall (sill + header + side walls), door lintel, ceiling.
  ['window_wall_west', -100, 60, -1074, -1050, 16, 300, 'plaster_wall', 'Window Wall West', { penetrable: true, thickness: 24 }],
  ['window_wall_east', 240, 358, -1074, -1050, 16, 300, 'plaster_wall', 'Window Wall East', { penetrable: true, thickness: 24 }],
  ['window_sill', 60, 240, -1074, -1050, 16, 112, 'plaster_wall', 'Window Sill', { penetrable: true, thickness: 24 }],
  ['window_header', 60, 240, -1074, -1050, 220, 300, 'plaster_wall', 'Window Header', { penetrable: true, thickness: 24 }],
  ['window_door_lintel', 48, 252, -1430, -1402, 180, 260, 'plaster_wall', 'Window Door Lintel'],
  ['window_ceiling', -120, 370, -1420, -1074, 232, 300, 'plaster_wall', 'Window Ceiling'],

  // Mid Doors: two 100 u-gap wooden leaves under a stone lintel.
  ['mid_door_post_w', -272, -244, 818, 858, 24, 160, 'stone_wall', 'Mid Door Post West'],
  ['mid_door_post_e', 244, 272, 818, 858, 24, 160, 'stone_wall', 'Mid Door Post East'],
  ['mid_door_west', -258, -50, 830, 846, 24, 160, 'wood_door', 'Mid Door West', { penetrable: true, thickness: 16 }],
  ['mid_door_east', 50, 258, 830, 846, 24, 160, 'wood_door', 'Mid Door East', { penetrable: true, thickness: 16 }],
  ['mid_doors_lintel', -272, 272, 814, 862, 160, 232, 'stone_wall', 'Mid Doors Lintel'],

  // Bazaar arches (colliding piers; the ring/keystone are decorative props).
  ['bazaar_arch_one_west', -1308, -1150, 600, 640, 24, 232, 'stone_wall', 'Bazaar Arch One West'],
  ['bazaar_arch_one_east', -950, -784, 600, 640, 24, 232, 'stone_wall', 'Bazaar Arch One East'],
  ['bazaar_arch_two_west', -1456, -1385, -260, -220, 32, 232, 'stone_wall', 'Bazaar Arch Two West'],
  ['bazaar_arch_two_east', -1185, -1104, -260, -220, 32, 232, 'stone_wall', 'Bazaar Arch Two East'],

  // B Site courtyard: well kerb, raised platform with 3 × 8 u steps, parapet/rails, cover.
  ['b_well', -1270, -1090, -1110, -930, 40, 56, 'stone_wall', 'Well'],
  ['b_platform', -1600, -1400, -1160, -820, 0, 64, 'cobble_floor', 'B Platform'],
  ['b_platform_step1', -1370, -1340, -1040, -960, 40, 48, 'cobble_floor', 'B Platform Step 1'],
  ['b_platform_step2', -1400, -1370, -1040, -960, 40, 56, 'cobble_floor', 'B Platform Step 2'],
  ['b_platform_parapet_n', -1600, -1400, -1160, -1140, 64, 96, 'terracotta', 'B Platform Parapet North'],
  ['b_platform_parapet_s', -1600, -1400, -840, -820, 64, 96, 'terracotta', 'B Platform Parapet South'],
  ['b_platform_rail_n', -1420, -1400, -1140, -1040, 64, 96, 'terracotta', 'B Platform Rail North'],
  ['b_platform_rail_s', -1420, -1400, -960, -840, 64, 96, 'terracotta', 'B Platform Rail South'],
  ['b_platform_crate_a', -1580, -1510, -1120, -1050, 64, 128, 'wood_crate', 'B Platform Crate A'],
  ['b_platform_crate_b', -1570, -1500, -950, -880, 64, 128, 'wood_crate', 'B Platform Crate B'],
  ['b_stone_block', -1140, -1070, -1400, -1330, 40, 104, 'stone_wall', 'B Stone Block'],
  ['b_crate_a', -900, -820, -1000, -920, 40, 104, 'wood_crate', 'B Crate A'],
  ['b_crate_b', -860, -800, -780, -720, 40, 104, 'wood_crate', 'B Crate B'],
  ['b_stall_counter', -1520, -1440, -780, -720, 40, 96, 'wood_crate', 'B Stall Counter'],
  ['b_crate_wellside', -1080, -1010, -900, -830, 40, 96, 'wood_crate', 'B Crate Wellside'],

  // B Link covered underpass ceiling + crate; B Connector/Market cover.
  ['ceiling_b_link', -760, -280, -632, -318, 160, 240, 'dark_stone', 'B Link Ceiling'],
  ['b_link_crate', -560, -500, -440, -380, 8, 72, 'wood_crate', 'B Link Crate'],
  ['market_stall_a', -1000, -944, -1700, -1620, 48, 112, 'wood_crate', 'Market Stall A'],
  ['market_stall_b', -1000, -944, -1560, -1480, 48, 112, 'wood_crate', 'Market Stall B'],

  // Long Doors gatehouse: covered hall, gate lintel, open shutter leaves, corner stall.
  ['ceiling_long_gatehouse', 380, 1320, 840, 1010, 216, 280, 'terracotta', 'Long Gatehouse Ceiling'],
  ['long_gate_lintel', 890, 1310, 816, 856, 152, 216, 'stone_wall', 'Long Gate Lintel'],
  ['long_gate_shutter_w', 898, 918, 750, 850, 0, 152, 'shutter', 'Long Gate Shutter West'],
  ['long_gate_shutter_e', 1282, 1302, 750, 850, 0, 152, 'shutter', 'Long Gate Shutter East'],
  ['rambla_stall', 1230, 1304, -180, -100, 0, 56, 'wood_crate', 'Rambla Stall'],

  // Rambla / Pit cover.
  ['rambla_cart', 1150, 1270, -380, -250, 0, 72, 'metal', 'Rambla Cart'],
  ['rambla_crate_a', 870, 930, -340, -280, 0, 64, 'wood_crate', 'Rambla Crate A'],
  ['rambla_crate_b', 1200, 1260, 600, 652, 0, 64, 'wood_crate', 'Rambla Crate B'],
  ['pit_crate', 1180, 1240, 210, 270, -48, 16, 'wood_crate', 'Pit Crate'],
  ['pit_low_crate', 920, 980, 170, 230, -48, -16, 'wood_crate', 'Pit Low Crate'],

  // A Site plateau: back terrace (+120) with 3 × 8 u steps and balustrades, plinth crates, Firebox, cover.
  ['a_terrace_step1', 1080, 1360, -1240, -1210, 96, 104, 'stone_wall', 'A Terrace Step 1'],
  ['a_terrace_step2', 1080, 1360, -1300, -1240, 96, 112, 'stone_wall', 'A Terrace Step 2'],
  ['a_terrace_balustrade_w', 1000, 1024, -1466, -1300, 120, 152, 'terracotta', 'A Terrace Balustrade West'],
  ['a_terrace_balustrade_e', 1436, 1460, -1466, -1300, 120, 152, 'terracotta', 'A Terrace Balustrade East'],
  ['a_terrace_crate', 1160, 1230, -1420, -1350, 120, 184, 'wood_crate', 'A Terrace Crate'],
  ['center_crates_plinth', 980, 1220, -1150, -960, 96, 120, 'stone_wall', 'Center Crates Plinth'],
  ['center_crate_a', 1020, 1100, -1120, -1040, 120, 184, 'wood_crate', 'Center Crate A'],
  ['center_crate_b', 1120, 1190, -1100, -1030, 120, 184, 'wood_crate', 'Center Crate B'],
  ['a_firebox', 1380, 1470, -1120, -1030, 96, 156, 'metal', 'Firebox'],
  ['a_crate_west', 740, 820, -1060, -980, 96, 160, 'wood_crate', 'A Crate West'],
  ['a_stone_cover', 1320, 1400, -900, -820, 96, 160, 'stone_wall', 'A Stone Cover'],
  ['a_sandbags', 900, 960, -1200, -1080, 96, 140, 'sand_wall', 'A Sandbags'],

  // Catwalk two-stage terraced walkway: roofed landing, posts, crates.
  ['ceiling_catwalk_arcade', 548, 932, -620, -380, 268, 340, 'terracotta', 'Catwalk Arcade Ceiling'],
  ['catwalk_post_sw', 568, 608, -600, -560, 48, 268, 'stone_wall', 'Catwalk Post SW'],
  ['catwalk_post_se', 872, 912, -600, -560, 48, 268, 'stone_wall', 'Catwalk Post SE'],
  ['catwalk_post_nw', 568, 608, -440, -400, 48, 268, 'stone_wall', 'Catwalk Post NW'],
  ['catwalk_post_ne', 872, 912, -440, -400, 48, 268, 'stone_wall', 'Catwalk Post NE'],
  ['catwalk_crate_a', 600, 640, -520, -470, 48, 112, 'wood_crate', 'Catwalk Crate A'],
  ['catwalk_crate_b', 840, 880, -520, -470, 48, 112, 'wood_crate', 'Catwalk Crate B'],

  // Ticket covered arcade ceiling + crate.
  ['ceiling_ticket_arcade', 480, 980, -1920, -1740, 248, 320, 'terracotta', 'Ticket Arcade Ceiling'],
  ['ticket_crate', 880, 940, -1840, -1780, 48, 112, 'wood_crate', 'Ticket Crate'],

  // Mid Plaza: two-tier Xbox crate stack, low crate; Mid North crate.
  ['mid_xbox_low', -160, -80, 80, 160, 0, 64, 'wood_crate', 'Xbox Crate Low'],
  ['mid_xbox_high', -148, -92, 92, 148, 64, 120, 'wood_crate', 'Xbox Crate High'],
  ['mid_low_crate', 150, 210, 330, 390, 0, 40, 'wood_crate', 'Mid Low Crate'],
  ['mid_north_crate', -280, -220, -820, -760, 16, 80, 'wood_crate', 'Mid North Crate'],
];

// Decorative props (never collide). kind: awning | roof | arch | balcony | crate | palm | lamp | panel | well.
// min/max are [x, y, z]; facing/floor are hints for the mesh builders.
const PROPS = [
  // Awnings (sloped cloth + valance + metal poles).
  prop('awning', 'Bazaar Awning One', [-1308, 140, 650], [-1140, 180, 790], 'awning', { facing: 'e', floor: 24 }),
  prop('awning', 'Bazaar Awning Two', [-1308, 140, 380], [-1140, 180, 540], 'awning', { facing: 'e', floor: 24 }),
  prop('awning', 'Bazaar Awning Three', [-960, 144, 380], [-784, 184, 540], 'awning', { facing: 'w', floor: 24 }),
  prop('awning', 'Bazaar Awning North', [-1456, 150, -500], [-1310, 190, -330], 'awning', { facing: 'e', floor: 32 }),
  prop('awning', 'Market Awning One', [-1008, 160, -1720], [-858, 196, -1620], 'awning', { facing: 'e', floor: 48 }),
  prop('awning', 'Market Awning Two', [-1008, 160, -1600], [-858, 196, -1500], 'awning', { facing: 'e', floor: 48 }),
  prop('awning', 'Market Awning Three', [-800, 160, -1760], [-680, 196, -1620], 'awning', { facing: 's', floor: 48 }),
  prop('awning', 'Window Awning', [52, 196, -1050], [248, 228, -960], 'awning', { facing: 's', floor: 16 }),
  prop('awning', 'A Awning One', [1380, 230, -1220], [1504, 266, -1040], 'awning', { facing: 'w', floor: 96 }),
  prop('awning', 'A Awning Two', [688, 230, -1330], [830, 266, -1170], 'awning', { facing: 'e', floor: 96 }),
  prop('awning', 'Rambla Stall Awning', [1180, 84, -200], [1304, 118, -90], 'awning', { facing: 'w', floor: 0 }),
  prop('awning', 'B Site Awning', [-960, 150, -860], [-800, 186, -700], 'awning', { facing: 'w', floor: 40 }),

  // Hip roofs above covered halls / stalls.
  prop('roof', 'Warden Portico Roof', [-500, 320, -1908], [500, 384, -1592], 'terracotta'),
  prop('roof', 'Ticket Arcade Roof', [472, 320, -1936], [988, 378, -1722], 'terracotta'),
  prop('roof', 'Catwalk Arcade Roof', [534, 340, -634], [946, 398, -366], 'terracotta'),
  prop('roof', 'Long Gatehouse Roof', [380, 280, 840], [1320, 344, 1010], 'terracotta'),
  prop('roof', 'Window Roof', [-122, 300, -1430], [372, 352, -1064], 'terracotta'),
  prop('roof', 'Market Stall Roof', [-1012, 206, -1726], [-840, 252, -1590], 'terracotta'),

  // Arch rings / keystones over openings (collision is the piers/lintel solids).
  prop('arch', 'Bazaar Arch One', [-1150, 24, 600], [-950, 232, 640], 'terracotta'),
  prop('arch', 'Bazaar Arch Two', [-1385, 32, -260], [-1185, 232, -220], 'terracotta'),
  prop('arch', 'B Link Arch West', [-746, 24, -604], [-714, 160, -346], 'terracotta'),
  prop('arch', 'B Link Arch East', [-318, 16, -604], [-286, 156, -346], 'terracotta'),
  prop('arch', 'B Link South Arch', [-1004, 40, -694], [-796, 220, -650], 'terracotta'),
  prop('arch', 'A Catwalk Arch', [628, 96, -824], [852, 300, -784], 'terracotta'),

  // Balconies (slab + posts + rail + brackets).
  prop('balcony', 'A Back Balcony', [1080, 152, -1466], [1340, 178, -1392], 'wood_door', { facing: 's' }),
  prop('balcony', 'Warden Balcony One', [-512, 190, -1740], [-436, 214, -1620], 'wood_door', { facing: 'e' }),
  prop('balcony', 'Warden Balcony Two', [432, 190, -1830], [512, 214, -1710], 'wood_door', { facing: 'w' }),
  prop('balcony', 'Market Balcony', [-1008, 204, -1600], [-930, 228, -1500], 'wood_door', { facing: 'e' }),

  // Palms in terracotta pots.
  prop('palm', 'Raider Palm One', [-786, 64, 1494], [-734, 224, 1546], 'terracotta'),
  prop('palm', 'Raider Palm Two', [734, 64, 1494], [786, 224, 1546], 'terracotta'),
  prop('palm', 'Mid Palm One', [222, 0, 404], [274, 160, 456], 'terracotta'),
  prop('palm', 'Mid Palm Two', [-274, 0, 404], [-222, 160, 456], 'terracotta'),
  prop('palm', 'Warden Palm', [374, 48, -1626], [426, 208, -1574], 'terracotta'),
  prop('palm', 'A Terrace Palm', [1364, 120, -1436], [1416, 280, -1384], 'terracotta'),

  // Lamp posts.
  prop('lamp', 'Mid Doors Lamp West', [-242, 24, 780], [-222, 120, 800], 'metal'),
  prop('lamp', 'Mid Doors Lamp East', [222, 24, 780], [242, 120, 800], 'metal'),
  prop('lamp', 'Bazaar Lamp', [-840, 24, 760], [-820, 120, 780], 'metal'),
  prop('lamp', 'Market Lamp', [-540, 48, -1690], [-520, 144, -1670], 'metal'),
  prop('lamp', 'Warden Lamp', [-370, 48, -1610], [-350, 144, -1590], 'metal'),
  prop('lamp', 'A Lamp', [1230, 96, -950], [1250, 192, -930], 'metal'),

  // Decorative non-colliding crates.
  prop('crate', 'Raider Decor Crate', [-672, 64, 1728], [-608, 128, 1792], 'wood_crate'),
  prop('crate', 'A Terrace Decor Crate', [1300, 120, -1420], [1364, 184, -1356], 'wood_crate'),
  prop('crate', 'Bazaar Decor Crate', [-840, 24, 700], [-784, 80, 756], 'wood_crate'),

  // Wall shutters / door panels (local 0..1 UV).
  prop('panel', 'Bazaar Shutter One', [-1308, 24, 210], [-1300, 120, 350], 'shutter'),
  prop('panel', 'Bazaar Shutter Two', [-792, 24, 650], [-784, 120, 790], 'shutter'),
  prop('panel', 'Bazaar Shutter Three', [-1456, 32, -500], [-1448, 128, -360], 'shutter'),
  prop('panel', 'Market Shutter One', [-840, 48, -1760], [-700, 144, -1752], 'shutter'),
  prop('panel', 'Ticket Shutter One', [540, 56, -1904], [640, 150, -1896], 'shutter'),
  prop('panel', 'Ticket Shutter Two', [780, 56, -1904], [880, 150, -1896], 'shutter'),

  // Well rim/basin overlay on top of the colliding kerb solid.
  prop('well', 'Well Basin', [-1270, 40, -1110], [-1090, 56, -930], 'stone_wall'),
];

const SPAWNS = {
  raiders: [
    { pos: vec(-100, 64, 1360), yaw: 0 },
    { pos: vec(-240, 64, 1420), yaw: 0 },
    { pos: vec(-20, 64, 1460), yaw: 0 },
    { pos: vec(80, 64, 1420), yaw: 0 },
    { pos: vec(240, 64, 1400), yaw: 0 },
  ],
  wardens: [
    { pos: vec(100, 48, -1770), yaw: 180 },
    { pos: vec(-140, 48, -1700), yaw: 180 },
    { pos: vec(-20, 48, -1760), yaw: 180 },
    { pos: vec(-220, 48, -1820), yaw: 180 },
    { pos: vec(220, 48, -1690), yaw: 180 },
  ],
};

const BOMBSITES = {
  a: rect(900, 1400, -1400, -880),
  b: rect(-1500, -900, -1400, -800),
};

const BUYZONES = {
  raiders: rect(-450, 450, 1300, 1860),
  wardens: rect(-450, 450, -1880, -1570),
};

// First-match callout lookup: specific rectangles first, base zones last.
const CALLOUTS = [
  ['Center Crates', 900, 1300, -1200, -900],
  ['Firebox', 1360, 1490, -1140, -1010],
  ['Back Terrace', 1000, 1460, -1466, -1300],
  ['Well', -1270, -1090, -1110, -930],
  ['Long Doors', 390, 1310, 840, 1010],
  ['Window', -100, 350, -1400, -1050],
  ['Ticket', 440, 990, -1920, -1471],
  ['Market', -1010, -490, -1760, -1450],
  ['B Doors', -1310, -490, 790, 1010],
  ['Mid North', -310, 310, -1060, -340],
  ['Raider Spawn', -852, 852, 1290, 1904],
  ['Warden Spawn', -512, 512, -1908, -1545],
  ['Mid Doors', -270, 270, 540, 1010],
  ['Mid Plaza', -308, 308, -108, 540],
  ['A Site', 700, 1500, -1470, -800],
  ['B Site', -1608, -800, -1450, -550],
  ['B Link', -1010, -290, -650, -340],
  ['Catwalk', 300, 985, -805, -90],
  ['Bazaar', -1460, -784, -549, 1010],
  ['Rambla', 890, 1310, -410, 1250],
];

export function buildSiesta() {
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
    name: 'siesta',
    solids,
    props: PROPS,
    spawns: SPAWNS,
    bombsites: BOMBSITES,
    buyzones: BUYZONES,
    callouts: CALLOUTS.map(([name, x0, x1, z0, z1]) => ({ name, rect: rect(x0, x1, z0, z1) })),
  };
}

export function renderSiesta() {
  return emitMap(buildSiesta());
}
