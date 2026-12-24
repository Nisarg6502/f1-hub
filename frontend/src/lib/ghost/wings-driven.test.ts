import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { GhostRuntime } from "@/components/ghost/runtime";
import type { GhostPayload } from "./types";
import { zoneAt, zonesFor } from "./wings";

const load = (round: number) =>
  JSON.parse(readFileSync(join(process.cwd(), `public/ghost/2026/${round}.json`), "utf8")) as GhostPayload;

/** How much of the way through the zones, off the brakes, the front wing lay flat; and how much anywhere else. */
function tally(runtime: GhostRuntime, done: () => boolean) {
  const zones = zonesFor(runtime.payload.wings);
  const { length } = runtime.road;
  let inside = 0, flat = 0, outside = 0, wrong = 0, rear = 0, was = 0, moves = 0;
  for (let k = 0; k < 60 * 400 && !done(); k += 1) {
    runtime.tick(1 / 60);
    const you = runtime.you;
    if (!you || runtime.t <= 0 || done()) continue;
    const { sample, frame } = you;
    rear = Math.max(rear, frame.rear);
    if (was < 0.5 !== frame.front < 0.5) moves += 1;
    was = frame.front;
    // The third of a second it takes to swing is not held against it.
    const metres = (sample.speed / 3.6) * 0.4;
    const zone = zoneAt(zones, sample.s, length);
    if (zone >= 0 && zoneAt(zones, sample.s - metres, length) === zone) {
      if (sample.braking || sample.throttle < 80) continue;
      inside += 1;
      if (frame.front > 0.5) flat += 1;
    } else if (zone < 0 && zoneAt(zones, sample.s - metres, length) < 0) {
      outside += 1;
      if (frame.front > 0.5) wrong += 1;
    }
  }
  expect(done()).toBe(true);
  return { flat: inside ? flat / inside : 0, wrong: outside ? wrong / outside : 0, inside, rear, moves };
}

/** With the throttle held down and both helps on, as most people will drive it. */
describe("the wings of a car somebody here is driving", () => {
  for (const round of Array.from({ length: 23 }, (_, i) => i + 1)) {
    it(`open where they may, round ${round}`, () => {
      const runtime = new GhostRuntime(load(round));
      runtime.takeWheel(() => ({ steer: 0, throttle: 1, brake: 0 }));
      runtime.startDrive();
      const driven = tally(runtime, () => runtime.state.mode === "result");
      runtime.watch({ hero: "YOU" });
      const watched = tally(runtime, () => runtime.t >= runtime.hero.player.seconds);
      const zones = zonesFor(runtime.payload.wings).length;
      for (const lap of [driven, watched]) {
        expect(lap.wrong).toBe(0);
        expect(lap.inside > 0).toBe(zones > 0);
        if (zones > 0) expect(lap.flat).toBeGreaterThan(0.97);
        // Once open and once shut for each, and a few more where the aid brakes in the middle of one.
        expect(lap.moves).toBeLessThanOrEqual(zones * 2 + 6);
        expect(lap.rear > 0.5).toBe(zones > 0 && !runtime.payload.wings?.slippery);
      }
    });
  }
});
