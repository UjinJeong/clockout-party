import { describe, expect, it } from 'vitest';
import { MAPS, isWalkable, type Theme } from '@party/shared';
import { wallPieces } from '../src/world/walls';

// The walls you see must be exactly the walls you bump into: a tall wall drawn
// across an open doorway looks like walking through a wall.
describe.each(['gallery', 'home'] as Theme[])('%s walls', theme => {
  const map = MAPS[theme];
  const pieces = wallPieces(map, 3.3, 1.0);

  it('draws a piece for every wall in the map', () => {
    expect(pieces.length).toBe(map.walls.length);
    for (const w of map.walls) {
      expect(pieces.some(p => Math.abs(p.x - (w.x0 + w.x1) / 2) < 1e-6 && p.z0 === w.z0 && p.z1 === w.z1)).toBe(true);
    }
  });

  it('never draws a wall where you can walk through', () => {
    for (const p of pieces) {
      for (let z = p.z0 + 0.05; z < p.z1; z += 0.1) {
        // standing right on the wall line must be blocked wherever a wall is drawn
        expect(isWalkable({ x: p.x, z }, map, 0.01), `${theme} wall at x=${p.x} z=${z.toFixed(2)}`).toBe(false);
      }
    }
  });

  it('leaves every doorway visibly open', () => {
    const xs = [...new Set(pieces.map(p => p.x))];
    for (const x of xs) {
      let open = 0;
      for (let z = map.bounds.z0; z <= map.bounds.z1; z += 0.1) {
        if (isWalkable({ x, z }, map)) {
          open++;
          expect(pieces.some(p => p.x === x && z > p.z0 && z < p.z1), `${theme} door at x=${x} z=${z.toFixed(2)}`).toBe(false);
        }
      }
      expect(open, `${theme} partition at x=${x} has a doorway`).toBeGreaterThan(10);
    }
  });

  it('is tall at the back and low toward the camera', () => {
    for (const p of pieces) expect(p.h).toBe(p.z1 <= 0 ? 3.3 : 1.0);
  });
});

import { between } from '../src/world/walls';

describe('a wall between the camera and you', () => {
  const wall = { x0: 11.9, x1: 12.1, z0: -5, z1: -2 };   // the tall back part of a partition
  it('the line of sight crosses it: in the way', () => {
    expect(between({ x: 17, z: -3 }, { x: 10.5, z: -3 }, wall)).toBe(true);
    expect(between({ x: 10.5, z: -3 }, { x: 17, z: -3 }, wall)).toBe(true);
  });
  it('it stands behind you, or off to the side: not in the way', () => {
    expect(between({ x: 9, z: -3 }, { x: 10.5, z: -3 }, wall)).toBe(false);    // camera on your side of it
    expect(between({ x: 17, z: 2 }, { x: 10.5, z: 2 }, wall)).toBe(false);     // crossing where the wall is low (in front of z1)
  });
  it('from the front (not turned) a partition next to you is not in the way', () => {
    expect(between({ x: 11, z: 3.8 }, { x: 11, z: -3 }, wall)).toBe(false);
  });
  it('standing right against it, only a camera on the far side makes it be in the way', () => {
    expect(between({ x: 18, z: -3.5 }, { x: 12.4, z: -3.5 }, wall)).toBe(false);
    expect(between({ x: 18, z: -3.5 }, { x: 11.6, z: -3.5 }, wall)).toBe(true);
  });
  it('more room past its ends when asked (a tall wall beside the line of sight still covers you), none to its sides', () => {
    expect(between({ x: 17, z: -1.2 }, { x: 10.5, z: -1.2 }, wall, 0.3, 1.0)).toBe(true);
    expect(between({ x: 17, z: -0.5 }, { x: 10.5, z: -0.5 }, wall, 0.3, 1.0)).toBe(false);
    // from the front, a partition right next to you still stays (the room to its sides did not grow)
    expect(between({ x: 11.4, z: 3.8 }, { x: 11.4, z: -3 }, wall, 0.3, 1.0)).toBe(false);
  });
  it('a little room around it counts too, so it fades before it clips the view', () => {
    expect(between({ x: 17, z: -1.8 }, { x: 10.5, z: -1.8 }, wall)).toBe(true);
    expect(between({ x: 17, z: -1.8 }, { x: 10.5, z: -1.8 }, wall, 0)).toBe(false);
  });
});
