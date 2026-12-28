import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import {
  decodeFrameAnimFrames,
  decodeMdlClips,
  pickIdleClip,
  pickInspectClip,
  remapClipsRaw,
  sampleClipPose,
  type AnimBone,
  type MdlAnimModel,
} from './anim';

function writeQuat48sIdentity(view: DataView, off: number): void {
  view.setUint16(off, 0x4000, true);
  view.setUint16(off + 2, 0x4000, true);
  view.setUint16(off + 4, 0x4000, true);
}

function writeHalf3(view: DataView, off: number, x: number, y: number, z: number): void {
  view.setUint16(off, THREE.DataUtils.toHalfFloat(x), true);
  view.setUint16(off + 2, THREE.DataUtils.toHalfFloat(y), true);
  view.setUint16(off + 4, THREE.DataUtils.toHalfFloat(z), true);
}

describe('frameanim clip decoding', () => {
  it('decodes constant tracks and per-frame position/rotation tracks', () => {
    const nb = 2;
    const base = 0;
    const constOff = 24 + nb; // 26
    const frameOff = constOff + 12;
    const stride = 12;
    const view = new DataView(new ArrayBuffer(frameOff + stride * 2 + 4));
    view.setInt32(base, constOff, true);
    view.setInt32(base + 4, frameOff, true);
    view.setInt32(base + 8, stride, true);
    view.setUint8(base + 24, 0x41); // bone 0: constant rot2 + raw pos
    view.setUint8(base + 25, 0x84); // bone 1: per-frame rot2 + pos
    writeQuat48sIdentity(view, constOff);
    writeHalf3(view, constOff + 6, 1, 2, -1);
    writeQuat48sIdentity(view, frameOff);
    writeHalf3(view, frameOff + 6, 3, 4, 5);
    writeQuat48sIdentity(view, frameOff + stride);
    writeHalf3(view, frameOff + stride + 6, 6, 7, 8);

    const rest = [0, 1].map((i) => ({
      pos: new THREE.Vector3(i, i, i),
      quat: new THREE.Quaternion(),
    }));
    const frames = decodeFrameAnimFrames(view, base, rest, 2);
    expect(frames).not.toBeNull();
    expect(frames!.length).toBe(2);
    expect(frames![0]![0]!.pos.toArray()).toEqual([1, 2, -1]);
    expect(frames![1]![0]!.pos.toArray()).toEqual([1, 2, -1]);
    expect(frames![0]![0]!.quat.w).toBeCloseTo(1, 5);
    expect(frames![0]![1]!.pos.toArray()).toEqual([3, 4, 5]);
    expect(frames![1]![1]!.pos.toArray()).toEqual([6, 7, 8]);
  });

  it('decodes sectioned animations including the standalone last-frame section', () => {
    const descOff = 0x100;
    const sectionOff = descOff + 0x80;
    const sectionBase = 0x100; // relative to descriptor
    const buf = new ArrayBuffer(0x400);
    const view = new DataView(buf);
    // Section table entries: [block=0, relative offset from descriptor].
    view.setInt32(sectionOff, 0, true);
    view.setInt32(sectionOff + 4, sectionBase, true); // s0: frames 0-1
    view.setInt32(sectionOff + 8, 0, true);
    view.setInt32(sectionOff + 12, sectionBase + 0x80, true); // s1: frames 2-3
    view.setInt32(sectionOff + 16, 0, true);
    view.setInt32(sectionOff + 20, 0, true); // unused spare
    view.setInt32(sectionOff + 24, 0, true);
    view.setInt32(sectionOff + 28, sectionBase + 0x100, true); // s3: last frame

    const writeSection = (rel: number, stride: number, positions: number[][], flags: number) => {
      const base = descOff + rel;
      const fo = 24 + 1; // one bone
      if (stride > 0) view.setInt32(base, 0, true);
      else view.setInt32(base, fo, true);
      view.setInt32(base + 4, fo, true);
      view.setInt32(base + 8, stride, true);
      view.setUint8(base + 24, flags);
      for (let f = 0; f < positions.length; f++) {
        const p = base + fo + f * stride;
        writeQuat48sIdentity(view, p);
        writeHalf3(view, p + 6, positions[f]![0]!, positions[f]![1]!, positions[f]![2]!);
      }
    };
    writeSection(sectionBase, 12, [[1, 0, 0], [2, 0, 0]], 0x84);
    writeSection(sectionBase + 0x80, 12, [[3, 0, 0], [4, 0, 0]], 0x84);
    // Last-frame section: constant-only frameanim (stride 0) with pos (5,0,0).
    const lb = descOff + sectionBase + 0x100;
    view.setInt32(lb, 25, true); // constantOffset -> 24 + 1 flags
    view.setInt32(lb + 4, 25, true);
    view.setInt32(lb + 8, 0, true);
    view.setUint8(lb + 24, 0x41);
    writeQuat48sIdentity(view, lb + 25);
    writeHalf3(view, lb + 31, 5, 0, 0);

    const restBone: AnimBone = {
      name: 'v_weapon.gun_parent',
      parent: -1,
      pos: new THREE.Vector3(),
      quat: new THREE.Quaternion(),
    };
    const mdl: MdlAnimModel = {
      bones: [restBone],
      animDescriptions: [
        {
          name: '@test',
          fps: 30,
          flags: 0x40,
          numframes: 5,
          animblock: 0,
          animindex: 0,
          sectionindex: 0x80,
          sectionframes: 2,
        },
      ],
      header: { localanimindex: descOff, animblockindex: 0 },
      buffer: buf,
    };
    const clips = decodeMdlClips(mdl, null);
    expect(clips).toHaveLength(1);
    expect(clips[0]!.frames.map((f) => f[0]!.pos.x)).toEqual([1, 2, 3, 4, 5]);
  });

  it('skips delta/masked idle clips when a full idle exists and samples clips by time', () => {
    const clip = (name: string, flags: number, n: number) => ({
      name,
      fps: 10,
      flags,
      frames: Array.from({ length: n }, (_, i) => [
        { pos: new THREE.Vector3(i, 0, 0), quat: new THREE.Quaternion() },
      ]),
    });
    const clips = [clip('idle_masked', 0x44, 2), clip('idle_full', 0x40, 3)];
    expect(pickIdleClip(clips)).toBe(1);
    expect(pickInspectClip({
      clips: [],
      idle: null,
      fire: [],
      reload: null,
      draw: null,
      attack: [],
      inspect: [clip('@s_left_hand_inspect', 0x40, 1), clip('@lookat01', 0x40, 1)],
    })?.name).toBe('@lookat01');
    expect(sampleClipPose(clips[1]!, 0.25, false)[0]!.pos.x).toBe(2);
    expect(sampleClipPose(clips[1]!, 0.95, true)[0]!.pos.x).toBe(0);
  });

  it('remaps bone-local frames from an animation skeleton onto a viewmodel skeleton by name', () => {
    const src: AnimBone[] = [
      { name: 'root', parent: -1, pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
      { name: 'child', parent: 0, pos: new THREE.Vector3(10, 0, 0), quat: new THREE.Quaternion() },
    ];
    const dst: AnimBone[] = [
      { name: 'root', parent: -1, pos: new THREE.Vector3(), quat: new THREE.Quaternion() },
      { name: 'child', parent: 0, pos: new THREE.Vector3(0, 0, 0), quat: new THREE.Quaternion() },
      { name: 'extra', parent: 0, pos: new THREE.Vector3(1, 0, 0), quat: new THREE.Quaternion() },
    ];
    const raw = [
      {
        name: 'idle',
        fps: 30,
        frames: [
          [
            { pos: new THREE.Vector3(2, 0, 0), quat: new THREE.Quaternion() },
            { pos: new THREE.Vector3(3, 1, 0), quat: new THREE.Quaternion() },
          ],
        ],
      },
    ];
    const out = remapClipsRaw(raw, src, dst);
    expect(out[0]!.frames[0]![1]!.pos.toArray()).toEqual([3, 1, 0]);
    expect(out[0]!.frames[0]![2]!.pos.toArray()).toEqual([1, 0, 0]);
  });
});
