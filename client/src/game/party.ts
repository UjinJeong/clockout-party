import * as THREE from 'three';
import {
  DIVE_TIME, ENERGY, POOL, separate, tieAngle, SQUIRT_REACH, hasCompany, nextDrink, MOOD_ICON, MOOD_LABEL, MOVE_HZ, NEAR_RADIUS, WALK_SPEED, clockedOut, findPath, parseHours, fromWorld, inWater, isNear, nearStage, onDanceFloor, toWorld, moveWithCollision, nearSeat, roomAt,
  type Act, type Battery, type Hand, type Emote, type MapRoom, type Mood, type Seat, type Vec2,
} from '@party/shared';
import { addAntenna, addCrown, buildAnimal, type AnimalRig } from '../avatar/animal';
import { struck, timeMood } from './timeEvents';
import { Animator, LOOK } from '../avatar/animator';
import type { NetPlayer, PartyConnection } from '../net/types';
import type { Painting } from '../world/gallery';
import type { World } from '../world/world';
import { Tag } from '../ui/bubbles';
import type { Controls } from './controls';
import { Droplets, Sparkles } from './effects';
import { cameraPose, clampYaw, screenToMap } from './camera';
import { ViewDrag } from './viewDrag';
import { canvasTexture } from '../world/textures';
import { ARRIVAL, Elevator } from './elevator';
import { sound } from '../audio/sound';

interface Guest {
  net: NetPlayer;
  rig: AnimalRig;
  anim: Animator;
  tag: Tag;
  pos: THREE.Vector2; // rendered position (smoothed for others, exact for self)
  dir: number;
  lookKey: string;
  /** 0 on dry land, 1 bobbing in the pool on a swim ring. */
  wet: number;
  floatie: THREE.Mesh | null;
  /** Little Z's floating up while dozing. */
  zzz: THREE.Sprite[] | null;
  /** Energy last frame, to notice the moment someone is fully recharged. */
  lastEnergy: number;
  /** The lift they're stepping out of, while arriving. */
  arrive: Elevator | null;
  sighed: boolean;
  /** 퇴근 celebration: seconds since it began (−1 when not celebrating). */
  hooray: number;
  /** Going home: the lift they're stepping into. */
  leave: Elevator | null;
  waved: boolean;
  /** The doors have shut on them; not drawn any more (they're about to be removed). */
  gone: boolean;
  /** The rig that is wearing the fully-charged crown (a rebuilt rig needs a new one). */
  crownOn: AnimalRig | null;
  /** Mid-dive: seconds since leaving the board, and (for yourself) where from and to. */
  dive: { t: number; from?: Vec2; to?: Vec2 } | null;
}

const zTex = () => canvasTexture(64, 64, (x, w, h) => {
  x.fillStyle = '#f6efe0'; x.strokeStyle = 'rgba(40,30,40,.55)'; x.lineWidth = 6;
  x.font = '700 46px "IBM Plex Sans KR", sans-serif'; x.textAlign = 'center'; x.textBaseline = 'middle';
  x.strokeText('Z', w / 2, h / 2); x.fillText('Z', w / 2, h / 2);
});
let zTexture: THREE.Texture | null = null;

/** How far a guest sinks when standing in the pool (the ring keeps them up). */
const WADE_DEPTH = 0.5;
/** Seconds per footstep: one per swing of the walk cycle (sin(t·9) → π/9). */
const STEP_EVERY = Math.PI / 9;
const FLOATIE_COLORS = ['#ff7aa2', '#ffd166', '#6fd3c7', '#ff9f68'];
const floatieGeo = new THREE.TorusGeometry(0.46, 0.14, 10, 22);

/** What to say when someone comes in: only people who arrive after you (not you, not bots). */
export function joinNotice(p: { id: string; name: string; bot?: boolean }, selfId: string, settled: boolean): string | null {
  if (p.id === selfId || !settled || p.bot) return null;
  return `🛗 ${p.name}님이 들어왔어요`;
}

export interface PartyHooks {
  room(room: MapRoom): void;
  painting(p: Painting | null): void;
  guests(list: { id: string; name: string; battery: Battery; mood: Mood | ''; near: boolean; self: boolean; muted: boolean; bot?: boolean; away?: boolean; host?: boolean }[]): void;
  arrived(p: Painting): void;
  /** A free seat you could sit on right now (or the one you're on). */
  seat(s: { seat: Seat; seated: boolean } | null): void;
  /** Your own energy, 0–100. */
  energy(e: number): void;
  /** You just reached full charge. */
  charged(): void;
  /** The clock says something: the 6pm bell, 불금, or late night. */
  timeEvent(kind: 'bell' | 'friday' | 'late' | 'none', first: boolean): void;
  /** Things you could do right here: dive off the board, squirt the water pistol, change the TV channel. */
  acts(a: { dive: boolean; squirt: boolean; tv: boolean }): void;
  /** You're sitting next to someone: charging together is faster. */
  company(): void;
  /** Someone got you with the water pistol. */
  squirted(by: string): void;
  /** 🛗 a person (not a bot) came into the party after you: show who. */
  joined?(text: string): void;
  /** 짠! You clinked glasses with this guest (a little charge for both). */
  clinked(name: string): void;
  /** You've stepped out of the lift and are at the party. */
  landed(): void;
  /** Standing at the DJ booth (fireworks can be launched from here), or not. */
  stage(near: boolean): void;
  /** You tapped your own name tag: change your work hours. */
  editHours(): void;
  /** The view was turned away from the front (drag the screen), or is back: show or hide "↺ 정면". */
  view?(rotated: boolean): void;
}


/**
 * Runs the party: owns every guest's avatar, moves you, follows you with the
 * camera, and turns network events into bubbles and gestures.
 */
export class Party {
  private guests = new Map<string, Guest>();
  private muted = new Set<string>();
  private sendT = 0;
  private lastSent = { x: 0, z: 0, dir: 0, moving: false };
  private room: MapRoom | null = null;
  private painting: Painting | null = null;
  private walkTo: Painting | null = null;
  /** Waypoints still to walk after the current target (around furniture, through doorways). */
  private path: Vec2[] = [];
  /** A seat you tapped: walk to it, then sit down. */
  private sitAfterWalk: Seat | null = null;
  private seatHits: THREE.Mesh[] = [];
  private offeredSeat: { id: number; seated: boolean } | null = null;
  private lastEnergyShown = -1;
  /** Guests already here when you arrive just stand there; anyone joining later comes up in the lift. */
  private settled = false;
  private settleTimer: number;
  private ring: THREE.Mesh;
  private targetMark: THREE.Mesh;
  /** 0 = close behind you (동물의 숲), 1 = overview. `zoomGoal` is where the wheel/button want it. */
  private zoom = 0;
  private zoomGoal = 0;
  /** How far the view is turned (0 = facing the back wall); `yawGoal` is where the drag wants it. See cameraPose. */
  private yaw = 0;
  private yawGoal = 0;
  private drag = new ViewDrag();
  private rotated = false;
  /** The view's turn when your body last chose its own direction: the head follows what was turned since. */
  private lookRef = 0;
  private lookHeld = 0;
  private turnTo: number | null = null;
  private pinch: { d: number; zoom: number } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private afterPinch = false; // the fingers of a pinch lifting one by one are not taps
  private camTarget = new THREE.Vector3();
  private ray = new THREE.Raycaster();
  private listDirty = true;
  private listT = 0;
  private disposed = false;
  private sparkles: Sparkles;
  private droplets: Droplets;

  constructor(
    private scene: THREE.Scene,
    private camera: THREE.PerspectiveCamera,
    private dom: HTMLCanvasElement,
    private world: World,
    private conn: PartyConnection,
    private controls: Controls,
    private tagLayer: HTMLElement,
    private hooks: PartyHooks,
  ) {
    // hearing range: a faint gilt ring on the floor around you
    const ringGeo = new THREE.RingGeometry(NEAR_RADIUS - 0.04, NEAR_RADIUS, 64);
    this.ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xe0bd7a, transparent: true, opacity: 0.16, depthWrite: false }));
    this.ring.rotation.x = -Math.PI / 2; this.ring.position.y = 0.015; this.ring.renderOrder = 3;
    scene.add(this.ring);
    this.targetMark = new THREE.Mesh(new THREE.RingGeometry(0.16, 0.24, 24),
      new THREE.MeshBasicMaterial({ color: 0xf1e2bd, transparent: true, opacity: 0.8, depthWrite: false }));
    this.targetMark.rotation.x = -Math.PI / 2; this.targetMark.position.y = 0.02; this.targetMark.visible = false;
    scene.add(this.targetMark);
    this.sparkles = new Sparkles(scene);
    this.droplets = new Droplets(scene);
    // dev builds only: let test scripts look inside (never in the built page)
    if (import.meta.env.DEV) (window as unknown as { __party?: Party }).__party = this;
    // invisible boxes over each seat, so tapping a sofa or a lounger sits you down
    const hitMat = new THREE.MeshBasicMaterial({ visible: false });
    for (const seat of world.map.seats) {
      const hit = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.9, 0.9), hitMat);
      const w = toWorld(world.map, seat);
      hit.position.set(w.x, w.y + seat.y, w.z - (seat.pose === 'lie' ? 0.6 : 0));
      hit.userData.seat = seat;
      scene.add(hit); this.seatHits.push(hit);
    }

    this.settleTimer = window.setTimeout(() => { this.settled = true; }, 1500);
    conn.on({
      add: p => this.addGuest(p),
      change: p => this.updateGuest(p),
      remove: id => this.removeGuest(id),
      chat: (from, text) => {
        const g = this.guests.get(from);
        if (this.muted.has(from) || !g) return;
        g.tag.say(text);
        if (from === conn.selfId) sound.play('send');
        else sound.play('pop', { at: { x: g.pos.x, z: g.pos.y }, pitch: 0.9 + (hash(from) % 5) * 0.06 });
      },
      emote: (from, kind) => { if (!this.muted.has(from)) this.playEmote(from, kind); },
      voice: (from, blob, ms) => {
        const g = this.guests.get(from);
        if (this.muted.has(from) || !g) return;
        g.tag.voice(blob, ms, from === conn.selfId);
        if (from !== conn.selfId) sound.play('pop', { at: { x: g.pos.x, z: g.pos.y }, pitch: 0.8 });
      },
      firework: (_from, seed) => { this.world.celebrate?.(seed); },
      bye: from => this.startBye(from),
      clink: (a, b) => this.clink(a, b),
      act: (from, kind) => this.onAct(from, kind),
      snap: (x, z) => { const me = this.self(); if (me) { me.pos.set(x, z); me.net.x = x; me.net.z = z; } },
    });

    dom.addEventListener('pointerup', this.onTap);
    dom.addEventListener('wheel', this.onWheel, { passive: true });
    dom.addEventListener('pointerdown', this.onPointerDown);
    dom.addEventListener('pointermove', this.onPointerMove);
    dom.addEventListener('pointercancel', this.onPointerEnd);
    // a drag may begin on a name tag or a speech bubble (they sit over the picture): it turns the view just the same
    tagLayer.addEventListener('pointerdown', this.onPointerDown);
    tagLayer.addEventListener('pointermove', this.onPointerMove);
  }

  self() { return this.guests.get(this.conn.selfId); }

  mute(id: string, on: boolean) { if (on) this.muted.add(id); else this.muted.delete(id); this.listDirty = true; }

  emote(kind: Emote) { this.conn.emote(kind); }

  /** 🎆 from the DJ booth. */
  firework() { this.conn.firework(); }

  /** Walk to a painting and tell the UI once we are standing in front of it. */
  goTo(p: Painting) { this.walkTo = p; this.walkAlong(p.stand); }

  /** Head for a spot, finding a way around furniture and through doorways. */
  private walkAlong(to: Vec2) {
    const me = this.self();
    if (!me) return false;
    const route = findPath(this.world.map, { x: me.pos.x, z: me.pos.y }, to);
    if (!route) { this.controls.target = null; this.path = []; return false; }
    this.path = route.slice(2);
    this.controls.target = { ...route[1] };
    const end = toWorld(this.world.map, route[route.length - 1]);
    this.targetMark.position.set(end.x, end.y + 0.02, end.z);
    this.targetMark.visible = true;
    return true;
  }

  private addGuest(p: NetPlayer) {
    if (this.guests.has(p.id)) { this.updateGuest(p); return; }
    const rig = buildAnimal(p.look);
    const w0 = toWorld(this.world.map, p);
    rig.root.position.set(w0.x, w0.y, w0.z);
    rig.root.rotation.y = p.dir;
    this.scene.add(rig.root);
    const isSelf = p.id === this.conn.selfId;
    if (p.bot) addAntenna(rig);
    const tag = new Tag(this.tagLayer, p.name, isSelf, !!p.bot);
    tag.setBattery(p.battery);
    tag.setHours(p.hours);
    tag.setAway(!!p.away);
    if (isSelf) tag.onEdit = () => this.hooks.editHours();
    this.guests.set(p.id, {
      net: { ...p }, rig, anim: new Animator(rig), tag, pos: new THREE.Vector2(p.x, p.z), dir: p.dir,
      lookKey: JSON.stringify(p.look), wet: 0, floatie: null, zzz: null, lastEnergy: p.energy,
      // you, and anyone who joins after you, arrive by the 퇴근 lift
      arrive: isSelf || this.settled
        ? new Elevator(this.scene, new THREE.Vector3(p.x, 0, p.z), 0, isSelf ? undefined : () => sound.play('ding', { at: { x: p.x, z: p.z }, volume: 0.6 }))
        : null,
      sighed: false, hooray: -1, leave: null, waved: false, gone: false, crownOn: null, dive: null,
    });
    const g0 = this.guests.get(p.id)!;
    if (g0.arrive) { g0.dir = 0; g0.rig.root.visible = false; }
    if (isSelf && g0.arrive) { sound.setListener(p.x, p.z); sound.play('lift'); } // hum, ding, doors — in time with ARRIVAL
    g0.tag.setMood(p.mood ? MOOD_ICON[p.mood] : '', p.mood ? MOOD_LABEL[p.mood] : '');
    if (isSelf) { this.camTarget.set(w0.x, w0.y, w0.z); this.snapCamera(); }
    const notice = joinNotice(p, this.conn.selfId, this.settled);
    if (notice) this.hooks.joined?.(notice);
    this.listDirty = true;
  }

  private updateGuest(p: NetPlayer) {
    const g = this.guests.get(p.id);
    if (!g) { this.addGuest(p); return; }
    const isSelf = p.id === this.conn.selfId;
    // our own position is driven locally; only take the rest from the network —
    // except sitting down, which the party confirms and places you for
    if (isSelf) {
      const wasSeated = g.net.seat >= 0;
      g.net = { ...p, x: g.net.x, z: g.net.z, dir: g.net.dir, moving: g.net.moving };
      const seat = this.seatOf(p.seat);
      if (seat && !wasSeated) {
        g.pos.set(seat.x, seat.z); g.dir = seat.dir; g.net.x = seat.x; g.net.z = seat.z; g.net.dir = seat.dir;
        sound.play(seat.pose === 'lie' ? 'lie' : 'sit');
      }
      if (!seat && wasSeated) sound.play('stand');
    } else {
      const seat = this.seatOf(p.seat);
      if (seat && g.net.seat < 0) sound.play(seat.pose === 'lie' ? 'lie' : 'sit', { at: { x: seat.x, z: seat.z }, volume: 0.6 });
      g.net = { ...p };
    }
    g.tag.setName(p.name);
    g.tag.setAway(!!p.away);
    g.tag.setBattery(p.battery);
    g.tag.setHours(p.hours);
    g.tag.setMood(p.mood ? MOOD_ICON[p.mood] : '', p.mood ? MOOD_LABEL[p.mood] : '');
    const key = JSON.stringify(p.look);
    if (key !== g.lookKey) {
      const rig = buildAnimal(p.look);
      rig.root.position.copy(g.rig.root.position); rig.root.rotation.y = g.rig.root.rotation.y;
      if (p.bot) addAntenna(rig);
      g.rig.dispose(); this.scene.add(rig.root);
      g.rig = rig; g.anim = new Animator(rig); g.lookKey = key; g.floatie = null;
    }
    this.listDirty = true;
  }

  private removeGuest(id: string) {
    const g = this.guests.get(id);
    if (!g) return;
    g.rig.dispose(); g.tag.dispose();
    for (const z of g.zzz ?? []) z.removeFromParent();
    g.arrive?.dispose(); g.leave?.dispose();
    this.guests.delete(id);
    this.listDirty = true;
  }

  private playEmote(from: string, kind: Emote) {
    const g = this.guests.get(from);
    if (!g) return;
    if (from === this.conn.selfId) this.stats.sent++; else this.stats.got++;
    g.anim.play(kind);
    g.tag.emote(kind);
    sound.play(kind, { at: { x: g.pos.x, z: g.pos.y }, pitch: from === this.conn.selfId ? 1 : 0.92 + (hash(from) % 6) * 0.03 });
    // a little burst of light in the room, from the raised glass or above the head
    if (kind === 'cheers' || kind === 'heart' || kind === 'clap') {
      const gw = toWorld(this.world.map, { x: g.pos.x, z: g.pos.y });
      const at = new THREE.Vector3(gw.x, gw.y + 1.75, gw.z);
      const delay = kind === 'cheers' ? 520 : 200; // when the arm is at its highest
      setTimeout(() => {
        if (this.disposed) return;
        if (kind === 'cheers' && g.rig.held) g.rig.held.getWorldPosition(at).add(new THREE.Vector3(0, 0.18, 0));
        this.sparkles.burst(at, kind === 'heart' ? ['#ff8fb1', '#ffc2d4', '#ff5d8f'] : ['#ffd27a', '#fff1c4', '#f0b04a'], kind === 'clap' ? 18 : 40);
      }, delay);
    }
  }

  private onTap = (e: PointerEvent) => {
    const wasPinch = this.touches.size > 1 || !!this.pinch || this.afterPinch;
    const wasDrag = this.drag.up(e.pointerId); // it turned the view: not a tap
    this.onPointerEnd(e);
    if (this.touches.size === 0) this.afterPinch = false;
    if (wasPinch || wasDrag) return;
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const r = this.dom.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const seatHit = this.ray.intersectObjects(this.seatHits, false)[0];
    if (seatHit) {
      const seat = seatHit.object.userData.seat as Seat;
      if (this.self()?.net.seat === seat.id) return;
      if (!this.seatTaken(seat)) { this.goSit(seat); return; }
    }
    const paintingHit = this.ray.intersectObjects(this.world.paintings.map(p => p.mesh), false)[0];
    if (paintingHit) {
      const p = this.world.paintings.find(q => q.mesh === paintingHit.object);
      if (p) { this.goTo(p); return; }
    }
    const hit = this.ray.intersectObject(this.world.floor, true)[0];
    if (hit) {
      this.walkTo = null;
      this.sitAfterWalk = null;
      this.walkAlong(fromWorld(this.world.map, hit.point)); // upstairs floors map back onto the walking map
    }
  };

  private onWheel = (e: WheelEvent) => {
    this.zoomGoal = Math.min(1, Math.max(0, this.zoomGoal + (e.deltaY > 0 ? 0.12 : -0.12)));
  };

  // two fingers: pinch to zoom between the close view and the overview
  // one finger (or the mouse button held down) dragged sideways: turn the view
  private onPointerDown = (e: PointerEvent) => {
    if (e.pointerType !== 'touch') {
      if (e.button === 0) this.drag.down(e.pointerId, e.clientX, e.clientY); // the main button only
      return;
    }
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.touches.size === 1) this.drag.down(e.pointerId, e.clientX, e.clientY);
    if (this.touches.size === 2) { this.drag.cancel(); this.pinch = { d: this.touchSpread(), zoom: this.zoomGoal }; this.controls.target = null; }
  };
  private onPointerMove = (e: PointerEvent) => {
    const was = this.drag.dragging;
    const by = this.drag.move(e.pointerId, e.clientX, e.clientY, this.dom.clientWidth);
    if (by) this.yawGoal = clampYaw(this.yawGoal + by, this.world.turnMax);
    if (this.drag.dragging && !was) {
      // keep getting its moves (and its release) when the pointer leaves the picture
      try { this.dom.setPointerCapture(e.pointerId); } catch { /* already gone */ }
    }
    if (!this.touches.has(e.pointerId)) return;
    this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pinch && this.touches.size === 2) {
      this.zoomGoal = Math.min(1, Math.max(0, this.pinch.zoom + (this.pinch.d - this.touchSpread()) / 300));
    }
  };
  private onPointerEnd = (e: PointerEvent) => {
    this.drag.up(e.pointerId); // (a cancelled drag ends here; a lifted one was already asked in onTap)
    this.touches.delete(e.pointerId);
    if (this.pinch) this.afterPinch = true;
    if (this.touches.size < 2) this.pinch = null;
  };
  private touchSpread() {
    const [a, b] = [...this.touches.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  /** Switch between the close view and the overview (the HUD's view button). */
  toggleView() { this.zoomGoal = this.zoomGoal < 0.5 ? 1 : 0; return this.zoomGoal; }
  /** Turn the view back to the front (the HUD's "↺ 정면" button). */
  resetView() { this.yawGoal = 0; }

  private snapCamera() {
    const aspect = this.dom.clientWidth / Math.max(1, this.dom.clientHeight);
    const pose = cameraPose(this.camTarget, this.zoom, aspect, this.lift, this.yaw);
    if (Math.abs(this.camera.fov - pose.fov) > 0.05) { this.camera.fov = pose.fov; this.camera.updateProjectionMatrix(); }
    // Turned to a side wall right by the back wall, the camera would sit against that wall (or in it):
    // keep it a step into the room. (Never the case from the front, where it is far out in front of you.)
    if (this.yaw) pose.position.z = Math.max(pose.position.z, this.world.map.bounds.z0 + 1.6);
    this.camera.position.copy(pose.position);
    this.camera.lookAt(pose.lookAt);
  }

  update(dt: number) {
    if (this.disposed) return;
    const me = this.self();
    if (me) this.moveSelf(me, dt);

    for (const [id, g] of this.guests) {
      const seat = this.seatOf(g.net.seat);
      if (id !== this.conn.selfId) {
        // smooth toward the latest network position (or onto the seat they sit on)
        const k = 1 - Math.exp(-dt * 10);
        const tx = seat ? seat.x : g.net.x, tz = seat ? seat.z : g.net.z;
        g.pos.x += (tx - g.pos.x) * k;
        g.pos.y += (tz - g.pos.y) * k;
        g.dir = turn(g.dir, seat ? seat.dir : g.net.dir, dt * 10);
      }
      // drawn where the walking map says — upstairs and on the stairs, that's higher up
      const w = toWorld(this.world.map, { x: g.pos.x, z: g.pos.y });
      g.rig.root.position.x = w.x;
      g.rig.root.position.z = w.z;
      g.rig.root.rotation.y = g.dir;
      const baseY = w.y + (seat ? (seat.pose === 'lie' ? seat.y - 0.04 : seat.y - 0.24) : this.wade(g, dt));
      let moving = !seat && (id === this.conn.selfId ? g.net.moving : g.net.moving || Math.hypot(g.net.x - g.pos.x, g.net.z - g.pos.y) > 0.05);
      if (g.arrive) moving = this.arriving(g, dt, id === this.conn.selfId) || moving;
      if (g.leave) moving = this.leaving(g, dt);
      if (g.gone) g.rig.root.visible = false;
      if (id === this.conn.selfId) this.footsteps(g, moving && !g.arrive, dt);
      // standing still on the dance floor? then you're dancing (and far too busy to nod off)
      const dancing = !seat && !moving && !g.arrive && onDanceFloor({ x: g.pos.x, z: g.pos.y }, this.world.map);
      if (dancing && g.net.dozing) g.net = { ...g.net, dozing: false };
      g.anim.update(dt, { moving, energy: g.net.energy, pose: seat ? seat.pose : 'stand', dozing: g.net.dozing, baseY, mood: g.net.mood, dance: dancing ? sound.beats() : undefined,
        camYaw: Math.atan2(this.camera.position.x - w.x, this.camera.position.z - w.z),
        look: id === this.conn.selfId && !g.arrive && !g.leave ? this.yaw - this.lookRef : undefined });
      this.dozeFx(g, dt);
      if (g.dive) this.diveFx(g, dt);
      this.chargeFx(g, id === this.conn.selfId);
      if (id === this.conn.selfId) this.companyFx(g);
    }

    this.world.nudge?.([...this.guests.values()].map(g => ({ x: g.pos.x, z: g.pos.y })));

    // camera follows you
    if (me) {
      // close view follows you fully; the overview keeps the old gentle framing
      const edge = 3.5 + this.zoom * 1;
      const b = this.world.map.bounds;
      const wme = toWorld(this.world.map, { x: me.pos.x, z: me.pos.y });
      // (that framing is made for the front view; turned toward a side wall the camera simply stays on you)
      this.yaw += (this.yawGoal - this.yaw) * (1 - Math.exp(-dt * 10));
      if (Math.abs(this.yawGoal - this.yaw) < 1e-4) this.yaw = this.yawGoal;
      const turned = Math.abs(this.yawGoal) > 0.05;
      if (turned !== this.rotated) { this.rotated = turned; this.hooks.view?.(turned); }
      const front = Math.max(0, Math.cos(this.yaw));
      const tx = wme.x + (Math.min(b.x1 - edge, Math.max(b.x0 + edge, wme.x)) - wme.x) * front;
      const tz = wme.z + (wme.z * (1 - this.zoom) + Math.max(-1.5, Math.min(1.5, wme.z * 0.5)) * this.zoom - wme.z) * front;
      const k = 1 - Math.exp(-dt * 5);
      this.camTarget.x += (tx - this.camTarget.x) * k;
      this.camTarget.z += (tz - this.camTarget.z) * k;
      this.camTarget.y += (wme.y * (1 - this.zoom * 0.6) - this.camTarget.y) * k; // up the stairs, the camera follows
      this.zoom += (this.zoomGoal - this.zoom) * (1 - Math.exp(-dt * 6));
      // fireworks: look up a little (less while walking about)
      const lift = (this.world.lookUp?.() ?? 0) * (me.net.moving ? 0.35 : 1);
      this.lift += (lift - this.lift) * (1 - Math.exp(-dt * 1.5));
      this.snapCamera();
      this.world.fadeOccluders(this.camera.position, new THREE.Vector3(wme.x, wme.y, wme.z));
      this.ring.position.set(wme.x, wme.y + 0.015, wme.z);
    }

    this.sparkles.tick(dt);
    this.droplets.tick(dt);
    // work-hours statuses move with the clock ("퇴근까지 40분" → "39분")
    if ((this.hoursT -= dt) <= 0) {
      this.hoursT = 1;
      const now = Date.now(), fresh = now - this.hoursShown >= 20000;
      for (const g of this.guests.values()) {
        const h = parseHours(g.net.hours);
        // the clock just passed their 퇴근 time, here at the party
        if (h && this.hoursSeen && now - this.hoursSeen < 120000 && clockedOut(h, this.hoursSeen, now)) this.clockOut(g);
        else if (fresh) g.tag.setHours(g.net.hours, now);
      }
      if (fresh) this.hoursShown = now;
      this.hoursSeen = now;
    }
    for (const g of this.guests.values()) if (g.hooray >= 0) this.hoorayFx(g, dt);
    this.clockFx(dt);
    for (const g of this.guests.values()) this.crownFx(g);
    this.placeTags();
    this.listT -= dt;
    if (this.listDirty || this.listT <= 0) this.emitList();
  }

  private moveSelf(me: Guest, dt: number) {
    let { x: dx, z: dz } = screenToMap(this.controls.direction(), this.yaw); // keys and joystick: "up" is into the picture
    if (me.leave || me.gone) { this.controls.target = null; return; }
    if (me.dive?.from && me.dive.to) {
      // through the air: the board decides where you go
      const k = Math.min(1, me.dive.t / DIVE_TIME), f = me.dive.from, to = me.dive.to;
      me.pos.set(f.x + (to.x - f.x) * k, f.z + (to.z - f.z) * k);
      me.dir = Math.atan2(to.x - f.x, to.z - f.z);
      me.net.x = me.pos.x; me.net.z = me.pos.y; me.net.dir = me.dir; me.net.moving = false;
      this.controls.target = null;
      if ((this.sendT -= dt) <= 0) { this.sendT = 1 / MOVE_HZ; this.conn.move(me.pos.x, me.pos.y, me.dir, true); }
      return;
    } // in the lift home: no more wandering
    // still in the lift: wait for the doors
    if (me.arrive && me.arrive.t < ARRIVAL.out) { dx = 0; dz = 0; this.controls.target = null; }
    // any steering while seated gets you up first
    if (me.net.seat >= 0 && (dx !== 0 || dz !== 0 || this.controls.target)) this.standUp();
    const tgt = this.controls.target;
    if (dx === 0 && dz === 0 && tgt) {
      const ox = tgt.x - me.pos.x, oz = tgt.z - me.pos.y, d = Math.hypot(ox, oz);
      const more = this.path.length > 0;
      if (more && d < 0.25) {
        // a corner of the route: on to the next waypoint without stopping
        this.controls.target = { ...this.path.shift()! };
      } else if (d < 0.12) {
        this.controls.target = null;
        this.targetMark.visible = false;
        if (this.walkTo) {
          me.dir = Math.atan2(-this.walkTo.slot.face.x, -this.walkTo.slot.face.z);
          this.hooks.arrived(this.walkTo);
          this.walkTo = null;
        }
        if (this.sitAfterWalk) { const seat = this.sitAfterWalk; this.sitAfterWalk = null; if (!this.seatTaken(seat)) this.conn.sit(seat.id); }
      } else { dx = ox / d; dz = oz / d; if (d < 0.5 && !more) { dx *= d / 0.5 + 0.3; dz *= d / 0.5 + 0.3; } }
    } else if (dx !== 0 || dz !== 0) {
      this.targetMark.visible = false;
      this.walkTo = null;
      this.sitAfterWalk = null;
      this.path = [];
    }
    const seated = me.net.seat >= 0;
    const moving = !seated && (dx !== 0 || dz !== 0);
    if (moving) {
      const step = WALK_SPEED * dt;
      const wading = me.wet > 0.5 ? 0.7 : 1; // the water slows you down a little
      const next = moveWithCollision({ x: me.pos.x, z: me.pos.y }, { x: me.pos.x + dx * step * wading, z: me.pos.y + dz * step * wading }, this.world.map);
      const moved = Math.hypot(next.x - me.pos.x, next.z - me.pos.y);
      if (moved < step * 0.1 && this.controls.target) {
        this.controls.target = null; this.targetMark.visible = false; this.walkTo = null; this.sitAfterWalk = null; this.path = [];
      }
      me.pos.set(next.x, next.z);
      me.dir = turn(me.dir, Math.atan2(dx, dz), dt * 12);
    }
    // The view turned while you stand: your head follows (Animator.followView). Held past what the
    // neck reaches, you turn round to face it, which the others see too (dir is sent as always).
    if (moving || me.arrive) { this.lookRef = this.yaw; this.lookHeld = 0; this.turnTo = null; }
    else if (!seated && Math.abs(this.yaw - this.lookRef) > LOOK.turnBeyond) {
      if ((this.lookHeld += dt) >= LOOK.turnAfter) { this.turnTo = me.dir + (this.yaw - this.lookRef); this.lookRef = this.yaw; this.lookHeld = 0; }
    } else this.lookHeld = 0;
    if (this.turnTo !== null) {
      me.dir = turn(me.dir, this.turnTo, dt * 6);
      if (Math.abs(Math.sin((this.turnTo - me.dir) / 2)) < 0.01) this.turnTo = null;
    }
    this.makeRoom(me, dt, moving ? { x: dx, z: dz } : null);
    me.net.x = me.pos.x; me.net.z = me.pos.y; me.net.dir = me.dir; me.net.moving = moving;

    // send at MOVE_HZ while moving, plus one final "stopped". Not while seated: the
    // party placed you on the seat, and a "move" from there means getting up.
    this.sendT -= dt;
    if (seated) this.lastSent = { x: me.pos.x, z: me.pos.y, dir: me.dir, moving: false };
    const changed = !seated && (moving !== this.lastSent.moving
      || Math.abs(me.pos.x - this.lastSent.x) > 0.01 || Math.abs(me.pos.y - this.lastSent.z) > 0.01
      || Math.abs(Math.sin((me.dir - this.lastSent.dir) / 2)) > 0.03); // turned on the spot to face the view
    if (changed && this.sendT <= 0) {
      this.sendT = 1 / MOVE_HZ;
      this.conn.move(me.pos.x, me.pos.y, me.dir, moving);
      this.lastSent = { x: me.pos.x, z: me.pos.y, dir: me.dir, moving };
    }

    const room = roomAt(me.pos.x, this.world.map, me.pos.y);
    if (room.id !== this.room?.id) { this.room = room; this.hooks.room(room); }

    // the painting you are standing in front of
    let best: Painting | null = null, bestD = 2.3;
    for (const p of this.world.paintings) {
      const d = Math.hypot(p.stand.x - me.pos.x, p.stand.z - me.pos.y);
      if (d < bestD) { bestD = d; best = p; }
    }
    if (best !== this.painting) { this.painting = best; this.hooks.painting(best); }

    // a free seat right here? offer it (or offer to get up)
    const mySeat = this.seatOf(me.net.seat);
    const free = this.world.map.seats.filter(s => !this.seatTaken(s));
    const near = mySeat ?? (moving ? null : nearSeat(free, { x: me.pos.x, z: me.pos.y }, 1.1));
    const offer = near ? { id: near.id, seated: !!mySeat } : null;
    if (offer?.id !== this.offeredSeat?.id || offer?.seated !== this.offeredSeat?.seated) {
      this.offeredSeat = offer;
      this.hooks.seat(near ? { seat: near, seated: !!mySeat } : null);
    }
    const atStage = nearStage(this.world.map, { x: me.pos.x, z: me.pos.y });
    if (atStage !== this.atStage) { this.atStage = atStage; this.hooks.stage(atStage); }
    const board = this.world.map.theme === 'pool' && !me.dive && me.net.seat < 0 && Math.hypot(me.pos.x - POOL.board.x, me.pos.y - POOL.board.z) < 1;
    const squirt = this.world.map.theme === 'pool' && me.net.seat < 0 && !me.dive;
    const tv = this.world.map.theme === 'home' && room.id === 'upstairs' && me.pos.x > 7.5;
    const key = `${board}${squirt}${tv}`;
    if (key !== this.actsKey) { this.actsKey = key; this.hooks.acts({ dive: board, squirt, tv }); }
    if (me.net.energy !== this.lastEnergyShown) { this.lastEnergyShown = me.net.energy; this.hooks.energy(me.net.energy); }
  }

  /** In the pool, sink to the waist on a swim ring and bob gently; climb out on land. Returns the height to stand at. */
  private wade(g: Guest, dt: number): number {
    const wet = !g.dive && inWater({ x: g.pos.x, z: g.pos.y }, this.world.map) ? 1 : 0; // the swim ring waits until you land
    g.wet += (wet - g.wet) * (1 - Math.exp(-dt * 6));
    if (g.wet < 0.01 && !g.floatie) return 0;
    if (!g.floatie) {
      const color = FLOATIE_COLORS[[...g.net.id].reduce((a, c) => a + c.charCodeAt(0), 0) % FLOATIE_COLORS.length];
      g.floatie = new THREE.Mesh(floatieGeo, new THREE.MeshStandardMaterial({ color, roughness: 0.35 }));
      g.floatie.rotation.x = Math.PI / 2;
      g.floatie.position.y = 0.48;
      g.rig.root.add(g.floatie);
    }
    const t = performance.now() / 1000 + g.pos.x;
    g.floatie.visible = g.wet > 0.15;
    g.floatie.scale.setScalar(0.6 + 0.4 * g.wet);
    return -WADE_DEPTH * g.wet + Math.sin(t * 2.2) * 0.025 * g.wet;
  }

  private seatOf(id: number): Seat | undefined {
    return id >= 0 ? this.world.map.seats.find(s => s.id === id) : undefined;
  }
  private seatTaken(seat: Seat) {
    for (const g of this.guests.values()) if (g.net.seat === seat.id) return true;
    return false;
  }

  /** Walk over to a seat and sit down on it. */
  goSit(seat: Seat) {
    const me = this.self();
    if (!me || this.seatTaken(seat)) return;
    this.walkTo = null;
    if (Math.hypot(seat.stand.x - me.pos.x, seat.stand.z - me.pos.y) < 0.35) { this.conn.sit(seat.id); return; }
    this.sitAfterWalk = seat;
    if (!this.walkAlong(seat.stand)) this.sitAfterWalk = null;
  }

  /** Get up from your seat onto the floor in front of it. */
  standUp() {
    const me = this.self();
    const seat = me && this.seatOf(me.net.seat);
    if (!me || !seat) return;
    me.pos.set(seat.stand.x, seat.stand.z);
    me.net.seat = -1; me.net.x = seat.stand.x; me.net.z = seat.stand.z;
    this.conn.stand();
    sound.play('stand');
  }

  /**
   * Don't stand inside other guests: ease my own guest aside (everyone's client does the
   * same for theirs, so two people each give half). Seated, arriving, leaving and diving
   * guests are left alone, and so are you for the last step onto a seat or up to a painting.
   */
  private makeRoom(me: Guest, dt: number, heading: Vec2 | null) {
    if (me.net.seat >= 0 || me.arrive || me.leave || me.dive) return;
    const goal = this.path.length ? this.path[this.path.length - 1] : this.controls.target;
    if ((this.walkTo || this.sitAfterWalk) && goal && Math.hypot(goal.x - me.pos.x, goal.z - me.pos.y) < 0.9) return;
    const others: Vec2[] = [];
    for (const [id, g] of this.guests) {
      if (id === this.conn.selfId || g.net.seat >= 0 || g.gone || g.leave || g.arrive || g.dive) continue;
      others.push({ x: g.pos.x, z: g.pos.y });
    }
    const at = { x: me.pos.x, z: me.pos.y };
    const next = separate(at, others, this.world.map, dt, heading, tieAngle(this.conn.selfId));
    if (next !== at) me.pos.set(next.x, next.z);
  }

  private actsKey = '';
  /** Do the thing on offer here (everyone sees it): the party tells us back, and that's when it happens. */
  act(kind: Act) {
    const me = this.self();
    if (!me || me.leave || me.gone || me.dive) return;
    this.conn.act(kind);
  }

  private onAct(from: string, kind: Act) {
    if (kind === 'tv') { this.world.tv?.(); sound.play('tick', { pitch: 0.7 }); return; }
    const g = this.guests.get(from);
    if (!g || this.muted.has(from) || g.leave || g.gone) return;
    const isSelf = from === this.conn.selfId, where = { at: { x: g.pos.x, z: g.pos.y } };
    if (kind === 'dive') {
      if (this.world.map.theme !== 'pool' || g.dive) return;
      g.dive = isSelf ? { t: 0, from: { ...POOL.board }, to: { ...POOL.board.to } } : { t: 0 };
      if (isSelf) { g.pos.set(POOL.board.x, POOL.board.z); }
      g.anim.play('dive');
      sound.play('whoosh', { ...where, pitch: 1.4 });
      if (!isSelf) g.tag.say('간다~! 🤿');
      return;
    }
    // squirt: a jet from the paw, and anyone standing in the way gets it
    g.anim.play('squirt');
    const dir = { x: Math.sin(g.dir), z: Math.cos(g.dir) };
    const w = toWorld(this.world.map, { x: g.pos.x, z: g.pos.y });
    this.droplets.jet(new THREE.Vector3(w.x + dir.x * 0.45, w.y + 0.95, w.z + dir.z * 0.45), dir);
    sound.play('step-water', { ...where, pitch: 1.5, volume: 0.8 });
    for (const [id, o] of this.guests) {
      if (id === from || o.gone) continue;
      const dx = o.pos.x - g.pos.x, dz = o.pos.y - g.pos.y, d = Math.hypot(dx, dz);
      if (d > SQUIRT_REACH || d < 0.2 || (dx * dir.x + dz * dir.z) / d < 0.82) continue;
      setTimeout(() => {
        if (this.disposed || !this.guests.has(id)) return;
        o.anim.play('wow');
        this.droplets.splash(o.rig.head.getWorldPosition(new THREE.Vector3()), 18, 1.8);
        sound.play('bubble', { at: { x: o.pos.x, z: o.pos.y }, pitch: 1.3 });
        if (id === this.conn.selfId) this.hooks.squirted(g.net.name);
      }, 260 + d * 60);
    }
  }

  /** In the air, then the splash. */
  private diveFx(g: Guest, dt: number) {
    const d = g.dive!;
    const before = d.t; d.t += dt;
    if (before < DIVE_TIME * 0.93 && d.t >= DIVE_TIME * 0.93) {
      const at = g.rig.root.position.clone(); at.y = 0.15;
      this.droplets.splash(at, 70, 4);
      this.sparkles.burst(at, ['#bfe9ff', '#7fd0ff', '#ffffff', '#e8f8ff'], 60);
      sound.play('step-water', { at: { x: g.pos.x, z: g.pos.y }, volume: 1 });
      sound.play('boom', { at: { x: g.pos.x, z: g.pos.y }, pitch: 1.6, volume: 0.25 });
    }
    if (d.t >= DIVE_TIME) {
      g.dive = null;
      if (g.net.id === this.conn.selfId) this.conn.move(g.pos.x, g.pos.y, g.dir, false);
    }
  }

  /** 🍹 At a bar or in the kitchen: swap your drink for the next one. Returns what you're holding now. */
  changeDrink(): Hand | null {
    const me = this.self();
    if (!me) return null;
    const look = { ...me.net.look, hand: nextDrink(me.net.look.hand) };
    me.net = { ...me.net, look };
    this.conn.setLook(look);
    this.updateGuest(me.net);
    me.anim.play('cheers');
    return look.hand;
  }

  /** Reactions sent and received this visit (for the goodbye card). */
  readonly stats = { sent: 0, got: 0, clinks: 0 };

  /** 🥂 짠! A spark between the two glasses, a ring, and a little charge for both (the party adds that). */
  private clink(a: string, b: string) {
    const ga = this.guests.get(a), gb = this.guests.get(b);
    if (!ga || !gb || this.muted.has(a) || this.muted.has(b)) return;
    const pa = ga.rig.head.getWorldPosition(new THREE.Vector3()), pb = gb.rig.head.getWorldPosition(new THREE.Vector3());
    const mid = pa.add(pb).multiplyScalar(0.5); mid.y += 0.35;
    this.sparkles.burst(mid, ['#fff6d8', '#ffd27a', '#ffe9a8', '#ffffff'], 60);
    sound.play('clink', { at: { x: (ga.pos.x + gb.pos.x) / 2, z: (ga.pos.y + gb.pos.y) / 2 } });
    ga.tag.say('짠! 🥂');
    const self = this.conn.selfId;
    if (a === self || b === self) { this.stats.clinks++; this.hooks.clinked((a === self ? gb : ga).net.name); }
  }
  private byeDone: (() => void) | null = null;

  /** 🚪 Go home: your lift comes, you step in, turn, wave; resolves when the doors have shut. */
  farewell(): Promise<void> {
    const me = this.self();
    if (!me || me.leave || me.gone) return Promise.resolve();
    if (me.net.seat >= 0) this.standUp();
    this.conn.bye();
    return new Promise(done => {
      this.byeDone = done;
      setTimeout(() => { if (this.byeDone === done) { this.byeDone = null; done(); } }, 12000); // never leave anyone stuck
    });
  }

  private startBye(id: string) {
    const g = this.guests.get(id);
    if (!g || g.leave || g.gone) return;
    const isSelf = id === this.conn.selfId;
    g.arrive?.dispose(); g.arrive = null; g.rig.root.visible = true;
    const w = toWorld(this.world.map, { x: g.pos.x, z: g.pos.y });
    const where = { at: { x: g.pos.x, z: g.pos.y } };
    // the lift comes up just behind them, doors towards the room (and the camera)
    g.leave = new Elevator(this.scene, new THREE.Vector3(w.x, w.y, w.z), 0, isSelf ? undefined : () => sound.play('ding', { ...where, volume: 0.6 }), true);
    g.waved = false;
    if (isSelf) sound.play('lift'); else g.tag.say('먼저 들어가 볼게요 👋');
  }

  /** Stepping into the lift home: face it, walk in, turn round, wave, and the doors close. */
  private leaving(g: Guest, dt: number): boolean {
    const e = g.leave!;
    e.update(dt);
    const turned = e.turned();
    g.dir = turn(g.dir, turned ? 0 : Math.PI, dt * 9);
    g.rig.root.rotation.y = g.dir;
    g.rig.root.position.z -= e.guestOffset();
    g.rig.root.visible = e.guestVisible();
    if (turned && !g.waved) { g.waved = true; g.anim.play('wave'); sound.play('wave', { at: { x: g.pos.x, z: g.pos.y } }); }
    if (e.done || !e.guestVisible()) {
      g.gone = true;
      if (g.net.id === this.conn.selfId && this.byeDone) { const done = this.byeDone; this.byeDone = null; setTimeout(done, 700); }
    }
    if (e.done) g.leave = null;
    return e.stepping();
  }

  /** Stepping out of the lift: drawn a little back inside it until the doors are open, then out, then a sigh. */
  private arriving(g: Guest, dt: number, isSelf: boolean): boolean {
    const e = g.arrive!;
    e.update(dt);
    g.rig.root.visible = e.guestVisible();
    g.rig.root.position.z -= e.guestOffset();
    if (!g.sighed && e.t >= ARRIVAL.out) { g.sighed = true; g.anim.play('sigh'); sound.play('sigh', { at: { x: g.pos.x, z: g.pos.y } }); }
    if (e.done) {
      g.arrive = null; g.rig.root.visible = true;
      if (isSelf) this.hooks.landed();
    }
    return e.stepping();
  }

  /** Your own steps (one per stride of the walk cycle), on wood, deck or in the water; and a snore when you doze. */
  private footsteps(g: Guest, moving: boolean, dt: number) {
    sound.setListener(g.pos.x, g.pos.y, this.yaw);
    sound.dozing(g.net.dozing);
    if (!moving) { this.stepT = 0.2; return; }
    this.stepT += dt;
    if (this.stepT < STEP_EVERY) return;
    this.stepT -= STEP_EVERY;
    const wet = inWater({ x: g.pos.x, z: g.pos.y }, this.world.map);
    sound.play(wet ? 'step-water' : this.conn.theme === 'pool' ? 'step-deck' : 'step-wood', { volume: 0.7 });
  }
  private stepT = 0.2;
  private lift = 0;
  private hoursT = 1;
  private hoursSeen = 0;   // when we last checked everyone's clock
  private hoursShown = 0;  // when the "퇴근까지 …" lines were last rewritten

  /** 퇴근! Three jumps, party poppers overhead, and everyone nearby hears it. */
  clockOut(g: Guest) {
    g.hooray = 0;
    g.anim.play('hooray');
    g.tag.setHours(g.net.hours, Date.now());
    g.tag.say('퇴근이다!! 🎉');
    const isSelf = g.net.id === this.conn.selfId;
    sound.play('charged', isSelf ? {} : { at: { x: g.pos.x, z: g.pos.y }, volume: 0.6 });
  }
  private static POPS = [0.15, 0.95, 1.75];
  private static CONFETTI = ['#ff6b8b', '#ffd23f', '#4fd1c5', '#7aa2ff', '#c084fc', '#fff1c4', '#8fe36b'];
  private hoorayFx(g: Guest, dt: number) {
    const before = g.hooray; g.hooray += dt;
    const where = { at: { x: g.pos.x, z: g.pos.y } };
    Party.POPS.forEach((t, i) => {
      if (before > t || g.hooray <= t) return;
      // a popper to one side, then the other, then right overhead
      const at = g.rig.head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3([-0.7, 0.7, 0][i], 0.55 + i * 0.15, 0));
      this.sparkles.burst(at, Party.CONFETTI, i === 2 ? 90 : 55);
      sound.play('boom', { ...where, pitch: 2.4 + i * 0.3, volume: 0.35 });
      sound.play('crackle', { ...where, volume: 0.6 });
    });
    if (g.hooray > 3) g.hooray = -1;
  }
  private atStage = false;

  /** Nodding off: a few Z's drift up from the head. */
  private dozeFx(g: Guest, dt: number) {
    if (!g.net.dozing) { if (g.zzz) for (const z of g.zzz) z.visible = false; return; }
    if (!g.zzz) {
      zTexture ??= zTex();
      g.zzz = [0, 1, 2].map(() => {
        const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: zTexture!, transparent: true, depthWrite: false }));
        this.scene.add(sp); return sp;
      });
    }
    void dt;
    const t = performance.now() / 1000;
    const head = g.rig.head.getWorldPosition(new THREE.Vector3());
    g.zzz.forEach((z, k) => {
      const u = (t * 0.35 + k / 3) % 1;
      z.visible = true;
      z.position.set(head.x + 0.25 + u * 0.35, head.y + 0.25 + u * 0.7, head.z);
      z.scale.setScalar(0.12 + u * 0.16);
      (z.material as THREE.SpriteMaterial).opacity = Math.sin(u * Math.PI) * 0.95;
    });
  }

  private clockT = 0;
  private clockSeen: Date | null = null;
  private timeKind = '';
  private confettiT = 4;
  /** The party follows your clock: a bell at 6pm, confetti on a Friday night, low lights after midnight. */
  private clockFx(dt: number) {
    const friday = this.timeKind === 'friday';
    if (friday && (this.confettiT -= dt) <= 0) {
      this.confettiT = 5 + Math.random() * 5;
      const me = this.self();
      if (me) {
        const at = me.rig.root.position.clone().add(new THREE.Vector3((Math.random() - 0.5) * 6, 3.4, (Math.random() - 0.5) * 4));
        this.sparkles.burst(at, Party.CONFETTI, 34);
      }
    }
    if ((this.clockT -= dt) > 0) return;
    this.clockT = 1;
    const now = new Date();
    if (this.clockSeen && struck(this.clockSeen, now, 18)) {
      sound.play('ding'); setTimeout(() => sound.play('ding', { pitch: 0.84 }), 700);
      this.hooks.timeEvent('bell', true);
    }
    const m = timeMood(now), kind = m.friday ? 'friday' : m.late ? 'late' : 'none';
    if (kind !== this.timeKind) { this.hooks.timeEvent(kind, this.timeKind !== ''); this.timeKind = kind; }
    this.clockSeen = now;
  }

  /** Fully recharged: a small crown for the rest of the visit. */
  private crownFx(g: Guest) {
    const full = g.net.energy >= ENERGY.max;
    if (full && g.crownOn !== g.rig) { addCrown(g.rig); g.crownOn = g.rig; }
  }

  private hadCompany = false;
  /** Sat down next to someone? Say so once: company charges you faster. */
  private companyFx(me: Guest) {
    const now = hasCompany(me.net, [...this.guests.values()].map(g => g.net));
    if (now && !this.hadCompany) this.hooks.company();
    this.hadCompany = now;
  }

  /** The moment someone is fully recharged: a burst of light and a little cheer. */
  private chargeFx(g: Guest, isSelf: boolean) {
    const e = g.net.energy;
    if (g.lastEnergy < ENERGY.max && e >= ENERGY.max) {
      const at = g.rig.head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.3, 0));
      this.sparkles.burst(at, ['#9dff9a', '#fff1c4', '#7ad7ff', '#ffd27a'], 46);
      g.anim.play('wave');
      sound.play('charged', isSelf ? {} : { at: { x: g.pos.x, z: g.pos.y }, volume: 0.5 });
      if (isSelf) this.hooks.charged();
      else g.tag.say('충전 완료! ✨');
    }
    g.lastEnergy = e;
  }

  private placeTags() {
    const w = this.dom.clientWidth, h = this.dom.clientHeight;
    const v = new THREE.Vector3();
    const me = this.self();
    const talking: { tag: Tag; x: number; y: number; bw: number; bh: number }[] = [];
    const plates: { l: number; r: number; t: number; b: number }[] = [];
    for (const [id, g] of this.guests) {
      v.set(g.rig.root.position.x, 1.85 + g.anim.tagY, g.rig.root.position.z).project(this.camera);
      const vis = v.z < 1 && v.x > -1.2 && v.x < 1.2 && v.y > -1.2 && v.y < 1.3;
      const sx = (v.x * 0.5 + 0.5) * w, sy = (-v.y * 0.5 + 0.5) * h;
      g.tag.place(sx, sy, vis && g.rig.root.visible, v.z);
      if (me && id !== this.conn.selfId) g.tag.setNear(isNear(me.net, g.net));
      if (vis) {
        plates.push({ l: sx - 45, r: sx + 45, t: sy - 22, b: sy });
        const box = g.tag.stackBox();
        if (box) talking.push({ tag: g.tag, x: sx, y: sy, bw: box.w, bh: box.h });
      }
    }
    // Keep speech bubbles from piling on top of each other: guests nearer the
    // camera (lower on screen) keep their spot, others lift above them.
    talking.sort((a, b) => b.y - a.y);
    const placed: { l: number; r: number; t: number; b: number }[] = [];
    for (const s of talking) {
      // other people's name plates count as obstacles too (but not your own plate)
      const others = plates.filter(p => Math.abs(p.b - s.y) > 1 || Math.abs((p.l + p.r) / 2 - s.x) > 1);
      let lift = 0;
      for (let pass = 0; pass < 6; pass++) {
        const bottom = s.y - 26 - lift, top = bottom - s.bh, l = s.x - s.bw / 2, r = s.x + s.bw / 2;
        const hit = placed.find(p => l < p.r && r > p.l && top < p.b && bottom > p.t)
          ?? others.find(p => l < p.r && r > p.l && top < p.b && bottom > p.t);
        if (!hit) break;
        lift += bottom - hit.t + 4;
      }
      s.tag.lift(lift);
      const bottom = s.y - 26 - lift;
      placed.push({ l: s.x - s.bw / 2, r: s.x + s.bw / 2, t: bottom - s.bh, b: bottom });
    }
  }

  private emitList() {
    this.listDirty = false; this.listT = 1;
    const me = this.self();
    this.hooks.guests([...this.guests.values()].map(g => ({
      id: g.net.id, name: g.net.name, battery: g.net.battery, mood: g.net.mood, bot: !!g.net.bot, self: g.net.id === this.conn.selfId,
      away: !!g.net.away, host: g.net.id === this.conn.hostId,
      near: !!me && g.net.id !== me.net.id && isNear(me.net, g.net), muted: this.muted.has(g.net.id),
    })));
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.settleTimer);
    this.dom.removeEventListener('pointerup', this.onTap);
    this.dom.removeEventListener('wheel', this.onWheel);
    this.dom.removeEventListener('pointerdown', this.onPointerDown);
    this.dom.removeEventListener('pointermove', this.onPointerMove);
    this.tagLayer.removeEventListener('pointerdown', this.onPointerDown);
    this.tagLayer.removeEventListener('pointermove', this.onPointerMove);
    this.dom.removeEventListener('pointercancel', this.onPointerEnd);
    for (const id of [...this.guests.keys()]) this.removeGuest(id);
    this.ring.removeFromParent(); this.targetMark.removeFromParent();
    for (const h of this.seatHits) { h.removeFromParent(); h.geometry.dispose(); }
    this.sparkles.dispose();
    this.droplets.dispose();
    sound.dozing(false);
  }
}

/** A small stable number per guest id, so each voice keeps its own pitch. */
function hash(id: string) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }

function turn(a: number, b: number, k: number) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * Math.min(1, k);
}
