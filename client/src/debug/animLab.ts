// Animation lab (`/?debugAnims=1`): every gun and knife viewmodel on one page
// playing the real CS:GO `.ani` clips (idle, fire/attack, reload/inspect, draw)
// with the bone-merged team arms, using the same poses/framing as the game.
import * as THREE from 'three';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { loadSourceModel } from '../modelLoader';
import {
  applyPoseFrame,
  clipDuration,
  pickInspectClip,
  sampleClipPose,
  type ModelAnimations,
  type ModelClip,
  type PoseBone,
} from '../render/anim';
import type { GameData } from '../render/scene';
import type { Team } from '../net/protocol';
import {
  applyArmPose,
  GLOVE_MODEL_URL,
  prepareSourceGroup,
} from '../render/viewmodel';

declare global {
  interface Window {
    __labReady?: boolean;
    __lab?: {
      setMode: (mode: LabMode) => void;
      mode: () => LabMode;
      items: () => { id: string; kind: string; clips: string[]; clip: string }[];
      errors: string[];
      pause: (paused: boolean) => void;
      seek: (seconds: number) => void;
    };
  }
}

type LabMode = 'auto' | 'idle' | 'fire' | 'reload' | 'inspect' | 'draw';

interface ArmPartTemplate {
  group: THREE.Group;
  bones: THREE.Bone[];
  rest: Map<THREE.Bone, THREE.Matrix4>;
}

interface ArmPart {
  group: THREE.Group;
  bones: THREE.Bone[];
  rest: Map<THREE.Bone, THREE.Matrix4>;
}

interface Tile {
  id: string;
  kind: 'gun' | 'knife';
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  root: THREE.Group;
  weaponGroup: THREE.Group;
  bones: THREE.Bone[];
  animations?: ModelAnimations;
  arms: ArmPart[];
  card: HTMLElement;
  clipEl: HTMLElement;
  lastClip: string;
  clipName: string;
}

const BG = [0x20262e, 0x242b34];
const HEADER_H = 58;
const GAP = 10;
const MODES: LabMode[] = ['auto', 'idle', 'fire', 'reload', 'inspect', 'draw'];

function isLabMode(value: string | null): value is LabMode {
  return value !== null && (MODES as string[]).includes(value);
}

async function fetchWeapons(): Promise<GameData> {
  const res = await fetch('/api/weapons');
  if (!res.ok) throw new Error(`GET /api/weapons failed: ${res.status}`);
  return (await res.json()) as GameData;
}

async function loadArmTemplate(url: string): Promise<ArmPartTemplate[]> {
  const sources = await Promise.all([
    loadSourceModel(url),
    loadSourceModel(GLOVE_MODEL_URL).catch(() => null),
  ]);
  const parts: ArmPartTemplate[] = [];
  for (const src of sources) {
    if (!src) continue;
    prepareSourceGroup(src.group);
    src.group.updateMatrixWorld(true);
    const rest = new Map<THREE.Bone, THREE.Matrix4>();
    for (const bone of src.bones) rest.set(bone, bone.matrix.clone());
    parts.push({ group: src.group, bones: src.bones, rest });
  }
  return parts;
}

function cloneArmPart(template: ArmPartTemplate): ArmPart {
  const group = cloneSkeleton(template.group) as THREE.Group;
  const byName = new Map<string, THREE.Bone>();
  group.traverse((obj) => {
    const bone = obj as THREE.Bone;
    if (bone.isBone && bone.name) byName.set(bone.name, bone);
  });
  const bones: THREE.Bone[] = [];
  const rest = new Map<THREE.Bone, THREE.Matrix4>();
  for (const tb of template.bones) {
    const cloned = byName.get(tb.name);
    if (!cloned) continue;
    bones.push(cloned);
    rest.set(cloned, template.rest.get(tb)!.clone());
  }
  return { group, bones, rest };
}

function pickFireList(a: ModelAnimations): ModelClip[] {
  if (a.fire.length > 0) return a.fire;
  if (a.attack.length > 0) {
    const preferred = ['light_miss1', 'light_hit1', 'heavy_miss1', 'heavy_hit1'];
    const picked = preferred
      .map((n) => a.attack.find((c) => c.name.toLowerCase().endsWith(n)))
      .filter((c): c is ModelClip => Boolean(c));
    return picked.length > 0 ? picked : a.attack;
  }
  return [];
}

function resolveClip(
  tile: Tile,
  mode: Exclude<LabMode, 'auto'>,
  t: number,
  phaseDur?: number,
): { clip: ModelClip; time: number; loop: boolean } | null {
  const a = tile.animations;
  if (!a) return null;
  const idle = a.idle;
  if (mode === 'idle') return idle ? { clip: idle, time: t, loop: true } : null;
  if (mode === 'fire') {
    const list = pickFireList(a);
    if (list.length === 0) return idle ? { clip: idle, time: t, loop: true } : null;
    const idx = Math.floor(t / 2.0) % list.length;
    const clip = list[idx]!;
    const local = phaseDur !== undefined ? Math.min(t, phaseDur) : t % 2.0;
    return { clip, time: local, loop: false };
  }
  if (mode === 'reload') {
    const list = a.reload ? [a.reload] : a.attack.length > 0 ? [a.attack[a.attack.length - 1]!] : a.inspect;
    const clip = list[0] ?? idle;
    if (!clip) return null;
    const local = phaseDur !== undefined ? Math.min(t, phaseDur) : t % (clipDuration(clip) + 0.35);
    return { clip, time: local, loop: false };
  }
  if (mode === 'inspect') {
    const primary = pickInspectClip(a);
    const list = primary
      ? [primary, ...a.inspect.filter((c) => c !== primary)]
      : a.attack.length > 0
        ? a.attack
        : idle
          ? [idle]
          : [];
    if (list.length === 0) return null;
    const idx = Math.floor(t / 3.0) % list.length;
    const clip = list[idx]!;
    const local = phaseDur !== undefined ? Math.min(t, phaseDur) : t % (clipDuration(clip) + 0.25);
    return { clip, time: local, loop: false };
  }
  const draw = a.draw ?? idle;
  if (!draw) return null;
  const local = phaseDur !== undefined ? Math.min(t, phaseDur) : t % (clipDuration(draw) + 0.3);
  return { clip: draw, time: local, loop: false };
}

const AUTO_PHASES: { mode: Exclude<LabMode, 'auto'>; dur: number }[] = [
  { mode: 'idle', dur: 1.0 },
  { mode: 'fire', dur: 1.8 },
  { mode: 'reload', dur: 2.2 },
  { mode: 'draw', dur: 1.1 },
];
const AUTO_TOTAL = AUTO_PHASES.reduce((sum, p) => sum + p.dur, 0);

/** Renders the weapon + knife animation gallery with one shared WebGL renderer (scissored tiles). */
export async function startAnimLab(container: HTMLElement, queryMode: string | null): Promise<void> {
  window.__labReady = false;
  const errors: string[] = [];
  let mode: LabMode = isLabMode(queryMode) ? queryMode : 'auto';
  let clock = 0;
  let paused = false;

  container.innerHTML = '';
  const bar = document.createElement('div');
  bar.className = 'anim-lab-bar';
  const title = document.createElement('div');
  title.className = 'anim-lab-title';
  title.textContent = 'Web-Strike animation lab - real CS:GO idle / fire / reload / inspect / draw clips';
  bar.appendChild(title);
  const buttons: HTMLButtonElement[] = [];
  for (const m of MODES) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = m === 'auto' ? 'Auto cycle' : m[0]!.toUpperCase() + m.slice(1);
    btn.dataset.mode = m;
    btn.addEventListener('click', () => setMode(m));
    bar.appendChild(btn);
    buttons.push(btn);
  }
  const status = document.createElement('span');
  status.className = 'anim-lab-status';
  status.textContent = 'loading models...';
  bar.appendChild(status);
  const stage = document.createElement('div');
  stage.className = 'anim-lab-stage';
  container.append(bar, stage);

  const style = document.createElement('style');
  style.textContent = `
    html,body{margin:0;height:auto!important;overflow:auto!important;background:#12161b;color:#e8e2d4;font-family:system-ui,Segoe UI,sans-serif;}
    #app{height:auto!important;min-height:0!important;overflow:visible!important;}
    .anim-lab-bar{height:${HEADER_H}px;display:flex;align-items:center;gap:8px;padding:0 12px;box-sizing:border-box;
      background:#161b22;border-bottom:1px solid rgba(255,255,255,.08);position:sticky;top:0;z-index:20;}
    .anim-lab-title{font-weight:700;font-size:14px;letter-spacing:.02em;margin-right:10px;white-space:nowrap;}
    .anim-lab-bar button{background:#232b35;color:#d8d2c4;border:1px solid rgba(255,255,255,.14);border-radius:5px;
      padding:5px 10px;font-size:12px;cursor:pointer;}
    .anim-lab-bar button.is-on{background:#d7a14a;color:#1a1408;border-color:#d7a14a;font-weight:700;}
    .anim-lab-status{font-size:12px;color:#9aa4b0;margin-left:auto;}
    .anim-lab-stage{position:relative;}
    .anim-lab-stage canvas{display:block;}
    .anim-lab-card{position:absolute;pointer-events:none;border:1px solid rgba(255,255,255,.09);border-radius:5px;
      box-sizing:border-box;overflow:hidden;background:linear-gradient(180deg,rgba(10,13,17,.72),rgba(10,13,17,0) 34%);}
    .anim-lab-name{font-size:12px;font-weight:700;letter-spacing:.03em;padding:5px 7px 0;text-transform:uppercase;color:#f0e9d8;}
    .anim-lab-clip{font-size:11px;padding:1px 7px 0;color:#9fc7e8;font-family:Consolas,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  `;
  document.head.appendChild(style);

  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
  } catch (err) {
    status.textContent = `WebGL failed: ${err instanceof Error ? err.message : String(err)}`;
    window.__labReady = true;
    return;
  }
  renderer.setPixelRatio(1);
  renderer.setClearColor(BG[0], 1);
  stage.appendChild(renderer.domElement);

  let weapons: GameData;
  try {
    weapons = await fetchWeapons();
  } catch (err) {
    status.textContent = `Failed to load weapons: ${String(err)}`;
    window.__labReady = true;
    return;
  }
  const teamArms = {} as Record<Team, ArmPartTemplate[]>;
  const armUrls = weapons.arms ?? {};
  await Promise.all(
    (['raiders', 'wardens'] as Team[]).map(async (team) => {
      const url = armUrls[team];
      teamArms[team] = url
        ? await loadArmTemplate(url).catch((err) => {
            errors.push(`arms ${team}: ${String(err)}`);
            return [];
          })
        : [];
    }),
  );

  const entries: { id: string; kind: 'gun' | 'knife'; view: string; anim?: string; team: Team; mode: string }[] = [];
  for (const [id, w] of Object.entries(weapons.weapons)) {
    if (!w.model?.view) continue;
    entries.push({
      id,
      kind: w.model.anim ? 'knife' : 'gun',
      view: w.model.view,
      anim: w.model.anim,
      team: w.team === 'wardens' ? 'wardens' : 'raiders',
      mode: 'gun',
    });
  }
  for (const k of weapons.knives ?? []) {
    if (!k.model?.view || entries.some((e) => e.id === k.id)) continue;
    entries.push({
      id: k.id ?? 'knife',
      kind: 'knife',
      view: k.model.view,
      anim: k.model.anim,
      team: 'raiders',
      mode: 'knife',
    });
  }
  // display order: guns first (default blade is a knife entry), then knives.
  entries.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'gun' ? -1 : 1));
  const kindFilter = new URLSearchParams(window.location.search).get('labkind');
  const shown = kindFilter === 'gun' || kindFilter === 'knife' ? entries.filter((e) => e.kind === kindFilter) : entries;

  const tiles: Tile[] = [];
  const makeTile = async (
    entry: (typeof entries)[number],
    rect: { x: number; y: number; w: number; h: number },
  ): Promise<Tile | null> => {
    try {
      const loaded = await loadSourceModel(entry.view, { animations: true, animSourceUrl: entry.anim });
      prepareSourceGroup(loaded.group);
      loaded.group.rotation.set(-Math.PI / 2, 0, 0);
      const scene = new THREE.Scene();
      scene.add(new THREE.AmbientLight(0xffffff, 1.7));
      const key = new THREE.DirectionalLight(0xffffff, 1.9);
      key.position.set(2, 3, 1);
      scene.add(key);
      const root = new THREE.Group();
      scene.add(root);
      root.add(loaded.group);
      const arms: ArmPart[] = [];
      const [ax, ay, az] = [0, 0, 0];
      for (const template of teamArms[entry.team] ?? []) {
        const part = cloneArmPart(template);
        part.group.rotation.x = -Math.PI / 2;
        part.group.position.set(ax, az, -ay);
        root.add(part.group);
        arms.push(part);
      }
      // CS:GO viewmodel animations live in camera space: Source +X forward,
      // +Y left, +Z up. prepareSourceGroup already maps Z-up -> Y-up; a +90°
      // yaw on the root maps Source +X to Three -Z (forward).
      root.position.set(0, 0, 0);
      root.rotation.set(0, Math.PI / 2, 0);
      root.scale.setScalar(1);
      // viewmodel_fov 60 is horizontal in CS:GO; convert to Three's vertical FOV.
      const hfov = Number(new URLSearchParams(window.location.search).get('labhfov')) || 60;
      const fov = THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(hfov / 2)) / (rect.w / rect.h)));
      const camera = new THREE.PerspectiveCamera(fov, rect.w / rect.h, 1, 160);
      const card = document.createElement('div');
      card.className = 'anim-lab-card';
      card.style.left = `${rect.x}px`;
      card.style.top = `${rect.y}px`;
      card.style.width = `${rect.w}px`;
      card.style.height = `${rect.h}px`;
      card.dataset.id = entry.id;
      const name = document.createElement('div');
      name.className = 'anim-lab-name';
      name.textContent = `${entry.id} (${entry.kind})`;
      const clipEl = document.createElement('div');
      clipEl.className = 'anim-lab-clip';
      clipEl.textContent = loaded.animations ? 'no idle clip' : 'no clips';
      card.append(name, clipEl);
      stage.appendChild(card);
      if (!loaded.animations) errors.push(`${entry.id}: no decoded animation clips`);
      return {
        id: entry.id,
        kind: entry.kind,
        scene,
        camera,
        root,
        weaponGroup: loaded.group,
        bones: loaded.bones,
        animations: loaded.animations,
        arms,
        card,
        clipEl,
        lastClip: '',
        clipName: '',
      };
    } catch (err) {
      errors.push(`${entry.id}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  };

  const layout = () => {
    const W = Math.max(640, window.innerWidth);
    const cols = W >= 1500 ? 5 : W >= 1000 ? 4 : W >= 640 ? 3 : 2;
    const tileW = Math.floor((W - GAP * (cols + 1)) / cols);
    const tileH = Math.round((tileW * 9) / 16);
    const rows = Math.ceil(shown.length / cols);
    const stageH = GAP + rows * (tileH + GAP);
    renderer.setSize(W, stageH, false);
    renderer.domElement.style.width = `${W}px`;
    renderer.domElement.style.height = `${stageH}px`;
    stage.style.height = `${stageH}px`;
    return { W, cols, tileW, tileH, rows, stageH };
  };
  let geo = layout();

  const created = await Promise.all(
    shown.map((entry, i) => {
      const row = Math.floor(i / geo.cols);
      const col = i % geo.cols;
      const x = GAP + col * (geo.tileW + GAP);
      const y = GAP + row * (geo.tileH + GAP);
      return makeTile(entry, { x, y, w: geo.tileW, h: geo.tileH });
    }),
  );
  for (const tile of created) if (tile) tiles.push(tile);

  status.textContent = `${tiles.length} models - ${errors.length} issue${errors.length === 1 ? '' : 's'}`;

  const applyFrame = (tile: Tile, frame: PoseBone[]): void => {
    applyPoseFrame(tile.bones, frame);
    for (const arm of tile.arms) applyArmPose(tile.weaponGroup, arm.bones, arm.rest);
  };

  const setClipLabel = (tile: Tile, clip: ModelClip): void => {
    if (tile.lastClip === clip.name) return;
    tile.lastClip = clip.name;
    tile.clipName = clip.name;
    tile.clipEl.textContent = `${clip.name} - ${clip.frames.length}f @${Math.round(clip.fps)}fps`;
    tile.card.dataset.clip = clip.name;
  };

  const updateButtons = (): void => {
    for (const btn of buttons) btn.classList.toggle('is-on', btn.dataset.mode === mode);
  };
  const setMode = (next: LabMode): void => {
    mode = next;
    clock = 0;
    for (const tile of tiles) tile.lastClip = '';
    updateButtons();
  };
  updateButtons();
  window.__lab = {
    setMode,
    mode: () => mode,
    items: () => tiles.map((t) => ({ id: t.id, kind: t.kind, clips: t.animations?.clips.map((c) => c.name) ?? [], clip: t.clipName })),
    errors,
    pause: (p: boolean) => {
      paused = p;
    },
    seek: (seconds: number) => {
      clock = seconds;
    },
  };

  let last = performance.now();
  const frameLoop = (now: number): void => {
    if (!document.body.contains(stage)) return;
    const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
    last = now;
    if (!paused) clock += dt;
    let phaseMode: Exclude<LabMode, 'auto'> = 'idle';
    let phaseT = clock;
    let phaseDur: number | undefined;
    if (mode === 'auto') {
      let t = clock % AUTO_TOTAL;
      let phase = AUTO_PHASES[0]!;
      for (const p of AUTO_PHASES) {
        if (t < p.dur) {
          phase = p;
          phaseT = t;
          break;
        }
        t -= p.dur;
      }
      phaseMode = phase.mode;
      phaseDur = phase.dur;
    } else {
      phaseMode = mode;
      phaseT = clock;
    }
    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i]!;
      const selected = resolveClip(tile, phaseMode, phaseT, phaseDur);
      if (selected) {
        const pose = sampleClipPose(selected.clip, selected.time, selected.loop);
        applyFrame(tile, pose);
        setClipLabel(tile, selected.clip);
      } else if (tile.animations?.idle) {
        applyFrame(tile, sampleClipPose(tile.animations.idle, 0, true));
        setClipLabel(tile, tile.animations.idle);
      }
      const row = Math.floor(i / geo.cols);
      const col = i % geo.cols;
      const x = GAP + col * (geo.tileW + GAP);
      const y = GAP + row * (geo.tileH + GAP);
      renderer.setViewport(x, geo.stageH - y - geo.tileH, geo.tileW, geo.tileH);
      renderer.setScissor(x, geo.stageH - y - geo.tileH, geo.tileW, geo.tileH);
      renderer.setScissorTest(true);
      renderer.setClearColor(BG[i % 2]!, 1);
      tile.camera.aspect = geo.tileW / geo.tileH;
      tile.camera.updateProjectionMatrix();
      renderer.clear();
      renderer.render(tile.scene, tile.camera);
    }
    requestAnimationFrame(frameLoop);
  };
  requestAnimationFrame(frameLoop);
  window.__labReady = true;

  window.addEventListener('resize', () => {
    const next = layout();
    const colsChanged = next.cols !== geo.cols;
    geo = next;
    if (colsChanged) window.location.reload();
  });
}
