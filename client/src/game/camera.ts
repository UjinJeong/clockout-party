import * as THREE from 'three';

/**
 * Where the camera sits for a given player position.
 *
 * zoom 0 = "동물의 숲" view: close behind the player, always facing the back
 *          wall, looking across the room at a shallow angle so the paintings
 *          read almost head-on and the player stands in the lower third.
 * zoom 1 = the overview: high up, looking down over the whole room.
 * Anything in between blends the two (mouse wheel / pinch).
 *
 * yaw turns that whole view round the player (drag the screen): 0 = facing the back wall,
 * positive = the camera swings to the player's +x side and looks toward −x (the left wall).
 */
export interface CameraPose { position: THREE.Vector3; lookAt: THREE.Vector3; fov: number }

const NEAR = { offset: new THREE.Vector3(0, 3.9, 6.8), ahead: 2.2, lookY: 1.15, fov: 45 };
const FAR = { offset: new THREE.Vector3(0, 9.4, 11), ahead: 0.6, lookY: 0.6, fov: 40 };
/** Tall phone screens: a little higher and steeper, so the room fills the screen instead of the sky. */
const NEAR_PORTRAIT = { offset: new THREE.Vector3(0, 6.2, 7.6), ahead: 1.4, lookY: 0.55, fov: 56 };

/** How far the view turns each way: a quarter turn shows a side wall head-on; further, the camera would pass behind the back wall. */
export const YAW_MAX = Math.PI / 2;
/** (`max`: a place can allow less, see World.turnMax) */
export const clampYaw = (yaw: number, max = YAW_MAX) => Math.min(max, Math.max(-max, yaw));

/** A direction on the screen (x right, z toward the camera) as a direction on the map, for a view turned by `yaw`. */
export function screenToMap(d: { x: number; z: number }, yaw: number): { x: number; z: number } {
  if (!yaw) return { x: d.x, z: d.z };
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x: d.x * c + d.z * s, z: -d.x * s + d.z * c };
}

/** Which way the view looks, as a guest's facing direction (`dir`): the back wall when not turned. */
export const viewDir = (yaw: number) => Math.atan2(-Math.sin(yaw), -Math.cos(yaw));

/**
 * @param lift 0–1: tilt up toward the sky a little (fireworks!), close view only
 * @param yaw the view turned round the player (see above)
 */
export function cameraPose(target: THREE.Vector3, zoom: number, aspect: number, lift = 0, yaw = 0): CameraPose {
  const z = Math.min(1, Math.max(0, zoom));
  const ease = z * z * (3 - 2 * z);
  const portrait = aspect < 1;
  const near = portrait ? NEAR_PORTRAIT : NEAR;
  // Portrait phones see much less width: pull back a little more in the overview.
  const offset = near.offset.clone().lerp(FAR.offset.clone().multiplyScalar(portrait ? 1.2 : 1), ease);
  let fov = near.fov + (FAR.fov - near.fov) * ease;
  if (portrait) fov = Math.min(68, Math.max(fov, 40 + (1 - aspect) * 40 * ease));

  // Standing close to the back wall? Tilt up a little toward the paintings.
  // (only while facing it: turned to a side wall, the back wall is no longer what you look at)
  const nearWall = Math.min(1, Math.max(0, (-target.z - 1) / 2.5)) * Math.max(0, Math.cos(yaw));
  const lookY = near.lookY + (FAR.lookY - near.lookY) * ease + (portrait ? 0.35 : 0.6) * nearWall * (1 - ease) + 2.4 * lift * (1 - ease);
  const ahead = near.ahead + (FAR.ahead - near.ahead) * ease;

  const c = Math.cos(yaw), s = Math.sin(yaw);
  return {
    position: target.clone().add(new THREE.Vector3(offset.z * s, offset.y, offset.z * c)),
    lookAt: new THREE.Vector3(target.x + -ahead * s, target.y + lookY, target.z - ahead * c),
    fov,
  };
}
