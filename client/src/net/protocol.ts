// Wire codec for the Web-Strike protocol 1. Mirrors internal/net/protocol.go:
// all multi-byte numbers are little-endian, strings are u16 byte length + UTF-8.
// Input frames are 24 bytes; snapshots start with magic "WSS1" + version 1.

export type Team = 'raiders' | 'wardens';
export type Phase = 'lobby' | 'freeze' | 'live' | 'round-end' | 'halftime' | 'match-end';
export type HitGroup = 'chest' | 'head' | 'stomach' | 'legs';
export type EventType =
  | 'shot'
  | 'impact'
  | 'dry-fire'
  | 'reload-start'
  | 'reload-end'
  | 'switch'
  | 'zoom'
  | 'hit-confirm'
  | 'damage'
  | 'kill'
  | 'footstep'
  | 'landed'
  | 'jumped'
  | 'grenade-thrown'
  | 'grenade-bounce'
  | 'explosion'
  | 'flash'
  | 'smoke-bloom'
  | 'smoke-end'
  | 'fire-start'
  | 'fire-end'
  | 'plant-start'
  | 'planted'
  | 'defuse-start'
  | 'defused'
  | 'bomb-pickup'
  | 'bomb-drop'
  | 'round-start'
  | 'round-end'
  | 'match-end'
  | 'buy'
  | 'sell'
  | 'pickup'
  | 'drop';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface InputFrame {
  seq: number;
  tick: number;
  buttons: number;
  yaw: number;
  pitch: number;
  forward: number;
  side: number;
  slot: number;
}

export interface PlayerPrivate {
  money: number;
  primary: string;
  secondary: string;
  grenades: number[];
  hasBomb: boolean;
  defuseKit: boolean;
  ownedSlots: number;
}

export interface PlayerState {
  id: number;
  team: Team;
  pos: Vec3;
  vel: Vec3;
  onGround: boolean;
  duckFrac: number;
  stamina: number;
  yaw: number;
  pitch: number;
  flags: number;
  health: number;
  armor: number;
  helmet: boolean;
  activeSlot: number;
  weaponId: string;
  ammo: number;
  reserve: number;
  zoomLevel: number;
  kills: number;
  deaths: number;
  assists: number;
}

export interface ProjectileState {
  id: number;
  kind: string;
  pos: Vec3;
  vel: Vec3;
  owner: number;
  startTick: number;
  endTick: number;
  radius: number;
  grounded: boolean;
  resting: boolean;
}

export interface SmokeState {
  id: number;
  pos: Vec3;
  radius: number;
  owner: number;
  startTick: number;
  endTick: number;
}

export interface FireState {
  id: number;
  kind: string;
  pos: Vec3;
  radius: number;
  owner: number;
  startTick: number;
  endTick: number;
  nextDamageTick: number;
}

export interface BombState {
  carrier: number;
  planted: boolean;
  pos: Vec3;
  plantTick: number;
  explodeTick: number;
  defuser: number;
  defuseEndTick: number;
  plantProgress: number;
  defuseProgress: number;
}

export interface Event {
  type: EventType;
  actor: number;
  target: number;
  pos: Vec3;
  pos2: Vec3;
  weapon: string;
  value: number;
  flags: number;
  dir: Vec3;
  group: HitGroup;
  radius: number;
}

export interface Snapshot {
  tick: number;
  ackSeq: number;
  self: number;
  phase: Phase;
  phaseEndsAt: number;
  round: number;
  scoreRaiders: number;
  scoreWardens: number;
  firstTo: number;
  you: PlayerPrivate;
  players: PlayerState[];
  projectiles: ProjectileState[];
  smokes: SmokeState[];
  fires: FireState[];
  bomb: BombState;
  spotted: number[];
  events: Event[];
}

export interface LobbyPlayer {
  id: number;
  name: string;
  team: Team;
  ready: boolean;
  connected: boolean;
  knife: string;
}

export interface MapOption {
  id: string;
  name: string;
}

export interface VoteEntry {
  playerId: number;
  map: string;
}

export interface VoteState {
  type: 'voteState';
  open: boolean;
  lastMap: string;
  maps: MapOption[];
  votes: VoteEntry[];
  endsInMs: number;
  winner?: string;
}

export interface LobbyState {
  type: 'lobby';
  host: number;
  firstTo: number;
  phase: Phase;
  round: number;
  scoreRaiders: number;
  scoreWardens: number;
  players: LobbyPlayer[];
  mapId: string;
  maps: MapOption[];
  lastMap?: string;
}

export interface Welcome {
  type: 'welcome';
  playerId: number;
  protocol: number;
  tickRate: number;
  host: boolean;
  knife: string;
  mapId: string;
  maps: MapOption[];
  testHooks?: boolean;
}

export interface Notice {
  type: 'notice';
  code: string;
  message: string;
}

export const PROTOCOL_VERSION = 1;
export const INPUT_SIZE = 24;
export const SNAPSHOT_MAGIC = 'WSS1';
export const SNAPSHOT_VERSION = 1;

/** PlayerState.flags bits. */
export const PLAYER_FLAG_ALIVE = 1 << 0;
export const PLAYER_FLAG_ON_GROUND = 1 << 1;
export const PLAYER_FLAG_DUCKING = 1 << 2;
export const PLAYER_FLAG_SCOPED = 1 << 3;
export const PLAYER_FLAG_SILENCED = 1 << 4;

/** Input button bits. */
export const BTN_JUMP = 1 << 0;
export const BTN_DUCK = 1 << 1;
export const BTN_WALK = 1 << 2;
export const BTN_FIRE = 1 << 3;
export const BTN_ALT = 1 << 4;
export const BTN_RELOAD = 1 << 5;
export const BTN_USE = 1 << 6;
export const BTN_CYCLE_GRENADE = 1 << 7;
export const BTN_LAST_WEAPON = 1 << 8;
export const BTN_DROP = 1 << 9;

const PHASES: Phase[] = ['lobby', 'freeze', 'live', 'round-end', 'halftime', 'match-end'];

const EVENT_TYPES: EventType[] = [
  'shot',
  'impact',
  'dry-fire',
  'reload-start',
  'reload-end',
  'switch',
  'zoom',
  'hit-confirm',
  'damage',
  'kill',
  'footstep',
  'landed',
  'jumped',
  'grenade-thrown',
  'grenade-bounce',
  'explosion',
  'flash',
  'smoke-bloom',
  'smoke-end',
  'fire-start',
  'fire-end',
  'plant-start',
  'planted',
  'defuse-start',
  'defused',
  'bomb-pickup',
  'bomb-drop',
  'round-start',
  'round-end',
  'match-end',
  'buy',
  'sell',
  'pickup',
  'drop',
];

const HIT_GROUPS: HitGroup[] = ['chest', 'head', 'stomach', 'legs'];

export function encodeInput(i: InputFrame): ArrayBuffer {
  const buf = new ArrayBuffer(INPUT_SIZE);
  const view = new DataView(buf);
  view.setUint32(0, i.seq >>> 0, true);
  view.setUint32(4, i.tick >>> 0, true);
  view.setUint32(8, i.buttons >>> 0, true);
  view.setFloat32(12, i.yaw, true);
  view.setFloat32(16, i.pitch, true);
  view.setInt8(20, i.forward);
  view.setInt8(21, i.side);
  view.setUint8(22, i.slot & 0xff);
  view.setUint8(23, 0);
  return buf;
}

const decoder = new TextDecoder('utf-8');

class Reader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private off = 0;

  constructor(buf: ArrayBuffer) {
    this.view = new DataView(buf);
    this.bytes = new Uint8Array(buf);
  }

  get offset(): number {
    return this.off;
  }

  get length(): number {
    return this.bytes.byteLength;
  }

  private need(n: number, what: string): void {
    if (this.off + n > this.bytes.byteLength) {
      throw new Error(`snapshot: truncated frame while reading ${what} at byte ${this.off}`);
    }
  }

  u8(what: string): number {
    this.need(1, what);
    return this.view.getUint8(this.off++);
  }

  u16(what: string): number {
    this.need(2, what);
    const v = this.view.getUint16(this.off, true);
    this.off += 2;
    return v;
  }

  u32(what: string): number {
    this.need(4, what);
    const v = this.view.getUint32(this.off, true);
    this.off += 4;
    return v;
  }

  i32(what: string): number {
    this.need(4, what);
    const v = this.view.getInt32(this.off, true);
    this.off += 4;
    return v;
  }

  f32(what: string): number {
    this.need(4, what);
    const v = this.view.getFloat32(this.off, true);
    this.off += 4;
    return v;
  }

  f64(what: string): number {
    this.need(8, what);
    const v = this.view.getFloat64(this.off, true);
    this.off += 8;
    return v;
  }

  bool(what: string): boolean {
    return this.u8(what) !== 0;
  }

  str(what: string): string {
    const n = this.u16(`${what}.len`);
    this.need(n, what);
    const s = decoder.decode(this.bytes.subarray(this.off, this.off + n));
    this.off += n;
    return s;
  }

  vec3(what: string): Vec3 {
    return { x: this.f32(`${what}.x`), y: this.f32(`${what}.y`), z: this.f32(`${what}.z`) };
  }
}

function readEvent(r: Reader): Event {
  const id = r.u8('event.type');
  const type = EVENT_TYPES[id] ?? ('unknown' as EventType);
  const mask = r.u16('event.mask');
  const e: Event = {
    type,
    actor: 0,
    target: 0,
    pos: { x: 0, y: 0, z: 0 },
    pos2: { x: 0, y: 0, z: 0 },
    weapon: '',
    value: 0,
    flags: 0,
    dir: { x: 0, y: 0, z: 0 },
    group: 'chest',
    radius: 0,
  };
  if (mask & 0x0001) e.actor = r.u32('event.actor');
  if (mask & 0x0002) e.target = r.u32('event.target');
  if (mask & 0x0004) e.pos = r.vec3('event.pos');
  if (mask & 0x0008) e.pos2 = r.vec3('event.pos2');
  if (mask & 0x0010) e.weapon = r.str('event.weapon');
  if (mask & 0x0020) e.value = r.i32('event.value');
  if (mask & 0x0040) e.flags = r.u8('event.flags');
  if (mask & 0x0080) e.dir = r.vec3('event.dir');
  if (mask & 0x0100) e.group = HIT_GROUPS[r.u8('event.group')] ?? 'chest';
  if (mask & 0x0200) e.radius = r.f32('event.radius');
  return e;
}

function readPlayer(r: Reader): PlayerState {
  return {
    id: r.u32('player.id'),
    team: r.u8('player.team') === 2 ? 'wardens' : 'raiders',
    pos: r.vec3('player.pos'),
    vel: r.vec3('player.vel'),
    onGround: r.bool('player.onGround'),
    duckFrac: r.f32('player.duckFrac'),
    stamina: r.f32('player.stamina'),
    yaw: r.f32('player.yaw'),
    pitch: r.f32('player.pitch'),
    flags: r.u8('player.flags'),
    health: r.u16('player.health'),
    armor: r.u16('player.armor'),
    helmet: r.bool('player.helmet'),
    activeSlot: r.u8('player.activeSlot'),
    weaponId: r.str('player.weaponId'),
    ammo: r.u16('player.ammo'),
    reserve: r.u16('player.reserve'),
    zoomLevel: r.u8('player.zoomLevel'),
    kills: r.u16('player.kills'),
    deaths: r.u16('player.deaths'),
    assists: r.u16('player.assists'),
  };
}

export function decodeSnapshot(buf: ArrayBuffer): Snapshot {
  const r = new Reader(buf);
  if (r.length < 5) throw new Error(`snapshot: truncated frame (${r.length} bytes, need at least 5)`);
  if (r.u8('magic0') !== 0x57 || r.u8('magic1') !== 0x53 || r.u8('magic2') !== 0x53 || r.u8('magic3') !== 0x31) {
    throw new Error('snapshot: bad magic (want WSS1)');
  }
  const version = r.u8('version');
  if (version !== SNAPSHOT_VERSION) {
    throw new Error(`snapshot: unsupported version ${version} (want ${SNAPSHOT_VERSION})`);
  }

  const tick = r.u32('tick');
  const ackSeq = r.u32('ackSeq');
  const self = r.u32('self');
  const phaseId = r.u8('phase');
  const phase = PHASES[phaseId];
  if (!phase) throw new Error(`snapshot: unknown phase ${phaseId}`);
  const phaseEndsAt = r.f64('phaseEndsAt');
  const round = r.u16('round');
  const scoreRaiders = r.u16('scoreRaiders');
  const scoreWardens = r.u16('scoreWardens');
  const firstTo = r.u8('firstTo');

  const you: PlayerPrivate = {
    money: r.i32('you.money'),
    primary: r.str('you.primary'),
    secondary: r.str('you.secondary'),
    grenades: [r.u8('you.grenades[0]'), r.u8('you.grenades[1]'), r.u8('you.grenades[2]'), r.u8('you.grenades[3]'), r.u8('you.grenades[4]')],
    hasBomb: r.bool('you.hasBomb'),
    defuseKit: r.bool('you.defuseKit'),
    ownedSlots: r.u8('you.ownedSlots'),
  };

  const playerCount = r.u8('players.count');
  const players: PlayerState[] = [];
  for (let i = 0; i < playerCount; i++) players.push(readPlayer(r));

  const projectileCount = r.u16('projectiles.count');
  const projectiles: ProjectileState[] = [];
  for (let i = 0; i < projectileCount; i++) {
    projectiles.push({
      id: r.u32('projectile.id'),
      kind: r.str('projectile.kind'),
      pos: r.vec3('projectile.pos'),
      vel: r.vec3('projectile.vel'),
      owner: r.u32('projectile.owner'),
      startTick: r.u32('projectile.startTick'),
      endTick: r.u32('projectile.endTick'),
      radius: r.f32('projectile.radius'),
      grounded: r.bool('projectile.grounded'),
      resting: r.bool('projectile.resting'),
    });
  }

  const smokeCount = r.u16('smokes.count');
  const smokes: SmokeState[] = [];
  for (let i = 0; i < smokeCount; i++) {
    smokes.push({
      id: r.u32('smoke.id'),
      pos: r.vec3('smoke.pos'),
      radius: r.f32('smoke.radius'),
      owner: r.u32('smoke.owner'),
      startTick: r.u32('smoke.startTick'),
      endTick: r.u32('smoke.endTick'),
    });
  }

  const fireCount = r.u16('fires.count');
  const fires: FireState[] = [];
  for (let i = 0; i < fireCount; i++) {
    fires.push({
      id: r.u32('fire.id'),
      kind: r.str('fire.kind'),
      pos: r.vec3('fire.pos'),
      radius: r.f32('fire.radius'),
      owner: r.u32('fire.owner'),
      startTick: r.u32('fire.startTick'),
      endTick: r.u32('fire.endTick'),
      nextDamageTick: r.u32('fire.nextDamageTick'),
    });
  }

  const bomb: BombState = {
    carrier: r.u32('bomb.carrier'),
    planted: r.bool('bomb.planted'),
    pos: r.vec3('bomb.pos'),
    plantTick: r.u32('bomb.plantTick'),
    explodeTick: r.u32('bomb.explodeTick'),
    defuser: r.u32('bomb.defuser'),
    defuseEndTick: r.u32('bomb.defuseEndTick'),
    plantProgress: r.f32('bomb.plantProgress'),
    defuseProgress: r.f32('bomb.defuseProgress'),
  };

  const spottedCount = r.u8('spotted.count');
  const spotted: number[] = [];
  for (let i = 0; i < spottedCount; i++) spotted.push(r.u32('spotted.id'));

  const eventCount = r.u16('events.count');
  const events: Event[] = [];
  for (let i = 0; i < eventCount; i++) events.push(readEvent(r));

  if (r.offset !== r.length) {
    throw new Error(`snapshot: trailing bytes (${r.length - r.offset} extra at byte ${r.offset})`);
  }

  return {
    tick,
    ackSeq,
    self,
    phase,
    phaseEndsAt,
    round,
    scoreRaiders,
    scoreWardens,
    firstTo,
    you,
    players,
    projectiles,
    smokes,
    fires,
    bomb,
    spotted,
    events,
  };
}

export function decodeJSON<T>(data: string): T {
  try {
    return JSON.parse(data) as T;
  } catch (err) {
    throw new Error(`invalid JSON message: ${(err as Error).message}`);
  }
}
