/**
 * The sound of the lap, made from its telemetry.
 *
 * Nothing here is a recording. A V6 fires three times per turn of the crank, so
 * the note is rpm / 20 in hertz, and the rpm and throttle are the real ones. A
 * 90-degree V6 fires unevenly, which puts energy at half that frequency too;
 * leave it out and it sounds like a synthesiser.
 *
 * Browsers only allow sound after a click, so nothing is created until `start`.
 */

import { isRaining } from "@/lib/ghost/conditions";
import type { Actor, GhostRuntime } from "./runtime";

const SPEED_OF_SOUND = 340;
/** Strength of each harmonic of rpm / 40. The even ones are the firing note. */
/** Overall level. Set by measuring the output: onboard at full throttle peaks near 0.6. */
const MASTER = 0.24;
const HARMONICS = [0, 0.42, 1, 0.34, 0.72, 0.2, 0.46, 0.13, 0.32, 0.09, 0.2, 0.06, 0.14, 0.04, 0.09, 0.03, 0.06];

function noise(context: BaseAudioContext, seconds: number): AudioBuffer {
  const buffer = context.createBuffer(1, Math.floor(context.sampleRate * seconds), context.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  return buffer;
}

function grit(): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(1024);
  for (let i = 0; i < curve.length; i += 1) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    // Slightly lopsided, so even harmonics appear along with the odd ones.
    curve[i] = Math.tanh(2.6 * x + 0.28 * x * x);
  }
  return curve;
}

/** One car. */
class Voice {
  private readonly engine: OscillatorNode[];
  private readonly drive: GainNode;
  private readonly tone: BiquadFilterNode;
  private readonly body: BiquadFilterNode;
  private readonly crackle: GainNode;
  private readonly level: GainNode;
  private readonly pan: StereoPannerNode;
  private distance = -1;
  private closing = 0;
  private gear = 0;
  private lift = 0;

  constructor(private readonly context: AudioContext, wave: PeriodicWave, hiss: AudioBuffer, out: AudioNode) {
    this.drive = context.createGain();
    const shaper = context.createWaveShaper();
    shaper.curve = grit();
    shaper.oversample = "2x";
    this.body = context.createBiquadFilter();
    this.body.type = "peaking";
    this.body.frequency.value = 420;
    this.body.Q.value = 0.8;
    this.body.gain.value = 5;
    this.tone = context.createBiquadFilter();
    this.tone.type = "lowpass";
    this.tone.Q.value = 0.7;
    this.level = context.createGain();
    this.level.gain.value = 0;
    this.pan = context.createStereoPanner();
    this.engine = [0, 9, -7].map((cents) => {
      const osc = context.createOscillator();
      osc.setPeriodicWave(wave);
      osc.detune.value = cents;
      osc.connect(this.drive);
      osc.start();
      return osc;
    });
    this.drive.connect(shaper).connect(this.body).connect(this.tone).connect(this.level);

    const burst = context.createBufferSource();
    burst.buffer = hiss;
    burst.loop = true;
    const band = context.createBiquadFilter();
    band.type = "bandpass";
    band.frequency.value = 760;
    band.Q.value = 0.9;
    this.crackle = context.createGain();
    this.crackle.gain.value = 0;
    burst.connect(band).connect(this.crackle).connect(this.level);
    burst.start(0, Math.random());
    this.level.connect(this.pan).connect(out);
  }

  /** Forget where the car was, after a cut. */
  jump() {
    this.distance = -1;
    this.closing = 0;
  }

  silence() {
    this.level.gain.setTargetAtTime(0, this.context.currentTime, 0.05);
  }

  update(actor: Actor, runtime: GhostRuntime, dt: number, loudness: number) {
    const { sample, frame } = actor;
    const { view } = runtime;
    const rate = runtime.pace;
    const now = this.context.currentTime;
    const dx = frame.x - view.x, dy = frame.y - view.y, dz = frame.z - view.z;
    const distance = Math.hypot(dx, dy, dz);
    if (this.distance >= 0 && dt > 0) {
      const speed = Math.max(-105, Math.min(105, (distance - this.distance) / dt));
      this.closing += (speed - this.closing) * Math.min(1, dt * 12);
    }
    this.distance = distance;

    const throttle = sample.throttle / 100;
    // A shift is a few hundredths of silence in the drive, then the lower note.
    if (sample.gear !== this.gear) {
      if (sample.gear > this.gear && this.gear > 0) this.lift = 0.045;
      this.gear = sample.gear;
    }
    this.lift = Math.max(0, this.lift - dt);
    const cut = this.lift > 0 ? 0.35 : 1;

    const doppler = SPEED_OF_SOUND / (SPEED_OF_SOUND + this.closing);
    const pitch = Math.max(20, (sample.rpm / 40) * doppler * rate);
    const flutter = 1 + (Math.random() - 0.5) * 0.006;
    for (const osc of this.engine) osc.frequency.setTargetAtTime(pitch * flutter, now, 0.014);

    this.drive.gain.setTargetAtTime((0.2 + 0.5 * throttle) * cut, now, 0.018);
    const open = (700 + 5200 * throttle * throttle + sample.rpm * 0.16) / (1 + distance / 170);
    this.tone.frequency.setTargetAtTime(Math.min(15_000, open), now, 0.03);
    const overrun = throttle < 0.12 && sample.rpm > 7600 && Math.random() < 0.2 ? 0.5 + Math.random() * 0.7 : 0;
    this.crackle.gain.setTargetAtTime(overrun, now, 0.006);

    const near = 1 / (1 + (distance / 26) ** 1.35);
    this.level.gain.setTargetAtTime(near * loudness * (0.55 + 0.45 * throttle), now, 0.03);
    const side = distance > 0.5 ? (dx * view.rx + dz * view.rz) / distance : 0;
    // Sitting in the car there is no left or right to hear.
    this.pan.pan.setTargetAtTime(Math.max(-0.85, Math.min(0.85, side * Math.min(1, distance / 12))), now, 0.04);
  }
}

export class GhostAudio {
  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private voices: Voice[] = [];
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
      const wave = context.createPeriodicWave(new Float32Array(HARMONICS.length), Float32Array.from(HARMONICS));
      this.voices = [0, 1, 2].map(() => new Voice(context, wave, this.hiss!, this.master!));
      this.wind = this.air("bandpass", 700, 0.5);
      this.tyres = this.air("bandpass", 1150, 3.5);
      this.rain = this.air("highpass", 2600, 0.3);
      this.limiter = limiter;
    }
    void this.context.resume();
    this.setMuted(this.muted);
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
    source.connect(filter).connect(gain).connect(this.master!);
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
    void this.context?.close();
    this.context = null;
    this.tape = null;
    this.voices = [];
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
    osc.connect(gain).connect(this.master!);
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
    source.connect(filter).connect(gain).connect(this.master!);
    source.start(now, Math.random());
    source.stop(now + 0.45);
  }

  update(runtime: GhostRuntime, elapsed: number) {
    if (!this.context || this.context.state !== "running") return;
    // Sixty updates a second is plenty, whatever the screen runs at.
    this.clock += elapsed;
    if (this.clock < 1 / 65) return;
    const dt = this.clock;
    this.clock = 0;

    const now = this.context.currentTime;
    if (runtime.takeCut() || runtime.cut !== this.cut) {
      this.cut = runtime.cut;
      this.voices.forEach((voice) => voice.jump());
    }
    const { state } = runtime;
    if (!state.playing || state.mode === "intro") {
      this.voices.forEach((voice) => voice.silence());
      this.wind!.gain.gain.setTargetAtTime(0, now, 0.05);
      this.tyres!.gain.gain.setTargetAtTime(0, now, 0.05);
      this.rain!.gain.gain.setTargetAtTime(0, now, 0.05);
      return;
    }
    const hero = runtime.hero;
    const { view } = runtime;
    const away = (actor: Actor) =>
      (actor.frame.x - view.x) ** 2 + (actor.frame.y - view.y) ** 2 + (actor.frame.z - view.z) ** 2;
    const others = runtime.onTrack().filter((actor) => actor !== hero).sort((a, b) => away(a) - away(b));
    const map = state.camera === "map" ? 0.3 : 1;
    this.voices.forEach((voice, k) => {
      const actor = k === 0 ? hero : others[k - 1];
      if (actor) voice.update(actor, runtime, dt, k === 0 ? map : 0.42 * map);
      else voice.silence();
    });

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
