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
 * What was given up is asked for again, less and less often if the answer is no.
 */

/** Fast enough to be called smooth, and the slowest that is still movement. Milliseconds. */
const SMOOTH = 17.5, SLOWEST = 40.5;
/** Frames, and milliseconds, before there is anything to say about them. */
const WINDOW = 45, SHORT_WINDOW = 14, WINDOW_MS = 600;
/** Share of frames that may be late: two in a window are too many. */
const LATE = 0.04;
/** How much of its time a picture may be expected to take. Some take longer than others. */
const ROOM = 0.74;
/**
 * Bad windows in a row before doing anything: one can be somebody else's fault.
 * And how many more with just the odd one late than with none.
 */
const STRIKES = 2, GRUMBLES = 6;
/**
 * How long all has to be well before asking for more: for the last bit of speed,
 * for anything else, and after a yes. Each no doubles it. Milliseconds.
 */
const PATIENCE = 8000, LONG_PATIENCE = 15_000, SHORT_PATIENCE = 3000, MOST_PATIENCE = 300_000;
/** A yes that did not last this long was a no. */
const LASTS = 60_000;
/** A change of detail takes a moment itself, and so does starting. That says nothing about how it runs. Milliseconds. */
const SETTLES = 700, STARTS = 300;
/** Refreshes to let go by undrawn, to see whether it is the screen that is slow, and how long before looking again. */
const LOOK = 7, LOOK_AGAIN = 10_000;
/** A tab that has been away does not make the time up. Seconds. */
const LONGEST = 0.25;

const middle = (sorted: readonly number[]) => sorted[sorted.length >> 1];
/** Sorted gaps that are all the same, as a screen's are. */
const regular = (sorted: readonly number[]) =>
  sorted[Math.floor(sorted.length * 0.9)] - sorted[Math.floor(sorted.length * 0.1)] < Math.max(0.08 * middle(sorted), 1.1);

export class Pacer {
  /** Draw on every one, every second, every third refresh of the screen. */
  every = 1;
  /** How far down the list of details. */
  level = 0;
  private refresh = 0;
  private readonly gaps: number[] = [];
  private readonly drawn: number[] = [];
  private last: number | null = null;
  private latest: number | null = null;
  private judgeFrom = 0;
  private away = 0;
  private strikes = 0;
  private grumbles = 0;
  /** What to go back to if what is being tried does not work. */
  private trial: { every: number; level: number } | null = null;
  private wellSince: number | null = null;
  private wonAt: number | null = null;
  private refusals = 0;
  private eager = false;
  /** Refreshes still to sit out, and what is to be done if it was not the screen. */
  private looking = 0;
  private readonly idle: number[] = [];
  private lookAgain = 0;
  /** What the screen has been seen to do. Some change by themselves, back and forth. */
  private known: number[] = [];
  private needs = 0;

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
    const gap = this.last === null ? 0 : now - this.last;
    if (gap > 0) this.measure(gap);
    this.last = now;
    if (this.latest === null) {
      this.latest = now;
      return 0;
    }
    if (this.looking > 0) {
      this.idle.push(gap);
      this.looking -= 1;
      if (this.looking > 0) return null;
      this.looked(now);
    }
    const since = now - this.latest;
    if (since <= 0) return null;
    if (this.refresh && since < (this.every - 0.5) * this.refresh) return null;
    this.latest = now;
    // Once is a tab that has been away. Again and again is a machine on its knees.
    this.away = since > LONGEST * 1000 ? this.away + 1 : 0;
    if (!judging) this.judgeFrom = now + STARTS;
    else if (now >= this.judgeFrom && this.refresh && (this.away === 0 || this.away > 2)) this.judge(since, now);
    return Math.min(LONGEST, since / 1000);
  }

  /**
   * The time between refreshes is the shortest gap that keeps turning up. Where
   * every picture is slow so is every gap, so this never takes it to be longer:
   * `looked` does that.
   */
  private measure(gap: number) {
    this.gaps.push(gap);
    if (this.gaps.length < 60) return;
    const sorted = [...this.gaps].sort((a, b) => a - b);
    this.gaps.length = 0;
    // One alone may be a little out, and it is multiplied: take all that are about the same.
    const short = sorted[Math.floor(sorted.length * 0.15)];
    const alike = sorted.filter((v) => Math.abs(v - short) < Math.max(0.15 * short, 1.1));
    const found = alike.reduce((sum, v) => sum + v, 0) / alike.length;
    if (!this.refresh || found < this.refresh * 0.9) this.refresh = found;
    else if (found < this.refresh * 1.1) this.refresh += (found - this.refresh) * 0.25;
  }

  /** Nothing was drawn for a moment. If the refreshes came no faster, that is as fast as they come. */
  private looked(now: number) {
    // The first few still have to wait for what was drawn before.
    const gaps = this.idle.slice(-4).sort((a, b) => a - b);
    const found = middle(gaps);
    this.idle.length = 0;
    this.known = this.known.filter((v) => Math.abs(v - this.needs) > 0.08 * v);
    if (found > this.refresh * 1.1 && regular(gaps) && found > this.needs * 0.9) this.follow(found);
    else this.ease(this.needs, now);
    this.judgeFrom = Math.max(this.judgeFrom, now + STARTS);
  }

  /** The screen is slower now. */
  private follow(found: number) {
    this.every = Math.max(1, Math.round((this.every * this.refresh) / found));
    this.refresh = found;
    this.gaps.length = 0;
    this.known.push(found);
  }

  private judge(since: number, now: number) {
    this.drawn.push(since);
    const count = this.drawn.length;
    // What is being tried has to show itself for longer than what is known to work.
    if (count < WINDOW && (this.trial !== null || count < SHORT_WINDOW || this.drawn.reduce((sum, v) => sum + v, 0) < WINDOW_MS)) return;
    const turn = this.every * this.refresh;
    const late = this.drawn.map((v) => v > turn + this.refresh / 2);
    const share = late.filter(Boolean).length / count;
    // One bad moment is all in one place. A machine that is behind is so throughout.
    const throughout = [0, 1, 2].filter((third) => late.slice((third * count) / 3, ((third + 1) * count) / 3).some(Boolean)).length > 1;
    const sorted = this.drawn.sort((a, b) => a - b).slice();
    this.drawn.length = 0;
    this.grumbles = Math.max(0, this.grumbles + (share > 0.02 ? 1 : -1));
    // One dropped picture happens to anybody, and is not an answer.
    if (this.trial ? share * count > 1.5 : (share > LATE && throughout) || this.grumbles >= GRUMBLES) this.poorly(sorted, share, turn, now);
    else this.well(share, now);
  }

  private poorly(sorted: readonly number[], share: number, turn: number, now: number) {
    this.wellSince = null;
    if (this.trial) {
      // It has been tried and it does not work: leave it longer next time.
      this.change(this.trial, now);
      this.trial = null;
      this.refuse();
      return;
    }
    this.strikes += 1;
    if (this.strikes < STRIKES && this.grumbles < GRUMBLES) return;
    this.strikes = this.grumbles = 0;
    // On average a machine that is behind takes as long over a picture as it
    // needs. The odd very long one is something else.
    const most = sorted.slice(0, Math.ceil(sorted.length * 0.94));
    const mean = most.reduce((sum, v) => sum + v, 0) / most.length;
    // One that waits its turn and is late for some takes about as long as a turn.
    this.needs = this.every > 1 && share < 0.6 ? Math.min(mean, turn * 0.9) : mean;
    // Late, but like clockwork: is this another screen, or a browser saving power?
    // Not worth a look if there is nothing left to give up either way.
    const beat = middle(sorted), left = this.level < this.costs.length - 1 || (this.every + 1) * this.refresh <= SLOWEST;
    if (regular(sorted) && beat > turn * 1.1 && left) {
      if (now >= this.lookAgain) {
        this.looking = LOOK;
        this.lookAgain = now + LOOK_AGAIN;
        return;
      }
      if (this.known.some((v) => Math.abs(v - beat) < 0.08 * v)) {
        this.follow(beat);
        return;
      }
    }
    this.ease(this.needs, now);
  }

  private well(share: number, now: number) {
    this.strikes = 0;
    if (this.trial) {
      this.trial = null;
      this.wonAt = now;
      this.eager = true;
      this.wellSince = now;
      return;
    }
    if (this.wonAt !== null && now - this.wonAt > LASTS) {
      this.wonAt = null;
      this.refusals = 0;
    }
    if (share > 0.06) {
      this.wellSince = null;
      return;
    }
    this.wellSince ??= now;
    const slow = this.every * this.refresh > SMOOTH;
    const patience = this.eager ? SHORT_PATIENCE
      : Math.min(MOST_PATIENCE, (slow || this.level > 0 ? LONG_PATIENCE : PATIENCE) * 2 ** this.refusals);
    if (now - this.wellSince >= patience) this.ask(slow, now);
  }

  private refuse() {
    this.refusals += 1;
    this.eager = false;
    this.wonAt = null;
  }

  private change(to: { every: number; level: number }, now: number) {
    if (to.level !== this.level) this.judgeFrom = now + SETTLES;
    this.every = to.every;
    this.level = to.level;
  }

  /** All has been well for a while. See whether there is room for something it gave up. */
  private ask(slow: boolean, now: number) {
    const before = { every: this.every, level: this.level };
    this.wellSince = null;
    // Speed is the first thing wanted back, and costs nothing to ask for. Detail
    // has to be built again, so it is asked for when speed has just been refused.
    if (slow && this.every > 1 && (this.refusals % 2 === 0 || this.level === 0)) {
      this.change({ every: Math.max(1, Math.min(this.every - 1, Math.floor(SMOOTH / this.refresh))), level: this.level }, now);
    } else if (this.level > 0) this.change({ every: this.every, level: this.level - 1 }, now);
    else if (this.every > 1) this.change({ every: this.every - 1, level: 0 }, now);
    else return;
    this.trial = before;
  }

  /** The best picture there is time for in `ms`, no worse than `worst`, if one now takes `needs`. */
  private fits(needs: number, ms: number, worst: number): number | null {
    for (let level = this.level; level <= worst; level += 1) {
      if ((needs * this.costs[level]) / this.costs[this.level] <= ms * ROOM) return level;
    }
    return null;
  }

  /** It cannot keep this up. Find something it can. */
  private ease(needs: number, now: number) {
    if (this.wonAt !== null) this.refuse();
    this.eager = false;
    // While there is speed to spare, that goes first: nobody misses the last of it.
    const spare = Math.floor(SMOOTH / this.refresh);
    if (this.every < spare) {
      const enough = Math.ceil(needs / (this.refresh * 0.95));
      this.every = Math.max(this.every + 1, Math.min(spare, enough));
      if (enough <= spare) return;
    }
    const last = this.costs.length - 1;
    const slowest = Math.max(this.every, Math.floor(SLOWEST / this.refresh));
    for (const worst of [this.keep, last]) {
      for (let every = this.every; every <= slowest; every += 1) {
        const level = this.fits(needs, every * this.refresh, worst);
        // It is late as it is, so staying as it is will not do.
        if (level !== null && (level !== this.level || every !== this.every)) {
          this.change({ every, level }, now);
          return;
        }
      }
    }
    this.change({ every: slowest, level: last }, now);
  }
}
