/**
 * The sound of the lap, made from its telemetry.
 *
 * Each car has an engine of its own running on the audio thread
 * (`public/ghost/engine.js`), which plays recordings of real ones at the real rpm
 * on the real throttle. This file puts them where the cars are, and puts walls
 * round them.
 *
 * Browsers only allow sound after a click, so nothing is created until `start`.
 */

import { isRaining } from "@/lib/ghost/conditions";
import { ENGINES, type BankId } from "@/lib/ghost/engines";
import { emptySample } from "@/lib/ghost/lap";
import { STREET_CIRCUITS } from "@/lib/ghost/road";
import { seat } from "@/lib/ghost/voices";
import type { Actor, GhostRuntime } from "./runtime";

/** Change the number with the file, or a browser that has the old one keeps it. */
const ENGINE_URL = "/ghost/engine.js?v=2";
const bankUrl = (bank: BankId) => `/ghost/engines/${bank}.bin?v=1`;
/** Overall level. Set by measuring the output: on board at full throttle peaks near 0.7. */
const MASTER = 0.8;
/**
 * How much of the car being watched is always heard. The far camera has nobody
 * standing beside it: on television, there is another microphone where the car is.
 */
const FOLLOWED = 0.55;
/** How far ahead an engine is told what is coming, in steps of this many seconds, and how often. */
const PLAN_STEP = 0.025, PLAN_POINTS = 20, PLAN_EVERY = 0.05;
/** Seconds before asking again for recordings that did not come. */
const AGAIN = 4;
/** They are all bigger than this. Anything less is a page saying sorry. */
const BANK_BYTES = 100_000;
/** Everything that is not an engine: the wind, the rain, the tyres and the bleeps. */
const REST = 0.2;

function noise(context: BaseAudioContext, seconds: number): AudioBuffer {
  const buffer = context.createBuffer(1, Math.floor(context.sampleRate * seconds), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  return buffer;
}

/** What hard walls do to a click: a few slaps, then a wash that gets duller as it dies. */
function walls(context: BaseAudioContext, seconds: number, slaps: readonly number[]): AudioBuffer {
  const { sampleRate } = context;
  const count = Math.floor(seconds * sampleRate);
  const buffer = context.createBuffer(2, count, sampleRate);
  for (let side = 0; side < 2; side += 1) {
    const data = buffer.getChannelData(side);
    let soft = 0;
    for (let i = 0; i < count; i += 1) {
      const u = i / count;
      soft += (Math.random() * 2 - 1 - soft) * (0.75 - 0.6 * u);
      data[i] = soft * Math.exp(-6.2 * u) * Math.min(1, i / (sampleRate * 0.012)) * 0.5;
    }
    slaps.forEach((ms, k) => {
      const at = Math.floor(((ms + side * 1.7) / 1000) * sampleRate);
      if (at < count) data[at] += (k % 2 ? -1 : 1) * 0.8 * 0.72 ** k;
    });
  }
  return buffer;
}

/** The same engine is never quite the same twice, but a car keeps the one it has. */
const seedOf = (id: string) => Array.from(id).reduce((sum, letter) => (sum * 31 + letter.charCodeAt(0)) % 9973, 7);

/** What an engine is told about where it is being heard from. */
interface Place { aboard: number; behind: number; distance: number; leaving: number; slow: number }

const ahead = emptySample();

/** One car. */
class Voice {
  readonly node: AudioWorkletNode;
  private readonly tone: BiquadFilterNode;
  private readonly level: GainNode;
  private readonly pan: StereoPannerNode;
  /** Whose engine it is, or nobody's. */
  id: string | null = null;
  /** Which engine, in whose car, the audio thread has been told to be. */
  private told = "";
  /** It is about to be somewhere else. */
  private fresh = true;
  private quiet = true;
  private distance = -1;
  /** When it was last told what is coming, by the audio's clock. */
  private planned = -1;

  constructor(private readonly context: AudioContext, out: AudioNode) {
    this.node = new AudioWorkletNode(context, "ghost-engine", { numberOfInputs: 0, outputChannelCount: [1] });
    this.tone = context.createBiquadFilter();
    this.tone.type = "lowpass";
    this.tone.Q.value = 0.4;
    this.level = context.createGain();
    this.level.gain.value = 0;
    this.pan = context.createStereoPanner();
    this.node.connect(this.tone).connect(this.level).connect(this.pan).connect(out);
  }

  /** The view has jumped: it is somewhere else now, not on its way there. */
  jump() {
    this.distance = -1;
    this.fresh = true;
  }

  silence() {
    if (this.quiet) return;
    this.quiet = true;
    this.jump();
    this.id = null;
    this.level.gain.setTargetAtTime(0, this.context.currentTime, 0.05);
    // Once it has faded, it need not run at all.
    this.on.setTargetAtTime(0, this.context.currentTime + 0.2, 0.05);
  }

  stop() {
    this.node.port.postMessage({ stop: true });
    this.node.disconnect();
  }

  private get on(): AudioParam {
    return this.node.parameters.get("on")!;
  }

  /**
   * What the car does next. A replay is known in advance, so the engine is told
   * before it happens, and a page that stops to think for a moment is not heard
   * to. Nobody knows what a driver will do: then it is only what is so now.
   */
  private plan(actor: Actor, runtime: GhostRuntime, lap: number | null, now: number) {
    const count = lap === null ? 2 : PLAN_POINTS;
    const plan = {
      at: now, step: PLAN_STEP,
      rpm: new Float32Array(count), throttle: new Float32Array(count), brake: new Float32Array(count),
      speed: new Float32Array(count), gear: new Uint8Array(count),
    };
    for (let k = 0; k < count; k += 1) {
      const sample = lap === null ? actor.sample : actor.player.sample(lap + k * PLAN_STEP * runtime.pace, ahead);
      // The car's own. Which engine is playing them only the audio thread knows:
      // another one may still be on its way.
      plan.rpm[k] = sample.rpm;
      plan.throttle[k] = sample.throttle / 100;
      plan.brake[k] = sample.braking ? 1 : 0;
      plan.speed[k] = sample.speed / 3.6;
      plan.gear[k] = sample.gear;
    }
    return plan;
  }

  /** `lap` is where the lap is at this moment of the audio's clock, if it is going on by itself. */
  update(actor: Actor, runtime: GhostRuntime, dt: number, loudness: number, lap: number | null) {
    const { frame } = actor;
    const { view } = runtime;
    const { engine } = runtime.state;
    const now = this.context.currentTime;
    if (actor.id !== this.id) {
      this.jump();
      this.id = actor.id;
    }
    const dx = frame.x - view.x, dy = frame.y - view.y, dz = frame.z - view.z;
    const distance = Math.hypot(dx, dy, dz);
    // One look does not say how fast it is going, and an engine that starts off
    // thinking it is standing still swoops to the right note.
    const tell = `${engine} ${actor.id}`;
    const other = tell !== this.told;
    if (this.distance < 0 || dt <= 0) {
      this.distance = distance;
      // The revs are known already, though, and while the lap is being dragged
      // along there is a first look every time.
      if (!other) this.node.port.postMessage({ plan: this.plan(actor, runtime, lap, now) });
      return;
    }
    const leaving = (distance - this.distance) / dt;
    this.distance = distance;

    const hero = actor === runtime.hero;
    // The exhaust points backwards, so it is loudest once the car has gone by.
    const behind = distance > 0.5 ? (dx * frame.fx + dy * frame.fy + dz * frame.fz) / distance : 1;
    const aboard = hero && view.close ? Math.max(0.25, Math.min(1, 1 - (distance - 1.5) / 11)) : 0;
    const place: Place = { aboard, behind, distance, leaving, slow: runtime.pace };
    const { fresh } = this;
    const due = fresh || other || lap === null || now - this.planned >= PLAN_EVERY || now < this.planned;
    if (due) this.planned = now;
    this.node.port.postMessage({
      place,
      ...(due ? { plan: this.plan(actor, runtime, lap, now) } : {}),
      ...(other ? { spec: ENGINES[engine].spec, seed: seedOf(actor.team + actor.id) } : {}),
      ...(fresh ? { jump: true } : {}),
    });
    this.told = tell;
    this.fresh = false;
    if (this.quiet) {
      this.on.cancelScheduledValues(now);
      this.on.setValueAtTime(1, now);
      this.quiet = false;
    }

    // Air takes the top off things a long way away.
    const top = 16_000 / (1 + (distance / 95) ** 1.2);
    this.tone.frequency.setTargetAtTime(hero ? Math.max(5000, top) : top, now, 0.05);
    const near = 1 / (1 + (distance / 26) ** 1.35);
    this.level.gain.setTargetAtTime((hero ? FOLLOWED + (1 - FOLLOWED) * near : near) * loudness, now, 0.03);
    const side = distance > 0.5 ? (dx * view.rx + dz * view.rz) / distance : 0;
    // Sitting in the car there is no left or right to hear.
    this.pan.pan.setTargetAtTime(Math.max(-0.85, Math.min(0.85, side * Math.min(1, distance / 12))), now, 0.04);
  }
}

export class GhostAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private voices: Voice[] = [];
  /** Where the cars go, before the walls and the volume. */
  private cars: GainNode | null = null;
  private rest: GainNode | null = null;
  private tunnel: GainNode | null = null;
  private street: GainNode | null = null;
  private wind: { filter: BiquadFilterNode; gain: GainNode } | null = null;
  private rain: { filter: BiquadFilterNode; gain: GainNode } | null = null;
  private limiter: DynamicsCompressorNode | null = null;
  /** Where a recording listens. One is enough for as many as are made. */
  private tape: MediaStreamAudioDestinationNode | null = null;
  private tyres: { filter: BiquadFilterNode; gain: GainNode } | null = null;
  private hiss: AudioBuffer | null = null;
  private cut = -1;
  private clock = 0;
  private muted = false;
  private building = false;
  private tries = 0;
  /** Recordings that are here, or on their way. */
  private readonly banks = new Set<BankId>();
  private askAgain = 0;
  /** Where the lap was when the audio's clock said nothing had been played, and at what pace that was true. */
  private origin: number | null = null;
  private paced = 1;

  /** Call from a click. Safe to call again. */
  start() {
    if (!this.context) {
      const Context =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Context) return;
      const context = new Context();
      this.context = context;
      const limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -14;
      limiter.ratio.value = 6;
      this.master = context.createGain();
      this.master.gain.value = 0;
      this.master.connect(limiter).connect(context.destination);
      this.hiss = noise(context, 2);
      this.rest = context.createGain();
      this.rest.gain.value = REST;
      this.rest.connect(this.master);
      this.cars = context.createGain();
      this.cars.connect(this.master);
      this.tunnel = this.room(walls(context, 1.7, [11, 19, 31, 47]));
      this.street = this.room(walls(context, 0.5, [23, 41, 68]));
      this.wind = this.air("bandpass", 700, 0.5);
      this.tyres = this.air("bandpass", 1150, 3.5);
      this.rain = this.air("highpass", 2600, 0.3);
      this.limiter = limiter;
    }
    void this.build(this.context);
    void this.context.resume();
    this.setMuted(this.muted);
  }

  /** The engines have to be fetched, once. Until they are here there is only the wind. */
  private async build(context: AudioContext) {
    if (this.building || this.voices.length) return;
    this.building = true;
    try {
      // A browser that could not fetch it once will not try that address again.
      await context.audioWorklet.addModule(this.tries > 0 ? `${ENGINE_URL}&try=${this.tries}` : ENGINE_URL);
      // A phone has less to spare for it.
      const most = window.matchMedia("(pointer: coarse)").matches ? 2 : 3;
      if (this.context === context) this.voices = Array.from({ length: most }, () => new Voice(context, this.cars!));
    } catch {
      // The connection dropped, or a browser without them. The laps are the same
      // without the sound, and the next press of a button asks again.
      this.tries += 1;
    }
    this.building = false;
  }

  /** Have the recordings of this engine sent to the audio thread, if they have not been. */
  private async bring(bank: BankId) {
    if (this.banks.has(bank) || !this.voices.length || performance.now() < this.askAgain) return;
    const { voices } = this;
    this.banks.add(bank);
    try {
      const answer = await fetch(bankUrl(bank));
      if (!answer.ok) throw new Error(String(answer.status));
      const sound = await answer.arrayBuffer();
      if (sound.byteLength < BANK_BYTES) throw new Error("not a recording");
      // Any one of them will do: they share what they are given.
      if (voices === this.voices) voices[0]?.node.port.postMessage({ bank, sound }, [sound]);
    } catch {
      this.banks.delete(bank);
      this.askAgain = performance.now() + AGAIN * 1000;
    }
  }

  /**
   * Where the lap is, by the audio's clock.
   *
   * The page's own idea of it moves a frame at a time, and frames are uneven. The
   * two run at the same rate, so what lies between them is only ever nudged.
   */
  private lapNow(runtime: GhostRuntime, now: number): number | null {
    if (runtime.winding) {
      this.origin = null;
      return null;
    }
    const seen = runtime.clock - now * runtime.pace;
    if (this.origin === null || this.paced !== runtime.pace || Math.abs(seen - this.origin) > 0.12) this.origin = seen;
    else this.origin += (seen - this.origin) * 0.15;
    this.paced = runtime.pace;
    return this.origin + now * runtime.pace;
  }

  /** Somewhere for the cars to echo. Returns how much of it there is. */
  private room(shape: AudioBuffer): GainNode {
    const context = this.context!;
    const echo = context.createConvolver();
    echo.normalize = true;
    echo.buffer = shape;
    const amount = context.createGain();
    amount.gain.value = 0;
    this.cars!.connect(amount).connect(echo).connect(this.master!);
    return amount;
  }

  private air(type: BiquadFilterType, frequency: number, q: number) {
    const context = this.context!;
    const source = context.createBufferSource();
    source.buffer = this.hiss;
    source.loop = true;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = frequency;
    filter.Q.value = q;
    const gain = context.createGain();
    gain.gain.value = 0;
    source.connect(filter).connect(gain).connect(this.rest!);
    source.start();
    return { filter, gain };
  }

  /** The sound as it is now, for a recording. */
  track(): MediaStreamTrack | null {
    if (!this.context || !this.limiter) return null;
    if (!this.tape) {
      this.tape = this.context.createMediaStreamDestination();
      this.limiter.connect(this.tape);
    }
    return this.tape.stream.getAudioTracks()[0] ?? null;
  }

  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.context) this.master!.gain.setTargetAtTime(muted ? 0 : MASTER, this.context.currentTime, 0.04);
  }

  /** Stop everything while the page is in the background. */
  suspend() {
    void this.context?.suspend();
  }

  resume() {
    if (this.context) void this.context.resume();
  }

  dispose() {
    this.voices.forEach((voice) => voice.stop());
    void this.context?.close();
    this.context = null;
    this.tape = null;
    this.voices = [];
    this.banks.clear();
  }

  /** The dry click of a start light coming on. */
  lamp() {
    this.blip(520, 0.05, 0.1);
  }

  /** Purple, green or slower at a sector line. */
  split(good: boolean) {
    this.blip(good ? 1180 : 660, 0.12, 0.09);
  }

  private blip(frequency: number, seconds: number, volume: number) {
    if (!this.context || this.muted) return;
    const now = this.context.currentTime;
    const osc = this.context.createOscillator();
    const gain = this.context.createGain();
    osc.frequency.value = frequency;
    osc.type = "triangle";
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0005, now + seconds);
    osc.connect(gain).connect(this.rest!);
    osc.start(now);
    osc.stop(now + seconds + 0.02);
  }

  /** Touching the barrier. */
  thud(speed: number) {
    if (!this.context || this.muted || !this.hiss) return;
    const now = this.context.currentTime;
    const source = this.context.createBufferSource();
    source.buffer = this.hiss;
    const filter = this.context.createBiquadFilter();
    filter.type = "lowpass";
    filter.frequency.setValueAtTime(900, now);
    filter.frequency.exponentialRampToValueAtTime(70, now + 0.3);
    const gain = this.context.createGain();
    gain.gain.setValueAtTime(Math.min(1.4, 0.25 + speed / 22), now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);
    source.connect(filter).connect(gain).connect(this.rest!);
    source.start(now, Math.random());
    source.stop(now + 0.45);
  }

  update(runtime: GhostRuntime, elapsed: number) {
    if (!this.context || this.context.state !== "running") return;
    // Sixty updates a second is plenty, whatever the screen runs at.
    this.clock += elapsed;
    if (this.clock < 1 / 90) return;
    const dt = this.clock;
    this.clock = 0;

    const now = this.context.currentTime;
    if (runtime.takeCut() || runtime.cut !== this.cut) {
      this.cut = runtime.cut;
      this.voices.forEach((voice) => voice.jump());
    }
    const { state } = runtime;
    if (!state.playing || state.mode === "intro" || this.muted) {
      this.voices.forEach((voice) => voice.silence());
      this.origin = null;
      this.wind!.gain.gain.setTargetAtTime(0, now, 0.05);
      this.tyres!.gain.gain.setTargetAtTime(0, now, 0.05);
      this.rain!.gain.gain.setTargetAtTime(0, now, 0.05);
      return;
    }
    void this.bring(ENGINES[state.engine].spec.bank);
    const lap = this.lapNow(runtime, now);
    const hero = runtime.hero;
    const { view } = runtime;
    const away = (actor: Actor) =>
      (actor.frame.x - view.x) ** 2 + (actor.frame.y - view.y) ** 2 + (actor.frame.z - view.z) ** 2;
    const cars = runtime.onTrack();
    const map = state.camera === "map" ? 0.3 : 1;
    const seats = seat(cars.map((actor) => ({ id: actor.id, away: away(actor) })), this.voices.map(({ id }) => id));
    this.voices.forEach((voice, k) => {
      const actor = cars.find(({ id }) => id === seats[k]);
      if (actor) voice.update(actor, runtime, dt, actor === hero ? map : 0.5 * map, actor === runtime.you && runtime.car ? null : lap);
      else voice.silence();
    });

    // In a tunnel it all comes back at you.
    this.tunnel!.gain.setTargetAtTime(0.9 * runtime.cover * map, now, 0.12);
    this.street!.gain.setTargetAtTime((STREET_CIRCUITS.has(runtime.payload.circuitId) ? 0.24 : 0.07) * (1 - runtime.cover) * map, now, 0.12);

    const riding = view.close ? 1 : 0.16;
    const rush = Math.min(1, hero.sample.speed / 330);
    this.wind!.filter.frequency.setTargetAtTime(420 + rush * 1500, now, 0.08);
    this.wind!.gain.gain.setTargetAtTime(rush * rush * 0.26 * riding * map, now, 0.08);

    const wet = isRaining(runtime.conditions, state.weather) ? 1 : 0;
    // Rain on the helmet, and the hiss of the tyres through it going past.
    const hiss = 0.016 + rush * (view.close ? 0.10 : 0.075 / (1 + away(hero) / 900));
    this.rain!.gain.gain.setTargetAtTime(wet * hiss * map, now, 0.12);

    const car = runtime.car;
    const slide = car ? Math.max(0, car.load - 0.94) * 1.4 : 0;
    const dirt = car?.onGrass ? Math.min(1, car.speed / 25) : 0;
    this.tyres!.filter.frequency.setTargetAtTime(dirt ? 170 : 1150, now, 0.03);
    this.tyres!.gain.gain.setTargetAtTime(Math.min(0.5, dirt * 0.5 + Math.min(0.13, slide)), now, 0.04);
  }
}
