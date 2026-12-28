import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ENGINE_CHOICES, ENGINES, engineOf, revsOn, type EngineId, type EngineSpec } from "./engines";
import { LapPlayer } from "./lap";
import type { GhostPayload } from "./types";

const PUBLIC = join(__dirname, "../../../public/ghost");
interface Doing { rpm: number; throttle: number; brake: number; speed: number; aboard: number; behind: number; distance: number; leaving: number; slow: number }
interface Engine { release: number; render(out: Float32Array, now: Doing): void; shift(way: number): void; jump(): void; become(spec: EngineSpec, seed: number): void }
const { Engine } = createRequire(import.meta.url)(join(PUBLIC, "engine.js")) as { Engine: new (rate: number, spec: EngineSpec, seed: number) => Engine };

const RATE = 48_000, BLOCK = 128;
const flatOut = (rpm: number, more: Partial<Doing> = {}): Doing =>
  ({ rpm, throttle: 1, brake: 0, speed: 70, aboard: 1, behind: 1, distance: 0, leaving: 0, slow: 1, ...more });

function play(engine: Engine, seconds: number, doing: (t: number) => Doing): Float32Array {
  const out = new Float32Array(Math.floor((seconds * RATE) / BLOCK) * BLOCK), block = new Float32Array(BLOCK);
  for (let at = 0; at < out.length; at += BLOCK) {
    engine.render(block, doing(at / RATE));
    out.set(block, at);
  }
  return out;
}

/** How strong a note is, letting it wander a little, in the third of a second from `from`. */
function strength(sound: Float32Array, hertz: number, from: number): number {
  const count = 16_384, start = Math.floor(from * RATE);
  let best = 0;
  for (let off = -0.012; off <= 0.0121; off += 0.0015) {
    const w = (2 * Math.PI * hertz * (1 + off)) / RATE;
    let re = 0, im = 0;
    for (let i = 0; i < count; i += 1) {
      const v = sound[start + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / count));
      re += v * Math.cos(w * i);
      im += v * Math.sin(w * i);
    }
    best = Math.max(best, Math.hypot(re, im));
  }
  return best;
}
const loudness = (sound: Float32Array, from = 0, to = sound.length / RATE) => {
  const part = sound.subarray(Math.floor(from * RATE), Math.floor(to * RATE));
  return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / part.length);
};

describe("which notes an engine has", () => {
  /** Decibels under its loudest, by how many times each sounds in a turn of the crank. */
  const notes = (id: EngineId, orders: readonly number[]) => {
    const { spec } = ENGINES[id], rpm = revsOn(spec, 11_400);
    const sound = play(new Engine(RATE, spec, 1), 1.4, () => flatOut(rpm));
    const found = orders.map((order) => strength(sound, (order * rpm) / 60, 0.8));
    const top = Math.max(...found);
    return Object.fromEntries(orders.map((order, i) => [order, 20 * Math.log10(found[i] / top)]));
  };

  it("gives a 90 degree V6 its growl, and nothing at twice its firing rate", () => {
    for (const id of ["v6-2026", "v6-hybrid"] as const) {
      const db = notes(id, [1.5, 3, 4.5, 6]);
      for (const order of [1.5, 3, 4.5]) expect(db[order]).toBeGreaterThan(-8);
      expect(db[6]).toBeLessThan(-20);
    }
  });

  it("gives an even-firing V8 and V10 one clear scream", () => {
    expect(notes("v8", [2, 4, 6, 8])[4]).toBe(0);
    expect(notes("v8", [2, 4, 6])[2]).toBeLessThan(-20);
    const ten = notes("v10", [2.5, 5, 7.5]);
    expect(ten[5]).toBe(0);
    expect(ten[2.5]).toBeLessThan(-6);
  });

  it("is brighter now that there is no MGU-H, and brightest with no turbo at all", () => {
    const top = (id: EngineId) => {
      const { spec } = ENGINES[id], sound = play(new Engine(RATE, spec, 1), 1, () => flatOut(revsOn(spec, 11_400)));
      // What is left after taking a softened copy away, against the whole.
      let soft = 0;
      const sharp = sound.map((v) => v - (soft += (v - soft) * 0.24));
      return loudness(sharp, 0.5) / loudness(sound, 0.5);
    };
    expect(top("v6-2026")).toBeGreaterThan(top("v6-hybrid") * 1.05);
    expect(top("v10")).toBeGreaterThan(top("v6-hybrid") * 1.3);
  });
});

describe.each(ENGINE_CHOICES.map(({ id, spec }) => [id, spec] as const))("the %s", (_, spec) => {
  it("goes quiet when the driver lifts, and never clips or breaks", () => {
    const { low, high } = spec.revs;
    const engine = new Engine(RATE, spec, 3);
    const sound = play(engine, 4, (t) => {
      if (Math.abs(t % 0.4) < BLOCK / RATE) engine.shift(t % 0.8 < 0.4 ? 1 : -1);
      return flatOut(low + (high * 1.06 - low) * Math.abs(Math.sin(t * 3)), {
        throttle: t % 1 < 0.6 ? 1 : 0, brake: t % 1 < 0.6 ? 0 : 1, distance: 300 * Math.abs(Math.cos(t * 5)), aboard: t % 2 < 1 ? 1 : 0, behind: Math.sin(t * 9),
      });
    });
    expect(sound.every(Number.isFinite)).toBe(true);
    expect(sound.reduce((most, v) => Math.max(most, Math.abs(v)), 0)).toBeLessThan(1.6);

    const steady = play(new Engine(RATE, spec, 3), 2, (t) => flatOut(high * 0.9, { throttle: t < 1 ? 1 : 0 }));
    expect(loudness(steady, 1.3, 2)).toBeLessThan(loudness(steady, 0.4, 1) * 0.6);
    // Neither lost next to the wind nor flattened by the limiter.
    expect(loudness(steady, 0.4, 1)).toBeGreaterThan(0.08);
    expect(loudness(steady, 0.4, 1)).toBeLessThan(0.25);
  });

  it("drops in pitch as it goes by, by as much as the speed of sound says", () => {
    const rpm = spec.revs.high * 0.95, speed = 80;
    // Told where it is as often as the page tells it, not at every block.
    const place = (t: number) => (Math.floor(t * 60) / 60 - 1.5) * speed;
    const sound = play(new Engine(RATE, spec, 5), 3, (t) => {
      const x = place(t), distance = Math.hypot(x, 6), behind = x / distance;
      return flatOut(rpm, { speed, aboard: 0, distance, behind, leaving: speed * behind });
    });
    const order = spec.fires.length / 2, note = (order * rpm) / 60;
    // Eighty metres a second towards you, and away: 343 / 263 and 343 / 423, less
    // a little for the angle.
    const heard = (from: number, ratio: number) => strength(sound, note * ratio, from) / Math.max(strength(sound, note, from), 1e-9);
    expect(heard(0.95, 1.28)).toBeGreaterThan(3);
    expect(heard(1.8, 0.82)).toBeGreaterThan(3);
    // And smoothly: a wobble at the page's own rate would put notes either side.
    const top = note * 1.28, main = strength(sound, top, 0.95);
    expect(strength(sound, top - 60, 0.95) / main).toBeLessThan(0.2);
  });
});

describe("the turbo of a 2026 car", () => {
  const { spec } = ENGINES["v6-2026"];
  /** A foot coming off, as the page passes it on: sixty times a second. */
  const lifting = (t: number, takes: number) => { const now = Math.floor(t * 60) / 60; return now < 1 ? 1 : Math.max(0, 1 - (now - 1) / takes); };

  // A seventh of a second is a foot. Half of one is a foot seen five times a second.
  it.each([0.02, 0.14, 0.3, 0.5])("lets go when the driver lifts over %f s, and only then", (takes) => {
    const engine = new Engine(RATE, spec, 1);
    let most = 0, early = 0;
    play(engine, 1.6, (t) => {
      if (t < 1) early = Math.max(early, engine.release);
      else most = Math.max(most, engine.release);
      return flatOut(11_000, { throttle: lifting(t, takes) });
    });
    expect(early).toBe(0);
    expect(most).toBeGreaterThan(0.3);

    // Cutting to a car that is already braking is not a lift.
    const other = new Engine(RATE, spec, 1);
    play(other, 1, () => flatOut(11_000));
    other.jump();
    let wrong = 0;
    play(other, 0.5, () => { wrong = Math.max(wrong, other.release); return flatOut(9000, { throttle: 0, brake: 1 }); });
    expect(wrong).toBe(0);
  });

  it.each([8000, 16_000, 22_050, 44_100, 96_000])("stays in hand at %i samples a second, as a headset in a call may ask for", (rate) => {
    for (const { spec: any } of ENGINE_CHOICES) {
      const engine = new Engine(rate, any, 2), block = new Float32Array(BLOCK);
      let most = 0;
      for (let i = 0; i < (rate * 4) / BLOCK; i += 1) {
        const t = (i * BLOCK) / rate;
        engine.render(block, flatOut(any.revs.high * (0.7 + 0.3 * Math.sin(t * 4)), { throttle: t % 0.8 < 0.4 ? 1 : 0, brake: t % 0.8 < 0.4 ? 0 : 1 }));
        for (const v of block) most = Math.max(most, Number.isFinite(v) ? Math.abs(v) : Infinity);
      }
      // At 8 kHz it is a crude likeness and a little hot, but it is not running away.
      expect(most).toBeLessThan(rate < 10_000 ? 2.5 : 1.6);
    }
  });
});

describe("whose engine it is", () => {
  it("knows what each season's cars had", () => {
    expect([2026, 2025, 2014, 2013, 2006, 2005].map(engineOf)).toEqual(["v6-2026", "v6-hybrid", "v6-hybrid", "v8", "v8", "v10"]);
  });

  it("leaves a 2026 lap's own revs alone, and takes the others up their own scale", () => {
    expect(revsOn(ENGINES["v6-2026"].spec, 11_000)).toBeCloseTo(11_000);
    expect(revsOn(ENGINES["v6-hybrid"].spec, 11_000)).toBeCloseTo(11_000);
    expect(revsOn(ENGINES.v10.spec, 12_000)).toBeCloseTo(19_000);
    expect(revsOn(ENGINES.v8.spec, 12_000)).toBeCloseTo(18_000);
  });
});

describe("the revs a lap is heard at", () => {
  const rounds = readdirSync(join(PUBLIC, "2026")).filter((name) => name.endsWith(".json"))
    .map((name) => JSON.parse(readFileSync(join(PUBLIC, "2026", name), "utf8")) as GhostPayload);

  it("changes up when a driver would, not when the feed got round to saying so", () => {
    const before: number[] = [];
    let stuck = 0, seconds = 0;
    for (const payload of rounds) {
      const player = new LapPlayer(payload.laps[0], payload.dt, payload.track.length_m, payload.gearRatios);
      for (let t = 0.02; t < player.seconds; t += 0.02) {
        if (player.gearAt(t) > player.gearAt(t - 0.02)) before.push(player.speedAt(t - 0.02) * payload.gearRatios[player.gearAt(t - 0.02)]);
        if (player.rpmAt(t) > 12_500) stuck += 0.02;
        seconds += 0.02;
      }
    }
    before.sort((a, b) => a - b);
    expect(before[Math.floor(before.length * 0.9)]).toBeLessThan(12_300);
    expect(stuck / seconds).toBeLessThan(0.02);
  });
});
