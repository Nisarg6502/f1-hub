import { describe, expect, it } from "vitest";

import { cutAt, editLap, keyAt, passing, RECIPES, type Moment } from "./cinema";

const open: Moment = { speed: 260, bend: 0, left: 14, right: 14, behind: Infinity, ahead: Infinity, station: 3 };
const winding = (t: number): Moment => ({
  ...open, speed: 180 + 110 * Math.sin(t / 3), bend: 0.02 * Math.sin(t / 2), behind: 20 + 15 * Math.sin(t / 5),
});

describe("editLap", () => {
  const cuts = editLap(-3, 93.2, 90, winding);

  it("covers every moment once", () => {
    expect(cuts[0].from).toBe(-3);
    expect(cuts[cuts.length - 1].to).toBe(93.2);
    for (let i = 1; i < cuts.length; i += 1) expect(cuts[i].from).toBe(cuts[i - 1].to);
    for (const cut of cuts) expect(cut.to - cut.from).toBeGreaterThan(0.85);
  });

  it("cuts the same lap the same way every time", () => {
    expect(editLap(-3, 93.2, 90, winding)).toEqual(cuts);
  });

  it("has a camera standing at the line for the finish", () => {
    const at = cuts[cutAt(cuts, 90)];
    expect(at.shot).toBe("whip");
    expect(passing(at)).toBeCloseTo(90, 0);
  });

  it("never shows the same shot twice running, and uses most of them", () => {
    for (let i = 1; i < cuts.length; i += 1) expect(cuts[i].shot).not.toBe(cuts[i - 1].shot);
    expect(new Set(cuts.map((cut) => cut.shot)).size).toBeGreaterThan(8);
  });

  it("keeps the camera this side of the wall", () => {
    const tight = editLap(-3, 93.2, 90, (t) => ({ ...winding(t), left: 2.4, right: 6, station: -1 }));
    for (const cut of tight) {
      const { from, to, stands, fixed } = RECIPES[cut.shot];
      if (cut.shot === "long") throw new Error("there is no camera there");
      if (stands || fixed || cut.shot === "drone") continue;
      const reach = Math.max(Math.abs(from.eye[1]), Math.abs(to.eye[1]));
      expect(reach).toBeLessThan(cut.side === 1 ? 6 : 2.4);
    }
  });

  it("does not put the camera inside the car in front", () => {
    const close = editLap(-3, 93.2, 90, (t) => ({ ...winding(t), ahead: 8 }));
    expect(close.some((cut) => cut.shot === "charge" || cut.shot === "plume")).toBe(false);
  });

  it("always finds something, even with no room and no speed", () => {
    const stuck = editLap(-3, 20, 17, () => ({ ...open, speed: 60, left: 0.4, right: 0.4, station: -1, ahead: 3 }));
    expect(stuck.length).toBeGreaterThan(4);
  });
});

describe("cutAt and keyAt", () => {
  const cuts = editLap(-3, 93.2, 90, winding);

  it("finds the cut either side of an edit", () => {
    expect(cutAt(cuts, -50)).toBe(0);
    expect(cutAt(cuts, 500)).toBe(cuts.length - 1);
    expect(cutAt(cuts, cuts[4].from)).toBe(4);
    expect(cutAt(cuts, cuts[4].from - 1e-6)).toBe(3);
  });

  it("starts and ends on its marks", () => {
    const cut = { from: 10, to: 12, shot: "charge", side: 1 } as const;
    expect(keyAt(cut, 10)).toEqual(RECIPES.charge.from);
    expect(keyAt(cut, 12).fov).toBeCloseTo(RECIPES.charge.to.fov);
    expect(keyAt(cut, 40).eye[0]).toBeCloseTo(RECIPES.charge.to.eye[0]);
  });
});
