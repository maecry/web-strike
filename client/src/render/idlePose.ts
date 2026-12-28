// CS:GO viewmodel MDLs store the real grip pose in the first "idle" frameanim
// animation (external .ani block). The bind pose leaves hand bones off the gun,
// so bone-merging arms from it puts the glove beside the weapon. Decode the idle
// pose, re-anchor it to the rest-pose gun so the tuned viewmodel framing stays
// put, and bake it into the weapon skeleton before arms are merged.
import * as THREE from 'three';

export interface PoseBone {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

interface RawBoneLike {
  name: string;
  parent: number;
  pos: THREE.Vector3;
  quaternion: THREE.Quaternion;
}

interface AnimDescLike {
  name: string;
  flags: number;
  animblock: number;
  animindex: number;
}

export interface MdlIdleLike {
  bones: RawBoneLike[];
  animDescriptions: AnimDescLike[];
  header: { localanimindex: number; animblockindex: number };
}

const ANIM_FLAG_FRAMEANIM = 0x40;
const CONST_POS2 = 0x20;
const RAW_POS = 0x01;
const RAW_ROT = 0x02;
const CONST_ROT2 = 0x40;
const ANIMDESC_SIZE = 100;
const FRAMEANIM_HEADER_SIZE = 24;

function quat48s(view: DataView, off: number): THREE.Quaternion {
  const d0 = view.getUint16(off, true);
  const d1 = view.getUint16(off + 2, true);
  const d2 = view.getUint16(off + 4, true);
  const index = (d1 >> 15) + (d0 >> 15) * 2;
  const q = [0, 0, 0, 0];
  const a = d0 & 0x7fff;
  const b = d1 & 0x7fff;
  const c = d2 & 0x7fff;
  q[index] = (a - 16384) / 23168;
  q[(index + 1) % 4] = (b - 16384) / 23168;
  q[(index + 2) % 4] = (c - 16384) / 23168;
  const derived = Math.sqrt(Math.max(0, 1 - q[index]! ** 2 - q[(index + 1) % 4]! ** 2 - q[(index + 2) % 4]! ** 2));
  q[(index + 3) % 4] = d2 >> 15 ? -derived : derived;
  return new THREE.Quaternion(q[0], q[1], q[2], q[3]);
}

function quat48(view: DataView, off: number): THREE.Quaternion {
  const rx = view.getUint16(off, true);
  const ry = view.getUint16(off + 2, true);
  const rz = view.getUint16(off + 4, true);
  const x = (rx - 32768) / 32768;
  const y = (ry - 32768) / 32768;
  const z = ((rz & 0x7fff) - 16384) / 16384;
  const w = Math.sqrt(Math.max(0, 1 - x * x - y * y - z * z));
  return new THREE.Quaternion(x, y, z, rz >> 15 ? -w : w);
}

/** Decodes constant frameanim bone locals at `base` (advancing over flagged bones); null if not frameanim constant data. */
export function decodeFrameAnimConstant(
  view: DataView,
  base: number,
  rest: PoseBone[],
): PoseBone[] | null {
  const constantOffset = view.getInt32(base, true);
  if (constantOffset <= 0) return null;
  const count = rest.length;
  if (base + FRAMEANIM_HEADER_SIZE + count > view.byteLength) return null;
  const flags = new Uint8Array(count);
  for (let i = 0; i < count; i++) flags[i] = view.getUint8(base + FRAMEANIM_HEADER_SIZE + i);
  const out = rest.map((b) => ({ pos: b.pos.clone(), quat: b.quat.clone() }));
  let p = base + constantOffset;
  for (let i = 0; i < count; i++) {
    const f = flags[i]!;
    if (!f) continue;
    if (f & CONST_ROT2) {
      if (p + 6 > view.byteLength) return null;
      out[i]!.quat = quat48s(view, p);
      p += 6;
    }
    if (f & RAW_ROT) {
      if (p + 6 > view.byteLength) return null;
      out[i]!.quat = quat48(view, p);
      p += 6;
    }
    if (f & RAW_POS) {
      if (p + 6 > view.byteLength) return null;
      out[i]!.pos = new THREE.Vector3(
        THREE.DataUtils.fromHalfFloat(view.getUint16(p, true)),
        THREE.DataUtils.fromHalfFloat(view.getUint16(p + 2, true)),
        THREE.DataUtils.fromHalfFloat(view.getUint16(p + 4, true)),
      );
      p += 6;
    }
    if (f & CONST_POS2) {
      if (p + 12 > view.byteLength) return null;
      out[i]!.pos = new THREE.Vector3(view.getFloat32(p, true), view.getFloat32(p + 4, true), view.getFloat32(p + 8, true));
      p += 12;
    }
    // ANIM_POS / ANIM_ROT / ANIM_ROT2 tracks are not used by viewmodel idle constants.
    if (f & 0x10 || f & 0x04 || f & 0x08 || f & 0x80) return null;
  }
  return out;
}

function worldMatrices(bones: { parent: number }[], pose: PoseBone[]): THREE.Matrix4[] {
  const out: THREE.Matrix4[] = [];
  for (let i = 0; i < pose.length; i++) {
    const m = new THREE.Matrix4().compose(pose[i]!.pos, pose[i]!.quat, new THREE.Vector3(1, 1, 1));
    const parent = bones[i]!.parent;
    if (parent >= 0 && parent < out.length) m.premultiply(out[parent]!);
    out.push(m);
  }
  return out;
}

/**
 * Re-expresses an idle pose in the rest-pose frame of the weapon anchor bone
 * (`*_parent`): the gun stays where the rest pose put it and the hands come to it.
 */
export function normalizeIdlePose(
  rest: PoseBone[],
  idle: PoseBone[],
  bones: { name: string; parent: number }[],
): PoseBone[] | null {
  const anchor = bones.findIndex((b) => /_parent$/i.test(b.name));
  if (anchor < 0) return null;
  const restWorld = worldMatrices(bones, rest);
  const idleWorld = worldMatrices(bones, idle);
  const deltaInv = new THREE.Matrix4().multiplyMatrices(idleWorld[anchor]!, restWorld[anchor]!.clone().invert()).invert();
  const world = idleWorld.map((m) => new THREE.Matrix4().multiplyMatrices(deltaInv, m));
  return bones.map((b, i) => {
    const local = b.parent >= 0 ? world[b.parent]!.clone().invert().multiply(world[i]!) : world[i]!;
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    local.decompose(pos, quat, new THREE.Vector3());
    return { pos, quat };
  });
}

/** Finds the idle animation's frameanim data offset (bytes), or null when the model has none. */
function idleDataOffset(mdl: MdlIdleLike, mdlView: DataView, ani: DataView | null): { view: DataView; base: number } | null {
  let index = mdl.animDescriptions.findIndex((a) => /idle/i.test(a.name));
  if (index < 0) return null;
  const desc = mdl.animDescriptions[index]!;
  if (!(desc.flags & ANIM_FLAG_FRAMEANIM)) return null;
  if (desc.animblock > 0) {
    if (!ani) return null;
    const blockPos = mdl.header.animblockindex + desc.animblock * 8;
    if (blockPos + 8 > mdlView.byteLength) return null;
    const base = mdlView.getInt32(blockPos, true) + desc.animindex;
    if (base < 0 || base + FRAMEANIM_HEADER_SIZE > ani.byteLength) return null;
    return { view: ani, base };
  }
  const base = mdl.header.localanimindex + index * ANIMDESC_SIZE + desc.animindex;
  if (base < 0 || base + FRAMEANIM_HEADER_SIZE > mdlView.byteLength) return null;
  return { view: mdlView, base };
}

/** Bakes the idle grip pose into the skeleton's bones, re-anchored so the weapon keeps its rest placement. */
export function applyIdlePose(mdl: MdlIdleLike, aniBuffer: ArrayBuffer | null): boolean {
  if (!aniBuffer) return false;
  const mdlView = new DataView((mdl as unknown as { buffer: ArrayBuffer }).buffer);
  const found = idleDataOffset(mdl, mdlView, new DataView(aniBuffer));
  if (!found) return false;
  const rest = mdl.bones.map((b) => ({ pos: b.pos, quat: b.quaternion }));
  const idle = decodeFrameAnimConstant(found.view, found.base, rest);
  if (!idle) return false;
  const normalized = normalizeIdlePose(rest, idle, mdl.bones);
  if (!normalized) return false;
  mdl.bones.forEach((b, i) => {
    b.pos.copy(normalized[i]!.pos);
    b.quaternion.copy(normalized[i]!.quat);
  });
  return true;
}
