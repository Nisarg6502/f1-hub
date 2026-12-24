import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { LapPlayer } from "./lap";
import type { GhostPayload } from "./types";
import { SWING, wingAt, wingMoves, WingSwitch, zoneAt, zonesFor } from "./wings";

const folder = join(process.cwd(), "public/ghost/2026");
const rounds = readdirSync(folder)
  .filter((name) => /^\d+\.json$/.test(name))
  .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as GhostPayload)
  .sort((a, b) => a.round - b.round);

describe("where the wings may open", () => {
  it("finds a zone that runs across the line", () => {
    const zones: [number, number][] = [[1000, 1500], [4800, 300]];
    expect(zoneAt(zones, 4900, 5000)).toBe(1);
    expect(zoneAt(zones, 100, 5000)).toBe(1);
    expect(zoneAt(zones, -50, 5000)).toBe(1);
    expect(zoneAt(zones, 5100, 5000)).toBe(1);
    expect(zoneAt(zones, 500, 5000)).toBe(-1);
    expect(zoneAt(zones, 1200, 5000)).toBe(0);
  });

  it("knows every circuit, and that Monaco has nowhere", () => {
    for (const payload of rounds) {
      expect(payload.wings, payload.circuitId).toBeTruthy();
      const zones = zonesFor(payload.wings);
      if (payload.circuitId === "monaco") expect(zones).toHaveLength(0);
      else expect(zones.length, payload.circuitId).toBeGreaterThanOrEqual(2);
      expect(payload.wings!.fit_m, payload.circuitId).toBeLessThan(3);
    }
  });

  it("only had low grip in Brazil", () => {
    expect(rounds.filter((payload) => payload.wings?.slippery).map((payload) => payload.circuitId)).toEqual(["interlagos"]);
  });
});

describe("when they move", () => {
  it("opens flat out, shuts at the first lift, and not again in the same zone", () => {
    const wing = new WingSwitch();
    wing.step(0, 60, false);
    expect(wing.open).toBe(false);
    wing.step(0, 100, false);
    expect(wing.open).toBe(true);
    wing.step(0, 70, false);
    expect(wing.open).toBe(false);
    wing.step(0, 100, false);
    expect(wing.open).toBe(false);
    wing.step(-1, 100, false);
    wing.step(1, 100, false);
    expect(wing.open).toBe(true);
    wing.step(1, 100, true);
    expect(wing.open).toBe(false);
  });

  it("takes no longer than the rules allow, and is where it was when wound back", () => {
    const plan = { open: false, moves: [{ t: 10, open: true }, { t: 15, open: false }] };
    expect(SWING).toBeLessThanOrEqual(0.4);
    expect(wingAt(plan, 9.9)).toBe(0);
    expect(wingAt(plan, 10 + SWING / 2)).toBeCloseTo(0.5);
    expect(wingAt(plan, 12)).toBe(1);
    expect(wingAt(plan, 15 + SWING)).toBe(0);
    expect(wingAt(plan, 12)).toBe(1);
  });

  // The zones come from a map and the pedals from the cars. If either were
  // wrong they would not agree about where the straights are.
  it.each(rounds.map((payload) => [payload.circuitId, payload] as const))("agrees with the drivers at %s", (_, payload) => {
    const zones = zonesFor(payload.wings);
    for (const lap of payload.laps) {
      const player = new LapPlayer(lap, payload.dt, payload.track.length_m, payload.gearRatios);
      const { open, moves } = wingMoves(player, zones, -3, player.seconds);
      const opened = moves.filter((move) => move.open).length + (open ? 1 : 0);
      // One of them can be used twice in a lap: the one across the line.
      expect(opened, lap.code).toBeGreaterThanOrEqual(zones.length);
      expect(opened, lap.code).toBeLessThanOrEqual(zones.length + 1);
      for (const move of moves) {
        const { braking } = player.pedalsAt(move.t);
        if (move.open) {
          expect(braking, `${lap.code} at ${move.t}`).toBe(false);
          expect(player.speedAt(move.t), `${lap.code} at ${move.t}`).toBeGreaterThan(90);
        }
      }
    }
  });
});
