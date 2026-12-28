/**
 * When to draw, and how much time to say has passed.
 *
 * Two things make steady movement look unsteady. The first is timing a frame by
 * when its code happened to run, which wanders by a few milliseconds, instead of
 * by the screen it will be shown on. The second is a machine that can almost keep
 * up: on a 144 Hz screen it draws at 144, 72, 144, 144, 72, and the eye reads
 * every change as a stutter. Every second refresh without fail looks far better.
 */

/** Slower than this is worth lowering the quality for, not the rate. Milliseconds. */
const SLOWEST = 17.5;
const WINDOW = 90;
/** Share of frames that may be late before drawing fewer of them. */
const LATE = 0.12;
/** Good windows in a row before trying for more, and the most it will ever wait. */
const PATIENCE = 6, MOST_PATIENCE = 96;
/** A tab that has been away does not make the time up. Seconds. */
const LONGEST = 0.25;

export class Pacer {
  /** Draw on every one, every second, every third refresh of the screen. */
  every = 1;
  private readonly gaps: number[] = [];
  private refresh = 0;
  private last: number | null = null;
  private drawn: number | null = null;
  private frames = 0;
  private late = 0;
  private good = 0;
  private patience = PATIENCE;
  private trying = false;

  /**
   * Call at each refresh with the screen's own time for it, in milliseconds.
   * Returns the seconds to move everything on by, or null to sit this one out.
   * While things are still loading, `judging` is false: that is slow on any machine.
   */
  next(now: number, judging = true): number | null {
    if (this.last !== null && now > this.last) this.measure(now - this.last);
    this.last = now;
    if (this.drawn === null) {
      this.drawn = now;
      return 0;
    }
    const since = now - this.drawn;
    if (since <= 0) return null;
    if (this.refresh && since < (this.every - 0.5) * this.refresh) return null;
    this.drawn = now;
    if (judging) this.judge(since);
    return Math.min(LONGEST, since / 1000);
  }

  /** The time between refreshes is the shortest gap that keeps turning up. */
  private measure(gap: number) {
    this.gaps.push(gap);
    if (this.gaps.length < 60) return;
    this.gaps.sort((a, b) => a - b);
    this.refresh = this.gaps[Math.floor(this.gaps.length * 0.15)];
    this.gaps.length = 0;
    // Where every picture is slow, so is every gap, and it looks like a slower
    // screen. Sitting out refreshes of that as well would halve the rate twice.
    this.every = Math.max(1, Math.min(this.every, Math.floor(SLOWEST / this.refresh)));
  }

  private judge(since: number) {
    if (!this.refresh || since > LONGEST * 1000) return;
    this.frames += 1;
    if (since > (this.every + 0.5) * this.refresh) this.late += 1;
    if (this.frames < WINDOW) return;
    const share = this.late / this.frames;
    this.frames = this.late = 0;
    if (share > LATE) {
      this.good = 0;
      if (this.refresh * (this.every + 1) > SLOWEST) return;
      this.every += 1;
      // It has been tried and it does not work: leave it longer next time.
      if (this.trying) this.patience = Math.min(MOST_PATIENCE, this.patience * 2);
      this.trying = false;
      return;
    }
    this.trying = false;
    this.good = share < 0.02 ? this.good + 1 : 0;
    if (this.every > 1 && this.good >= this.patience) {
      this.every -= 1;
      this.good = 0;
      this.trying = true;
    }
  }
}
