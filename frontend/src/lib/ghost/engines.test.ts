import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ENGINE_CHOICES, ENGINES, RECORDINGS, engineOf, revsOn, thanks, type BankId, type EngineId, type EngineSpec } from "./engines";
import { LapPlayer } from "./lap";
import type { GhostPayload } from "./types";

const PUBLIC = join(__dirname, "../../../public/ghost");
interface Doing { rpm: number; throttle: number; brake: number; speed: number; aboard: number; behind: number; distance: number; leaving: number; slow: number }
interface Bank { count: number; lowest: number; highest: number; rpm: Float32Array; left: Int32Array }
interface Engine { release: number; now: { turn: number }; render(out: Float32Array, now: Doing): void; shift(way: number): void; jump(other?: boolean): void; become(spec: EngineSpec, bank: Bank): void }
interface Plan { read(time: number, now: Partial<Doing>): number }
const { Bank, Engine, Plan, revsOn: revsThere } = createRequire(import.meta.url)(join(PUBLIC, "engine.js")) as {
  revsOn(spec: EngineSpec, rpm: number): number;
  Bank: new (data: ArrayBuffer) => Bank;
  Engine: new (rate: number, spec: EngineSpec, seed: number, bank: Bank) => Engine;
  Plan: new (told: { at: number; step: number; rpm: number[]; throttle: number[]; brake: number[]; speed: number[]; gear: number[] }) => Plan;
};
const fileOf = (id: BankId) => {
  const file = readFileSync(join(PUBLIC, "engines", `${id}.bin`));
  return file.buffer.slice(file.byteOffset, file.byteOffset + file.length) as ArrayBuffer;
};
const BANKS = Object.fromEntries((["v6", "v8", "v10"] as const).map((id) => [id, new Bank(fileOf(id))])) as Record<BankId, Bank>;

const RATE = 48_000, BLOCK = 128;
const start = (spec: EngineSpec, seed: number, rate = RATE) => new Engine(rate, spec, seed, BANKS[spec.bank]);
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

describe("the recordings", () => {
  it("cover the revs each engine is asked for, near enough", () => {
    for (const { spec } of ENGINE_CHOICES) {
      const bank = BANKS[spec.bank];
      expect(bank.count).toBeGreaterThan(400);
      expect(bank.highest).toBeGreaterThan(spec.revs.high * 0.9);
      // A lap is rarely under half its top revs, and then the foot is off.
      expect(bank.lowest).toBeLessThan(spec.revs.low + (spec.revs.high - spec.revs.low) * 0.55);
      // The note was followed all the way: within a take no engine leaps from one turn to the next.
      for (let i = 1; i < bank.count; i += 1) {
        expect(bank.rpm[i]).toBeGreaterThan(3500);
        if (bank.left[i - 1] > 0) expect(Math.abs(Math.log(bank.rpm[i] / bank.rpm[i - 1]))).toBeLessThan(0.14);
      }
    }
  });

  it("are all credited, with the terms they came on", () => {
    for (const { spec } of ENGINE_CHOICES) expect(RECORDINGS[spec.bank].length).toBeGreaterThan(0);
    for (const { by, licence, terms, page } of Object.values(RECORDINGS).flat()) {
      expect(by && licence).toBeTruthy();
      expect(terms).toMatch(/^https:\/\/creativecommons\.org\//);
      expect(page).toMatch(/^https:/);
    }
    expect(thanks("v6-2026")).toBe("Engine recorded by Edvvc (CC BY-SA 3.0)");
    expect(thanks("v8")).toBe("Engine recorded by Edvvc (CC BY-SA 3.0) and Ears68 (CC0)");
  });
});

describe("which notes an engine has", () => {
  /** Decibels under its loudest, by how many times each sounds in a turn of the crank. */
  const notes = (id: EngineId, orders: readonly number[]) => {
    const { spec } = ENGINES[id], rpm = revsOn(spec, 11_400);
    const sound = play(start(spec, 1), 1.4, () => flatOut(rpm));
    const found = orders.map((order) => strength(sound, (order * rpm) / 60, 0.8));
    const top = Math.max(...found);
    return Object.fromEntries(orders.map((order, i) => [order, 20 * Math.log10(found[i] / top)]));
  };

  // Beside a real one, the bank of cylinders on your side is the loudest thing
  // there is: three a cycle in a V6, four in a V8, five in a V10.
  it.each([["v6-2026", 1.5], ["v6-hybrid", 1.5], ["v8", 2], ["v10", 2.5]] as const)("gives the %s its own, at the car's own revs", (id, bank) => {
    const db = notes(id, [bank * 0.8, bank, bank * 1.5, bank * 2, bank * 3]);
    expect(Math.max(db[bank], db[bank * 2])).toBeGreaterThan(-3);
    expect(db[bank]).toBeGreaterThan(-12);
    expect(db[bank * 3]).toBeGreaterThan(-22);
    expect(db[bank * 0.8]).toBeLessThan(-15);
  });

  it("is a little brighter now that there is no MGU-H", () => {
    const top = (id: EngineId) => {
      const { spec } = ENGINES[id], sound = play(start(spec, 1), 4, () => flatOut(revsOn(spec, 11_400), { aboard: 0 }));
      // What is left after taking a softened copy away, against the whole.
      let soft = 0;
      const sharp = sound.map((v) => v - (soft += (v - soft) * 0.24));
      return loudness(sharp, 0.5) / loudness(sound, 0.5);
    };
    expect(top("v6-2026")).toBeGreaterThan(top("v6-hybrid") * 1.05);
  });
});

/** How loud it is, a hundred times a second. */
const beats = (sound: Float32Array, from = 0) => {
  const size = RATE / 100;
  return Array.from({ length: Math.floor(sound.length / size) - Math.ceil(from * 100) }, (_, i) => loudness(sound, from + i / 100, from + (i + 1) / 100));
};

describe.each(ENGINE_CHOICES.map(({ id, spec }) => [id, spec] as const))("the %s", (_, spec) => {
  it("goes quiet when the driver lifts, and never clips or breaks", () => {
    const { low, high } = spec.revs;
    const engine = start(spec, 3);
    const sound = play(engine, 4, (t) => {
      if (Math.abs(t % 0.4) < BLOCK / RATE) engine.shift(t % 0.8 < 0.4 ? 1 : -1);
      return flatOut(low + (high * 1.06 - low) * Math.abs(Math.sin(t * 3)), {
        throttle: t % 1 < 0.6 ? 1 : 0, brake: t % 1 < 0.6 ? 0 : 1, distance: 300 * Math.abs(Math.cos(t * 5)), aboard: t % 2 < 1 ? 1 : 0, behind: Math.sin(t * 9),
      });
    });
    expect(sound.every(Number.isFinite)).toBe(true);
    expect(sound.reduce((most, v) => Math.max(most, Math.abs(v)), 0)).toBeLessThan(1.6);

    const steady = play(start(spec, 3), 2, (t) => flatOut(high * 0.9, { throttle: t < 1 ? 1 : 0 }));
    expect(loudness(steady, 1.3, 2)).toBeLessThan(loudness(steady, 0.4, 1) * 0.6);
    // Neither lost next to the wind nor flattened by the limiter.
    expect(loudness(steady, 0.4, 1)).toBeGreaterThan(0.08);
    expect(loudness(steady, 0.4, 1)).toBeLessThan(0.25);
  });

  it("does not go round in a loop on a long straight", () => {
    const sound = play(start(spec, 4), 8, () => flatOut(spec.revs.high * 0.96));
    const loud = beats(sound, 0.2).map(Math.log), mean = loud.reduce((a, b) => a + b, 0) / loud.length;
    const off = loud.map((v) => v - mean), all = off.reduce((a, b) => a + b * b, 0);
    for (let lag = 8; lag < 250; lag += 1) {
      let same = 0;
      for (let i = lag; i < off.length; i += 1) same += off[i] * off[i - lag];
      // A loop would come back at one. A real engine is never the same twice.
      expect(same / all, `${lag * 10} ms`).toBeLessThan(0.45);
    }
  });

  it.each([3, 4])("is never interrupted: not by a gear, a camera, another car or another engine (the first %i)", (kinds) => {
    const engine = start(spec, 6), other = ENGINE_CHOICES.find((choice) => choice.spec.bank !== spec.bank)!.spec;
    let cut = 0;
    const sound = play(engine, 6, (t) => {
      const step = Math.floor(t * 5);
      if (step !== cut) {
        cut = step;
        if (step % kinds === 0) engine.shift(1);
        else if (step % kinds === 1) engine.jump();
        else if (step % kinds === 2) engine.jump(true);
        else engine.become(step % 8 === 3 ? other : spec, BANKS[(step % 8 === 3 ? other : spec).bank]);
      }
      return flatOut(spec.revs.high * (step % 2 ? 0.9 : 0.8), { distance: (step % 3) * 40 });
    });
    const loud = beats(sound, 0.6), usual = [...loud].sort((a, b) => a - b)[Math.floor(loud.length / 2)];
    expect(Math.min(...loud)).toBeGreaterThan(usual * 0.12);
    // Nor by a click: no sample is out of all proportion to the ones round it.
    // (Another engine is meant to sound different, which this cannot tell from one.)
    if (kinds > 3) return;
    const roughest = (heard: Float32Array) => {
      let rough = 0, worst = 0;
      for (let i = 2; i < heard.length; i += 1) {
        const bend = Math.abs(heard[i] - 2 * heard[i - 1] + heard[i - 2]);
        if (i > RATE * 0.6) worst = Math.max(worst, bend / rough);
        rough += (bend - rough) / 2000;
      }
      return worst;
    };
    const alone = play(start(spec, 6), 6, () => flatOut(spec.revs.high * 0.85));
    expect(roughest(sound)).toBeLessThan(roughest(alone) * 1.8);
  });

  it("drops in pitch as it goes by, by as much as the speed of sound says", () => {
    const rpm = spec.revs.high * 0.95, speed = 80;
    // Told where it is as often as the page tells it, not at every block.
    const place = (t: number) => (Math.floor(t * 60) / 60 - 1.5) * speed;
    const sound = play(start(spec, 5), 3, (t) => {
      const x = place(t), distance = Math.hypot(x, 6), behind = x / distance;
      return flatOut(rpm, { speed, aboard: 0, distance, behind, leaving: speed * behind });
    });
    const note = ((spec.cylinders / 4) * rpm) / 60;
    // Eighty metres a second towards you, and away: 343 / 263 and 343 / 423, less
    // a little for the angle.
    const heard = (from: number, ratio: number) => strength(sound, note * ratio, from) / Math.max(strength(sound, note, from), 1e-9);
    expect(heard(0.95, 1.28)).toBeGreaterThan(3);
    expect(heard(1.8, 0.82)).toBeGreaterThan(3);
    // And smoothly: a wobble at the page's own rate would put notes either side.
    const top = note * 1.28, main = strength(sound, top, 0.95);
    expect(strength(sound, top - 60, 0.95) / main).toBeLessThan(0.3);
  });
});

describe("the turbo of a 2026 car", () => {
  const { spec } = ENGINES["v6-2026"];
  /** A foot coming off, as the page passes it on: sixty times a second. */
  const lifting = (t: number, takes: number) => { const now = Math.floor(t * 60) / 60; return now < 1 ? 1 : Math.max(0, 1 - (now - 1) / takes); };

  // A seventh of a second is a foot. Half of one is a foot seen five times a second.
  it.each([0.02, 0.14, 0.3, 0.5])("lets go when the driver lifts over %f s, and only then", (takes) => {
    const engine = start(spec, 1);
    let most = 0, early = 0;
    play(engine, 1.6, (t) => {
      if (t < 1) early = Math.max(early, engine.release);
      else most = Math.max(most, engine.release);
      return flatOut(11_000, { throttle: lifting(t, takes) });
    });
    expect(early).toBe(0);
    expect(most).toBeGreaterThan(0.3);

    // Cutting to a car that is already braking is not a lift.
    const other = start(spec, 1);
    play(other, 1, () => flatOut(11_000));
    other.jump();
    let wrong = 0;
    play(other, 0.5, () => { wrong = Math.max(wrong, other.release); return flatOut(9000, { throttle: 0, brake: 1 }); });
    expect(wrong).toBe(0);
  });

  it.each([8000, 16_000, 22_050, 44_100, 96_000])("stays in hand at %i samples a second, as a headset in a call may ask for", (rate) => {
    for (const { spec: any } of ENGINE_CHOICES) {
      const engine = start(any, 2, rate), block = new Float32Array(BLOCK);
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

describe("what is coming", () => {
  const told = { at: 10, step: 0.025, rpm: [9000, 10_000, 11_000, 9500], throttle: [1, 1, 1, 0], brake: [0, 0, 0, 1], speed: [50, 51, 52, 53], gear: [4, 4, 5, 5] };
  it("is known between one word from the page and the next, and held if none comes", () => {
    const plan = new Plan(told), now: Partial<Doing> = {};
    expect(plan.read(10.0125, now)).toBe(4);
    expect(now.rpm).toBeCloseTo(9500);
    expect(plan.read(10.05, now)).toBe(5);
    expect(now.rpm).toBeCloseTo(11_000);
    for (const late of [10.075, 11, 60]) {
      expect(plan.read(late, now)).toBe(5);
      for (const [name, last] of [["rpm", 9500], ["throttle", 0], ["brake", 1], ["speed", 53]] as const) expect(now[name]).toBeCloseTo(last);
    }
    plan.read(9, now);
    expect(now.rpm).toBe(9000);
  });
});

/** The audio thread's half of it: messages in, blocks of sound out. */
interface Processor { engine: Engine & { rpm: number; spec: EngineSpec } | null; port: { onmessage(event: { data: object }): void }; process(inputs: unknown, outputs: Float32Array[][], parameters: { on: number[] }): boolean }
function thread() {
  let made: (new () => Processor) | null = null;
  const scope = {
    sampleRate: RATE, currentTime: 0,
    AudioWorkletProcessor: class { port = { onmessage: () => undefined }; },
    registerProcessor: (_: string, one: new () => Processor) => { made = one; },
  };
  // As a browser runs it: a script of its own, with these about it.
  new Function("scope", `with (scope) { ${readFileSync(join(PUBLIC, "engine.js"), "utf8")} }`)(scope);
  return { scope, start: () => new made!() };
}
const steady = (rpm: number, at = 0) => ({ at, step: 0.025, rpm: [rpm, rpm], throttle: [1, 1], brake: [0, 0], speed: [70, 70], gear: [7, 7] });
const HERE = { aboard: 1, behind: 1, distance: 0, leaving: 0, slow: 1 };
const block = (one: Processor) => { const out = new Float32Array(BLOCK); one.process(null, [[out]], { on: [1] }); return out; };

describe("on the audio thread", () => {
  it("starts whichever comes last: the recordings, the engine or the plan", () => {
    const told = [{ spec: ENGINES["v6-2026"].spec, seed: 3 }, { bank: "v6", sound: fileOf("v6") }, { plan: steady(11_000), place: HERE, jump: true }];
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const one = thread().start();
      order.slice(0, 2).forEach((i) => one.port.onmessage({ data: told[i] }));
      expect(block(one).every((v) => v === 0)).toBe(true);
      one.port.onmessage({ data: told[order[2]] });
      let loud = 0;
      for (let i = 0; i < 60; i += 1) loud = Math.max(loud, ...block(one).map(Math.abs));
      expect(loud, order.join()).toBeGreaterThan(0.1);
    }
  });

  it("goes on being the engine it was, at the revs it had, until another one's recordings are here", () => {
    const { start: make } = thread(), one = make(), two = make();
    for (const it of [one, two]) it.port.onmessage({ data: { spec: ENGINES["v6-2026"].spec, seed: 1, plan: steady(11_400), place: HERE, jump: true } });
    one.port.onmessage({ data: { bank: "v6", sound: fileOf("v6") } });
    for (let i = 0; i < 100; i += 1) [one, two].forEach(block);
    for (const it of [one, two]) it.port.onmessage({ data: { spec: ENGINES.v10.spec, seed: 1, plan: steady(11_400) } });
    for (let i = 0; i < 100; i += 1) [one, two].forEach(block);
    for (const it of [one, two]) expect(it.engine!.rpm).toBeCloseTo(11_400, -1);
    // One is told, and all have it.
    two.port.onmessage({ data: { bank: "v10", sound: fileOf("v10") } });
    for (let i = 0; i < 100; i += 1) [one, two].forEach(block);
    for (const it of [one, two]) expect(it.engine!.rpm).toBeCloseTo(revsOn(ENGINES.v10.spec, 11_400), -2);
  });

  it("changes gear once for each change, whenever the page happens to speak", () => {
    const payload = JSON.parse(readFileSync(join(PUBLIC, "2026", "6.json"), "utf8")) as GhostPayload;
    const player = new LapPlayer(payload.laps[0], payload.dt, payload.track.length_m, payload.gearRatios);
    const real: number[] = [];
    for (let t = 0.5, gear = player.gearAt(0.5); t < 40; t += 0.001) {
      if (player.gearAt(t) !== gear) real.push(Math.sign(player.gearAt(t) - gear));
      gear = player.gearAt(t);
    }
    for (const every of [0.05, 0.0533, 0.0667, 0.084]) {
      const { scope, start: make } = thread(), one = make(), heard: number[] = [];
      one.port.onmessage({ data: { bank: "v6", sound: fileOf("v6") } });
      one.port.onmessage({ data: { spec: ENGINES["v6-2026"].spec, seed: 1 } });
      // Only the changes are wanted, not forty seconds of sound.
      Object.assign(one.engine!, { shift: (way: number) => { heard.push(way); }, render: () => undefined });
      let next = 0;
      for (scope.currentTime = 0.5; scope.currentTime < 40; scope.currentTime += BLOCK / RATE) {
        if (scope.currentTime >= next) {
          const at = scope.currentTime, points = Array.from({ length: 20 }, (_, k) => player.sample(at + k * 0.025, {} as never));
          one.port.onmessage({ data: { place: HERE, plan: { at, step: 0.025, rpm: points.map((p) => p.rpm), throttle: points.map((p) => p.throttle / 100), brake: points.map(() => 0), speed: points.map((p) => p.speed / 3.6), gear: points.map((p) => p.gear) } } });
          next = at + every;
        }
        block(one);
      }
      expect(heard, `told every ${every} s`).toEqual(real);
    }
  });

  it("agrees with the page about how high each engine revs", () => {
    for (const { spec } of ENGINE_CHOICES) for (const rpm of [4200, 9000, 12_000, 12_700]) expect(revsThere(spec, rpm)).toBeCloseTo(revsOn(spec, rpm));
  });
});

describe("whose engine it is", () => {
  it("knows what each season's cars had", () => {
    expect([2026, 2025, 2014, 2013, 2006, 2005].map(engineOf)).toEqual(["v6-2026", "v6-hybrid", "v6-hybrid", "v8", "v8", "v10"]);
  });

  it("leaves a 2026 lap's own revs alone, and takes the others up their own scale", () => {
    expect(revsOn(ENGINES["v6-2026"].spec, 11_000)).toBeCloseTo(11_000);
    expect(revsOn(ENGINES["v6-hybrid"].spec, 11_000)).toBeCloseTo(11_000);
    expect(revsOn(ENGINES.v10.spec, 12_000)).toBeCloseTo(18_000);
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
