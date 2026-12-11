import { exhibitionLayout as GALLERY_LAYOUT } from '../exhibition';
import * as THREE from 'three';
import type { WorldParts } from './world';
import { BAR, DOOR_HALF, ROOM_D } from '@party/shared';
import { livingCanvas, tickLivingWall } from './livingWall';
import { between, fadeBetween, type FadingWall } from './walls';
import { ART, ROOM_INFO, hangY, slotsFor, wallSize, wallSrc, type Artwork, type Slot } from './art';
import { fabric, parquet, runner, textPlate } from './textures';
import { SkyPainter, skyAt, type SkyState } from './sky';
import { buildDecor } from './decor';

const WORLD = GALLERY_LAYOUT.bounds;

const H = 4.2;      // full wall height
const LOW = 1.0;    // cut-away wall height near the camera
const BACK_Z = WORLD.z0;

export interface Painting { art: Artwork; slot: Slot; mesh: THREE.Mesh; stand: { x: number; z: number } }

/** 「액자 밖으로」: the lobby with its wine bar, then the halls from the gallery file, with party lights. */
export function buildGallery(scene: THREE.Scene, renderer: THREE.WebGLRenderer): WorldParts {
  const maxAniso = renderer.capabilities.getMaxAnisotropy();
  const M = {
    floor: new THREE.MeshStandardMaterial({ map: parquet(), roughness: 0.55 }),
    walnut: new THREE.MeshStandardMaterial({ color: 0x3b2416, roughness: 0.55 }),
    cream: new THREE.MeshStandardMaterial({ color: 0xe9dfca, roughness: 0.7 }),
    gold: new THREE.MeshStandardMaterial({ color: 0xc9a25e, metalness: 0.75, roughness: 0.35 }),
    brass: new THREE.MeshStandardMaterial({ color: 0xb48c4c, metalness: 0.6, roughness: 0.4 }),
    marble: new THREE.MeshStandardMaterial({ color: 0xece6db, roughness: 0.3 }),
    velvet: new THREE.MeshStandardMaterial({ color: 0x4a1e2a, roughness: 0.95 }),
    runner: new THREE.MeshStandardMaterial({ map: runner(), roughness: 0.95 }),
  };
  (M.floor.map as THREE.Texture).repeat.set(WORLD.x1 / 2, ROOM_D / 2);
  (M.floor.map as THREE.Texture).anisotropy = Math.min(8, maxAniso);

  const group = new THREE.Group();
  scene.add(group);
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, ry = 0) => {
    const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.rotation.y = ry; group.add(m); return m;
  };
  const box = (w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number) =>
    add(new THREE.BoxGeometry(w, h, d), mat, x, y, z);

  // ---- floor + runner carpet through the doorways ----
  const floor = add(new THREE.PlaneGeometry(WORLD.x1, ROOM_D), M.floor, WORLD.x1 / 2, 0, 0);
  floor.rotation.x = -Math.PI / 2;
  floor.name = 'floor';
  const run = add(new THREE.PlaneGeometry(WORLD.x1 - 1, 1.6), M.runner, WORLD.x1 / 2, 0.005, 0.2);
  run.rotation.x = -Math.PI / 2;
  (M.runner.map as THREE.Texture).wrapS = THREE.RepeatWrapping;
  (M.runner.map as THREE.Texture).repeat.set(12, 1);
  // the gallery sits on a dark stage in front; behind the back wall it stays dark
  const stage = add(new THREE.PlaneGeometry(400, 200), new THREE.MeshBasicMaterial({ color: 0x1a1214 }), WORLD.x1 / 2, -0.3, WORLD.z1 + 100);
  stage.rotation.x = -Math.PI / 2;
  // a dark plinth around the open front edge so the diorama reads as a cut-away
  box(WORLD.x1 + 0.4, 0.3, 0.3, M.walnut, WORLD.x1 / 2, -0.12, WORLD.z1 + 0.15);

  // ---- walls ----
  const SPANS = GALLERY_LAYOUT.spans;
  const roomOf = (s: (typeof SPANS)[number]) => ROOM_INFO[s.hall?.id ?? 'lobby'];
  const wallMat = SPANS.map(s => new THREE.MeshStandardMaterial({ map: fabric(roomOf(s).color), roughness: 0.92 }));
  SPANS.forEach((s, r) => {
    const w = s.x1 - s.x0, cx = (s.x0 + s.x1) / 2;
    const mat = wallMat[r];
    (mat.map as THREE.Texture).repeat.set(w / 1.6, H / 1.6);
    const wall = add(new THREE.PlaneGeometry(w, H), mat, cx, H / 2, BACK_Z);
    wall.receiveShadow = false;
    // wainscot, rail and cornice along the back wall
    box(w, 1.0, 0.05, M.walnut, cx, 0.5, BACK_Z + 0.03);
    box(w, 0.06, 0.1, M.gold, cx, 1.02, BACK_Z + 0.05);
    box(w, 0.22, 0.2, M.cream, cx, H - 0.11, BACK_Z + 0.1);
  });

  const lintels: { x: number; mats: THREE.MeshStandardMaterial[] }[] = [];
  /**
   * The tall back part of each partition and end wall, with its own materials and the paintings
   * hung on it: with the view turned it can stand between the camera and you, and then it fades.
   */
  const tallWalls: FadingWall[] = [];
  // Partitions and end walls: tall at the back, low toward the camera, open doorway in the middle.
  const sideWall = (x: number, leftRoom: number, rightRoom: number, door: boolean) => {
    const backLen = door ? ROOM_D / 2 - DOOR_HALF : ROOM_D / 2 + 1.5;
    const backMid = BACK_Z + backLen / 2;
    const frontStart = door ? DOOR_HALF : 1.5;
    const frontLen = WORLD.z1 - frontStart;
    const frontMid = frontStart + frontLen / 2;
    const tall = (len: number, mid: number, mat: THREE.Material, face: 1 | -1) => {
      const p = add(new THREE.PlaneGeometry(len, H), mat, x + face * 0.065, H / 2, mid, face * Math.PI / 2);
      return p;
    };
    const own: THREE.Material[] = [];
    const mine = <T extends THREE.Material>(m: T) => { const c = m.clone() as T; own.push(c); return c; };
    if (rightRoom >= 0) tall(backLen, backMid, mine(wallMat[rightRoom]), 1);
    if (leftRoom >= 0) tall(backLen, backMid, mine(wallMat[leftRoom]), -1);
    box(0.12, H, backLen, mine(M.cream), x, H / 2, backMid).scale.set(1, 1, 1);
    tallWalls.push({ rect: { x0: x - 0.07, x1: x + 0.07, z0: BACK_Z, z1: BACK_Z + backLen }, mats: own, with: [] });
    // low front half-wall with a gilt cap
    box(0.14, LOW, frontLen, M.walnut, x, LOW / 2, frontMid);
    box(0.2, 0.05, frontLen, M.gold, x, LOW + 0.025, frontMid);
    if (door) {
      // lintel over the doorway (own materials, so it can fade on its own)
      const cream = M.cream.clone(), gold = M.gold.clone();
      cream.transparent = gold.transparent = true;
      box(0.16, 0.5, DOOR_HALF * 2 + 0.2, cream, x, H - 0.25, 0);
      box(0.2, 0.06, DOOR_HALF * 2 + 0.2, gold, x, H - 0.53, 0);
      lintels.push({ x, mats: [cream, gold] });
    }
  };
  sideWall(0, -1, 0, false);
  GALLERY_LAYOUT.partitions.forEach((x, i) => sideWall(x, i, i + 1, true));
  sideWall(WORLD.x1, SPANS.length - 1, -1, false);

  // ---- room names above each doorway / on the back wall ----
  for (const s of SPANS) {
    if (!s.hall) continue;
    const cx = (s.x0 + s.x1) / 2;
    const tex = textPlate([{ text: s.hall.name, font: '600 54px "Gowun Batang", serif', color: '#efe2c4', y: 64 }], 512, 128);
    const m = add(new THREE.PlaneGeometry(2.4, 0.6), new THREE.MeshBasicMaterial({ map: tex, transparent: true }), cx, 3.62, BACK_Z + 0.08);
    m.renderOrder = 1;
    if (!s.slots.length) {
      // a hall made before its paintings arrive
      const soon = textPlate([
        { text: '곧 그림이 걸릴 방이에요', font: '600 52px "Gowun Batang", serif', color: '#f3e6c6', y: 66 },
        ...(s.hall.note ? [{ text: s.hall.note.slice(0, 30), font: '400 30px "IBM Plex Sans KR", sans-serif', color: '#e0cfaa', y: 122 }] : []),
      ], 768, 150);
      add(new THREE.PlaneGeometry(4.6, 0.9), new THREE.MeshBasicMaterial({ map: soon, transparent: true }), cx, 2.25, BACK_Z + 0.08).renderOrder = 1;
    }
  }

  // ---- lobby: title wall, window, wine bar ----
  {
    const title = textPlate([
      { text: '퇴근 파티', font: '700 120px "Gowun Batang", serif', color: '#f1e2bd', y: 150 },
      { text: '오늘도 수고했어요 · 천천히 둘러보세요', font: '500 44px "IBM Plex Sans KR", sans-serif', color: '#d8bf8f', y: 260 },
    ], 1024, 340);
    add(new THREE.PlaneGeometry(4.6, 1.53), new THREE.MeshBasicMaterial({ map: title, transparent: true }), 0.08, 2.75, -2.2, Math.PI / 2);
  }
  const sky = new SkyPainter();
  {
    // tall arched window behind the bar: shows the visitor's own local sky
    const wx = 6, wy = 2.45, ww = 3.6, wh = 2.6;
    add(new THREE.PlaneGeometry(ww, wh), new THREE.MeshBasicMaterial({ map: sky.texture }), wx, wy, BACK_Z + 0.04);
    box(ww + 0.24, 0.12, 0.1, M.gold, wx, wy - wh / 2, BACK_Z + 0.08);
    box(ww + 0.24, 0.12, 0.1, M.gold, wx, wy + wh / 2, BACK_Z + 0.08);
    box(0.12, wh, 0.1, M.gold, wx - ww / 2, wy, BACK_Z + 0.08);
    box(0.12, wh, 0.1, M.gold, wx + ww / 2, wy, BACK_Z + 0.08);
    box(0.05, wh, 0.06, M.walnut, wx, wy, BACK_Z + 0.07);
    box(ww, 0.05, 0.06, M.walnut, wx, wy + 0.3, BACK_Z + 0.07);
    // bar counter (matches the shared obstacle)
    const bar = BAR;
    const bw = bar.x1 - bar.x0, bd = bar.z1 - bar.z0, bcx = (bar.x0 + bar.x1) / 2, bcz = (bar.z0 + bar.z1) / 2;
    box(bw, 1.05, bd, M.walnut, bcx, 0.525, bcz);
    box(bw + 0.1, 0.06, bd + 0.1, M.marble, bcx, 1.08, bcz);
    box(bw, 0.05, 0.02, M.gold, bcx, 0.3, bar.z1 + 0.01);
    const bottle = new THREE.CylinderGeometry(0.06, 0.07, 0.34, 8);
    const neck = new THREE.CylinderGeometry(0.022, 0.03, 0.12, 6);
    const bottleMats = [0x2f4a2a, 0x5a1622, 0x3a2a14].map(c => new THREE.MeshStandardMaterial({ color: c, roughness: 0.2, metalness: 0.1 }));
    for (let i = 0; i < 7; i++) {
      const x = bar.x0 + 0.5 + i * 0.75, m = bottleMats[i % 3];
      add(bottle, m, x, 1.28, bcz - 0.15);
      add(neck, m, x, 1.51, bcz - 0.15);
    }
    const glass = new THREE.ConeGeometry(0.06, 0.1, 8, 1, true);
    const glassMat = new THREE.MeshStandardMaterial({ color: 0xdfe8ec, transparent: true, opacity: 0.45, roughness: 0.05, side: THREE.DoubleSide });
    for (let i = 0; i < 8; i++) {
      const g = add(glass, glassMat, bar.x0 + 0.35 + i * 0.68, 1.2, bcz + 0.2);
      g.rotation.x = Math.PI;
    }
  }

  // ---- viewing benches (match shared obstacles) ----
  for (const o of GALLERY_LAYOUT.benches) {
    const w = o.x1 - o.x0, d = o.z1 - o.z0;
    box(w, 0.42, d, M.velvet, (o.x0 + o.x1) / 2, 0.21, (o.z0 + o.z1) / 2);
    for (const sx of [-1, 1]) for (const sz of [-1, 1])
      box(0.08, 0.08, 0.08, M.brass, (o.x0 + o.x1) / 2 + sx * (w / 2 - 0.1), 0.04, (o.z0 + o.z1) / 2 + sz * (d / 2 - 0.08));
  }

  // ---- paintings ----
  const paintings: Painting[] = [];
  const canvasMats: THREE.MeshBasicMaterial[] = [];
  for (const span of SPANS) {
    if (!span.hall) continue;
    const id = span.hall.id;
    const slots = slotsFor(id);
    const works = ART.filter(a => a.room === id);
    works.forEach((art, k) => {
      const spot = slots[k];
      if (!spot) return;
      // true to the real canvas: big works big, small works small, all at eye level
      const { w, h } = wallSize(art, spot);
      const slot: Slot = { ...spot, y: hangY(h) };
      const ry = Math.atan2(slot.face.x, slot.face.z);
      const frame = new THREE.Group();
      frame.position.set(slot.x, slot.y, slot.z);
      frame.rotation.y = ry;
      group.add(frame);
      const fw = 0.09;
      const fr = (gw: number, gh: number, x: number, y: number) => {
        const m = new THREE.Mesh(new THREE.BoxGeometry(gw, gh, 0.07), M.gold); m.position.set(x, y, 0.035); frame.add(m);
      };
      fr(w + fw * 2, fw, 0, h / 2 + fw / 2); fr(w + fw * 2, fw, 0, -h / 2 - fw / 2);
      fr(fw, h, -w / 2 - fw / 2, 0); fr(fw, h, w / 2 + fw / 2, 0);
      const mat = livingCanvas(id, art.i); // gently moves, each room in its own way
      canvasMats.push(mat);
      const canvas = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
      canvas.position.z = 0.02;
      canvas.userData.art = art;
      frame.add(canvas);
      // picture light
      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, Math.min(0.9, w * 0.5), 8), M.brass);
      lamp.rotation.z = Math.PI / 2; lamp.position.set(0, h / 2 + 0.22, 0.2); frame.add(lamp);
      // caption plate with the title
      const cap = textPlate([
        { text: art.title, font: '600 30px "Gowun Batang", serif', color: '#2a2024', y: 44 },
        { text: '정유진', font: '400 20px "IBM Plex Sans KR", sans-serif', color: '#6d5f57', y: 82 },
      ], 256, 112, '#f1e7d3');
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.42, 0.18), new THREE.MeshBasicMaterial({ map: cap }));
      plate.position.set(w / 2 + 0.38, -h / 2 + 0.2, 0.02);
      frame.add(plate);
      const stand = { x: slot.x + slot.face.x * 1.6, z: slot.z + slot.face.z * 1.6 };
      paintings.push({ art, slot, mesh: canvas, stand });
      // hung on a side wall: it goes when that wall fades
      if (slot.face.x !== 0) tallWalls.find(w => Math.abs((w.rect.x0 + w.rect.x1) / 2 - slot.x) < 0.3)?.with!.push(frame);
    });
  }

  const decor = buildDecor(scene, paintings);

  // ---- lights ----
  const hemi = new THREE.HemisphereLight(0xfff3e0, 0x3a2a20, 1);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(0xffffff, 1);
  sun.position.set(-8, 14, 10);
  scene.add(sun);
  const warm = new THREE.AmbientLight(0xffd9a8, 0.35);
  scene.add(warm);

  // Above and behind the walls: a dark exhibition-hall backdrop, like a gallery
  // after hours. The visitor's local sky lives only in the lobby window.
  scene.background = backdrop();

  const setTime = (date: Date) => {
    const s = skyAt(date);
    sky.paint(s);
    hemi.intensity = s.hemi;
    sun.color.copy(s.sun);
    sun.intensity = s.sunI;
    // At night the gallery's own warm lamps take over.
    warm.intensity = 0.3 + 0.55 * s.night;
    for (const m of canvasMats) if (m.map) m.color.setScalar(0.92 + 0.08 * (1 - s.night));
    decor.setNight(s.night);
    return s;
  };

  const loadArt = async (onProgress?: (done: number, total: number) => void) => {
    const loader = new THREE.TextureLoader();
    let done = 0;
    await Promise.all(paintings.map(async (p, k) => {
      try {
        const tex = await loader.loadAsync(wallSrc(p.art));
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = Math.min(4, maxAniso);
        const mat = canvasMats[k];
        mat.map = tex; mat.color.setScalar(1); mat.needsUpdate = true;
      } catch { /* leave the dark placeholder */ }
      onProgress?.(++done, paintings.length);
    }));
  };

  const fadeOccluders = (cam: THREE.Vector3, target?: THREE.Vector3) => {
    for (const l of lintels) {
      // fully visible 3m+ to the side, almost gone when the camera is right behind it
      let o = Math.min(1, Math.max(0.06, (Math.abs(cam.x - l.x) - 0.6) / 2.4));
      // (and with the view turned, when it hangs between the camera and you)
      if (target && between(cam, target, { x0: l.x - 0.1, x1: l.x + 0.1, z0: -DOOR_HALF, z1: DOOR_HALF })) o = 0.06;
      for (const m of l.mats) { m.opacity = o; m.depthWrite = o > 0.95; }
    }
    fadeBetween(tallWalls, cam, target);
  };

  return { paintings, floor, setTime, loadArt, tick: (dt: number) => { decor.tick(dt); tickLivingWall(dt); }, fadeOccluders };
}


/** A warm, dark backdrop: deep at the top, a faint glow just above the walls. */
function backdrop(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = 4; c.height = 256;
  const g = c.getContext('2d')!;
  const grad = g.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, '#0d090b');
  grad.addColorStop(0.55, '#1a1215');
  grad.addColorStop(1, '#2a1c1d');
  g.fillStyle = grad;
  g.fillRect(0, 0, 4, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
