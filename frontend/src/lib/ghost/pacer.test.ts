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
    const { pacer, tail, seen } = machine(hertz, 1);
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

  it("settles whatever the machine, and stays settled", () => {
    for (const hertz of [60, 75, 90, 120, 144, 165, 240]) {
      for (let times = 0.7; times < 12; times *= 1.17) {
        const { gaps, pacer } = machine(hertz, times, 40);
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
    const pacer = new Pacer(takes, levels.length - 2);
    run(pacer, 60, 30, (frame) => (frame % 200 < 4 ? 60 : 8));
    expect([pacer.level, pacer.every]).toEqual([0, 1]);
  });

  it("follows a window to a slower screen, and does not blame the machine", () => {
    const pacer = new Pacer(takes, levels.length - 2);
    const first = run(pacer, 144, 5, () => 5);
    run(pacer, 60, 10, () => 5, first.end);
    expect([pacer.every, pacer.level]).toEqual([1, 0]);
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
