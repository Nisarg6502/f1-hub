import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { dominance, emptySample, formatGap, formatLap, gapAt, LapPlayer } from "./lap";
import {
  autopilot,
  calibrate,
  settleGear,
  spawn,
  step,
  wallGap,
  type DriveWorld,
} from "./physics";
import { LapRecorder, ordinal, slotOnGrid } from "./result";
import { emptyPose, Road } from "./road";
import type { GhostPayload } from "./types";

/**
 * These run over every baked round, not a fixture. The failure worth catching
 * here is one circuit out of 23 where the road folds, the ghost leaves the
 * tarmac or the game cannot be finished, and only the real data shows that.
 */
const ROOT = join(process.cwd(), "public", "ghost");
const payloads: GhostPayload[] = existsSync(ROOT)
  ? readdirSync(ROOT).filter((name) => /^\d{4}$/.test(name)).flatMap((season) =>
      readdirSync(join(ROOT, season))
        .filter((name) => name.endsWith(".json"))
        .sort((a, b) => parseInt(a) - parseInt(b))
        .map((name) => JSON.parse(readFileSync(join(ROOT, season, name), "utf8"))),
    )
  : [];

const players = (payload: GhostPayload) =>
  payload.laps.map(
    (lap) => new LapPlayer(lap, payload.dt, payload.track.length_m, payload.gearRatios),
  );

describe("formatting", () => {
  it("writes lap times the way F1 does", () => {
    expect(formatLap(104.361)).toBe("1:44.361");
    expect(formatLap(60.005)).toBe("1:00.005");
    expect(formatLap(59.9)).toBe("59.900");
    // Rounds up across the minute instead of printing 1:60.000.
    expect(formatLap(119.9999)).toBe("2:00.000");
  });
  it("never prints a signed zero", () => {
    expect(formatGap(0)).toBe("0.000");
    expect(formatGap(-0.0001)).toBe("0.000");
    expect(formatGap(0.317)).toBe("+0.317");
    expect(formatGap(-1.2, 1)).toBe("−1.2");
  });
  it("writes ordinals", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22].map(ordinal)).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd",
    ]);
  });
});

describe("slotOnGrid", () => {
  const slot = (pos: number, code: string, seconds: number | null) => ({
    pos, code, family: code, team: "", seconds, segment: "Q3" as const,
  });
  const grid = [slot(1, "AAA", 80), slot(2, "BBB", 80.5), slot(3, "CCC", 81), slot(4, "DDD", null)];

  it("takes pole when nobody was quicker", () => {
    expect(slotOnGrid(79.9, grid)).toMatchObject({ position: 1, field: 3, ahead: null });
    expect(slotOnGrid(79.9, grid).toPole).toBeCloseTo(-0.1);
  });
  it("loses a dead heat, because they set it first", () => {
    expect(slotOnGrid(80.5, grid)).toMatchObject({ position: 3, ahead: { code: "BBB" }, beat: { code: "CCC" } });
  });
  it("goes to the back when slower than everyone who set a time", () => {
    expect(slotOnGrid(99, grid)).toMatchObject({ position: 4, beat: null });
  });
});

describe.runIf(payloads.length > 0)("baked rounds", () => {
  describe.each(payloads.map((p) => [`R${p.round} ${p.circuitId}`, p] as const))("%s", (_, payload) => {
    const road = new Road(payload.track);
    const laps = players(payload);

    it("starts on the line, ends on the line, on the official time", () => {
      for (const lap of laps) {
        expect(lap.distanceAt(0)).toBe(0);
        expect(lap.distanceAt(lap.seconds)).toBeCloseTo(road.length, 0);
        expect(lap.timeAt(road.length)).toBeCloseTo(lap.seconds, 3);
        const slot = payload.grid.find((g) => g.code === lap.lap.code);
        expect(slot?.seconds).toBe(lap.seconds);
      }
    });

    it("never drives backwards, and moves at the speed it says it does", () => {
      for (const lap of laps) {
        let previous = 0;
        let worst = 0;
        for (let t = 0.1; t < lap.seconds; t += 0.1) {
          const s = lap.distanceAt(t);
          expect(s).toBeGreaterThanOrEqual(previous - 1e-3);
          previous = s;
        }
        for (let t = 1; t < lap.seconds - 1; t += 0.5) {
          const measured = ((lap.distanceAt(t + 0.5) - lap.distanceAt(t - 0.5)) / 1) * 3.6;
          worst = Math.max(worst, Math.abs(measured - lap.speedAt(t)));
        }
        // Centreline metres are not racing-line metres, so tight hairpins differ.
        expect(worst).toBeLessThan(75);
      }
    });

    it("keeps every ghost on the tarmac", () => {
      for (const lap of laps) {
        let off = 0;
        let count = 0;
        for (let t = 0; t < lap.seconds; t += 0.1) {
          const s = lap.distanceAt(t);
          const lat = lap.lateralAt(t);
          count += 1;
          if (lat > road.edgeAt(s, 1) + 0.6 || -lat > road.edgeAt(s, -1) + 0.6) off += 1;
        }
        expect(off / count).toBeLessThan(0.01);
      }
    });

    it("agrees with official sector times at the sector lines", () => {
      if (!payload.sectorLines) return;
      const [one, two] = payload.sectorLines;
      for (const lap of laps) {
        if (!lap.lap.sectors) continue;
        expect(lap.timeAt(one)).toBeCloseTo(lap.lap.sectors[0], 1);
        expect(lap.timeAt(two)).toBeCloseTo(lap.lap.sectors[0] + lap.lap.sectors[1], 1);
      }
    });

    it("finishes with the official gap", () => {
      const [pole, second] = laps;
      expect(gapAt(pole, second, pole.seconds)).toBeCloseTo(second.seconds - pole.seconds, 2);
      expect(Math.abs(gapAt(pole, second, 0))).toBeLessThan(0.001);
    });

    it("gives every slice of the lap to somebody", () => {
      const slices = dominance(laps.slice(0, 2), 24);
      expect(slices).toHaveLength(24);
      expect([...slices].every((p) => p === 0 || p === 1)).toBe(true);
    });

    it("has a road without folds or holes", () => {
      const pose = emptyPose();
      const next = emptyPose();
      for (let s = 0; s < road.length; s += 3) {
        road.pose(s, 0, pose);
        road.pose(s + 0.5, 0, next);
        expect(Number.isFinite(pose.x + pose.y + pose.z)).toBe(true);
        expect(Math.hypot(next.x - pose.x, next.y - pose.y, next.z - pose.z)).toBeLessThan(0.8);
        expect(pose.ny).toBeGreaterThan(0.8);
      }
    });

    it("can be driven: a bot gets round, close to pole, without hitting anything", () => {
      const [pole] = laps;
      const top = Math.max(...payload.laps.map((lap) => Math.max(...lap.v)));
      const { spec, ideal } = calibrate(road, pole, top);
      // A solved grip at either end of its range means the circuit's shape and
      // its lap time disagree, and the game would feel absurd there.
      expect(spec.grip).toBeGreaterThan(0.5);
      expect(spec.grip).toBeLessThan(2.4);

      // Matching the lap time is not enough. A car that is three seconds quick
      // in one sector and three slow in the next has nobody to race.
      if (payload.sectorLines) {
        const until = (s: number) => {
          let seconds = 0;
          for (let i = 0; i < Math.round(s / road.spacing); i += 1) seconds += road.spacing / ideal.speed[i];
          return seconds;
        };
        const lines = [0, ...payload.sectorLines, road.length];
        for (let k = 0; k < 3; k += 1) {
          const real = pole.timeAt(lines[k + 1]) - pole.timeAt(lines[k]);
          expect(Math.abs(until(lines[k + 1]) - until(lines[k]) - real)).toBeLessThan(2.2);
        }
      }

      const world: DriveWorld = {
        road, spec, ratios: payload.gearRatios, gap: wallGap(payload.circuitId),
      };
      const car = spawn(road, 0, pole.lateralAt(0), pole.speedAt(0) / 3.6);
      settleGear(car, world.ratios);
      const recorder = new LapRecorder(payload.dt);
      const dt = 1 / 120;
      let t = 0;
      let grass = 0;
      let hits = 0;
      while (car.progress < road.length && t < pole.seconds * 1.5) {
        recorder.push(t, car);
        step(car, autopilot(car, world, ideal), world, dt);
        t += dt;
        if (car.onGrass) grass += dt;
        if (car.impact > 1) hits += 1;
      }
      expect(car.progress).toBeGreaterThanOrEqual(road.length);
      expect(t).toBeGreaterThan(pole.seconds * 0.97);
      expect(t).toBeLessThan(pole.seconds * 1.1);
      expect(hits).toBe(0);
      expect(grass).toBeLessThan(2.5);

      // And the lap it drove plays back as a ghost like any other.
      const mine = new LapPlayer(
        recorder.finish(t, road.length, car, null), payload.dt, road.length, payload.gearRatios,
      );
      expect(mine.distanceAt(mine.seconds)).toBeCloseTo(road.length, 0);
      expect(mine.sample(t / 2, emptySample()).s).toBeGreaterThan(road.length * 0.3);
    });
  });
});
