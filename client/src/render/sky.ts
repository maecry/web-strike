// Desert sky dome: back-side sphere with a 12-band gradient baked into vertex colors.
import * as THREE from 'three';

export const SKY_ZENITH = new THREE.Color(0x3f72ab);
export const SKY_HORIZON = new THREE.Color(0xe8d3aa);
export const SKY_RADIUS = 9000;
export const SKY_BANDS = 12;

export function buildSkyDome(): THREE.Mesh {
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
  const material = new THREE.MeshBasicMaterial({
    vertexColors: true,
    side: THREE.BackSide,
    fog: false,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'sky-dome';
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}
