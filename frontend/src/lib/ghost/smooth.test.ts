import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

import { GhostRuntime } from "@/components/ghost/runtime";
import { autopilot } from "./physics";
import { emptyPose } from "./road";
import type { GhostPayload } from "./types";

const ROUNDS = join(__dirname, "../../../public/ghost/2026");
const rounds = readdirSync(ROUNDS).filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(join(ROUNDS, name), "utf8")) as GhostPayload)
  .sort((a, b) => a.round - b.round);

const FRAME = 1 / 60;
const DEG = 180 / Math.PI;
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** What the eye gets, once a frame: which way the car points, and how high it is. */
interface Seen { yaw: number; y: number; s: number; cut: number; rough: boolean }
const look = (runtime: GhostRuntime): Seen => {
  const { frame, sample } = runtime.hero;
  return { yaw: Math.atan2(frame.fz, frame.fx), y: frame.y, s: sample.s, cut: runtime.cut, rough: runtime.car?.onGrass ?? false };
};

/** The biggest change from one frame's movement to the next, and where. */
function jolt(seen: readonly Seen[], of: (from: Seen, to: Seen) => number): { most: number; at: number } {
  let most = 0, at = 0;
  for (let i = 2; i < seen.length; i += 1) {
    // The grass is meant to be rough.
    if (seen[i].cut !== seen[i - 2].cut || seen.slice(i - 2, i + 1).some(({ rough }) => rough)) continue;
    const change = Math.abs(of(seen[i - 1], seen[i]) - of(seen[i - 2], seen[i - 1]));
    if (change > most) [most, at] = [change, seen[i].s];
  }
  return { most, at };
}
/** How much of the turning is there one moment and gone the next, rather than part of the corner. */
function flicker(seen: readonly Seen[]): { most: number; at: number } {
  const turns = seen.slice(1).map((now, i) => turn(seen[i], now));
  let most = 0, at = 0;
  for (let i = 3; i < turns.length - 3; i += 1) {
    if (seen[i + 4].cut !== seen[i - 3].cut) continue;
    // Against the parabola through its neighbours, which any real corner is close to.
    const smooth = (-2 * (turns[i - 3] + turns[i + 3]) + 3 * (turns[i - 2] + turns[i + 2]) + 6 * (turns[i - 1] + turns[i + 1]) + 7 * turns[i]) / 21;
    const off = Math.abs(turns[i] - smooth);
    if (off > most) [most, at] = [off, seen[i].s];
  }
  return { most, at };
}
const turn = (from: Seen, to: Seen) => wrap(to.yaw - from.yaw) * DEG;
const climb = (from: Seen, to: Seen) => (to.y - from.y) * 1000;

beforeAll(() => {
  (globalThis as { window?: unknown }).window ??= {};
});

/** Brake to a standstill part-way round, wait, and go again. */
function driveWithStop(payload: GhostPayload, stop: number): GhostRuntime {
  const runtime = new GhostRuntime(payload);
  runtime.startDrive();
  const world = { road: runtime.road, spec: runtime.spec, ratios: payload.gearRatios };
  runtime.takeWheel(() => {
    const input = autopilot(runtime.car!, world, runtime.ideal);
    return runtime.t > stop && runtime.t < stop + 5 ? { steer: input.steer, throttle: 0, brake: 1 } : input;
  });
  for (let i = 0; i < 60 * 200 && runtime.state.mode !== "result"; i += 1) runtime.tick(FRAME);
  return runtime;
}

describe("a lap you stopped on", () => {
  it.each(["monaco", "madring", "albert_park"])("never replays you facing backwards at %s", (id) => {
    const payload = rounds.find((round) => round.circuitId === id)!;
    for (const stop of [12, 25.3, 41.7]) {
      const runtime = driveWithStop(payload, stop);
      expect(runtime.state.mode).toBe("result");
      runtime.watch({ hero: "YOU", from: 0 });
      let was = -1;
      while (runtime.t < runtime.hero.player.seconds) {
        runtime.tick(FRAME);
        const { frame, sample } = runtime.hero, road = runtime.road.pose(sample.s, sample.lat, emptyPose());
        expect(sample.s).toBeGreaterThanOrEqual(was - 1e-6);
        was = sample.s;
        expect(frame.fx * road.tx + frame.fz * road.tz, `${id}, stopped at ${stop} s, ${runtime.t.toFixed(2)} s in`).toBeGreaterThan(0.5);
      }
    }
  });
});

describe.each(rounds.map((payload) => [payload.circuitId, payload] as const))("%s", (_, payload) => {
  it("turns every replayed car evenly", () => {
    const runtime = new GhostRuntime(payload);
    for (const actor of runtime.actors.slice(0, 4)) {
      runtime.watch({ hero: actor.id, from: 0 });
      const seen: Seen[] = [];
      while (runtime.t < actor.player.seconds + 1) {
        runtime.tick(FRAME);
        seen.push(look(runtime));
      }
      const yaw = jolt(seen, turn), shake = flicker(seen), height = jolt(seen, climb);
      expect(yaw.most, `${actor.id} jerks round at ${Math.round(yaw.at)} m`).toBeLessThan(0.6);
      expect(shake.most, `${actor.id} flicks its nose at ${Math.round(shake.at)} m`).toBeLessThan(0.05);
      expect(height.most, `${actor.id} jumps at ${Math.round(height.at)} m`).toBeLessThan(6);
    }
  });

  it("brings you down to the line beside the pole car", () => {
    const runtime = new GhostRuntime(payload);
    runtime.startDrive();
    for (let i = 0; i < 60; i += 1) {
      runtime.tick(FRAME);
      expect(Math.abs(runtime.hero.sample.s - runtime.pole.sample.s)).toBeLessThan(0.1);
    }
  });

  it("turns the driven car evenly, over the line and off the walls as well", () => {
    const runtime = new GhostRuntime(payload);
    runtime.startDrive();
    // A person with two arrow keys: hard left, hard right or nothing.
    let key = 0, held = 1;
    const world = { road: runtime.road, spec: runtime.spec, ratios: payload.gearRatios };
    runtime.set({ steerHelp: false });
    runtime.takeWheel(() => {
      const want = autopilot(runtime.car!, world, runtime.ideal).steer;
      const next = want > (key > 0 ? 0.12 : 0.34) ? 1 : want < (key < 0 ? -0.12 : -0.34) ? -1 : 0;
      if (held > 0.12 && next !== key) [key, held] = [next, 0];
      return { steer: key, throttle: 1, brake: 0 };
    });
    const seen: Seen[] = [];
    while (runtime.state.mode !== "result" && seen.length < 60 * 160) {
      runtime.tick(FRAME);
      held += FRAME;
      if (runtime.state.mode === "drive") seen.push(look(runtime));
    }
    expect(runtime.state.mode).toBe("result");
    const yaw = jolt(seen, turn), height = jolt(seen, climb);
    expect(yaw.most, `jerks round at ${Math.round(yaw.at)} m`).toBeLessThan(0.4);
    // Zandvoort's banking, taken high, is the most any of them does.
    expect(height.most, `jumps at ${Math.round(height.at)} m`).toBeLessThan(9);
  });
});
