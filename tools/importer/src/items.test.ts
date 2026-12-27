import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildGameData, buildGameDataFromItems, loadItemsGame, loadTuning, resolvePrefab } from './items';
import { ARMS, GEAR_IDS, GRENADE_IDS, KNIFE_IDS, KNIVES, ROSTER, WEAPON_IDS } from './roster';
import { openVPK } from './vpk';

const TUNING_PATH = resolve(import.meta.dirname, '../../../shared/data/tuning.json');

describe('parseKeyValues', () => {
  it('parses nested objects, quoted/unquoted tokens, comments and escapes', async () => {
    const { parseKeyValues } = await import('./keyvalues');
    const text = `\uFEFF// leading comment "with quotes" { }
"root"
{
    // line comment { "ignored" "yes" }
    "name"        "Web-Strike"
    unquoted      value
    "nested"
    {
        "num"     "42"
        "float"   "-1.5"
        "escaped" "say \\"hi\\" \\\\ there"
        "empty"   ""
        "inner"   { "deep" "a b c" }
    }
    "brace_in_quote" "a { b } c // not a comment"
}
"top" "level"`;
    const kv = parseKeyValues(text);
    expect(kv).toEqual({
      root: {
        name: 'Web-Strike',
        unquoted: 'value',
        nested: {
          num: '42',
          float: '-1.5',
          escaped: 'say "hi" \\ there',
          empty: '',
          inner: { deep: 'a b c' },
        },
        brace_in_quote: 'a { b } c // not a comment',
      },
      top: 'level',
    });
  });

  it('merges repeated object blocks and lets later scalar keys win', async () => {
    const { parseKeyValues } = await import('./keyvalues');
    expect(parseKeyValues('"a" { "x" "1" } "a" { "y" "2" } "a" { "x" "3" }')).toEqual({
      a: { x: '3', y: '2' },
    });
    expect(parseKeyValues('"k" "first" "k" "second"')).toEqual({ k: 'second' });
  });

  it('throws with context on unbalanced braces or unterminated strings', async () => {
    const { parseKeyValues } = await import('./keyvalues');
    expect(() => parseKeyValues('"a" { "b" "c"')).toThrow(/unexpected end|unterminated/i);
    expect(() => parseKeyValues('"a" "unterminated')).toThrow(/unterminated|end of/i);
    expect(() => parseKeyValues('} "a" "b"')).toThrow(/unexpected/i);
  });
});

describe('roster', () => {
  it('uses original Web-Strike names and ids only', () => {
    expect(WEAPON_IDS).toHaveLength(14);
    expect(GRENADE_IDS).toEqual(['frag', 'flashbang', 'smoke', 'firebomb', 'incendiary', 'charge']);
    expect(GEAR_IDS).toEqual(['vest', 'vest_helmet', 'defuse_kit']);
    expect(KNIFE_IDS).toEqual([
      'blade_butterfly', 'blade_karambit', 'blade_m9', 'blade_flip', 'blade_huntsman',
      'blade_falchion', 'blade_bowie', 'blade_stiletto', 'blade_talon', 'blade_ursus',
      'blade_navaja', 'blade_gut',
    ]);
    const names: Record<string, string> = {
      blade: 'Ranger Blade',
      sparrow: 'Sparrow',
      hush: 'Hush',
      rook: 'Rook',
      hammer: 'Hammer',
      wasp: 'Wasp',
      veil: 'Veil',
      jackal: 'Jackal',
      lynx: 'Lynx',
      marauder: 'Marauder',
      sentinel: 'Sentinel',
      wraith: 'Wraith',
      kestrel: 'Kestrel',
      titan: 'Titan',
      frag: 'Frag Grenade',
      flashbang: 'Flashbang',
      smoke: 'Smoke Grenade',
      firebomb: 'Firebomb',
      incendiary: 'Incendiary',
      charge: 'Charge',
      vest: 'Armor Vest',
      vest_helmet: 'Vest + Helmet',
      defuse_kit: 'Defuse Kit',
      blade_butterfly: 'Butterfly Blade',
      blade_karambit: 'Karambit Blade',
      blade_m9: 'M9 Blade',
      blade_flip: 'Flip Blade',
      blade_huntsman: 'Huntsman Blade',
      blade_falchion: 'Falchion Blade',
      blade_bowie: 'Bowie Blade',
      blade_stiletto: 'Stiletto Blade',
      blade_talon: 'Talon Blade',
      blade_ursus: 'Ursus Blade',
      blade_navaja: 'Navaja Blade',
      blade_gut: 'Gut Blade',
    };
    for (const id of [...WEAPON_IDS, ...GRENADE_IDS, ...GEAR_IDS]) {
      expect(ROSTER[id]?.name).toBe(names[id]);
      expect(ROSTER[id]?.id).toBe(id);
    }
    for (const id of KNIFE_IDS) {
      expect(KNIVES[id].name).toBe(names[id]);
      expect(KNIVES[id].id).toBe(id);
      expect(KNIVES[id].kind).toBe('knife');
      expect(KNIVES[id].team).toBe('both');
      expect(KNIVES[id].model.view).toBe(`/assets/local/${KNIVES[id].referenceModelBase}`);
    }
    expect(ARMS.arms_raiders.team).toBe('raiders');
    expect(ARMS.arms_wardens.team).toBe('wardens');
    for (const entry of Object.values(ARMS)) {
      expect(entry.kind).toBe('arms');
      expect(entry.referenceModelBase).toMatch(/^models\/weapons\/v_models\/arms\/[a-z0-9_]+\/v_[a-z0-9_]+$/);
      expect(entry.model.view).toBe(`/assets/local/models/weapons/${entry.referenceModelBase.split('/').pop()}`);
    }
    expect(ARMS.arms_raiders.model.view).not.toBe(ARMS.arms_wardens.model.view);
  });
});

describe('loadTuning', () => {
  it('reads hand-authored tuning with authority values from the plan', () => {
    const tuning = loadTuning(TUNING_PATH);
    expect(tuning.economy).toEqual({
      startMoney: 800,
      maxMoney: 16000,
      winReward: 3250,
      plantBonus: 800,
      lossLadder: [1400, 1900, 2400, 2900, 3400],
      buyTimeSeconds: 20,
    });
    expect(tuning.weapons.marauder).toBeDefined();
    expect(tuning.weapons.marauder?.sounds.fire).toMatch(/\.wav$/);
  });
});

const sourceDir = process.env.SOURCE_GAME_DIR;
const hasInstall = Boolean(sourceDir && sourceDir.length > 0);

describe.skipIf(!hasInstall)('items game (reference install)', () => {
  const dir = sourceDir ?? '';
  const tuning = loadTuning(TUNING_PATH);

  it('loads items_game and resolves prefab inheritance', () => {
    const items = loadItemsGame(dir);
    const prefabs = items.prefabs as Record<string, Record<string, unknown>>;
    expect(prefabs.weapon_ak47_prefab).toBeDefined();
    const ak = resolvePrefab(items, 'weapon_ak47_prefab');
    const attrs = ak.attributes as Record<string, string>;
    expect(attrs.damage).toBe('36');
    expect(attrs['max player speed']).toBe('215');
    // Inherited from the `rifle` prefab chain.
    expect(attrs['item_type_name']).toBeUndefined();
    expect(ak.item_type_name).toBe('#CSGO_Type_Rifle');
  });

  it('builds weapons.json with every gun, grenade, gear and knife id', () => {
    const data = buildGameData(dir, tuning);
    expect(Object.keys(data).sort()).toEqual(['weapons', 'gear', 'grenades', 'economy', 'knives', 'arms'].sort());
    expect(data.arms).toEqual({ raiders: ARMS.arms_raiders.model.view, wardens: ARMS.arms_wardens.model.view });
    expect(Object.keys(data.weapons).sort()).toEqual([...WEAPON_IDS].sort());
    expect(Object.keys(data.grenades).sort()).toEqual([...GRENADE_IDS].sort());
    expect(Object.keys(data.gear).sort()).toEqual([...GEAR_IDS].sort());
    expect(data.economy).toEqual(tuning.economy);
    expect(data.knives.map((knife) => knife.id)).toEqual([...KNIFE_IDS]);
    for (const knife of data.knives) {
      const entry = KNIVES[knife.id as (typeof KNIFE_IDS)[number]];
      expect(Object.keys(knife).sort(), knife.id).toEqual(['id', 'name', 'team', 'kind', 'model'].sort());
      expect(knife.name, knife.id).toBe(entry.name);
      expect(knife.team, knife.id).toBe('both');
      expect(knife.kind, knife.id).toBe('knife');
      expect(knife.model.view, knife.id).toBe(`/assets/local/${entry.referenceModelBase}`);
    }

    const weaponKeys = [
      'id', 'name', 'category', 'slot', 'team', 'price', 'damage', 'armorRatio', 'penetration',
      'range', 'rangeModifier', 'cycleTime', 'magSize', 'reserveMax', 'reloadTime', 'drawTime',
      'maxSpeed', 'killReward', 'fireModes', 'zoom', 'silencer', 'inaccuracy', 'recoil', 'model',
      'sounds',
    ].sort();
    for (const id of WEAPON_IDS) {
      const w = data.weapons[id]!;
      expect(Object.keys(w).sort(), id).toEqual(weaponKeys);
      expect(Object.keys(w.inaccuracy).sort(), id).toEqual(
        ['stand', 'crouch', 'move', 'jump', 'jumpInitial', 'land', 'fire', 'spread'].sort(),
      );
      expect(Object.keys(w.recoil).sort(), id).toEqual([
        'angle', 'angleVariance', 'magnitude', 'magnitudeVariance', 'seed', 'heatPerShot',
        'recoveryStand', 'recoveryStandFinal', 'recoveryCrouch', 'recoveryCrouchFinal',
      ].sort());
      expect(Object.keys(w.model).sort(), id).toEqual(['view', 'world', 'icon'].sort());
      expect(Object.keys(w.sounds).sort(), id).toEqual([
        'fire', 'reload', 'draw', 'clipout', 'clipin', 'bolt', 'zoomIn', 'zoomOut', 'empty',
      ].sort());
      expect(w.name, id).toBe(ROSTER[id]?.name);
      expect(w.model.view, id).toMatch(/^\/assets\/local\/models\//);
      expect(w.model.world, id).toMatch(/^\/assets\/local\/models\//);
      expect(w.model.icon, id).toBe(`/assets/local/icons/${id}.webp`);
      expect(w.sounds.fire, id).toMatch(new RegExp(`^/assets/local/sounds/${id}/fire\\.wav$`));
      for (const value of w.fireModes) expect(typeof value).toBe('string');
      expect(Array.isArray(w.zoom)).toBe(true);
      expect(typeof w.silencer).toBe('boolean');
    }
    for (const id of GRENADE_IDS) {
      const g = data.grenades[id]!;
      expect(Object.keys(g).sort(), id).toEqual(
        ['id', 'name', 'price', 'team', 'killReward', 'icon', 'model', 'spec'].sort(),
      );
      expect(Object.keys(g.spec).sort(), id).toEqual(
        ['fuseSeconds', 'radius', 'durationSeconds', 'maxDamage', 'dps', 'throwSpeed',
          'underhandSpeed', 'restitution', 'friction', 'flashMaxSeconds', 'flashMinDot'].sort(),
      );
      expect(g.name, id).toBe(ROSTER[id]?.name);
      expect(g.icon, id).toBe(`/assets/local/icons/${id}.webp`);
      expect(g.model, id).toMatch(/^\/assets\/local\/models\//);
    }
    for (const id of GEAR_IDS) {
      const g = data.gear[id]!;
      expect(Object.keys(g).sort(), id).toEqual(['id', 'name', 'price', 'team', 'icon'].sort());
      expect(g.name, id).toBe(ROSTER[id]?.name);
      expect(g.icon, id).toBe(`/assets/local/icons/${id}.webp`);
    }
  });

  it('matches the authoritative Marauder table and team rules', () => {
    const data = buildGameData(dir, tuning);
    expect(data.weapons.marauder).toMatchObject({
      id: 'marauder',
      name: 'Marauder',
      category: 'rifle',
      slot: 'primary',
      team: 'raiders',
      price: 2700,
      damage: 36,
      armorRatio: 1.55,
      penetration: 2,
      range: 8192,
      cycleTime: 0.1,
      magSize: 30,
      reserveMax: 90,
      maxSpeed: 215,
      killReward: 300,
    });
    expect(data.weapons.sentinel?.team).toBe('wardens');
    expect(data.weapons.hush?.team).toBe('wardens');
    expect(data.weapons.jackal?.team).toBe('raiders');
    expect(data.weapons.kestrel?.team).toBe('both');
    expect(data.weapons.wraith?.team).toBe('wardens');
    expect(data.grenades.firebomb?.team).toBe('raiders');
    expect(data.grenades.incendiary?.team).toBe('wardens');
    expect(data.grenades.charge?.team).toBe('raiders');
    expect(data.gear.defuse_kit?.team).toBe('wardens');
    expect(data.weapons.titan!.armorRatio).toBeGreaterThan(1);
    expect(data.weapons.hush?.silencer).toBe(true);
    expect(data.weapons.wraith?.silencer).toBe(true);
    expect(data.weapons.marauder?.silencer).toBe(false);
    expect(data.weapons.blade?.category).toBe('melee');
    expect(data.weapons.blade?.slot).toBe('melee');
    expect(data.weapons.blade?.team).toBe('both');
  });

  it('every roster/tuning model, icon and sound exists in the VPK', () => {
    const vpk = openVPK(join(dir, 'pak01_dir.vpk'));
    for (const id of WEAPON_IDS) {
      const entry = ROSTER[id]!;
      expect(vpk.find(`${entry.viewModel}.mdl`), `${id} viewmodel`).toBeDefined();
      expect(vpk.find(`${entry.worldModel}.mdl`), `${id} worldmodel`).toBeDefined();
      expect(vpk.find(entry.icon), `${id} icon`).toBeDefined();
      const sounds = tuning.weapons[id]?.sounds;
      expect(sounds, `${id} tuning sounds`).toBeDefined();
      for (const [name, path] of Object.entries(sounds ?? {})) {
        if (!path) continue;
        expect(vpk.find(path), `${id} sound ${name}: ${path}`).toBeDefined();
      }
    }
    for (const id of GRENADE_IDS) {
      const entry = ROSTER[id]!;
      expect(vpk.find(`${entry.model}.mdl`), `${id} model`).toBeDefined();
      expect(vpk.find(entry.icon), `${id} icon`).toBeDefined();
    }
    for (const id of GEAR_IDS) {
      expect(vpk.find(ROSTER[id]!.icon), `${id} icon`).toBeDefined();
    }
    for (const id of KNIFE_IDS) {
      const entry = KNIVES[id];
      expect(entry.model.view, id).toBe(`/assets/local/${entry.referenceModelBase}`);
      expect(vpk.find(`${entry.referenceModelBase}.mdl`), `${id} reference mdl`).toBeDefined();
    }
  });

  it('map material VMTs in tuning exist in the VPK with a base VTF', () => {
    const vpk = openVPK(join(dir, 'pak01_dir.vpk'));
    const mats = tuning.mapMaterials ?? {};
    expect(Object.keys(mats).sort()).toEqual([
      'awning', 'cobble_floor', 'dark_stone', 'metal', 'plaster_wall', 'sand_floor',
      'sand_wall', 'shutter', 'stone_wall', 'terracotta', 'wood_crate', 'wood_door',
    ]);
    for (const [key, vmtPath] of Object.entries(mats)) {
      const vmt = vpk.find(vmtPath);
      expect(vmt, `${key} VMT ${vmtPath}`).toBeDefined();
      const text = vpk.read(vmt!).toString('latin1');
      const match = /\$basetexture"?\s+"?([^"\r\n]+)"?/i.exec(text);
      expect(match, `${key} $basetexture`).not.toBeNull();
      const base = (match![1] ?? '').trim().replace(/\\/g, '/').toLowerCase();
      const vtf = (base.startsWith('materials/') ? base : `materials/${base}`) + '.vtf';
      expect(vpk.find(vtf), `${key} base VTF ${vtf}`).toBeDefined();
    }
  });

  it('throws naming the weapon and attribute when a prefab attribute is missing', () => {
    const items = loadItemsGame(dir);
    const clone = structuredClone(items);
    const prefabs = clone.prefabs as Record<string, { attributes?: Record<string, string> }>;
    // "recoil seed" is not defaulted by any base prefab, so deleting it leaves a real gap.
    delete prefabs.weapon_ak47_prefab?.attributes?.['recoil seed'];
    expect(() => buildGameDataFromItems(clone, tuning)).toThrow(/marauder.*recoil seed/i);
  });

  it('throws naming the weapon and attribute when a base-provided attribute is removed everywhere', () => {
    const items = loadItemsGame(dir);
    const clone = structuredClone(items);
    const prefabs = clone.prefabs as Record<string, { attributes?: Record<string, string> }>;
    delete prefabs.weapon_ak47_prefab?.attributes?.damage;
    delete prefabs.statted_item_base?.attributes?.damage;
    expect(() => buildGameDataFromItems(clone, tuning)).toThrow(/marauder.*damage/i);
  });

  it('throws naming the weapon and tuning field when tuning is incomplete', () => {
    const items = loadItemsGame(dir);
    const badTuning = structuredClone(tuning);
    const marauder = badTuning.weapons.marauder!;
    delete (marauder as { reloadTime?: number }).reloadTime;
    expect(() => buildGameDataFromItems(items, badTuning)).toThrow(/marauder.*reloadTime/);
  });

  it('rejects a team mismatch between the prefab and the spec table', () => {
    const items = loadItemsGame(dir);
    const clone = structuredClone(items);
    const prefabs = clone.prefabs as Record<string, { used_by_classes?: Record<string, string> }>;
    prefabs.weapon_ak47_prefab!.used_by_classes = { 'counter-terrorists': '1' };
    expect(() => buildGameDataFromItems(clone, tuning)).toThrow(/marauder.*team/i);
  });
});

describe('items_game without install', () => {
  it('readFileSync sanity for the tuning path', () => {
    expect(JSON.parse(readFileSync(TUNING_PATH, 'utf8'))).toHaveProperty('weapons');
  });
});
