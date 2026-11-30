import * as THREE from 'three';
import { DIVE_TIME, ENERGY, type Emote, type Mood } from '@party/shared';
import type { AnimalRig } from './animal';
import { expressionFor } from './face';

/** How a guest is doing right now, as the animator needs it. */
export interface BodyState {
  moving: boolean;
  /** 0–100: drained → recharged. Shows in the eyes and the posture. */
  energy: number;
  pose: 'stand' | 'sit' | 'lie';
  dozing: boolean;
  /** Height of the root: a seat (minus hip height), or below the waterline in the pool. */
  baseY: number;
  /** How their day went: sets the resting face. */
  mood?: Mood | '';
  /** On the dance floor: beats since the music started (leave out when not dancing). */
  dance?: number;
  /** Which way the camera is from here (world yaw). With it, a guest with their back to you glances round when their face changes. */
  camYaw?: number;
  /**
   * Your own animal only: how far the view has been turned from the way the body faces (radians,
   * same sign as `dir`). The head follows it, then the shoulders; leave out for everyone else.
   */
  look?: number;
}

/** A glance over the shoulder: how far the face has to be turned away before it's worth it, and how far the neck and shoulders go. */
export const GLANCE = { away: 1.25, head: 1.45, body: 0.95, short: 0.35, zone: 0.8 } as const;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
/**
 * Following the turned view: how far the neck and the shoulders go, and when the whole body
 * turns round instead (past `turnBeyond` for `turnAfter` seconds; the party does that part).
 */
export const LOOK = { head: 0.9, body: 0.4, turnBeyond: 1.0, turnAfter: 0.6, walking: 0.35 } as const;

/** Emotes anyone can send, plus a few moves the party plays by itself. */
export type Gesture = Emote | 'sigh' | 'hooray' | 'dive' | 'squirt';
/** Most gestures take EMOTE_TIME; the 퇴근 celebration is three whole jumps. */
export const gestureTime = (g: Gesture) => g === 'hooray' ? 2.7 : g === 'dive' ? DIVE_TIME : g === 'squirt' ? 0.9 : 1.5;

/** Code-driven motion: walking, idle breathing, sitting, lying, dozing, and a short gesture per emote. */
export class Animator {
  private t = Math.random() * 3; // first blink comes after a second or so
  private walk = 0;            // 0..1 blend between idle and walk
  private sit = 0;             // 0..1 blend into sitting
  private lie = 0;             // 0..1 blend into lying back
  private doze = 0;            // 0..1 blend into nodding off
  private groove = 0;          // 0..1 blend into dancing
  private style = Math.floor(Math.random() * 3); // everyone has their own move
  private emote: Gesture | null = null;
  private emoteT = 0;
  static readonly EMOTE_TIME = 1.5;
  private glanceT = 0;         // seconds of "show them my face" left
  private glance = 0;          // 0..1 blend into the over-the-shoulder look
  private glanceAmt = 1;       // how much of the full turn this glance uses
  private glanceSide = 1;
  private look = 0;            // how far the head has followed the turned view so far      // which shoulder (kept for the whole glance, so it never flips)
  private lastMood: Mood | '' | undefined;
  /** Where the name tag and speech bubbles hang from: the body's real height (stairs, a seat, a dive's arc),
   *  without the little hops and dance bounces, so the bubbles don't shake while the body jumps about. */
  tagY = 0;

  constructor(private rig: AnimalRig) {
    rig.root.rotation.order = 'YXZ'; // turn first, then lean back (lying on a lounger)
  }

  play(kind: Gesture) {
    this.emote = kind; this.emoteT = 0;
    if (kind === 'sigh' || kind === 'dive' || kind === 'squirt') return;                       // the tie-loosening sigh is a private moment
    this.glanceT = gestureTime(kind) + 0.3;
    this.glanceAmt = kind === 'zone' ? GLANCE.zone : 1; // zoning out: only a profile, still staring at nothing
  }

  /** Carry on from another animator mid-motion (the animal was rebuilt, e.g. recoloured), so nothing jumps. */
  adopt(o: Animator) {
    this.t = o.t; this.walk = o.walk; this.sit = o.sit; this.lie = o.lie; this.doze = o.doze; this.groove = o.groove;
    this.style = o.style; this.emote = o.emote; this.emoteT = o.emoteT;
    this.glanceT = o.glanceT; this.glance = o.glance; this.glanceSide = o.glanceSide; this.glanceAmt = o.glanceAmt; this.lastMood = o.lastMood;
    this.rig.face.adopt(o.rig.face);
  }

  update(dt: number, b: BodyState) {
    const r = this.rig;
    this.t += dt;
    const ease = (v: number, to: number, k: number) => v + (to - v) * Math.min(1, dt * k);
    this.walk = ease(this.walk, b.moving ? 1 : 0, 8);
    this.sit = ease(this.sit, b.pose === 'sit' ? 1 : 0, 7);
    this.lie = ease(this.lie, b.pose === 'lie' ? 1 : 0, 5);
    this.doze = ease(this.doze, b.dozing ? 1 : 0, 2);
    const w = this.walk, t = this.t, seated = Math.max(this.sit, this.lie);
    const charge = Math.min(1, Math.max(0, b.energy / ENERGY.max));
    const tired = 1 - charge;

    // walk cycle (folded away while seated)
    const step = Math.sin(t * 9) * (1 - seated);
    r.legL.rotation.x = step * 0.6 * w - 1.5 * seated;
    r.legR.rotation.x = -step * 0.6 * w - 1.5 * seated;
    r.armL.rotation.x = -step * 0.5 * w - 0.45 * this.sit;
    // holding a drink: elbow forward, and only a small swing so it doesn't slosh
    r.armR.rotation.x = r.held ? -0.55 + step * 0.18 * w : step * 0.5 * w - 0.45 * this.sit;
    r.armL.rotation.z = -0.18 - 0.5 * this.lie;
    r.armR.rotation.z = 0.18 + (r.held ? 0 : 0.5 * this.lie);
    r.bodyPivot.position.y = Math.abs(Math.cos(t * 9)) * 0.05 * w;

    // idle: slow breathing and a tired sway; drained guests slump, recharged ones sit up
    const breath = Math.sin(t * (1.6 - 0.5 * this.doze)) * (0.012 + 0.01 * this.doze) * (1 - w);
    r.bodyPivot.scale.set(1, 1 + breath, 1);
    r.bodyPivot.rotation.x = (0.05 + 0.13 * tired) * (1 - w) * (1 - this.lie);
    r.bodyPivot.rotation.z = 0;
    r.bodyPivot.rotation.y = 0;
    r.head.rotation.y = 0;
    r.head.rotation.z = Math.sin(t * 0.7) * 0.06 * (0.35 + 0.65 * tired) * (1 - w);
    // nodding off: the head sinks and bobs back up now and then
    const nod = this.doze * (0.38 + Math.max(0, Math.sin(t * 0.9)) * 0.14);
    r.head.rotation.x = (0.04 + 0.16 * tired) * (1 - w) + nod;

    // lying back on a lounger (around the feet), sitting on a seat
    r.root.rotation.x = -1.2 * this.lie;
    r.root.position.y = b.baseY;
    this.tagY = b.baseY;

    // the face: resting expression from their mood, a flash of feeling during a reaction.
    // Sleepy eyes: barely open when drained, a little more as you recharge; shut when dozing; a slow blink.
    const blink = (t % 4.3) > 4.1;
    const open = blink ? 0.06 : 0.14 + 0.48 * charge;
    const face = expressionFor(b.mood ?? '', this.emote, this.emoteT / gestureTime(this.emote ?? 'wave'), t, charge);
    if (this.doze > 0.5 && !this.emote) { face.eyes = 'shut'; face.open = 0; face.smile = Math.min(face.smile, 0.1); }
    this.groove = ease(this.groove, b.dance !== undefined && !b.moving && b.pose === 'stand' ? 1 : 0, 5);
    if (this.groove > 0.5 && !this.emote) { face.eyes = 'happy'; face.smile = Math.max(face.smile, 0.85); face.blush = Math.max(face.blush, 0.7); face.brow = Math.max(face.brow, 0.3); }
    r.face.update(dt, face, open);

    if (this.groove > 0.01 && b.dance !== undefined) this.dance(b.dance, this.groove);
    this.followView(dt, b);
    this.lookRound(dt, b);
    this.gesture(dt);
    this.keepUpright();
  }

  /** The view was turned: look that way too. The head first, the shoulders for what the neck can't reach. */
  private followView(dt: number, b: BodyState) {
    const r = this.rig;
    const calm = b.pose === 'lie' || b.dozing;
    const want = b.look === undefined || calm ? 0 : wrap(b.look) * (b.moving ? LOOK.walking : 1);
    this.look += (want - this.look) * (1 - Math.exp(-dt * 8));
    if (Math.abs(this.look) < 1e-4) { this.look = b.look === undefined ? 0 : this.look; if (!this.look) return; }
    const side = Math.sign(this.look), a = Math.abs(this.look);
    const head = Math.min(LOOK.head, a), body = Math.min(LOOK.body, (a - head) * 0.8);
    r.head.rotation.y += side * head;
    r.bodyPivot.rotation.y += side * body;
  }

  /**
   * Back to the camera when the face changes (a reaction, a new mood)? Glance over the
   * shoulder so it can be seen: shoulders a little, the neck the rest, never all the way round.
   */
  private lookRound(dt: number, b: BodyState) {
    const r = this.rig;
    const mood = b.mood ?? '';
    if (this.lastMood !== undefined && mood !== this.lastMood && mood) { this.glanceT = 2.2; this.glanceAmt = 1; }
    this.lastMood = mood;
    this.glanceT = Math.max(0, this.glanceT - dt);
    const rel = b.camYaw === undefined ? 0 : wrap(b.camYaw - r.root.rotation.y); // 0 = facing the camera
    const want = this.glanceT > 0 && Math.abs(rel) > GLANCE.away && b.pose !== 'lie' && !b.dozing;
    if (want && this.glance < 0.02) this.glanceSide = rel < 0 ? -1 : 1;
    this.glance += ((want ? 1 : 0) - this.glance) * Math.min(1, dt * (want ? 9 : 5));
    if (this.glance < 0.002) return;
    const k = this.glance * this.glance * (3 - 2 * this.glance) * this.glanceAmt;
    const need = Math.max(0, Math.abs(rel) - GLANCE.short);            // stop a little short of the camera
    const body = Math.min(GLANCE.body, need * 0.4), head = Math.min(GLANCE.head, need - body);
    r.bodyPivot.rotation.y += this.glanceSide * body * k;
    r.head.rotation.y += this.glanceSide * head * k;
    r.head.rotation.x -= 0.12 * k;                                      // chin up a touch: the camera is above
    r.head.rotation.z *= 1 - k;
  }

  /** Dancing to the beat: a bounce everyone shares, and one of three moves on top. */
  private dance(beats: number, k: number) {
    const r = this.rig, s = Math.sin(beats * Math.PI), bounce = Math.abs(s);
    r.root.position.y += bounce * 0.09 * k;
    r.bodyPivot.rotation.z += s * 0.12 * k;
    r.head.rotation.z += -s * 0.1 * k;
    r.head.rotation.x += bounce * 0.12 * k;
    r.legL.rotation.x += Math.max(0, s) * 0.35 * k; r.legR.rotation.x += Math.max(0, -s) * 0.35 * k;
    const hold = !!r.held; // a drink in the right paw stays up and steady
    if (this.style === 0) {            // hands in the air, pumping
      r.armL.rotation.z += (-2.3 - bounce * 0.4) * k;
      if (!hold) r.armR.rotation.z += (2.3 + bounce * 0.4) * k;
    } else if (this.style === 1) {     // side to side, arms swinging across
      r.bodyPivot.rotation.y = s * 0.45 * k;
      r.armL.rotation.x += (-0.9 + s * 0.6) * k; r.armL.rotation.z += -0.5 * k;
      if (!hold) { r.armR.rotation.x += (-0.9 - s * 0.6) * k; r.armR.rotation.z += 0.5 * k; }
    } else {                           // the point: one arm up, then the other
      r.armL.rotation.z += -2.4 * Math.max(0, s) * k - 0.3 * k;
      if (!hold) r.armR.rotation.z += 2.4 * Math.max(0, -s) * k + 0.3 * k;
      r.bodyPivot.rotation.y = s * 0.2 * k;
    }
    if (hold) r.armR.rotation.x += -0.5 * bounce * k;
  }

  /**
   * Whatever the arm and body do (cheers, walking, lying back), the held item
   * stays level with the floor, turned the way you face. No spilled drinks.
   */
  private keepUpright() {
    const r = this.rig;
    if (!r.held) return;
    const q = Animator.q1.setFromEuler(r.root.rotation)
      .multiply(Animator.q2.setFromEuler(r.bodyPivot.rotation))
      .multiply(Animator.q3.setFromEuler(r.armR.rotation));
    const facing = Animator.q2.setFromAxisAngle(Animator.Y, r.root.rotation.y);
    r.held.quaternion.copy(q.invert().multiply(facing));
  }
  private static q1 = new THREE.Quaternion();
  private static q2 = new THREE.Quaternion();
  private static q3 = new THREE.Quaternion();
  private static Y = new THREE.Vector3(0, 1, 0);

  private gesture(dt: number) {
    const r = this.rig;
    if (!this.emote) return;
    this.emoteT += dt;
    const p = this.emoteT / gestureTime(this.emote);
    if (p >= 1) { this.emote = null; return; }
    const env = Math.sin(Math.PI * Math.min(1, p * 1.15)); // ease in/out
    switch (this.emote) {
      case 'cheers':
        r.armR.rotation.x = -2.3 * env;
        r.armR.rotation.z = 0.1;
        break;
      case 'wave':
        r.armR.rotation.x = -0.3 * env;
        r.armR.rotation.z = 2.6 * env + Math.sin(this.emoteT * 16) * 0.35 * env;
        break;
      case 'clap': {
        const c = Math.abs(Math.sin(this.emoteT * 14)) * env;
        r.armL.rotation.x = -1.2 * env; r.armR.rotation.x = -1.2 * env;
        r.armL.rotation.z = -0.5 * c; r.armR.rotation.z = 0.5 * c;
        break;
      }
      case 'laugh':
        r.bodyPivot.rotation.z = Math.sin(this.emoteT * 22) * 0.08 * env;
        r.head.rotation.x = -0.35 * env;
        r.bodyPivot.position.y += Math.abs(Math.sin(this.emoteT * 22)) * 0.04 * env;
        break;
      case 'heart':
        r.root.position.y += Math.max(0, Math.sin(p * Math.PI * 2)) * 0.35 * (1 - this.sit - this.lie);
        r.armL.rotation.z = -2.2 * env; r.armR.rotation.z = 2.2 * env;
        break;
      case 'wow':
        r.bodyPivot.rotation.x = -0.3 * env;
        r.head.rotation.x = -0.25 * env;
        r.armL.rotation.z = -1.1 * env; r.armR.rotation.z = 1.1 * env;
        break;
      case 'nod':
        // slow, agreeable nods: "mm, mm"
        r.head.rotation.x += Math.abs(Math.sin(this.emoteT * 6.5)) * 0.32 * env;
        break;
      case 'dive': {
        // off the board: up in an arc, one somersault about the tummy, arms stretched for the water
        const a = Math.PI * 2 * Math.min(1, Math.max(0, (p - 0.12) / 0.7)), mid = 0.65;
        r.root.rotation.x = a;
        const arc = Math.sin(Math.PI * Math.min(1, p / 0.92)) * 1.25 + mid * (1 - Math.cos(a));
        r.root.position.y += arc;
        this.tagY += arc; // one big arc: the bubble goes along
        const back = -mid * Math.sin(a), yaw = r.root.rotation.y;
        r.root.position.x += Math.sin(yaw) * back; r.root.position.z += Math.cos(yaw) * back;
        r.armL.rotation.x = -2.9 * env; r.armR.rotation.x = -2.9 * env;
        r.legL.rotation.x = 0.5 * Math.sin(a); r.legR.rotation.x = 0.5 * Math.sin(a);
        break;
      }
      case 'squirt':
        // water pistol: the free paw points straight ahead, a little kick back
        r.armL.rotation.x = -1.5 * env;
        r.bodyPivot.rotation.x -= 0.1 * Math.sin(Math.min(1, p * 4) * Math.PI);
        break;
      case 'hooray': {
        // 퇴근이다! three jumps, arms thrown up (a drink goes up in a toast instead)
        const hop = Math.abs(Math.sin(p * Math.PI * 3)), free = Math.max(0, 1 - this.sit - this.lie);
        r.root.position.y += hop * 0.5 * free; // every jump as high as the last (the arms ease in and out, the jumps don't)
        r.legL.rotation.x += -0.5 * hop * env * free; r.legR.rotation.x += -0.5 * hop * env * free;
        const shake = Math.sin(this.emoteT * 18) * 0.18 * env;
        r.armL.rotation.z = -2.5 * env + shake;
        if (r.held) { r.armR.rotation.x = -2.3 * env; r.armR.rotation.z = 0.1; } else r.armR.rotation.z = 2.5 * env + shake;
        r.head.rotation.x -= 0.3 * env;
        r.bodyPivot.rotation.x -= 0.12 * env;
        break;
      }
      case 'sigh': {
        // stepping out of the lift after work: hand to the collar, tug the tie loose, shoulders drop
        const up = Math.min(1, p * 2.4), down = Math.max(0, (p - 0.55) / 0.45);
        const hand = up * (1 - down);
        r.armR.rotation.x = -2.1 * hand;
        r.armR.rotation.z = 0.18 + 0.65 * hand;
        r.head.rotation.x += -0.22 * hand + 0.25 * down * (1 - down) * 4;
        r.bodyPivot.position.y -= 0.03 * Math.sin(Math.PI * down);
        break;
      }
      case 'zone':
        // staring into the middle distance, head tipped, a slow sway
        r.head.rotation.z += 0.28 * env;
        r.head.rotation.x -= 0.1 * env;
        r.bodyPivot.rotation.z = Math.sin(this.emoteT * 2) * 0.04 * env;
        break;
    }
    // keep the held item level through the gesture too
    this.keepUpright();
  }
}
