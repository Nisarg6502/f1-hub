import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DriveControls } from "@/components/ghost/controls";
import { GhostRuntime } from "@/components/ghost/runtime";
import { LapPlayer } from "./lap";
import { encodeGhost } from "./share";
import type { GhostLap, GhostPayload } from "./types";

/** Monaco: the shortest lap, so the quickest to drive. */
const payload = JSON.parse(readFileSync(join(process.cwd(), "public/ghost/2026/6.json"), "utf8")) as GhostPayload;
const flatOut = () => ({ steer: 0, throttle: 1, brake: 0 });

function drive(runtime: GhostRuntime, until: () => boolean) {
  for (let k = 0; k < 60 * 400 && !until(); k += 1) runtime.tick(1 / 60);
  expect(until()).toBe(true);
}

describe("giving up on a drive", () => {
  it("leaves no lap behind when there was no best", () => {
    const runtime = new GhostRuntime(payload);
    runtime.takeWheel(flatOut);
    runtime.startDrive();
    drive(runtime, () => runtime.state.mode === "drive" && runtime.t > 3);
    runtime.watch({ hero: runtime.pole.id });
    expect(runtime.you).toBeNull();
    expect(runtime.hero).toBe(runtime.pole);
  });

  it("goes back to showing an earlier best", () => {
    const runtime = new GhostRuntime(payload);
    const best: GhostLap = { ...payload.laps[4], seconds: payload.laps[4].seconds };
    runtime.setBest(best, false);
    runtime.startDrive();
    drive(runtime, () => runtime.state.mode === "drive");
    runtime.watch();
    expect(runtime.you?.player.lap).toBe(best);
  });
});

describe("help", () => {
  it("counts even if it is switched off just before the line", () => {
    const runtime = new GhostRuntime(payload);
    runtime.takeWheel(flatOut);
    runtime.startDrive();
    drive(runtime, () => runtime.t > 0 && runtime.hero.sample.s > runtime.road.length - 60);
    runtime.set({ autoBrake: false, steerHelp: false });
    drive(runtime, () => runtime.state.mode === "result");
    expect(runtime.state.result?.assisted).toBe(true);
    expect(runtime.state.bestAssisted).toBe(true);
    // And the lap just driven is still there to watch back.
    runtime.watch({ hero: "YOU" });
    expect(runtime.hero.player.lap).toBe(runtime.state.best);
  });

  it("does not carry over to the next lap", () => {
    const runtime = new GhostRuntime(payload);
    runtime.takeWheel(flatOut);
    runtime.startDrive();
    drive(runtime, () => runtime.t > 2);
    runtime.set({ autoBrake: false, steerHelp: false });
    runtime.startDrive();
    // Hands off and unaided the car goes nowhere near the finish, so look at the flag itself.
    drive(runtime, () => runtime.state.mode === "drive" && runtime.t > 1);
    expect((runtime as unknown as { helped: boolean }).helped).toBe(false);
  });
});

describe("a lap too slow for a link", () => {
  const pole = new LapPlayer(payload.laps[0], payload.dt, payload.track.length_m, payload.gearRatios);
  /** Pole, then parked on the last metre for a while. */
  const parked = (wait: number) => {
    const lap = payload.laps[0];
    const extra = Math.round(wait / payload.dt);
    const hold = <T,>(values: T[]) => [...values.slice(0, 40), ...Array<T>(extra).fill(values[39]), ...values.slice(40)];
    const slow = {
      ...lap, seconds: lap.seconds + extra * payload.dt,
      s_dm: hold(lap.s_dm), lat_cm: hold(lap.lat_cm), v: hold(lap.v), th: hold(lap.th), br: hold(lap.br),
    };
    return new LapPlayer(slow, payload.dt, payload.track.length_m, payload.gearRatios);
  };
  const tag = (seconds: number) => ({ season: 2026, round: 6, seconds, assisted: false, initials: "ABC" });

  it("is refused rather than bent to fit", () => {
    const slow = parked(100);
    expect(encodeGhost(tag(slow.seconds), slow, pole)).not.toBeNull();
    for (const wait of [140, 560]) {
      const lost = parked(wait);
      expect(encodeGhost(tag(lost.seconds), lost, pole)).toBeNull();
    }
  });
});

describe("a gamepad", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("fires once per press, whether or not the car is moving", () => {
    const start = { pressed: false, value: 0 };
    const buttons = Array.from({ length: 16 }, (_, k) => (k === 9 ? start : { pressed: false, value: 0 }));
    vi.stubGlobal("navigator", { getGamepads: () => [{ connected: true, buttons, axes: [0] }] });
    vi.stubGlobal("window", { addEventListener: () => {}, removeEventListener: () => {} });
    const actions: string[] = [];
    const controls = new DriveControls(false);
    controls.attach((action) => actions.push(action));
    controls.poll();
    start.pressed = true;
    for (let k = 0; k < 5; k += 1) controls.poll();
    expect(actions).toEqual(["pause"]);
    start.pressed = false;
    controls.poll();
    start.pressed = true;
    controls.poll();
    expect(actions).toEqual(["pause", "pause"]);
  });
});

describe("winding to another part of the lap", () => {
  const settle = (runtime: GhostRuntime) => {
    const seen = [runtime.t];
    for (let k = 0; k < 60 * 5 && (k === 0 || seen.at(-1) !== seen.at(-2)); k += 1) {
      runtime.tick(1 / 60);
      seen.push(runtime.t);
    }
    return seen;
  };

  it("runs through the lap in between, both ways, and stops on the spot", () => {
    const runtime = new GhostRuntime(payload);
    runtime.watch({ from: 5 });
    runtime.set({ playing: false });
    const { cut } = runtime;
    for (const goal of [60, 10]) {
      runtime.windTo(goal);
      expect(runtime.rushing).toBe(true);
      const seen = settle(runtime);
      expect(runtime.t).toBe(goal);
      expect(seen.length).toBeGreaterThan(60);
      expect(seen.length).toBeLessThan(60 * 3);
      expect(runtime.rushing).toBe(false);
    }
    expect(runtime.cut).toBe(cut);
  });

  it("adds up presses made while it is still winding", () => {
    const runtime = new GhostRuntime(payload);
    runtime.watch({ from: 20 });
    runtime.set({ playing: false });
    runtime.windBy(1);
    runtime.windBy(1);
    settle(runtime);
    expect(runtime.t).toBe(22);
  });

  it("keeps up with a drag", () => {
    const runtime = new GhostRuntime(payload);
    runtime.watch({ from: 5 });
    runtime.set({ playing: false });
    let behind = 0;
    for (let k = 1; k <= 120; k += 1) {
      const pointer = 5 + k * 0.5;
      runtime.windTo(pointer, 0.15);
      runtime.tick(1 / 60);
      behind = Math.max(behind, pointer - runtime.t);
    }
    expect(behind).toBeLessThan(7);
  });

  it("stops where it is when paused", () => {
    const runtime = new GhostRuntime(payload);
    runtime.watch({ from: 5 });
    runtime.windTo(60);
    for (let k = 0; k < 10; k += 1) runtime.tick(1 / 60);
    runtime.togglePlay();
    const { t } = runtime;
    runtime.tick(1 / 60);
    expect(runtime.t).toBe(t);
    expect(t).toBeLessThan(60);
  });

  it("is dropped when a drive starts", () => {
    const runtime = new GhostRuntime(payload);
    runtime.watch({ from: 5 });
    runtime.windTo(60);
    runtime.startDrive();
    runtime.tick(1 / 60);
    expect(runtime.t).toBeLessThan(0);
    expect(runtime.rushing).toBe(false);
  });
});
