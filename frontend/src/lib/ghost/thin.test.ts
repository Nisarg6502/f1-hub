import { describe, expect, it } from "vitest";

import { PAINT_AFTER, thinOut } from "./thin";

const at = (x: number, z = 0) => ({ x, y: 0, z });
const far = { x: -200, y: 5, z: 0 };

describe("thinOut", () => {
  it("leaves cars alone when there is room between them", () => {
    expect(thinOut([at(0), at(10), at(20)], far).map((car) => car.solid)).toEqual([1, 1, 1]);
  });

  it("always shows the first car", () => {
    expect(thinOut([at(0), at(0.5)], at(1))[0].solid).toBe(1);
  });

  it("gives way to a rival, not only to the car in focus", () => {
    const [hero, second, third] = thinOut([at(0), at(30), at(31)], far);
    expect([hero.solid, second.solid, third.solid]).toEqual([1, 1, 0]);
  });

  it("does not give way to a car that has gone itself", () => {
    // The second hides in the first. The third is clear of the first.
    const [, second, third] = thinOut([at(0), at(2.8), at(5.4)], far);
    expect(second.solid).toBe(0);
    expect(third.solid).toBe(1);
  });

  it("clears whoever is between the camera and the car it chases", () => {
    const [, between] = thinOut([at(8), at(2.5)], at(0));
    expect(between.solid).toBe(0);
  });

  it("draws solid cars first, then thin ones from far to near", () => {
    // From x = -200: thin at 4, then at 34, with 34 the farther.
    const cars = thinOut([at(0), at(30), at(4), at(34)], far);
    const [hero, rival, near, away] = cars;
    expect([near.solid, away.solid].every((solid) => solid > 0 && solid < 1)).toBe(true);
    expect(hero.order).toBe(rival.order);
    expect(away.order).toBeGreaterThan(hero.order);
    expect(near.order).toBeGreaterThan(away.order + PAINT_AFTER);
  });

  it("keeps a full grid of thin cars in front of nothing else drawn after them", () => {
    const grid = Array.from({ length: 22 }, (_, i) => at(i * 0.01));
    expect(Math.max(...thinOut(grid, far).map((car) => car.order)) + PAINT_AFTER).toBeLessThan(6);
  });

  it("allows for cars drawn larger than life", () => {
    expect(thinOut([at(0), at(30)], { x: 0, y: 4000, z: 0 }, 10)[1].solid).toBe(0);
  });
});
