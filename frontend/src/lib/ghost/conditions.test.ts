import { describe, expect, it } from "vitest";

import {
  direction, FINE, forShow, isRaining, isWet, lookFor, otherWeather, timeOfDay, weatherWords, type GhostConditions,
} from "./conditions";

const at = (elevation: number, extra: Partial<GhostConditions> = {}): GhostConditions => ({
  ...FINE, sun: { azimuth: 250, elevation }, ...extra,
});
const bright = (rgb: readonly number[]) => rgb[0] * 0.21 + rgb[1] * 0.72 + rgb[2] * 0.07;

describe("direction", () => {
  it("puts north at -z and east at +x", () => {
    const north = direction(0, 0);
    expect(north[0]).toBeCloseTo(0);
    expect(north[2]).toBeCloseTo(-1);
    const east = direction(90, 0);
    expect(east[0]).toBeCloseTo(1);
    expect(east[2]).toBeCloseTo(0);
    expect(direction(123, 90)[1]).toBeCloseTo(1);
  });
});

describe("lookFor", () => {
  const wet = at(14, { wet: true, rain: true, compound: "INTERMEDIATE" });

  it("follows what was recorded unless told otherwise", () => {
    expect(lookFor(wet, "real")).toMatchObject({ wet: 1, rain: 1, compound: "#2fa84f" });
    expect(lookFor(wet, "dry")).toMatchObject({ wet: 0, rain: 0, compound: "#e3242b" });
    expect(lookFor(at(30), "real")).toMatchObject({ wet: 0, rain: 0 });
    expect(lookFor(at(30), "rain")).toMatchObject({ wet: 1, rain: 1 });
    expect(isWet(wet, "dry")).toBe(false);
  });

  it("offers the weather the lap did not have", () => {
    for (const conditions of [at(30), at(30, { wet: true }), wet]) {
      expect(isWet(conditions, otherWeather(conditions))).toBe(!isWet(conditions, "real"));
    }
  });

  it("keeps a drying road wet after the rain stops", () => {
    expect(lookFor(at(30, { wet: true }), "real")).toMatchObject({ wet: 1, rain: 0 });
  });

  it("does not rain on a dry road", () => {
    const shower = at(30, { rain: true, compound: "SOFT" });
    expect(isRaining(shower, "real")).toBe(false);
    expect(lookFor(shower, "real")).toMatchObject({ wet: 0, rain: 0 });
    expect(isRaining(wet, "real")).toBe(true);
    expect(isRaining(shower, "rain")).toBe(true);
  });

  it("says so whenever the weather is made up", () => {
    expect([forShow("real"), forShow("rain"), forShow("dry")]).toEqual([null, "Rain for show", "Dry road for show"]);
    expect(weatherWords(wet, "real")).toBe(" in the rain");
    expect(weatherWords(at(30), "rain")).toBe(" in rain added for show");
    expect(weatherWords(wet, "dry")).toBe(" on a dry road, for show");
    expect(weatherWords(at(30, { wet: true }), "real")).toBe(" on a wet road");
    expect(weatherWords(at(30), "real")).toBe("");
  });

  it("turns the floodlights on at night and in the rain, not on a fine afternoon", () => {
    expect(lookFor(at(35), "real").lamps).toBe(0);
    expect(lookFor(at(-50), "real").lamps).toBe(1);
    expect(lookFor(at(35), "rain").lamps).toBeGreaterThan(0.4);
  });

  it("is brighter by day, and redder when the sun is low", () => {
    const noon = lookFor(at(55), "real");
    const late = lookFor(at(8), "real");
    const night = lookFor(at(-40), "real");
    expect(bright(noon.zenith)).toBeGreaterThan(bright(night.zenith) * 20);
    expect(late.sunLight[0] / late.sunLight[2]).toBeGreaterThan(noon.sunLight[0] / noon.sunLight[2]);
  });

  it("never has a light below the horizon or a colour that is not a number", () => {
    for (let elevation = -90; elevation <= 90; elevation += 1) {
      for (const choice of ["real", "dry", "rain"] as const) {
        const look = lookFor(at(elevation), choice);
        expect(look.sun[1]).toBeGreaterThan(0);
        expect(Math.hypot(...look.sun)).toBeCloseTo(1);
        const numbers = [look.sunLight, look.zenith, look.horizon, look.glow, look.bounce].flat();
        expect([...numbers, look.haze, look.exposure].every((n) => Number.isFinite(n) && n >= 0)).toBe(true);
      }
    }
  });
});

describe("timeOfDay", () => {
  it("reads it off the sun", () => {
    expect([-50, -4, 12, 40].map((e) => timeOfDay(at(e)))).toEqual(["night", "dusk", "evening", "day"]);
  });
});
