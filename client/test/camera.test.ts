import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { cameraPose } from '../src/game/camera';

function onScreen(pose: ReturnType<typeof cameraPose>, p: THREE.Vector3, aspect = 16 / 10) {
  const cam = new THREE.PerspectiveCamera(pose.fov, aspect, 0.1, 200);
  cam.position.copy(pose.position); cam.lookAt(pose.lookAt); cam.updateMatrixWorld();
  return p.clone().project(cam);
}

describe('animal-crossing style camera', () => {
  const player = new THREE.Vector3(18, 0, 0);
  const near = cameraPose(player, 0, 1.6);
  const far = cameraPose(player, 1, 1.6);

  it('sits behind the player (toward the open front) and above', () => {
    expect(near.position.z).toBeGreaterThan(player.z + 3);
    expect(near.position.y).toBeGreaterThan(2.5);
    expect(near.position.x).toBeCloseTo(player.x);
  });
  it('looks across the room at a shallow angle, not straight down', () => {
    const dir = near.lookAt.clone().sub(near.position).normalize();
    const pitch = Math.asin(-dir.y) * 180 / Math.PI;
    expect(pitch).toBeGreaterThan(15);
    expect(pitch).toBeLessThan(32);
  });
  it('keeps the player in the lower part of the screen with the room ahead', () => {
    const s = onScreen(near, player.clone().setY(0.8));
    expect(s.y).toBeLessThan(0);      // below the middle
    expect(s.y).toBeGreaterThan(-0.8); // but not cut off
    expect(Math.abs(s.x)).toBeLessThan(0.05);
  });
  it('shows the paintings on the back wall in the near view', () => {
    const painting = new THREE.Vector3(player.x, 2.2, -4.9);
    const s = onScreen(near, painting);
    expect(s.y).toBeLessThan(1);
    expect(s.y).toBeGreaterThan(-1);
  });
  it('the far view is the old overview: higher and further away', () => {
    expect(far.position.distanceTo(player)).toBeGreaterThan(near.position.distanceTo(player) * 1.5);
    expect(far.position.y).toBeGreaterThan(near.position.y);
  });
  it('tilts up a little when you stand close to a painting', () => {
    const atWall = cameraPose(new THREE.Vector3(18, 0, -3.3), 0, 1.6);
    expect(atWall.lookAt.y).toBeGreaterThan(near.lookAt.y);
  });
});

describe('on a tall phone screen', () => {
  const aspect = 390 / 844;
  const p = cameraPose(new THREE.Vector3(18, 0, 0), 0, aspect);
  it('fills the screen with the room instead of sky', () => {
    const wallTop = onScreen(p, new THREE.Vector3(18, 4.2, -5), aspect).y;
    expect(wallTop).toBeGreaterThan(0.65);
    expect(wallTop).toBeLessThan(0.95);
  });
  it('keeps the player above the on-screen controls', () => {
    const y = onScreen(p, new THREE.Vector3(18, 0.8, 0), aspect).y;
    expect(y).toBeGreaterThan(-0.45);
    expect(y).toBeLessThan(0.1);
  });
});

import { YAW_MAX, clampYaw, screenToMap, viewDir } from '../src/game/camera';

describe('turning the view', () => {
  const at = new THREE.Vector3(6, 0, 1);
  it('no turn is exactly the view there was', () => {
    for (const [zoom, aspect, lift] of [[0, 16 / 9, 0], [1, 16 / 9, 0], [0.4, 0.5, 0.6]] as const) {
      const a = cameraPose(at, zoom, aspect, lift), b = cameraPose(at, zoom, aspect, lift, 0);
      expect(b.position.toArray()).toEqual(a.position.toArray());
      expect(b.lookAt.toArray()).toEqual(a.lookAt.toArray());
      expect(b.fov).toBe(a.fov);
    }
  });
  it('a quarter turn swings the camera round you: same distance and height, now beside you, looking across', () => {
    const front = cameraPose(at, 0, 16 / 9), side = cameraPose(at, 0, 16 / 9, 0, Math.PI / 2);
    expect(side.position.x - at.x).toBeCloseTo(front.position.z - at.z, 5);
    expect(side.position.z - at.z).toBeCloseTo(0, 5);
    expect(side.position.y).toBeCloseTo(front.position.y, 5);
    expect(side.lookAt.x).toBeLessThan(at.x);          // toward the left wall
    expect(side.lookAt.z).toBeCloseTo(at.z, 5);
    const other = cameraPose(at, 0, 16 / 9, 0, -Math.PI / 2);
    expect(other.position.x - at.x).toBeCloseTo(-(front.position.z - at.z), 5);
  });
  it('stops at a quarter turn each way', () => {
    expect(YAW_MAX).toBeCloseTo(Math.PI / 2);
    expect(clampYaw(2)).toBe(YAW_MAX);
    expect(clampYaw(-9)).toBe(-YAW_MAX);
    expect(clampYaw(0.3)).toBe(0.3);
    // a place can allow less (the two-storey house)
    expect(clampYaw(2, 0.87)).toBe(0.87);
    expect(clampYaw(-2, 0.87)).toBe(-0.87);
  });
  it('walking keys follow the screen: "up" goes into the picture', () => {
    expect(screenToMap({ x: 0.3, z: -0.8 }, 0)).toEqual({ x: 0.3, z: -0.8 });
    const up = screenToMap({ x: 0, z: -1 }, Math.PI / 2);
    expect(up.x).toBeCloseTo(-1); expect(up.z).toBeCloseTo(0);
    const right = screenToMap({ x: 1, z: 0 }, Math.PI / 2);
    expect(right.x).toBeCloseTo(0); expect(right.z).toBeCloseTo(-1);
  });
  it('which way the view looks, as a facing direction', () => {
    expect(Math.abs(viewDir(0))).toBeCloseTo(Math.PI);          // toward the back wall (−z)
    expect(viewDir(Math.PI / 2)).toBeCloseTo(-Math.PI / 2);     // toward −x
    expect(viewDir(-Math.PI / 2)).toBeCloseTo(Math.PI / 2);     // toward +x
  });
});
