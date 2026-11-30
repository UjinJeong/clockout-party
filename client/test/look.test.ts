import { beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_LOOK } from '@party/shared';
import { buildAnimal } from '../src/avatar/animal';
import { Animator, LOOK, type BodyState } from '../src/avatar/animator';

beforeAll(() => {
  const ctx = new Proxy({}, { get: () => () => ({ addColorStop() {} }) });
  (globalThis as any).document = { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) };
});

const body = (look?: number, extra: Partial<BodyState> = {}): BodyState => ({ moving: false, energy: 50, pose: 'stand', dozing: false, baseY: 0, mood: '', look, ...extra });
const run = (a: Animator, s: number, b: BodyState) => { for (let i = 0; i < s * 60; i++) a.update(1 / 60, b); };
const make = () => { const rig = buildAnimal(DEFAULT_LOOK); return { rig, anim: new Animator(rig) }; };

describe('the head follows when you turn the view', () => {
  it('a small turn: the head alone, the same way and about as far', () => {
    for (const side of [1, -1]) {
      const { rig, anim } = make();
      run(anim, 1, body(0.5 * side));
      expect(rig.head.rotation.y * side).toBeGreaterThan(0.4);
      expect(rig.head.rotation.y * side).toBeLessThan(0.55);
      expect(Math.abs(rig.bodyPivot.rotation.y)).toBeLessThan(0.05);
    }
  });
  it('a bigger turn: the neck goes as far as it can and the shoulders come along a little', () => {
    const { rig, anim } = make();
    run(anim, 1, body(1.2));
    expect(rig.head.rotation.y).toBeGreaterThan(LOOK.head - 0.08);
    expect(rig.head.rotation.y).toBeLessThanOrEqual(LOOK.head + 1e-6);
    expect(rig.bodyPivot.rotation.y).toBeGreaterThan(0.1);
    expect(rig.bodyPivot.rotation.y).toBeLessThanOrEqual(LOOK.body + 1e-6);
  });
  it('it eases there, and back when the view is straight again', () => {
    const { rig, anim } = make();
    run(anim, 0.05, body(0.8));
    expect(rig.head.rotation.y).toBeLessThan(0.5);      // not snapped
    run(anim, 1, body(0.8));
    run(anim, 1, body(0));
    expect(Math.abs(rig.head.rotation.y)).toBeLessThan(0.03);
  });
  it('nobody else, and nothing when the view is not turned', () => {
    const { rig, anim } = make();
    run(anim, 1, body(undefined));
    expect(rig.head.rotation.y).toBe(0);
  });
  it('walking: eyes mostly on the way ahead', () => {
    const { rig, anim } = make();
    run(anim, 1, body(0.8, { moving: true }));
    expect(Math.abs(rig.head.rotation.y)).toBeLessThan(0.8 * 0.35 + 0.03);
  });
  it('lying down or dozing: left in peace', () => {
    for (const extra of [{ pose: 'lie' as const }, { dozing: true }]) {
      const { rig, anim } = make();
      run(anim, 1, body(0.8, extra));
      expect(Math.abs(rig.head.rotation.y)).toBeLessThan(0.03);
    }
  });
});
