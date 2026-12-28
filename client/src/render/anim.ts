// CS:GO viewmodel animations (external .ani blocks, FRAMEANIM layout).
// Each clip is decoded into per-frame local bone poses and re-anchored to the
// weapon's rest pose so the tuned viewmodel framing (and hands on the grip)
// stays intact while real idle/fire/reload/draw/inspect motion plays.
import * as THREE from 'three';

export interface PoseBone {
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

export interface AnimBone {
  name: string;
  parent: number;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
}

export interface AnimDesc {
  name: string;
  fps: number;
  flags: number;
  numframes: number;
  animblock: number;
  animindex: number;
  sectionindex?: number;
  sectionframes?: number;
}

export interface MdlAnimModel {
  bones: AnimBone[];
  animDescriptions: AnimDesc[];
  header: { localanimindex: number; animblockindex: number };
  buffer: ArrayBuffer;
}

export interface ModelClip {
  name: string;
  fps: number;
  flags?: number;
  frames: PoseBone[][];
}

export interface ModelAnimations {
  clips: ModelClip[];
  idle: ModelClip | null;
  fire: ModelClip[];
  reload: ModelClip | null;
  draw: ModelClip | null;
  inspect: ModelClip[];
  attack: ModelClip[];
}

const ANIM_FLAG_FRAMEANIM = 0x40;
const ANIMDESC_SIZE = 100;
const FRAMEANIM_HEADER_SIZE = 24;

function quat48s(view: DataView, off: number): THREE.Quaternion {
  const d0 = view.getUint16(off, true);
  const d1 = view.getUint16(off + 2, true);
  const d2 = view.getUint16(off + 4, true);
  const index = (d1 >> 15) + (d0 >> 15) * 2;
  const q = [0, 0, 0, 0];
  q[index] = ((d0 & 0x7fff) - 16384) / 23168;
  q[(index + 1) % 4] = ((d1 & 0x7fff) - 16384) / 23168;
  q[(index + 2) % 4] = ((d2 & 0x7fff) - 16384) / 23168;
  const derived = Math.sqrt(
    Math.max(0, 1 - q[index]! ** 2 - q[(index + 1) % 4]! ** 2 - q[(index + 2) % 4]! ** 2),
  );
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

function half3(view: DataView, off: number): THREE.Vector3 {
  return new THREE.Vector3(
    THREE.DataUtils.fromHalfFloat(view.getUint16(off, true)),
    THREE.DataUtils.fromHalfFloat(view.getUint16(off + 2, true)),
    THREE.DataUtils.fromHalfFloat(view.getUint16(off + 4, true)),
  );
}

function float3(view: DataView, off: number): THREE.Vector3 {
  return new THREE.Vector3(view.getFloat32(off, true), view.getFloat32(off + 4, true), view.getFloat32(off + 8, true));
}

/** Decodes `frameCount` frames of a FRAMEANIM block at `base`; null if malformed. */
export function decodeFrameAnimFrames(
  view: DataView,
  base: number,
  rest: PoseBone[],
  frameCount: number,
  localStart = 0,
): PoseBone[][] | null {
  const count = rest.length;
  if (base < 0 || base + FRAMEANIM_HEADER_SIZE + count > view.byteLength) return null;
  const constantOffset = view.getInt32(base, true);
  const frameOffset = view.getInt32(base + 4, true);
  const stride = view.getInt32(base + 8, true);
  if (stride < 0 || frameCount < 1 || frameCount > 4096 || localStart < 0) return null;
  const flags = new Uint8Array(count);
  for (let i = 0; i < count; i++) flags[i] = view.getUint8(base + FRAMEANIM_HEADER_SIZE + i);

  const baseFrame = rest.map((b) => ({ pos: b.pos.clone(), quat: b.quat.clone() }));
  if (constantOffset > 0) {
    let p = base + constantOffset;
    for (let i = 0; i < count; i++) {
      const f = flags[i]!;
      if (!f) continue;
      if (f & 0x40) {
        if (p + 6 > view.byteLength) return null;
        baseFrame[i]!.quat.copy(quat48s(view, p));
        p += 6;
      } else if (f & 0x02) {
        if (p + 6 > view.byteLength) return null;
        baseFrame[i]!.quat.copy(quat48(view, p));
        p += 6;
      }
      if (f & 0x01) {
        if (p + 6 > view.byteLength) return null;
        baseFrame[i]!.pos.copy(half3(view, p));
        p += 6;
      } else if (f & 0x20) {
        if (p + 12 > view.byteLength) return null;
        baseFrame[i]!.pos.copy(float3(view, p));
        p += 12;
      }
    }
  }

  const out: PoseBone[][] = [];
  for (let frame = 0; frame < frameCount; frame++) {
    const pose = baseFrame.map((b) => ({ pos: b.pos.clone(), quat: b.quat.clone() }));
    if (stride > 0) {
      let p = base + frameOffset + (localStart + frame) * stride;
      if (p < 0 || p + stride > view.byteLength) return null;
      for (let i = 0; i < count; i++) {
        const f = flags[i]!;
        if (!f) continue;
        if (f & 0x80) {
          if (p + 6 > view.byteLength) return null;
          pose[i]!.quat.copy(quat48s(view, p));
          p += 6;
        } else if (f & 0x08) {
          if (p + 6 > view.byteLength) return null;
          pose[i]!.quat.copy(quat48(view, p));
          p += 6;
        }
        if (f & 0x04) {
          if (p + 6 > view.byteLength) return null;
          pose[i]!.pos.copy(half3(view, p));
          p += 6;
        } else if (f & 0x10) {
          if (p + 12 > view.byteLength) return null;
          pose[i]!.pos.copy(float3(view, p));
          p += 12;
        }
      }
    }
    out.push(pose);
  }
  return out;
}

/** Decodes every FRAMEANIM clip in an MDL + its external `.ani` block (sectioned clips included). */
export function decodeMdlClips(mdl: MdlAnimModel, aniBuffer: ArrayBuffer | null): ModelClip[] {
  const rest = mdl.bones.map((b) => ({ pos: b.pos.clone(), quat: b.quat.clone() }));
  const mdlView = new DataView(mdl.buffer);
  const aniView = aniBuffer ? new DataView(aniBuffer) : null;
  const blockStart = (block: number): number | null => {
    const pos = mdl.header.animblockindex + block * 8;
    if (pos < 0 || pos + 8 > mdlView.byteLength) return null;
    const start = mdlView.getInt32(pos, true);
    const end = mdlView.getInt32(pos + 4, true);
    if (start < 0 || end < start) return null;
    return start;
  };
  const resolve = (descriptor: number, block: number, index: number): { view: DataView; base: number } | null => {
    if (block === 0) {
      if (index === 0) return null;
      const base = descriptor + index;
      return base >= 0 && base < mdlView.byteLength ? { view: mdlView, base } : null;
    }
    if (block < 0 || !aniView) return null;
    const start = blockStart(block);
    if (start === null) return null;
    const base = start + index;
    if (base < 0 || base + FRAMEANIM_HEADER_SIZE > aniView.byteLength) return null;
    return { view: aniView, base };
  };
  const clips: ModelClip[] = [];
  for (let i = 0; i < mdl.animDescriptions.length; i++) {
    const desc = mdl.animDescriptions[i]!;
    if (!(desc.flags & ANIM_FLAG_FRAMEANIM)) continue;
    const numframes = desc.numframes;
    if (numframes < 1 || numframes > 4096) continue;
    const descriptor = mdl.header.localanimindex + i * ANIMDESC_SIZE;
    const frames: PoseBone[][] = [];
    let ok = true;
    for (let frame = 0; frame < numframes && ok; ) {
      let block = desc.animblock;
      let index = desc.animindex;
      let local = frame;
      let run = numframes - frame;
      if (desc.sectionframes && desc.sectionframes > 0) {
        if (!desc.sectionindex || desc.sectionindex <= 0) {
          ok = false;
          break;
        }
        let section: number;
        if (numframes > desc.sectionframes && frame === numframes - 1) {
          // The last frame of a sectioned animation lives in its own section.
          section = Math.floor(numframes / desc.sectionframes) + 1;
          local = 0;
          run = 1;
        } else {
          section = Math.floor(frame / desc.sectionframes);
          local = frame % desc.sectionframes;
          run = Math.min(run, desc.sectionframes - local);
          if (numframes > desc.sectionframes) run = Math.min(run, numframes - 1 - frame);
        }
        const pos = descriptor + desc.sectionindex + section * 8;
        if (pos < 0 || pos + 8 > mdlView.byteLength) {
          ok = false;
          break;
        }
        block = mdlView.getInt32(pos, true);
        index = mdlView.getInt32(pos + 4, true);
      }
      const found = resolve(descriptor, block, index);
      if (!found) {
        ok = false;
        break;
      }
      const chunk = decodeFrameAnimFrames(found.view, found.base, rest, run, local);
      if (!chunk) {
        ok = false;
        break;
      }
      frames.push(...chunk);
      frame += run;
    }
    if (!ok || frames.length < numframes) continue;
    clips.push({ name: desc.name, fps: desc.fps > 0 ? desc.fps : 30, flags: desc.flags, frames });
  }
  return clips;
}

/** Idle clip preference shared by guns (2-frame/static or breathing idle) and knives (@idle1). */
export function pickIdleClip(clips: { name: string; flags?: number }[]): number {
  const idle = clips.map((c, i) => ({ c, i })).filter(({ c }) => /idle/i.test(c.name));
  if (idle.length === 0) return -1;
  // Masked/delta idles (STUDIO_DELTA 0x04) rely on another clip's base pose; skip them when a full idle exists.
  const full = idle.filter(({ c }) => c.flags === undefined || (c.flags & 0x04) === 0);
  const pool = full.length > 0 ? full : idle;
  const preferred = pool.find(({ c }) => /^@?idle1?$/i.test(c.name)) ?? pool[0]!;
  return preferred.i;
}

function boneWorld(bones: { parent: number }[], frame: PoseBone[]): THREE.Matrix4[] {
  const out: THREE.Matrix4[] = [];
  const one = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < frame.length; i++) {
    const m = new THREE.Matrix4().compose(frame[i]!.pos, frame[i]!.quat, one);
    const parent = bones[i]?.parent ?? -1;
    if (parent >= 0 && parent < out.length) m.premultiply(out[parent]!);
    out.push(m);
  }
  return out;
}

function localFromWorlds(bones: { parent: number }[], worlds: THREE.Matrix4[]): PoseBone[] {
  const out: PoseBone[] = [];
  for (let i = 0; i < worlds.length; i++) {
    const parent = bones[i]?.parent ?? -1;
    const local =
      parent >= 0 && parent < worlds.length
        ? worlds[parent]!.clone().invert().multiply(worlds[i]!)
        : worlds[i]!.clone();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    local.decompose(pos, quat, new THREE.Vector3());
    out.push({ pos, quat });
  }
  return out;
}

function mapWorldClips(rawClips: ModelClip[], sourceBones: AnimBone[], targetBones: AnimBone[]): ModelClip[] {
  const srcByName = new Map<string, number>();
  sourceBones.forEach((b, i) => srcByName.set(b.name, i));
  const tgtParent = targetBones.map((b) => b.parent);
  const identity = new THREE.Matrix4();
  const tgtRestLocal = targetBones.map((b) =>
    new THREE.Matrix4().compose(b.pos, b.quat, new THREE.Vector3(1, 1, 1)),
  );
  const mappedIdx = targetBones.map((b) => (srcByName.has(b.name) ? srcByName.get(b.name)! : -1));

  const out: ModelClip[] = [];
  for (const clip of rawClips) {
    const frames: PoseBone[][] = [];
    for (const frame of clip.frames) {
      const worlds = boneWorld(sourceBones, frame);
      const tgtWorlds: (THREE.Matrix4 | undefined)[] = new Array(targetBones.length);
      const resolve = (i: number): THREE.Matrix4 => {
        const cached = tgtWorlds[i];
        if (cached) return cached;
        const mapped = mappedIdx[i]!;
        let world: THREE.Matrix4;
        if (mapped >= 0) {
          world = worlds[mapped]!;
        } else {
          const parent = tgtParent[i]!;
          const pWorld = parent >= 0 && parent < targetBones.length ? resolve(parent) : identity;
          world = new THREE.Matrix4().multiplyMatrices(pWorld, tgtRestLocal[i]!);
        }
        tgtWorlds[i] = world;
        return world;
      };
      for (let i = 0; i < targetBones.length; i++) resolve(i);
      frames.push(localFromWorlds(targetBones, tgtWorlds as THREE.Matrix4[]));
    }
    out.push({ name: clip.name, fps: clip.fps, flags: clip.flags, frames });
  }
  return out;
}

/**
 * Maps raw animation-model clips onto a viewmodel skeleton by bone name (world
 * transforms preserved). CS:GO viewmodel animations are authored in viewmodel
 * camera space, so all idle/fire/reload poses share the game's real framing.
 */
export function remapClipsRaw(rawClips: ModelClip[], sourceBones: AnimBone[], targetBones: AnimBone[]): ModelClip[] {
  return mapWorldClips(rawClips, sourceBones, targetBones);
}

/** Groups decoded clips into gameplay categories by animation name. */
export function classifyClips(clips: ModelClip[]): ModelAnimations {
  const idleIdx = pickIdleClip(clips);
  const idle = idleIdx >= 0 ? clips[idleIdx]! : null;
  const fire = clips.filter((c) => /fire|shoot/i.test(c.name) && !/inspect|lookat|reload/i.test(c.name));
  const primaryFire = fire.filter((c) => !/firelast/i.test(c.name));
  const reloadList = clips.filter((c) => /reload/i.test(c.name));
  const drawList = clips.filter((c) => /(^|@|_)draw/i.test(c.name));
  const inspectList = clips.filter((c) => /lookat|inspect/i.test(c.name));
  const attack = clips.filter((c) => /(light|heavy)_(miss|hit|backstab)/i.test(c.name));
  return {
    clips,
    idle,
    fire: primaryFire.length > 0 ? primaryFire : fire,
    reload: reloadList[0] ?? null,
    draw: drawList[0] ?? null,
    inspect: inspectList,
    attack,
  };
}

/** Chooses the primary inspect clip (plain `lookat`/`inspect`, skipping left-hand-only variants). */
export function pickInspectClip(a: ModelAnimations): ModelClip | null {
  const exact = a.inspect.find((c) => /^@?lookat\d*$/i.test(c.name));
  if (exact) return exact;
  const inspect = a.inspect.find((c) => /inspect/i.test(c.name) && !/left_hand/i.test(c.name));
  if (inspect) return inspect;
  return a.inspect[0] ?? null;
}

/** Samples a clip frame at `elapsed` seconds (clamped to last frame unless `loop`). */
export function sampleClipPose(clip: ModelClip, elapsed: number, loop: boolean): PoseBone[] {
  const n = clip.frames.length;
  if (n === 0) throw new Error(`clip ${clip.name} has no frames`);
  if (n === 1) return clip.frames[0]!;
  const f = Math.max(0, elapsed * clip.fps);
  let idx: number;
  if (loop) {
    idx = Math.floor(f) % n;
  } else {
    idx = Math.min(n - 1, Math.floor(f));
  }
  return clip.frames[Math.max(0, idx)]!;
}

/** Duration in seconds of a one-shot clip; 0-safe for single-frame clips. */
export function clipDuration(clip: ModelClip): number {
  return Math.max(1 / clip.fps, (clip.frames.length - 1) / clip.fps);
}

/** Copies a local bone pose frame onto Three.js bones. */
export function applyPoseFrame(bones: THREE.Bone[], frame: PoseBone[]): void {
  const n = Math.min(bones.length, frame.length);
  for (let i = 0; i < n; i++) {
    const b = bones[i]!;
    b.position.copy(frame[i]!.pos);
    b.quaternion.copy(frame[i]!.quat);
  }
}
