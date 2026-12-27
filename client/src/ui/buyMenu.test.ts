import { describe, expect, it } from 'vitest';
import type { PlayerPrivate, Snapshot } from '../net/protocol';
import type { GameData } from '../render/scene';
import { buildBuyCatalog, canOpenBuy, type BuyCategory } from './buyMenu';

function gun(id: string, name: string, category: string, slot: string, team: string, price: number): GameData['weapons'][string] {
  return { id, name, category, slot, team, price, model: { icon: `/icons/${id}.webp` } };
}

const DATA: GameData = {
  weapons: {
    blade: gun('blade', 'Ranger Blade', 'melee', 'melee', 'both', 0),
    sparrow: gun('sparrow', 'Sparrow', 'pistol', 'secondary', 'raiders', 200),
    hush: gun('hush', 'Hush', 'pistol', 'secondary', 'wardens', 200),
    rook: gun('rook', 'Rook', 'pistol', 'secondary', 'both', 300),
    hammer: gun('hammer', 'Hammer', 'pistol', 'secondary', 'both', 700),
    wasp: gun('wasp', 'Wasp', 'smg', 'primary', 'raiders', 1050),
    veil: gun('veil', 'Veil', 'smg', 'primary', 'wardens', 1250),
    jackal: gun('jackal', 'Jackal', 'rifle', 'primary', 'raiders', 1800),
    lynx: gun('lynx', 'Lynx', 'rifle', 'primary', 'wardens', 2050),
    marauder: gun('marauder', 'Marauder', 'rifle', 'primary', 'raiders', 2700),
    sentinel: gun('sentinel', 'Sentinel', 'rifle', 'primary', 'wardens', 3100),
    wraith: gun('wraith', 'Wraith', 'rifle', 'primary', 'wardens', 2900),
    kestrel: gun('kestrel', 'Kestrel', 'sniper', 'primary', 'both', 1700),
    titan: gun('titan', 'Titan', 'sniper', 'primary', 'both', 4750),
  },
  grenades: {
    frag: { id: 'frag', name: 'Frag Grenade', team: 'both', price: 300, icon: '/icons/frag.webp' },
    flashbang: { id: 'flashbang', name: 'Flashbang', team: 'both', price: 200, icon: '/icons/flashbang.webp' },
    smoke: { id: 'smoke', name: 'Smoke Grenade', team: 'both', price: 300, icon: '/icons/smoke.webp' },
    firebomb: { id: 'firebomb', name: 'Firebomb', team: 'raiders', price: 400, icon: '/icons/firebomb.webp' },
    incendiary: { id: 'incendiary', name: 'Incendiary', team: 'wardens', price: 600, icon: '/icons/incendiary.webp' },
    charge: { id: 'charge', name: 'Charge', team: 'raiders', price: 0, icon: '/icons/charge.webp' },
  },
  gear: {
    vest: { id: 'vest', name: 'Armor Vest', team: 'both', price: 650, icon: '/icons/vest.webp' },
    vest_helmet: { id: 'vest_helmet', name: 'Vest + Helmet', team: 'both', price: 1000, icon: '/icons/vest_helmet.webp' },
    defuse_kit: { id: 'defuse_kit', name: 'Defuse Kit', team: 'wardens', price: 400, icon: '/icons/defuse_kit.webp' },
  },
};

function emptyYou(over: Partial<PlayerPrivate> = {}): PlayerPrivate {
  return {
    money: 800,
    primary: '',
    secondary: 'sparrow',
    grenades: [0, 0, 0, 0, 0],
    hasBomb: false,
    defuseKit: false,
    ownedSlots: 0,
    ...over,
  };
}

describe('canOpenBuy', () => {
  it('follows the freeze/live buy window truth table', () => {
    expect(canOpenBuy('freeze', 0, true)).toBe(true);
    expect(canOpenBuy('live', 0, true)).toBe(true);
    expect(canOpenBuy('live', 20, true)).toBe(true);
    expect(canOpenBuy('live', 20.1, true)).toBe(false);
    expect(canOpenBuy('live', 5, false)).toBe(false);
    expect(canOpenBuy('round-end', 0, true)).toBe(false);
    expect(canOpenBuy('halftime', 0, true)).toBe(false);
    expect(canOpenBuy('match-end', 0, true)).toBe(false);
    expect(canOpenBuy('lobby', 0, true)).toBe(false);
  });
});

describe('buildBuyCatalog', () => {
  it('has six categories with every weapon, grenade and gear item', () => {
    const catalog = buildBuyCatalog(DATA, { money: 800, team: 'raiders', you: emptyYou() });
    expect(catalog.map((c) => c.name)).toEqual(['Pistols', 'SMGs', 'Rifles', 'Snipers', 'Utility', 'Gear']);
    const byCat = (name: string): BuyCategory => catalog.find((c) => c.name === name)!;
    expect(byCat('Pistols').entries.map((e) => e.id)).toEqual(['blade', 'sparrow', 'hush', 'rook', 'hammer']);
    expect(byCat('SMGs').entries.map((e) => e.id)).toEqual(['wasp', 'veil']);
    expect(byCat('Rifles').entries.map((e) => e.id)).toEqual(['jackal', 'lynx', 'marauder', 'sentinel', 'wraith']);
    expect(byCat('Snipers').entries.map((e) => e.id)).toEqual(['kestrel', 'titan']);
    expect(byCat('Utility').entries.map((e) => e.id)).toEqual(['frag', 'flashbang', 'smoke', 'firebomb', 'incendiary']);
    expect(byCat('Gear').entries.map((e) => e.id)).toEqual(['vest', 'vest_helmet', 'defuse_kit']);
    const all = catalog.flatMap((c) => c.entries);
    // Every weapon from the data is present (including the always-owned blade); the Charge is not buyable.
    expect(all.filter((e) => e.kind === 'weapon')).toHaveLength(14);
    expect(all.filter((e) => e.kind === 'grenade')).toHaveLength(5);
    expect(all.filter((e) => e.kind === 'gear')).toHaveLength(3);
    expect(all.some((e) => e.id === 'charge')).toBe(false);
  });

  it('maps Marauder to Rifles at $2700 for raiders with icon and kind', () => {
    const catalog = buildBuyCatalog(DATA, { money: 800, team: 'raiders', you: emptyYou() });
    const marauder = catalog.find((c) => c.name === 'Rifles')!.entries.find((e) => e.id === 'marauder')!;
    expect(marauder).toMatchObject({
      id: 'marauder',
      name: 'Marauder',
      price: 2700,
      team: 'raiders',
      icon: '/icons/marauder.webp',
      kind: 'weapon',
    });
  });

  it('computes owned and affordable flags from money and loadout', () => {
    const catalog = buildBuyCatalog(DATA, {
      money: 600,
      team: 'raiders',
      you: emptyYou({
        money: 600,
        primary: 'jackal',
        secondary: 'rook',
        grenades: [1, 0, 0, 0, 0],
      }),
      armor: 100,
      helmet: false,
    });
    const entry = (id: string) => catalog.flatMap((c) => c.entries).find((e) => e.id === id)!;
    expect(entry('blade').owned).toBe(true);
    expect(entry('sparrow').owned).toBe(false);
    expect(entry('rook').owned).toBe(true);
    expect(entry('jackal').owned).toBe(true);
    expect(entry('wasp').owned).toBe(false);
    expect(entry('wasp').affordable).toBe(false);
    expect(entry('marauder').affordable).toBe(false);
    expect(entry('frag').owned).toBe(true);
    expect(entry('smoke').owned).toBe(false);
    expect(entry('smoke').affordable).toBe(true);
    expect(entry('vest').owned).toBe(true);
    expect(entry('vest_helmet').owned).toBe(false);
  });

  it('marks sell buttons (sellable) only for owned sellable items', () => {
    const catalog = buildBuyCatalog(DATA, {
      money: 800,
      team: 'raiders',
      you: emptyYou({ primary: 'jackal', secondary: 'rook', grenades: [1, 0, 0, 0, 0] }),
    });
    const entry = (id: string) => catalog.flatMap((c) => c.entries).find((e) => e.id === id)!;
    expect(entry('jackal').sellable).toBe(true);
    expect(entry('rook').sellable).toBe(true);
    expect(entry('frag').sellable).toBe(true);
    // Not owned -> no sell button.
    expect(entry('wasp').sellable).toBe(false);
    expect(entry('smoke').sellable).toBe(false);
    // Owned but non-sellable -> no sell button.
    expect(entry('blade').sellable).toBe(false);
    expect(entry('sparrow').sellable).toBe(false); // default raider pistol
    expect(entry('vest').sellable).toBe(false);
  });

  it('treats only non-default owned secondaries as sellable', () => {
    const raiders = buildBuyCatalog(DATA, {
      money: 800,
      team: 'raiders',
      you: emptyYou({ secondary: 'sparrow' }),
    });
    const sparrow = raiders.flatMap((c) => c.entries).find((e) => e.id === 'sparrow')!;
    expect(sparrow.owned).toBe(true);
    expect(sparrow.sellable).toBe(false);
    const wardens = buildBuyCatalog(DATA, {
      money: 800,
      team: 'wardens',
      you: emptyYou({ secondary: 'hush' }),
    });
    const hush = wardens.flatMap((c) => c.entries).find((e) => e.id === 'hush')!;
    expect(hush.owned).toBe(true);
    expect(hush.sellable).toBe(false);
  });

  it('builds a catalog with default state when none is passed', () => {
    const catalog = buildBuyCatalog(DATA);
    expect(catalog).toHaveLength(6);
    const all = catalog.flatMap((c) => c.entries);
    expect(all.every((e) => e.affordable === (e.price === 0))).toBe(true);
  });
});

describe('buy state helper types', () => {
  it('accepts a snapshot-shaped money/loadout', () => {
    const snap = { you: emptyYou({ money: 500 }) } as Snapshot;
    expect(snap.you.money).toBe(500);
  });
});
