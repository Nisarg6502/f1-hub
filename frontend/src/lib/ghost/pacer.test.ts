import { describe, expect, it } from "vitest";

import { costs, DETAIL } from "./detail";
import { Pacer } from "./pacer";

/**
 * A screen at `hertz`, and a machine that needs `cost(frame)` milliseconds for
 * each picture. It works on one while the page gets the next ready, as they do,
 * so one that is behind manages a picture in `cost` on average, unevenly.
 */
function run(pacer: Pacer, hertz: number, seconds: number, cost: (frame: number) => number, from = 0) {
  const refresh = 1000 / hertz, gaps: number[] = [];
  let tick = 0, moved = 0, last: number | null = null, frame = 0, free = from;
  // Loading first: nothing to draw yet, so the screen's own beat is there to be seen.
  if (!from) for (let i = 0; i < 130; i += 1) pacer.next((i - 130) * refresh, false);
  while (tick * refresh < seconds * 1000) {
    const now = from + tick * refresh;
    const dt = pacer.next(now);
    if (dt !== null) {
      moved += dt;
      if (last !== null) gaps.push(Math.round((now - last) / refresh));
      last = now;
      const ready = Math.max(free, now);
      free = ready + cost(frame);
      tick = Math.max(tick + 1, Math.ceil((ready - from) / refresh - 1e-6));
      frame += 1;
    } else tick += 1;
  }
  return { gaps, moved, end: from + tick * refresh, tail: gaps.slice(-120) };
}

describe("drawing in step with the screen", () => {
  it("draws every refresh when it can", () => {
    for (const hertz of [60, 120, 144]) {
      const pacer = new Pacer();
      const { tail } = run(pacer, hertz, 10, () => 5);
      expect(pacer.every).toBe(1);
      expect(new Set(tail)).toEqual(new Set([1]));
    }
  });

  it("settles on a steady half rate where it can only nearly keep up", () => {
    const pacer = new Pacer();
    // One picture in three takes a little too long for a 144 Hz screen.
    const { gaps, tail } = run(pacer, 144, 6, (frame) => (frame % 3 ? 6 : 12));
    expect(new Set(gaps.slice(0, 40))).toEqual(new Set([1, 2]));
    expect(pacer.every).toBe(2);
    expect(new Set(tail)).toEqual(new Set([2]));
  });

  it("would rather have thirty that never miss than forty-odd that do, and takes no longer than two seconds over it", () => {
    const pacer = new Pacer();
    // Every other picture misses a 60 Hz screen, and there is nothing to leave out.
    const { gaps, tail } = run(pacer, 60, 10, (frame) => (frame % 2 ? 14 : 24));
    expect(pacer.every).toBe(2);
    expect(new Set(tail)).toEqual(new Set([2]));
    expect(gaps.lastIndexOf(1)).toBeLessThan(100);
  });

  it("goes back to every refresh once there is room, and stops asking if there is not", () => {
    const pacer = new Pacer();
    const hard = run(pacer, 144, 5, (frame) => (frame % 3 ? 6 : 12));
    expect(pacer.every).toBe(2);
    run(pacer, 144, 12, () => 5, hard.end);
    expect(pacer.every).toBe(1);

    const stubborn = new Pacer();
    const { gaps } = run(stubborn, 144, 120, (frame) => (frame % 3 ? 6 : 12));
    const changes = gaps.slice(1).filter((gap, i) => gap !== gaps[i]).length;
    expect(changes / gaps.length).toBeLessThan(0.05);
  });

  it("does not hold the loading of a circuit against the machine", () => {
    const pacer = new Pacer();
    let now = 0;
    for (let i = 0; i < 400; i += 1) pacer.next(now += i % 3 ? 7 : 21, false);
    expect(pacer.every).toBe(1);
  });

  it("moves the lap on by exactly the time that has passed", () => {
    const { moved } = run(new Pacer(), 144, 10, (frame) => (frame % 5 ? 6 : 12));
    expect(moved).toBeGreaterThan(9.95);
    expect(moved).toBeLessThan(10.01);
  });

  it("does not leap forward after the tab has been away", () => {
    const pacer = new Pacer();
    pacer.next(0);
    pacer.next(7);
    expect(pacer.next(60_000)).toBeLessThanOrEqual(0.25);
  });
});

describe("drawing as much as there is time for", () => {
  const levels = DETAIL.high, takes = costs(levels, 1);
  /** A machine this many times as fast as a laptop's built-in graphics, some pictures harder than others. */
  const machine = (hertz: number, times: number, seconds = 20) => {
    const pacer = new Pacer(takes, levels.length - 2), seen: number[] = [];
    const ran = run(pacer, hertz, seconds, (frame) => {
      if (seen.at(-1) !== pacer.level) seen.push(pacer.level);
      return (takes[pacer.level] / times) * (1 + 0.12 * Math.sin(frame * 0.7));
    });
    return { pacer, seen, ...ran };
  };

  it.each([60, 120, 144])("leaves a good machine alone, on a %i Hz screen", (hertz) => {
    const { pacer, tail } = machine(hertz, 14);
    expect(pacer.level).toBe(0);
    expect(new Set(tail).size).toBe(1);
  });

  it.each([60, 120, 144])("gives a slow one an even thirty, on a %i Hz screen", (hertz) => {
    const { pacer, tail, seen } = machine(hertz, 1, 12);
    expect(new Set(tail).size).toBe(1);
    const each = (tail[0] * 1000) / hertz;
    expect(each).toBeGreaterThan(25);
    expect(each).toBeLessThan(36);
    // Straight there, without calling at every level on the way: each change is a hitch.
    expect(seen.length).toBeLessThanOrEqual(3);
    expect(pacer.level).toBeLessThan(levels.length - 1);
  });

  it("gives one in between sixty, by leaving something out", () => {
    const { pacer, tail } = machine(60, 2.6);
    expect(new Set(tail)).toEqual(new Set([1]));
    expect(pacer.level).toBeGreaterThan(0);
    expect(pacer.level).toBeLessThan(levels.length - 1);
  });

  it("gives way by one step, not three, when a corner is harder than the last", () => {
    for (const hertz of [60, 120, 143.9]) {
      const pacer = new Pacer(takes, levels.length - 2);
      const first = run(pacer, hertz, 12, () => takes[pacer.level]);
      const { every, level } = pacer;
      run(pacer, hertz, 12, (frame) => Math.max(takes[pacer.level], ((every * 1000) / hertz) * (0.96 + 0.2 * (frame % 2)) * (takes[pacer.level] / takes[level])), first.end);
      expect(pacer.every - every + pacer.level - level, `${hertz} Hz`).toBe(1);
      expect((pacer.every * 1000) / hertz).toBeLessThan(36);
    }
  });

  it("settles whatever the machine, and stays settled", () => {
    for (const hertz of [60, 75, 90, 120, 144, 165, 240]) {
      for (let times = 0.7; times < 12; times *= 1.17) {
        // Long enough to have asked for more, and been told no, several times.
        const { gaps, pacer } = machine(hertz, times, 240);
        const late = gaps.slice(-Math.floor(gaps.length / 2));
        const changes = late.slice(1).filter((gap, i) => gap !== late[i]).length;
        expect(changes / late.length, `${hertz} Hz, ${times.toFixed(1)} times, level ${pacer.level}, every ${pacer.every}`).toBeLessThan(0.08);
      }
    }
  });

  it("knows the screen for what it is even when no picture was ever on time", () => {
    const pacer = new Pacer(takes, levels.length - 2);
    let now = 0;
    for (let i = 0; i < 130; i += 1) pacer.next((now += 1000 / 60), false);
    for (let i = 0; i < 90; i += 1) pacer.next((now += 48 + (i % 5) * 3));
    expect(pacer.level).toBeGreaterThan(0);
  });

  it("does not take a hiccup for a slow machine", () => {
    for (const long of [40, 60, 100]) {
      const pacer = new Pacer(takes, levels.length - 2);
      run(pacer, 60, 30, (frame) => (frame % 200 < 8 ? long : 8));
      expect([pacer.level, pacer.every], `${long} ms`).toEqual([0, 1]);
    }
  });

  /** Runs on from where it was, with nothing else to it. */
  const on = (pacer: Pacer, from: number, hertz: number, seconds: number, cost: (frame: number) => number) => run(pacer, hertz, seconds, cost, from);

  it.each([60, 144])("gives back what it took in a bad moment, on a %i Hz screen", (hertz) => {
    for (const [ms, seconds] of [[60, 0.6], [60, 1.5], [90, 4], [40, 10]]) {
      const pacer = new Pacer(takes, levels.length - 2);
      let { end } = run(pacer, hertz, 5, () => 5);
      const { every } = pacer;
      ({ end } = on(pacer, end, hertz, seconds, () => ms));
      on(pacer, end, hertz, 75, () => 5);
      expect([pacer.level, pacer.every], `${ms} ms for ${seconds} s`).toEqual([0, every]);
    }
  });

  it.each([5, 10])("gives it back though a picture is dropped every %i seconds, as happens to anybody", (every) => {
    const pacer = new Pacer(takes, levels.length - 2);
    let { end } = run(pacer, 60, 5, () => 6);
    ({ end } = on(pacer, end, 60, 4, () => 70));
    expect(pacer.level).toBeGreaterThan(0);
    on(pacer, end, 60, 150, (frame) => (frame % (every * 60) === 7 ? 40 : 6));
    expect([pacer.level, pacer.every]).toEqual([0, 1]);
  });

  it("does not keep stopping to look when there is nothing left to give up", () => {
    const pacer = new Pacer(takes, levels.length - 2);
    // Twenty a second at best, and as regular as a screen.
    const { end } = run(pacer, 60, 40, () => 50);
    const { gaps } = on(pacer, end, 60, 120, () => 50);
    expect(gaps.filter((gap) => gap > 6).length).toBeLessThanOrEqual(1);
  });

  it("goes along with a screen that keeps changing its mind", () => {
    const pacer = new Pacer(takes, levels.length - 2);
    let { end } = run(pacer, 120, 5, () => 5), short = 0;
    for (let i = 0; i < 30; i += 1) {
      ({ end } = on(pacer, end, i % 2 ? 120 : 60, 5, () => 5));
      if (pacer.level > 0) short += 1;
    }
    expect(short).toBe(0);
  });

  it("asks a machine that really is slow less and less often", () => {
    const pacer = new Pacer(takes, levels.length - 2);
    let { end } = run(pacer, 60, 20, () => takes[pacer.level]);
    const uneven: number[] = [];
    for (let minute = 0; minute < 6; minute += 1) {
      const part = on(pacer, end, 60, 60, () => takes[pacer.level]);
      end = part.end;
      uneven.push(part.gaps.filter((gap) => gap !== 2).length / part.gaps.length);
    }
    expect(uneven[0]).toBeLessThan(0.12);
    expect(uneven[3] + uneven[4] + uneven[5]).toBeLessThan(0.08);
  });

  it("knows a screen that slows down, or a browser saving power, from a slow machine, whenever it happens", () => {
    for (const [from, to] of [[144, 60], [165, 60], [120, 60], [60, 30], [120, 30], [144, 30]]) {
      for (let after = 5; after < 6; after += 0.043) {
        const pacer = new Pacer(takes, levels.length - 2);
        const first = run(pacer, from, after, () => 5);
        const second = on(pacer, first.end, to, 8, () => 5);
        const where = `${from} to ${to} Hz after ${after.toFixed(2)} s`;
        expect([pacer.level, pacer.every], where).toEqual([0, 1]);
        expect(new Set(second.tail), where).toEqual(new Set([1]));
        on(pacer, second.end, from, 25, () => 5);
        expect([pacer.level, (pacer.every * 1000) / from < 17.5], `and back, ${where}`).toEqual([0, true]);
      }
    }
  });

  it("knows a slow machine from a slow screen when its pictures happen to be regular", () => {
    const pacer = new Pacer(takes, levels.length - 2);
    // Two refreshes each, without fail: just what a 30 Hz screen looks like.
    run(pacer, 60, 10, () => (30 * takes[pacer.level]) / takes[0]);
    expect(pacer.level).toBeGreaterThan(0);
  });

  it("helps a machine that takes a third of a second over a picture", () => {
    const pacer = new Pacer(takes, levels.length - 2);
    const { gaps } = run(pacer, 60, 40, () => (320 * takes[pacer.level]) / takes[0]);
    expect(pacer.level).toBe(levels.length - 1);
    expect(gaps.at(-1)! * (1000 / 60)).toBeLessThan(160);
  });

  it("is not put off by a clock that only counts whole milliseconds", () => {
    for (const hertz of [60, 144, 240]) {
      const pacer = new Pacer(takes, levels.length - 2);
      let drawn = 0;
      for (let i = 0; i < hertz * 20; i += 1) if (pacer.next(Math.round((i * 1000) / hertz + 0.4 * Math.sin(i * 7)), i > 130) !== null) drawn += 1;
      expect([pacer.level, pacer.every], `${hertz} Hz`).toEqual([0, 1]);
      expect(drawn).toBeGreaterThan(hertz * 19.8);
    }
  });
});

describe("the levels of detail", () => {
  it("each take less time than the one before, on any screen", () => {
    for (const levels of Object.values(DETAIL)) {
      for (const ratio of [1, 1.25, 1.5, 2, 3]) {
        const all = costs(levels, ratio);
        for (let i = 1; i < all.length; i += 1) expect(all[i]).toBeLessThanOrEqual(all[i - 1]);
        expect(all.at(-1)).toBeLessThan(all[0] * 0.75);
      }
    }
  });
});
