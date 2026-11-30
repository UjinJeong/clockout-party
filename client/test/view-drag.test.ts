import { describe, it, expect } from 'vitest';
import { DRAG_SLOP, DRAG_TURN, ViewDrag } from '../src/game/viewDrag';

describe('a tap walks, a drag turns the view', () => {
  it('a press that barely moves is still a tap', () => {
    const d = new ViewDrag();
    d.down(1, 100, 100);
    expect(d.move(1, 105, 102, 1000)).toBe(0);
    expect(d.dragging).toBe(false);
    expect(d.up(1)).toBe(false);
  });
  it('past the slop it turns, by how far it is dragged sideways from there (no jump)', () => {
    const d = new ViewDrag();
    d.down(1, 100, 100);
    expect(d.move(1, 100 + DRAG_SLOP + 4, 100, 1000)).toBe(0);   // becomes a drag here
    expect(d.dragging).toBe(true);
    expect(d.move(1, 100 + DRAG_SLOP + 104, 100, 1000)).toBeCloseTo(DRAG_TURN * 0.1);
    expect(d.move(1, 100 + DRAG_SLOP + 54, 300, 1000)).toBeCloseTo(-DRAG_TURN * 0.05);  // back a little; up and down don't count
    expect(d.up(1)).toBe(true);                                   // lifting it does not walk
    expect(d.dragging).toBe(false);
  });
  it('dragged only up or down: a drag (no walk), but no turn', () => {
    const d = new ViewDrag();
    d.down(1, 100, 100);
    expect(d.move(1, 100, 130, 1000)).toBe(0);
    expect(d.move(1, 100, 160, 1000)).toBe(0);
    expect(d.up(1)).toBe(true);
  });
  it('a second finger (pinch) or a cancel drops the drag, and those fingers do not walk when lifted', () => {
    const d = new ViewDrag();
    d.down(1, 100, 100); d.move(1, 150, 100, 1000);
    d.cancel();
    expect(d.dragging).toBe(false);
    expect(d.move(1, 300, 100, 1000)).toBe(0);
    expect(d.up(1)).toBe(true);
    // the next press is a fresh one
    d.down(2, 10, 10);
    expect(d.up(2)).toBe(false);
  });
  it('knows nothing about pointers it never saw go down', () => {
    const d = new ViewDrag();
    expect(d.move(7, 500, 5, 1000)).toBe(0);
    expect(d.up(7)).toBe(false);
  });
});
