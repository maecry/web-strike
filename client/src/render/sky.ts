// Desert sky dome: back-side sphere with a 12-band gradient baked into vertex
// colours, plus a sun disc with halo and three pale cloud bands. The whole
// group follows the camera (scene.ts copies its position each frame).
import * as THREE from 'three';

export const SKY_ZENITH = new THREE.Color(0x3f72ab);
export const SKY_HORIZON = new THREE.Color(0xe8d3aa);
export const SKY_RADIUS = 9000;
export const SKY_BANDS = 12;

// Direction from the world towards the warm sun (shared with the key light).
export const SUN_DIRECTION = new THREE.Vector3(-0.44, 0.72, 0.53).normalize();

function cloudTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.clearRect(0, 0, 256, 96);
  const puffs: [number, number, number, number][] = [
    [70, 58, 52, 24],
    [120, 46, 58, 28],
    [172, 56, 54, 24],
    [104, 66, 78, 18],
    [150, 68, 70, 16],
    [204, 66, 34, 14],
  ];
  for (const [x, y, rx, ry] of puffs) {
    const g = ctx.createRadialGradient(x, y, 2, x, y, rx);
    g.addColorStop(0, 'rgba(255,250,240,0.85)');
    g.addColorStop(0.55, 'rgba(255,246,232,0.42)');
    g.addColorStop(1, 'rgba(255,244,228,0)');
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1, ry / rx);
    ctx.translate(-x, -y);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, rx, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function buildSkyDome(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'sky-dome';

  // Gradient dome.
  const geometry = new THREE.SphereGeometry(SKY_RADIUS, 24, SKY_BANDS);
  const pos = geometry.attributes.position;
  const colors = new Float32Array(pos.count * 3);
  const color = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    const h = pos.getY(i) / SKY_RADIUS;
    const t = THREE.MathUtils.clamp((h + 0.05) / 0.72, 0, 1);
    const band = Math.round(t * (SKY_BANDS - 1)) / (SKY_BANDS - 1);
    color.copy(SKY_HORIZON).lerp(SKY_ZENITH, Math.pow(band, 0.8));
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const dome = new THREE.Mesh(
    geometry,
    new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide, fog: false, depthWrite: false }),
  );
  dome.name = 'sky-gradient';
  dome.frustumCulled = false;
  dome.renderOrder = -2;
  group.add(dome);

  // Sun halo + disc, drawn before the opaque world so geometry occludes them.
  const sunPos = SUN_DIRECTION.clone().multiplyScalar(SKY_RADIUS * 0.9);
  const halo = new THREE.Mesh(
    new THREE.CircleGeometry(1150, 24),
    new THREE.MeshBasicMaterial({ color: 0xffe9b8, transparent: true, opacity: 0.28, fog: false, depthWrite: false, depthTest: false }),
  );
  halo.position.copy(sunPos).multiplyScalar(0.93);
  halo.lookAt(0, 0, 0);
  halo.renderOrder = -2;
  halo.frustumCulled = false;
  group.add(halo);
  const disc = new THREE.Mesh(
    new THREE.CircleGeometry(360, 24),
    new THREE.MeshBasicMaterial({ color: 0xfff6dc, fog: false, depthWrite: false, depthTest: false }),
  );
  disc.position.copy(sunPos).multiplyScalar(0.92);
  disc.lookAt(0, 0, 0);
  disc.renderOrder = -1;
  disc.frustumCulled = false;
  group.add(disc);

  // Three pale cloud bands high above the horizon.
  const tex = cloudTexture();
  const bands: [azDeg: number, elev: number, width: number, height: number][] = [
    [-35, 0.42, 3400, 720],
    [40, 0.56, 2800, 600],
    [150, 0.38, 3800, 760],
  ];
  for (const [azDeg, elev, width, height] of bands) {
    const az = (azDeg * Math.PI) / 180;
    const dist = SKY_RADIUS * 0.86;
    const r = Math.sqrt(Math.max(0, 1 - elev * elev)) * dist;
    const material = tex
      ? new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.72, fog: false, depthWrite: false })
      : new THREE.MeshBasicMaterial({ color: 0xfff4e4, transparent: true, opacity: 0.22, fog: false, depthWrite: false });
    const band = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    band.position.set(Math.sin(az) * r, elev * dist, Math.cos(az) * r);
    band.lookAt(0, 0, 0);
    band.renderOrder = 2;
    band.frustumCulled = false;
    group.add(band);
  }
  return group;
}
