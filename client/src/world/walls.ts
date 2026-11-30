import type * as THREE from 'three';
import type { WorldMap } from '@party/shared';

/**
 * The inner walls to draw, taken straight from the map the server walks people
 * on — so a doorway you can walk through is always a doorway you can see.
 * Pieces at the back stand full height; pieces toward the open front stay low,
 * so the camera can look into the rooms like a dollhouse.
 */
export interface WallPiece { x: number; z0: number; z1: number; h: number }

export function wallPieces(map: WorldMap, tall: number, low: number): WallPiece[] {
  return map.walls.map(w => ({ x: (w.x0 + w.x1) / 2, z0: w.z0, z1: w.z1, h: w.z1 <= 0 ? tall : low }));
}

/** Doorways: the open gaps between pieces on the same wall line. */
export function doorways(pieces: WallPiece[]): { x: number; z0: number; z1: number }[] {
  const byX = new Map<number, WallPiece[]>();
  for (const p of pieces) byX.set(p.x, [...(byX.get(p.x) ?? []), p]);
  const out: { x: number; z0: number; z1: number }[] = [];
  for (const [x, list] of byX) {
    const sorted = [...list].sort((a, b) => a.z0 - b.z0);
    for (let i = 1; i < sorted.length; i++) if (sorted[i].z0 > sorted[i - 1].z1) out.push({ x, z0: sorted[i - 1].z1, z1: sorted[i].z0 });
  }
  return out;
}

/**
 * Is this wall (its footprint on the floor, with a little room around it) between the camera and
 * the one it follows? With the view turned, such a wall is faded so you are not hidden behind it.
 */
export function between(
  cam: { x: number; z: number }, target: { x: number; z: number },
  wall: { x0: number; x1: number; z0: number; z1: number }, pad = 0.3, along = pad,
): boolean {
  // `along`: extra room past the wall's two ends only (a tall wall just beside the line of sight still covers you on screen)
  const thin = wall.x1 - wall.x0 < wall.z1 - wall.z0;   // which way the wall runs
  const px = thin ? pad : along, pz = thin ? along : pad;
  // Liang–Barsky: clip the segment camera → target against the padded rectangle
  const x0 = wall.x0 - px, x1 = wall.x1 + px, z0 = wall.z0 - pz, z1 = wall.z1 + pz;
  const dx = target.x - cam.x, dz = target.z - cam.z;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, cam.x - x0], [dx, x1 - cam.x], [-dz, cam.z - z0], [dz, z1 - cam.z]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  // standing inside the padded strip yourself doesn't count: the wall has to be on the camera's side of you
  const inside = target.x >= x0 && target.x <= x1 && target.z >= z0 && target.z <= z1;
  if (!inside) return t0 <= t1;
  const wx = (wall.x0 + wall.x1) / 2, wz = (wall.z0 + wall.z1) / 2;
  return thin ? (cam.x - wx) * (target.x - wx) < 0 : (cam.z - wz) * (target.z - wz) < 0;
}

/** A tall piece of wall that can fade: its footprint, its own materials, and what hangs on it. */
export interface FadingWall { rect: { x0: number; x1: number; z0: number; z1: number }; mats: THREE.Material[]; with?: THREE.Object3D[]; o?: number }

/**
 * Called every frame: walls between the camera and `target` (you) fade until you can be seen
 * through them, and come back when they are out of the way. Without a target nothing fades.
 */
export function fadeBetween(walls: FadingWall[], cam: { x: number; z: number }, target: { x: number; z: number } | undefined, faint = 0.1) {
  for (const w of walls) {
    const want = target && between(cam, target, w.rect, 0.3, 1.0) ? faint : 1;
    const now = w.o ?? 1;
    if (now === want) continue;
    let o = now + (want - now) * 0.2;
    if (Math.abs(want - o) < 0.01) o = want;
    w.o = o;
    const solid = o > 0.99;
    for (const m of w.mats) {
      if (m.transparent === solid) { m.transparent = !solid; m.needsUpdate = true; }
      m.opacity = o; m.depthWrite = solid;
    }
    for (const f of w.with ?? []) f.visible = o > 0.5;
  }
}
