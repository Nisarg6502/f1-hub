/**
 * When to draw, how much to draw, and how much time to say has passed.
 *
 * Two things make steady movement look unsteady. The first is timing a frame by
 * when its code happened to run, which wanders by a few milliseconds, instead of
 * by the screen it will be shown on. The second is a machine that can almost keep
 * up: on a 144 Hz screen it draws at 144, 72, 144, 144, 72, and the eye reads
 * every change as a stutter. Every second refresh without fail looks far better.
 *
 * So: sixty a second or more if that can be had without spoiling the picture. If
 * it cannot, thirty, dead even, and as good a picture as thirty leaves time for.
 */

/** Fast enough to be called smooth, and the slowest that is still movement. Milliseconds. */
const SMOOTH = 17.5, SLOWEST = 40.5;
/** Frames, and milliseconds, before there is anything to say about them. */
const WINDOW = 45, SHORT_WINDOW = 14, WINDOW_MS = 600;
/** Share of frames that may be late: three in a window are too many. */
const LATE = 0.06;
/** How much of its time a picture may be expected to take. Some take longer than others. */
const ROOM = 0.74;
/** Bad windows in a row before doing anything: one can be somebody else's fault. Not if it is this far behind. */
const STRIKES = 2, HOPELESS = 1.6;
/** Good windows in a row before trying for more, and the most it will ever wait. */
const PATIENCE = 12, MOST_PATIENCE = 200;
/** Three minutes of them, when it had to give up on sixty. It is not likely to have changed. */
const SLOW_PATIENCE = 120;
/** A change of detail takes a moment itself, and that says nothing about how it runs. Milliseconds. */
const SETTLES = 700, STARTS = 300;
/** A tab that has been away does not make the time up. Seconds. */
const LONGEST = 0.25;

/** Sorted gaps that are all the same, and short: what a screen does, and a machine that is behind never. */
const regular = (gaps: readonly number[]) => {
  const at = (share: number) => gaps[Math.floor(gaps.length * share)];
  return at(0.9) - at(0.1) < 0.08 * at(0.5) && at(0.5) < SMOOTH;
};

export class Pacer {
  /** Draw on every one, every second, every third refresh of the screen. */
  every = 1;
  /** How far down the list of details. */
  level = 0;
  private readonly gaps: number[] = [];
  private readonly drawn: number[] = [];
  private refresh = 0;
  private slower = 0;
  private last: number | null = null;
  private latest: number | null = null;
  private judgeFrom = 0;
  private strikes = 0;
  private good = 0;
  private patience = PATIENCE;
  private trying = false;

  /**
   * `costs` is about how long each level of detail takes next to the others,
   * from the most to the least. Up to `keep` it still looks as it should: past
   * that is only for a machine that could not manage thirty otherwise.
   */
  constructor(private readonly costs: readonly number[] = [1], private readonly keep = costs.length - 1) {}

  /**
   * Call at each refresh with the screen's own time for it, in milliseconds.
   * Returns the seconds to move everything on by, or null to sit this one out.
   * While things are still loading, `judging` is false: that is slow on any machine.
   */
  next(now: number, judging = true): number | null {
    if (this.last !== null && now > this.last) this.measure(now - this.last);
    this.last = now;
    if (this.latest === null) {
      this.latest = now;
      return 0;
    }
    const since = now - this.latest;
    if (since <= 0) return null;
    if (this.refresh && since < (this.every - 0.5) * this.refresh) return null;
    this.latest = now;
    if (!judging) this.judgeFrom = now + STARTS;
    else if (now >= this.judgeFrom && this.refresh && since <= LONGEST * 1000) this.judge(since, now);
    return Math.min(LONGEST, since / 1000);
  }

  /**
   * The time between refreshes is the shortest gap that keeps turning up.
   *
   * Where every picture is slow so is every gap, and it looks like a slower
   * screen. So it is only believed to be one if it is as regular as a screen is,
   * and as fast as they come: before the first picture there is nothing to wait
   * for, which is when a really slow one shows itself.
   */
  private measure(gap: number) {
    this.gaps.push(gap);
    if (this.gaps.length < 60) return;
    this.gaps.sort((a, b) => a - b);
    const at = (share: number) => this.gaps[Math.floor(this.gaps.length * share)];
    const found = at(0.15);
    const even = regular(this.gaps);
    this.slower = this.refresh && found > this.refresh * 1.1 && even ? this.slower + 1 : 0;
    if (!this.refresh || found < this.refresh || this.slower >= 3) {
      if (this.slower >= 3) this.every = Math.max(1, Math.round((this.every * this.refresh) / found));
      this.refresh = found;
      this.slower = 0;
    }
    this.gaps.length = 0;
  }

  private judge(since: number, now: number) {
    this.drawn.push(since);
    const count = this.drawn.length;
    if (count < WINDOW && (count < SHORT_WINDOW || this.drawn.reduce((sum, v) => sum + v, 0) < WINDOW_MS)) return;
    const share = this.drawn.filter((v) => v > (this.every + 0.5) * this.refresh).length / count;
    // On average a machine that is behind takes as long over a picture as it
    // needs. The odd very long one is something else.
    this.drawn.sort((a, b) => a - b);
    const most = this.drawn.slice(0, Math.ceil(count * 0.94));
    const needs = most.reduce((sum, v) => sum + v, 0) / most.length;
    const screen = regular(this.drawn) && this.drawn[count >> 1] > this.every * this.refresh * 1.1;
    this.drawn.length = 0;
    // Late, but like clockwork: the window is on another screen now, and `measure` is about to say so.
    if (share > LATE && screen) return;
    if (share > LATE) {
      this.good = 0;
      this.strikes += needs > HOPELESS * this.every * this.refresh ? STRIKES : 1;
      if (this.trying) {
        // It has been tried and it does not work: leave it longer next time.
        this.trying = false;
        this.strikes = 0;
        this.every += this.step;
        this.patience = Math.min(MOST_PATIENCE, this.patience * 2);
      } else if (this.strikes >= STRIKES) {
        this.strikes = 0;
        this.ease(needs, now);
      }
      return;
    }
    this.strikes = 0;
    this.trying = false;
    this.good = share < 0.02 ? this.good + 1 : 0;
    if (this.every > 1 && this.good >= this.patience) {
      this.step = this.every * this.refresh > SMOOTH ? this.every - Math.max(1, Math.floor(SMOOTH / this.refresh)) : 1;
      this.every -= this.step;
      this.good = 0;
      this.trying = true;
    }
  }

  /** How much faster it is trying to be. */
  private step = 0;

  /** The best picture there is time for in `ms`, no worse than `worst`, if one now takes `needs`. */
  private fits(needs: number, ms: number, worst: number): number | null {
    for (let level = this.level; level <= worst; level += 1) {
      if ((needs * this.costs[level]) / this.costs[this.level] <= ms * ROOM) return level;
    }
    return null;
  }

  /** It cannot keep this up. Find something it can. */
  private ease(needs: number, now: number) {
    const last = this.costs.length - 1;
    // While there is speed to spare, that goes first: nobody misses the last of it.
    const spare = Math.floor(SMOOTH / this.refresh);
    if (this.every < spare) {
      const enough = Math.ceil(needs / (this.refresh * 0.95));
      this.every = Math.max(this.every + 1, Math.min(spare, enough));
      if (enough <= spare) return;
    }
    const slowest = Math.max(this.every, Math.floor(SLOWEST / this.refresh));
    const next = { every: slowest, level: last };
    search: for (const worst of [this.keep, last]) {
      for (let every = this.every; every <= slowest; every += 1) {
        const level = this.fits(needs, every * this.refresh, worst);
        // It is late as it is, so staying as it is will not do.
        if (level === null || (level === this.level && every === this.every)) continue;
        next.every = every;
        next.level = level;
        break search;
      }
    }
    if (next.every * this.refresh > SMOOTH && this.every * this.refresh <= SMOOTH) this.patience = SLOW_PATIENCE;
    if (next.level !== this.level) this.judgeFrom = now + SETTLES;
    Object.assign(this, next);
  }
}
