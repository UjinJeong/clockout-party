/**
 * Telling a tap from a drag on the party view.
 *  - a tap (press and lift, hardly moving) walks there, opens a painting, takes a seat: as before
 *  - a drag (mouse button held, or one finger) turns the view; lifting it does nothing else
 * Only sideways movement turns. Two fingers are a pinch (zoom), which drops any drag.
 */
/** How far a press may wander and still be a tap (px). */
export const DRAG_SLOP = 8;
/** How far the view turns for a drag as wide as the screen. */
export const DRAG_TURN = (2 * Math.PI) / 3;

export class ViewDrag {
  private id: number | null = null;
  private x0 = 0; private y0 = 0;   // where it went down
  private lastX = 0;                // where the turn was last measured from
  private turning = false;
  /** Pointers whose press was a drag (or was dropped by a pinch): lifting them is not a tap. */
  private spent = new Set<number>();

  get dragging() { return this.turning; }

  down(id: number, x: number, y: number) {
    this.id = id; this.x0 = x; this.y0 = y; this.lastX = x; this.turning = false;
    this.spent.delete(id);
  }

  /** How much to turn the view (radians) for this movement: 0 until it is a drag, and for any other pointer. */
  move(id: number, x: number, y: number, width: number): number {
    if (id !== this.id) return 0;
    if (!this.turning) {
      if (Math.hypot(x - this.x0, y - this.y0) <= DRAG_SLOP) return 0;
      // a drag from here on: measure from this spot, so the view doesn't jump by the slop
      this.turning = true; this.spent.add(id); this.lastX = x;
      return 0;
    }
    const dx = x - this.lastX;
    this.lastX = x;
    return (dx / Math.max(1, width)) * DRAG_TURN;
  }

  /** The pointer lifted (or was cancelled): true if it had been a drag, so nothing should be tapped. */
  up(id: number): boolean {
    if (id === this.id) { this.id = null; this.turning = false; }
    return this.spent.delete(id);
  }

  /** A pinch began: whatever is down stops turning, and is no tap when lifted. */
  cancel() {
    if (this.id !== null) this.spent.add(this.id);
    this.id = null; this.turning = false;
  }
}
