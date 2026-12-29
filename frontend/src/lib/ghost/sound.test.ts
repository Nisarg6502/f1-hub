import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GhostAudio } from "@/components/ghost/audio";
import { GhostRuntime } from "@/components/ghost/runtime";
import type { GhostPayload } from "./types";
import { seat } from "./voices";

const payload = JSON.parse(readFileSync(join(__dirname, "../../../public/ghost/2026/1.json"), "utf8")) as GhostPayload;

/** As much of a browser's audio as the page touches, remembering what it is told. */
class Param {
  value = 0;
  setValueAtTime(value: number) { this.value = value; }
  setTargetAtTime(value: number) { this.value = value; }
  exponentialRampToValueAtTime(value: number) { this.value = value; }
  cancelScheduledValues() {}
}
interface Plan { at: number; step: number; rpm: Float32Array; throttle: Float32Array; brake: Float32Array; speed: Float32Array; gear: Uint8Array }
interface Place { aboard: number; behind: number; distance: number; leaving: number; slow: number }
interface Message { spec?: unknown; seed?: number; jump?: boolean; stop?: boolean; plan?: Plan; place?: Place; bank?: string }
const engines: FakeEngine[] = [];
class FakeEngine {
  readonly parameters = new Map([["on", new Param()]]);
  readonly told: Message[] = [];
  readonly port = { postMessage: (message: Message) => { this.told.push(message); } };
  constructor() { engines.push(this); }
  connect<T>(to: T) { return to; }
  disconnect() {}
  get on() { return this.parameters.get("on")!.value; }
  get place() { return this.told.findLast(({ place }) => place)!.place!; }
  get plan() { return this.told.findLast(({ plan }) => plan)!.plan!; }
}
const node = () => new Proxy({}, {
  get: (kept: Record<string, unknown>, key: string) => (kept[key] ??= key === "connect" ? <T>(to: T) => to : ["start", "stop", "disconnect"].includes(key) ? () => undefined : new Param()),
  set: (kept: Record<string, unknown>, key: string, value) => { kept[key] = value; return true; },
});
let reachable = true;
let clock = 0;
let fetched: string[] = [];
/** Chrome's own habit: an address that failed once fails for good. */
let refused = new Set<string>();
class FakeContext {
  state = "running"; get currentTime() { return clock; } sampleRate = 8000; destination = {};
  audioWorklet = { addModule: async (url: string) => {
    if (!reachable) refused.add(url);
    if (refused.has(url)) throw new Error("offline");
  } };
  createBuffer(_: number, length: number) { const data = new Float32Array(length); return { getChannelData: () => data }; }
  createGain = node; createBiquadFilter = node; createStereoPanner = node; createConvolver = node; createBufferSource = node; createDynamicsCompressor = node; createOscillator = node;
  async resume() {}
  async close() {}
}

beforeEach(() => {
  engines.length = 0;
  reachable = true;
  clock = 0;
  fetched = [];
  vi.stubGlobal("fetch", async (url: string) => {
    fetched.push(url);
    return { ok: reachable, status: reachable ? 200 : 503, arrayBuffer: async () => new ArrayBuffer(200_000) };
  });
  refused = new Set();
  vi.stubGlobal("window", { AudioContext: FakeContext, matchMedia: () => ({ matches: false }) });
  vi.stubGlobal("AudioWorkletNode", FakeEngine);
});
afterEach(() => { vi.unstubAllGlobals(); });

/** The page, without a screen: cameras stand beside the road and hand over every few seconds. */
async function page() {
  const runtime = new GhostRuntime(payload), audio = new GhostAudio();
  audio.start();
  await new Promise((done) => { setTimeout(done, 0); });
  runtime.watch({ from: 1 });
  let post = -1;
  const frame = (after?: () => void, took = 1 / 60) => {
    clock += took;
    runtime.tick(took);
    const next = Math.floor(runtime.t / 5);
    if (next !== post) {
      post = next;
      const at = runtime.road.pose(runtime.pole.player.distanceAt(next * 5 + 2.5), 9, { ...runtime.road.pose(0, 0, {} as never) });
      Object.assign(runtime.view, { x: at.x, y: at.y + 2, z: at.z, cut: true });
    }
    audio.update(runtime, took);
    after?.();
  };
  return { runtime, audio, frame };
}

describe("the page's sound", () => {
  it("knows how fast a car is going from the moment it cuts to it", async () => {
    const { runtime, frame } = await page();
    const heard = engines.map(() => 0);
    let checked = 0;
    while (runtime.t < 60) {
      frame(() => engines.forEach((engine, i) => {
        const fresh = engine.told.slice(heard[i]).some(({ jump }) => jump);
        heard[i] = engine.told.length;
        if (!fresh || engine.place.distance < 40) return;
        // Beside the road and far enough off, it comes or goes at nearly its own speed.
        const expected = engine.plan.speed[0] * engine.place.behind;
        expect(Math.abs(engine.place.leaving - expected)).toBeLessThan(4);
        checked += 1;
      }));
    }
    expect(checked).toBeGreaterThan(15);
  });

  it("leaves each car with the engine it has", async () => {
    const { runtime, frame } = await page();
    while (runtime.t < 60) frame();
    expect(engines).toHaveLength(3);
    for (const { told } of engines) expect(told.filter(({ spec }) => spec)).toHaveLength(1);
    expect(engines.some(({ told }) => told.some(({ plan }) => plan && plan.gear[19] > plan.gear[0]))).toBe(true);
  });

  it("changes every engine when another is chosen, without cutting", async () => {
    const { runtime, frame } = await page();
    while (runtime.t < 3) frame();
    const before = engines.map(({ told }) => told.length);
    runtime.set({ engine: "v10" });
    frame();
    engines.forEach(({ told }, i) => {
      const [message, ...more] = told.slice(before[i]).filter(({ bank }) => !bank);
      expect(more).toEqual([]);
      expect(message.spec).toBeTruthy();
      expect(message.jump).toBeUndefined();
    });
  });

  it("keeps up while the timeline is dragged a jump at a time, as it is with reduced motion", async () => {
    const { runtime, frame } = await page();
    while (runtime.t < 3) frame();
    const heard = new Set<number>();
    for (let i = 0; i < 60; i += 1) {
      runtime.seek(10 + i * 0.4);
      frame(() => { heard.add(Math.round(engines[0].plan.rpm[0])); });
    }
    expect(heard.size).toBeGreaterThan(40);
  });

  it("rests while it is muted or paused, and comes back", async () => {
    const { runtime, audio, frame } = await page();
    while (runtime.t < 3) frame();
    expect(engines.map((engine) => engine.on)).toEqual([1, 1, 1]);
    audio.setMuted(true);
    frame();
    expect(engines.map((engine) => engine.on)).toEqual([0, 0, 0]);
    audio.setMuted(false);
    frame(); frame(); frame();
    expect(engines.map((engine) => engine.on)).toEqual([1, 1, 1]);
    runtime.set({ playing: false });
    frame();
    expect(engines.map((engine) => engine.on)).toEqual([0, 0, 0]);
  });

  it("tells an engine what is coming, and is right about it however unevenly the pictures arrive", async () => {
    const { runtime, frame } = await page();
    const took = [7, 50, 14, 33, 80, 17, 21, 45];
    let worst = 0, checked = 0;
    for (let i = 0; runtime.t < 40; i += 1) {
      // What the engine will be playing when the next word comes, against what the lap says then.
      const { plan } = i > 20 ? engines[0] : { plan: null };
      frame(undefined, took[i % took.length] / 1000);
      if (!plan) continue;
      const f = Math.min(plan.rpm.length - 1.001, (clock - plan.at) / plan.step), k = Math.floor(f);
      const player = runtime.hero.player;
      if (player.gearAt(runtime.t - 0.15) !== player.gearAt(runtime.t + 0.15)) continue;
      worst = Math.max(worst, Math.abs(plan.rpm[k] + (plan.rpm[k + 1] - plan.rpm[k]) * (f - k) - player.rpmAt(runtime.t)));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(300);
    // Half a semitone at these revs is 330.
    expect(worst).toBeLessThan(300);
  });

  it("fetches an engine's recordings once, when it is wanted, and asks again if they do not come", async () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      const { runtime, frame } = await page();
      const rest = async () => { frame(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); };
      for (let i = 0; i < 5; i += 1) await rest();
      expect(fetched).toEqual([expect.stringContaining("/engines/v6.bin")]);
      runtime.set({ engine: "v6-hybrid" });
      await rest();
      expect(fetched).toHaveLength(1);
      reachable = false;
      runtime.set({ engine: "v10" });
      for (let i = 0; i < 5; i += 1) await rest();
      expect(fetched).toHaveLength(2);
      reachable = true;
      vi.advanceTimersByTime(5000);
      for (let i = 0; i < 5; i += 1) await rest();
      expect(fetched).toHaveLength(3);
      expect(engines[0].told.filter(({ bank }) => bank).map(({ bank }) => bank)).toEqual(["v6", "v10"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for the engines again if they could not be had the first time", async () => {
    reachable = false;
    const { audio } = await page();
    expect(engines).toHaveLength(0);
    reachable = true;
    audio.start();
    audio.start();
    await new Promise((done) => { setTimeout(done, 0); });
    expect(engines).toHaveLength(3);
  });
});

describe("who is heard", () => {
  const cars = (...away: number[]) => away.map((d, i) => ({ id: "ABCDEF"[i], away: d }));
  it("always hears the car being watched, and then the nearest", () => {
    expect(seat(cars(900, 50, 10, 400), [null, null, null])).toEqual(["A", "C", "B"]);
    expect(seat(cars(900), [null, null, null])).toEqual(["A", null, null]);
    expect(seat([], ["A", null])).toEqual([null, null]);
  });
  it("does not swap two cars round because they changed places", () => {
    expect(seat(cars(0, 50, 10), ["A", "B", "C"])).toEqual(["A", "B", "C"]);
    expect(seat(cars(0, 10, 50), ["C", "A", "B"])).toEqual(["C", "A", "B"]);
  });
  it("gives a seat up only to somebody clearly nearer", () => {
    expect(seat(cars(0, 100, 100, 80), ["A", "B", "C"])).toEqual(["A", "B", "C"]);
    expect(seat(cars(0, 90, 100, 20), ["A", "B", "C"])).toEqual(["A", "B", "D"]);
  });
});
