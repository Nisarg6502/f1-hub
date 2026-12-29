import { describe, expect, it } from "vitest";

import { Pacer } from "./pacer";

/** A screen at `hertz`, and a machine that needs `cost(frame)` milliseconds for each picture it draws. */
function run(pacer: Pacer, hertz: number, seconds: number, cost: (frame: number) => number, from = 0) {
  const refresh = 1000 / hertz, gaps: number[] = [];
  let tick = 0, moved = 0, last: number | null = null, frame = 0;
  while (tick * refresh < seconds * 1000) {
    const now = from + tick * refresh;
    const dt = pacer.next(now);
    if (dt !== null) {
      moved += dt;
      if (last !== null) gaps.push(Math.round((now - last) / refresh));
      last = now;
      tick += Math.max(1, Math.ceil(cost(frame) / refresh - 1e-6));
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
    const { gaps, tail } = run(pacer, 144, 6, (frame) => (frame % 3 ? 6 : 9));
    expect(new Set(gaps.slice(0, 40))).toEqual(new Set([1, 2]));
    expect(pacer.every).toBe(2);
    expect(new Set(tail)).toEqual(new Set([2]));
  });

  it("never drops below sixty a second to be steady", () => {
    const pacer = new Pacer();
    run(pacer, 60, 10, (frame) => (frame % 2 ? 10 : 20));
    expect(pacer.every).toBe(1);
    // Two in three refreshes' worth of work, then four: as fast as it can, both times.
    const fast = new Pacer();
    const easy = run(fast, 144, 6, (frame) => (frame % 3 ? 6 : 9));
    expect(fast.every).toBe(2);
    const { tail } = run(fast, 144, 10, () => 25, easy.end);
    expect(new Set(tail)).toEqual(new Set([4]));
  });

  it("goes back to every refresh once there is room, and stops asking if there is not", () => {
    const pacer = new Pacer();
    const hard = run(pacer, 144, 5, (frame) => (frame % 3 ? 6 : 9));
    expect(pacer.every).toBe(2);
    run(pacer, 144, 12, () => 5, hard.end);
    expect(pacer.every).toBe(1);

    const stubborn = new Pacer();
    const { gaps } = run(stubborn, 144, 120, (frame) => (frame % 3 ? 6 : 9));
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
