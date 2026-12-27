import { describe, expect, it } from 'vitest';
import { decodeJSON, decodeSnapshot, encodeInput } from './protocol';

// The client tsconfig has no Node types, so load node:fs dynamically.
async function readFixture(name: string): Promise<Uint8Array> {
  const fs = (await import(/* @vite-ignore */ 'node:' + 'fs')) as {
    readFileSync(path: URL): Uint8Array;
  };
  return fs.readFileSync(new URL(`../../../shared/testdata/${name}`, import.meta.url));
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function toHex(buf: ArrayBuffer): string {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

describe('encodeInput', () => {
  it('matches the pinned 24-byte little-endian layout', () => {
    const buf = encodeInput({
      seq: 1,
      tick: 64,
      buttons: 0x201,
      yaw: -90,
      pitch: 12.5,
      forward: 1,
      side: -1,
      slot: 3,
    });
    expect(buf.byteLength).toBe(24);
    expect(toHex(buf)).toBe('0100000040000000010200000000b4c20000484101ff0300');
  });

  it('matches the Go cross-language vector (negative axes, floats)', () => {
    const buf = encodeInput({
      seq: 0x01020304,
      tick: 0x05060708,
      buttons: 0x090a0b0c,
      yaw: 1.5,
      pitch: -2.25,
      forward: -1,
      side: 1,
      slot: 5,
    });
    expect(toHex(buf)).toBe('04030201080706050c0b0a090000c03f000010c0ff010500');
  });

  it('masks unsigned fields and writes a zero pad byte', () => {
    const buf = encodeInput({
      seq: 0xdeadbeef,
      tick: 0xffffffff,
      buttons: -1,
      yaw: 0,
      pitch: 0,
      forward: 0,
      side: 0,
      slot: 255,
    });
    expect(toHex(buf)).toBe('efbeaddeffffffffffffffff00000000000000000000ff00');
  });
});

describe('decodeSnapshot', () => {
  it('decodes shared/testdata/snapshot_v1.bin to the exact JSON fixture shape', async () => {
    const bin = await readFixture('snapshot_v1.bin');
    const json = await readFixture('snapshot_v1.json');
    expect(bin.byteLength).toBe(692);

    const decoded = decodeSnapshot(toArrayBuffer(bin));
    const expected: unknown = JSON.parse(new TextDecoder().decode(json));

    expect(decoded).toStrictEqual(expected);
  });

  it('decodes the header fields and phase names from the fixture', async () => {
    const bin = await readFixture('snapshot_v1.bin');
    const snap = decodeSnapshot(toArrayBuffer(bin));
    expect(snap.tick).toBe(7488);
    expect(snap.phase).toBe('live');
    expect(snap.phaseEndsAt).toBe(175.5);
    expect(snap.you.grenades).toEqual([1, 2, 1, 0, 0]);
    expect(snap.bomb.planted).toBe(true);
    expect(snap.spotted).toEqual([2]);
    expect(snap.events.map((e) => e.type)).toEqual([
      'shot',
      'kill',
      'grenade-thrown',
      'smoke-bloom',
      'flash',
      'explosion',
      'round-start',
      'round-end',
      'zoom',
    ]);
  });

  it('throws readable errors on unknown magic, version, truncation and trailing bytes', async () => {
    const bin = await readFixture('snapshot_v1.bin');
    const good = toArrayBuffer(bin);

    const badMagic = new Uint8Array(good.slice(0));
    badMagic.set([0x58, 0x53, 0x53, 0x31], 0); // "XSS1"
    expect(() => decodeSnapshot(badMagic.buffer)).toThrow(/magic/i);

    const badVersion = new Uint8Array(good.slice(0));
    badVersion[4] = 2;
    expect(() => decodeSnapshot(badVersion.buffer)).toThrow(/version/i);

    const truncated = new Uint8Array(good, 0, 40).slice().buffer;
    expect(() => decodeSnapshot(truncated)).toThrow(/truncated/i);

    const tooShort = new Uint8Array([0x57, 0x53]).buffer;
    expect(() => decodeSnapshot(tooShort)).toThrow(/truncated/i);

    const trailing = new Uint8Array(good.byteLength + 1);
    trailing.set(new Uint8Array(good), 0);
    expect(() => decodeSnapshot(trailing.buffer)).toThrow(/trailing/i);
  });
});

describe('decodeJSON', () => {
  it('parses typed JSON messages', () => {
    expect(decodeJSON<{ type: string }>('{"type":"welcome"}')).toEqual({ type: 'welcome' });
  });

  it('throws a readable error for malformed JSON', () => {
    expect(() => decodeJSON('{nope')).toThrow(/invalid JSON/i);
  });
});
