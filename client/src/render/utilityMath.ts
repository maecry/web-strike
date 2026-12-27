// Utility visibility math shared by rendering (smoke occlusion) and tests.
// Event flag convention (mirrors internal/game/combat.go): EvShot/EvKill flags
// bit0 = headshot, bit1 = silenced, bit2 = underhand; EvImpact flags bits 0-1 =
// surface class (0 concrete/other, 1 metal, 2 wood, 3 flesh).

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

export interface SmokeSphere {
  pos: Vec3Like;
  radius: number;
}

/**
 * True when the closest point of segment a-b is within any smoke sphere's
 * radius (endpoints inside and grazing contact count).
 */
export function smokeBlocksSegment(smokes: readonly SmokeSphere[], a: Vec3Like, b: Vec3Like): boolean {
  if (smokes.length === 0) return false;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dz = b.z - a.z;
  const lenSq = dx * dx + dy * dy + dz * dz;
  for (const s of smokes) {
    const r = s.radius;
    if (!(r > 0)) continue;
    let t = 0;
    if (lenSq > 1e-12) {
      t = ((s.pos.x - a.x) * dx + (s.pos.y - a.y) * dy + (s.pos.z - a.z) * dz) / lenSq;
      if (t < 0) t = 0;
      else if (t > 1) t = 1;
    }
    const px = a.x + dx * t - s.pos.x;
    const py = a.y + dy * t - s.pos.y;
    const pz = a.z + dz * t - s.pos.z;
    if (px * px + py * py + pz * pz <= r * r) return true;
  }
  return false;
}
