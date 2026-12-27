import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseKeyValues, type KVObject, type KVValue } from './keyvalues';
import {
  ARMS,
  GEAR_IDS,
  GRENADE_IDS,
  KNIFE_IDS,
  KNIVES,
  ROSTER,
  WEAPON_IDS,
  type ItemRosterEntry,
  type Team,
  type WeaponCategory,
  type WeaponRosterEntry,
  type WeaponSlot,
} from './roster';

export interface Economy {
  startMoney: number;
  maxMoney: number;
  winReward: number;
  plantBonus: number;
  lossLadder: number[];
  buyTimeSeconds: number;
}

export const SOUND_NAMES = ['fire', 'reload', 'draw', 'clipout', 'clipin', 'bolt', 'zoomIn', 'zoomOut', 'empty'] as const;
export type SoundName = (typeof SOUND_NAMES)[number];

export interface ZoomLevel {
  fov: number;
  time: number;
}

export interface WeaponTuning {
  reloadTime: number;
  drawTime: number;
  killReward: number;
  fireModes: string[];
  zoom: ZoomLevel[];
  silencer: boolean;
  /** Fallback when the prefab omits `range modifier`. */
  rangeModifier?: number;
  sounds: Record<SoundName, string>;
}

export const GRENADE_SPEC_FIELDS = [
  'fuseSeconds',
  'radius',
  'durationSeconds',
  'maxDamage',
  'dps',
  'throwSpeed',
  'underhandSpeed',
  'restitution',
  'friction',
  'flashMaxSeconds',
  'flashMinDot',
] as const;

export type GrenadeSpec = Record<(typeof GRENADE_SPEC_FIELDS)[number], number>;

export interface GrenadeTuning {
  killReward: number;
  spec: GrenadeSpec;
}

export interface Tuning {
  economy: Economy;
  weapons: Record<string, WeaponTuning>;
  grenades: Record<string, GrenadeTuning>;
  /** Map material key -> reference VMT path (consumed by the Task 5 media stage). */
  mapMaterials?: Record<string, string>;
  /** SFX key -> reference WAV path in the VPK (consumed by the Task 16 media stage). */
  sfx?: Record<string, string>;
}

export interface Inaccuracy {
  stand: number;
  crouch: number;
  move: number;
  jump: number;
  jumpInitial: number;
  land: number;
  fire: number;
  spread: number;
}

export interface Recoil {
  angle: number;
  angleVariance: number;
  magnitude: number;
  magnitudeVariance: number;
  seed: number;
  heatPerShot: number;
  recoveryStand: number;
  recoveryStandFinal: number;
  recoveryCrouch: number;
  recoveryCrouchFinal: number;
}

export interface WeaponData {
  id: string;
  name: string;
  category: WeaponCategory;
  slot: WeaponSlot;
  team: Team;
  price: number;
  damage: number;
  armorRatio: number;
  penetration: number;
  range: number;
  rangeModifier: number;
  cycleTime: number;
  magSize: number;
  reserveMax: number;
  reloadTime: number;
  drawTime: number;
  maxSpeed: number;
  killReward: number;
  fireModes: string[];
  zoom: ZoomLevel[];
  silencer: boolean;
  inaccuracy: Inaccuracy;
  recoil: Recoil;
  model: { view: string; world: string; icon: string };
  sounds: Record<SoundName, string>;
}

export interface GearData {
  id: string;
  name: string;
  price: number;
  team: Team;
  icon: string;
}

export interface GrenadeData {
  id: string;
  name: string;
  price: number;
  team: Team;
  killReward: number;
  icon: string;
  model: string;
  spec: GrenadeSpec;
}

export interface KnifeData {
  id: string;
  name: string;
  team: Team;
  kind: 'knife';
  model: { view: string };
}

export interface GameData {
  weapons: Record<string, WeaponData>;
  gear: Record<string, GearData>;
  grenades: Record<string, GrenadeData>;
  economy: Economy;
  knives: KnifeData[];
  /** First-person arm model URL base per team, bone-merged onto every weapon viewmodel. */
  arms: { raiders: string; wardens: string };
}

function isObject(value: KVValue | undefined): value is KVObject {
  return typeof value === 'object' && value !== null;
}

function cloneValue(value: KVValue): KVValue {
  if (!isObject(value)) return value;
  const out: KVObject = {};
  for (const [key, child] of Object.entries(value)) out[key] = cloneValue(child);
  return out;
}

function mergeObjects(base: KVObject, extra: KVObject): KVObject {
  const out: KVObject = {};
  for (const [key, value] of Object.entries(base)) out[key] = cloneValue(value);
  for (const [key, value] of Object.entries(extra)) {
    const prev = out[key];
    out[key] = isObject(value) ? mergeObjects(isObject(prev) ? prev : {}, value) : value;
  }
  return out;
}

function withoutPrefab(obj: KVObject): KVObject {
  const out: KVObject = {};
  for (const [key, value] of Object.entries(obj)) if (key !== 'prefab') out[key] = value;
  return out;
}

function asObject(value: KVValue | undefined, what: string): KVObject {
  if (!isObject(value)) throw new Error(`${what} is missing or not an object`);
  return value;
}

function requireString(obj: KVObject, key: string, where: string): string {
  const value = obj[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${where}: missing mandatory field "${key}" in reference items data`);
  }
  return value.trim();
}

function requireAttr(attrs: KVObject, key: string, where: string): string {
  const value = attrs[key];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${where}: missing mandatory attribute "${key}" in reference items data`);
  }
  return value.trim();
}

function attrNumber(attrs: KVObject, key: string, where: string): number {
  const raw = requireAttr(attrs, key, where);
  const value = Number(raw);
  if (!Number.isFinite(value)) {
    throw new Error(`${where}: attribute "${key}" is not a number: "${raw}"`);
  }
  return value;
}

function tuningNumber(value: unknown, where: string, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${where}: missing or invalid tuning field "${field}"`);
  }
  return value;
}

function modelBase(path: string, where: string): string {
  const normalized = path.replace(/\\/g, '/').toLowerCase();
  if (!normalized.endsWith('.mdl')) throw new Error(`${where}: expected a .mdl path, got "${path}"`);
  return normalized.slice(0, -'.mdl'.length);
}

function teamFromClasses(value: KVValue | undefined, where: string): Team {
  if (value === undefined) return 'both';
  if (!isObject(value)) throw new Error(`${where}: used_by_classes is not an object`);
  const t = typeof value.terrorists === 'string' && value.terrorists !== '0';
  const ct = typeof value['counter-terrorists'] === 'string' && value['counter-terrorists'] !== '0';
  if (t && ct) return 'both';
  if (t) return 'raiders';
  if (ct) return 'wardens';
  return 'both';
}

export function loadItemsGame(sourceDir: string): KVObject {
  const path = join(sourceDir, 'scripts', 'items', 'items_game.txt');
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new Error(
      `Cannot read reference items file "${path}" (${code ?? (err as Error).message}). ` +
        'Pass the local reference game directory that contains scripts/items/items_game.txt and pak01_dir.vpk.',
    );
  }
  const root = parseKeyValues(text);
  const game = root.items_game;
  if (!isObject(game)) throw new Error(`"${path}" has no top-level "items_game" block`);
  return game;
}

/** Resolves prefab inheritance (`prefab` key), merging nested blocks base-first. */
export function resolvePrefab(itemsGame: KVObject, name: string): KVObject {
  const prefabs = asObject(itemsGame.prefabs, 'items_game.prefabs');
  const chain: KVObject[] = [];
  const seen = new Set<string>();
  let current: string | undefined = name;
  while (current !== undefined) {
    if (seen.has(current)) throw new Error(`Prefab inheritance cycle at "${current}" in items_game.txt`);
    seen.add(current);
    const raw: KVValue | undefined = prefabs[current];
    if (raw === undefined) throw new Error(`Prefab "${current}" not found in items_game.txt`);
    if (!isObject(raw)) throw new Error(`Prefab "${current}" in items_game.txt is not an object`);
    chain.push(raw);
    current = typeof raw.prefab === 'string' && raw.prefab !== '' ? raw.prefab : undefined;
  }
  let resolved: KVObject = {};
  for (let i = chain.length - 1; i >= 0; i--) {
    resolved = mergeObjects(resolved, withoutPrefab(chain[i]!));
  }
  return resolved;
}

/** Finds an entry under `items` by its item name and merges it over its prefab chain. */
export function resolveItem(itemsGame: KVObject, itemName: string): KVObject {
  const items = asObject(itemsGame.items, 'items_game.items');
  let raw: KVObject | undefined;
  for (const value of Object.values(items)) {
    if (isObject(value) && value.name === itemName) {
      raw = value;
      break;
    }
  }
  if (!raw) throw new Error(`Item "${itemName}" not found in items_game.txt "items"`);
  let base: KVObject = {};
  if (typeof raw.prefab === 'string') {
    const prefabs = asObject(itemsGame.prefabs, 'items_game.prefabs');
    if (isObject(prefabs[raw.prefab])) base = resolvePrefab(itemsGame, raw.prefab);
  }
  return mergeObjects(base, withoutPrefab(raw));
}

export function loadTuning(path: string): Tuning {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8'));
  } catch (err) {
    throw new Error(`Cannot load tuning file "${path}": ${(err as Error).message}`);
  }
  if (!isObject(raw as KVValue)) throw new Error(`Tuning file "${path}" is not a JSON object`);
  const tuning = raw as Partial<Tuning>;
  if (!tuning.economy || typeof tuning.economy !== 'object') {
    throw new Error(`Tuning file "${path}" is missing "economy"`);
  }
  if (!tuning.weapons || typeof tuning.weapons !== 'object') {
    throw new Error(`Tuning file "${path}" is missing "weapons"`);
  }
  if (!tuning.grenades || typeof tuning.grenades !== 'object') {
    throw new Error(`Tuning file "${path}" is missing "grenades"`);
  }
  return tuning as Tuning;
}

function validateEconomy(economy: Economy | undefined): Economy {
  if (!economy || typeof economy !== 'object') throw new Error('Tuning is missing "economy"');
  const where = 'Tuning economy';
  const result: Economy = {
    startMoney: tuningNumber(economy.startMoney, where, 'startMoney'),
    maxMoney: tuningNumber(economy.maxMoney, where, 'maxMoney'),
    winReward: tuningNumber(economy.winReward, where, 'winReward'),
    plantBonus: tuningNumber(economy.plantBonus, where, 'plantBonus'),
    buyTimeSeconds: tuningNumber(economy.buyTimeSeconds, where, 'buyTimeSeconds'),
    lossLadder: [],
  };
  if (!Array.isArray(economy.lossLadder) || economy.lossLadder.length === 0) {
    throw new Error(`${where}: missing or invalid tuning field "lossLadder"`);
  }
  result.lossLadder = economy.lossLadder.map((value, index) =>
    tuningNumber(value, where, `lossLadder[${index}]`),
  );
  return result;
}

function buildWeapon(id: string, entry: WeaponRosterEntry, itemsGame: KVObject, tuning: WeaponTuning | undefined): WeaponData {
  const where = `Weapon ${id} (prefab ${entry.prefab})`;
  const tuningWhere = `Weapon ${id}`;
  const prefab = resolvePrefab(itemsGame, entry.prefab);
  const attrs = asObject(prefab.attributes, `${where}: attributes`);

  const team = teamFromClasses(prefab.used_by_classes, where);
  if (team !== entry.team) {
    throw new Error(`${where}: team mismatch: items_game says "${team}", spec table says "${entry.team}"`);
  }
  const price = attrNumber(attrs, 'in game price', where);
  if (price !== entry.price) {
    throw new Error(`${where}: price mismatch: items_game says ${price}, spec table says ${entry.price}`);
  }

  const viewBase = modelBase(requireString(prefab, 'model_player', where), where);
  if (viewBase !== entry.viewModel) {
    throw new Error(`${where}: viewmodel mismatch: items_game says "${viewBase}", roster says "${entry.viewModel}"`);
  }
  const worldBase = modelBase(requireString(prefab, 'model_world', where), where);
  if (worldBase !== entry.worldModel) {
    throw new Error(`${where}: world model mismatch: items_game says "${worldBase}", roster says "${entry.worldModel}"`);
  }
  const iconPath = requireString(prefab, 'icon_default_image', where).replace(/\\/g, '/').toLowerCase();
  if (iconPath !== entry.icon) {
    throw new Error(`${where}: icon mismatch: items_game says "${iconPath}", roster says "${entry.icon}"`);
  }

  const damage = attrNumber(attrs, 'damage', where);
  const armorRatio = attrNumber(attrs, 'armor ratio', where);
  const penetration = attrNumber(attrs, 'penetration', where);
  const range = attrNumber(attrs, 'range', where);
  const cycleTime = attrNumber(attrs, 'cycletime', where);
  const magSize = attrNumber(attrs, 'primary clip size', where);
  const reserveMax = attrNumber(attrs, 'primary reserve ammo max', where);
  const maxSpeed = attrNumber(attrs, 'max player speed', where);

  const rangeModifierRaw = attrs['range modifier'];
  let rangeModifier: number;
  if (typeof rangeModifierRaw === 'string' && rangeModifierRaw.trim() !== '') {
    rangeModifier = attrNumber(attrs, 'range modifier', where);
  } else if (typeof tuning?.rangeModifier === 'number' && Number.isFinite(tuning.rangeModifier)) {
    rangeModifier = tuning.rangeModifier;
  } else {
    throw new Error(
      `${where}: missing mandatory attribute "range modifier" (no tuning override "rangeModifier")`,
    );
  }

  const inaccuracy: Inaccuracy = {
    stand: attrNumber(attrs, 'inaccuracy stand', where),
    crouch: attrNumber(attrs, 'inaccuracy crouch', where),
    move: attrNumber(attrs, 'inaccuracy move', where),
    jump: attrNumber(attrs, 'inaccuracy jump', where),
    jumpInitial: attrNumber(attrs, 'inaccuracy jump initial', where),
    land: attrNumber(attrs, 'inaccuracy land', where),
    fire: attrNumber(attrs, 'inaccuracy fire', where),
    spread: attrNumber(attrs, 'spread', where),
  };
  const recoil: Recoil = {
    angle: attrNumber(attrs, 'recoil angle', where),
    angleVariance: attrNumber(attrs, 'recoil angle variance', where),
    magnitude: attrNumber(attrs, 'recoil magnitude', where),
    magnitudeVariance: attrNumber(attrs, 'recoil magnitude variance', where),
    seed: attrNumber(attrs, 'recoil seed', where),
    heatPerShot: attrNumber(attrs, 'heat per shot', where),
    recoveryStand: attrNumber(attrs, 'recovery time stand', where),
    recoveryStandFinal: attrNumber(attrs, 'recovery time stand final', where),
    recoveryCrouch: attrNumber(attrs, 'recovery time crouch', where),
    recoveryCrouchFinal: attrNumber(attrs, 'recovery time crouch final', where),
  };

  if (!tuning || typeof tuning !== 'object') throw new Error(`${tuningWhere}: missing tuning entry`);
  const reloadTime = tuningNumber(tuning.reloadTime, tuningWhere, 'reloadTime');
  const drawTime = tuningNumber(tuning.drawTime, tuningWhere, 'drawTime');
  const killReward = tuningNumber(tuning.killReward, tuningWhere, 'killReward');

  if (!Array.isArray(tuning.fireModes) || tuning.fireModes.length === 0 ||
      tuning.fireModes.some((mode) => typeof mode !== 'string' || mode.trim() === '')) {
    throw new Error(`${tuningWhere}: missing or invalid tuning field "fireModes"`);
  }
  const fireModes = [...tuning.fireModes];

  if (!Array.isArray(tuning.zoom)) throw new Error(`${tuningWhere}: missing or invalid tuning field "zoom"`);
  const zoom: ZoomLevel[] = tuning.zoom.map((level, index): ZoomLevel => {
    const raw: unknown = level;
    if (typeof raw !== 'object' || raw === null) throw new Error(`${tuningWhere}: invalid tuning field "zoom[${index}]"`);
    const fields = raw as { fov?: unknown; time?: unknown };
    return {
      fov: tuningNumber(fields.fov, tuningWhere, `zoom[${index}].fov`),
      time: tuningNumber(fields.time, tuningWhere, `zoom[${index}].time`),
    };
  });

  if (typeof tuning.silencer !== 'boolean') throw new Error(`${tuningWhere}: missing or invalid tuning field "silencer"`);
  const silencer = tuning.silencer;

  if (!tuning.sounds || typeof tuning.sounds !== 'object') {
    throw new Error(`${tuningWhere}: missing or invalid tuning field "sounds"`);
  }
  const sounds = {} as Record<SoundName, string>;
  for (const name of SOUND_NAMES) {
    const source = tuning.sounds[name];
    if (typeof source !== 'string') throw new Error(`${tuningWhere}: missing or invalid tuning field "sounds.${name}"`);
    if (name === 'fire' && source.trim() === '') {
      throw new Error(`${tuningWhere}: missing or invalid tuning field "sounds.fire" (must not be empty)`);
    }
    sounds[name] = source.trim() === '' ? '' : `/assets/local/sounds/${id}/${name}.wav`;
  }

  return {
    id,
    name: entry.name,
    category: entry.category,
    slot: entry.slot,
    team,
    price,
    damage,
    armorRatio,
    penetration,
    range,
    rangeModifier,
    cycleTime,
    magSize,
    reserveMax,
    reloadTime,
    drawTime,
    maxSpeed,
    killReward,
    fireModes,
    zoom,
    silencer,
    inaccuracy,
    recoil,
    model: {
      view: `/assets/local/${viewBase}`,
      world: `/assets/local/${worldBase}`,
      icon: `/assets/local/icons/${id}.webp`,
    },
    sounds,
  };
}

function buildGrenade(id: string, entry: ItemRosterEntry, itemsGame: KVObject, tuning: GrenadeTuning | undefined): GrenadeData {
  const where = `Grenade ${id} (item ${entry.itemName})`;
  const tuningWhere = `Grenade ${id}`;
  const item = resolveItem(itemsGame, entry.itemName);
  const attrs = asObject(item.attributes, `${where}: attributes`);

  const itemClass = requireString(item, 'item_class', where);
  if (itemClass !== entry.itemClass) {
    throw new Error(`${where}: item_class mismatch: items_game says "${itemClass}", roster says "${entry.itemClass}"`);
  }
  const team = teamFromClasses(item.used_by_classes, where);
  if (team !== entry.team) {
    throw new Error(`${where}: team mismatch: items_game says "${team}", spec table says "${entry.team}"`);
  }
  const price = attrNumber(attrs, 'in game price', where);
  if (price !== entry.price) {
    throw new Error(`${where}: price mismatch: items_game says ${price}, spec table says ${entry.price}`);
  }
  const iconPath = requireString(item, 'icon_default_image', where).replace(/\\/g, '/').toLowerCase();
  if (iconPath !== entry.icon) {
    throw new Error(`${where}: icon mismatch: items_game says "${iconPath}", roster says "${entry.icon}"`);
  }
  const worldBase = modelBase(requireString(item, 'model_world', where), where);
  if (worldBase !== entry.model) {
    throw new Error(`${where}: model mismatch: items_game says "${worldBase}", roster says "${entry.model}"`);
  }

  if (!tuning || typeof tuning !== 'object') throw new Error(`${tuningWhere}: missing tuning entry`);
  const killReward = tuningNumber(tuning.killReward, tuningWhere, 'killReward');
  if (!tuning.spec || typeof tuning.spec !== 'object') throw new Error(`${tuningWhere}: missing tuning entry "spec"`);
  const spec = {} as GrenadeSpec;
  for (const field of GRENADE_SPEC_FIELDS) {
    spec[field] = tuningNumber(tuning.spec[field], tuningWhere, `spec.${field}`);
  }

  return {
    id,
    name: entry.name,
    price,
    team,
    killReward,
    icon: `/assets/local/icons/${id}.webp`,
    model: `/assets/local/${worldBase}`,
    spec,
  };
}

function buildGear(id: string, entry: ItemRosterEntry, itemsGame: KVObject): GearData {
  const where = `Gear ${id} (item ${entry.itemName})`;
  const item = resolveItem(itemsGame, entry.itemName);
  const attrs = asObject(item.attributes, `${where}: attributes`);

  const itemClass = requireString(item, 'item_class', where);
  if (itemClass !== entry.itemClass) {
    throw new Error(`${where}: item_class mismatch: items_game says "${itemClass}", roster says "${entry.itemClass}"`);
  }
  const team = teamFromClasses(item.used_by_classes, where);
  if (team !== entry.team) {
    throw new Error(`${where}: team mismatch: items_game says "${team}", spec table says "${entry.team}"`);
  }
  const price = attrNumber(attrs, 'in game price', where);
  if (price !== entry.price) {
    throw new Error(`${where}: price mismatch: items_game says ${price}, spec table says ${entry.price}`);
  }
  const worldBase = modelBase(requireString(item, 'model_world', where), where);
  if (worldBase !== entry.model) {
    throw new Error(`${where}: model mismatch: items_game says "${worldBase}", roster says "${entry.model}"`);
  }
  const prefabIcon = item.icon_default_image;
  if (typeof prefabIcon === 'string' && prefabIcon.trim() !== '' &&
      prefabIcon.replace(/\\/g, '/').toLowerCase() !== entry.icon) {
    throw new Error(`${where}: icon mismatch: items_game says "${prefabIcon}", roster says "${entry.icon}"`);
  }
  if (typeof entry.icon !== 'string' || entry.icon.trim() === '') {
    throw new Error(`${where}: roster is missing the icon VTF path`);
  }

  return {
    id,
    name: entry.name,
    price,
    team,
    icon: `/assets/local/icons/${id}.webp`,
  };
}

export function buildGameDataFromItems(itemsGame: KVObject, tuning: Tuning): GameData {
  const economy = validateEconomy(tuning.economy);
  const weapons: Record<string, WeaponData> = {};
  for (const id of WEAPON_IDS) {
    weapons[id] = buildWeapon(id, ROSTER[id], itemsGame, tuning.weapons?.[id]);
  }
  const grenades: Record<string, GrenadeData> = {};
  for (const id of GRENADE_IDS) {
    grenades[id] = buildGrenade(id, ROSTER[id], itemsGame, tuning.grenades?.[id]);
  }
  const gear: Record<string, GearData> = {};
  for (const id of GEAR_IDS) {
    gear[id] = buildGear(id, ROSTER[id], itemsGame);
  }
  const knives: KnifeData[] = KNIFE_IDS.map((id) => {
    const entry = KNIVES[id];
    return {
      id: entry.id,
      name: entry.name,
      team: entry.team,
      kind: entry.kind,
      model: { view: entry.model.view },
    };
  });
  return {
    weapons,
    gear,
    grenades,
    economy,
    knives,
    arms: { raiders: ARMS.arms_raiders.model.view, wardens: ARMS.arms_wardens.model.view },
  };
}

export function buildGameData(sourceDir: string, tuning: Tuning): GameData {
  return buildGameDataFromItems(loadItemsGame(sourceDir), tuning);
}
