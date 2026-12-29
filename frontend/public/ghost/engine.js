/**
 * A racing engine, one turn at a time. Runs on the browser's audio thread.
 *
 * The sound is real: recordings of Formula 1 cars, cut into turns of the crank
 * by `scripts/build_ghost_engines.py`. This file plays those turns at the speed
 * the car on the screen is doing. It reads along a recording for as long as that
 * engine was doing about the same as this one, and when they part it moves, in
 * step, to a place where another was. What each engine is comes from
 * `src/lib/ghost/engines.ts`; this file knows how to play one.
 *
 * Plain JavaScript, served as it is: the page may only run scripts from its own
 * address, so it cannot be bundled into the rest.
 */

const TAU = Math.PI * 2;
/** Metres a second. */
const SOUND = 343;
/** Radius of a rear wheel, metres. */
const WHEEL = 0.36;
/** Whatever changes slowly is worked out once in this many samples. */
const EVERY = 16;
/** Going from one place in the recordings to another, seconds. */
const BLEND = 0.03;
/**
 * How far apart two engine speeds may be and still sound like the same engine:
 * nine percent, a tone and a half. The more places will do, the less often the
 * same one comes round again, and an ear knows a loop when it hears one.
 */
const APART = 0.09;
/** Turns: how much of a run is wanted from a new place, and how near an old one is the same one. */
const RUN = 60, NEARBY = 45;

/** Where a 2026 car's revs run from and to. The page speaks of those, whatever engine is playing. */
const CAR = { low: 4200, high: 12_000 };

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
/** How far a one-pole filter moves in a sample, for a time constant in seconds. */
const pace = (seconds, rate) => 1 - Math.exp(-1 / Math.max(1e-6, seconds * rate));
const softer = (hertz, rate) => 1 - Math.exp((-TAU * hertz) / rate);

/** The same journey up another engine's own scale. */
const revsOn = ({ revs }, rpm) => revs.low + ((rpm - CAR.low) / (CAR.high - CAR.low)) * (revs.high - revs.low);

/** Same numbers every time for the same seed, and never a call to the system. */
class Chance {
  constructor(seed) {
    this.state = (seed * 2654435761 + 1) >>> 0;
  }
  /** -1 to 1. */
  next() {
    let x = this.state;
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    this.state = x || 1;
    return x / 2147483648 - 1;
  }
}

/** A band-pass that can be moved every sample without going off. */
class Band {
  constructor() {
    this.low = 0;
    this.band = 0;
    this.f = 0;
    this.damp = 1;
  }
  tune(hertz, q, rate) {
    this.damp = 1 / q;
    // Past this it feeds itself, without end. A headset in a call runs at 16 kHz,
    // where a hiss at 3.6 kHz would.
    const most = 0.85 * (Math.sqrt(this.damp * this.damp + 4) - this.damp);
    this.f = Math.min(most, 2 * Math.sin(Math.PI * Math.min(0.22, hertz / rate)));
  }
  run(x) {
    this.low += this.f * this.band;
    this.band += this.f * (x - this.low - this.band * this.damp);
    return this.band * this.damp;
  }
}

/** The recordings of one engine: the sound, and where in it each turn starts. A turn here is a whole cycle, 720 degrees. */
class Bank {
  constructor(buffer) {
    const size = new DataView(buffer).getUint32(0, true);
    const { rate, takes } = JSON.parse(String.fromCharCode(...new Uint8Array(buffer, 4, size)));
    let at = 4 + size;
    const marks = new Float32Array(buffer, at, takes.reduce((sum, take) => sum + take.marks, 0));
    at += marks.byteLength;
    // Left as it is: turning it all into fractions here would hold up the sound.
    this.sound = new Int16Array(buffer, at);
    const from = [], long = [], rpm = [], left = [];
    let mark = 0, sample = 0;
    for (const take of takes) {
      const turns = take.marks - 1;
      for (let i = 0; i < turns; i += 1) {
        from.push(sample + marks[mark + i]);
        long.push(marks[mark + i + 1] - marks[mark + i]);
        // Over a few turns: one alone says more about the wind than the engine.
        const a = Math.max(0, i - 3), b = Math.min(turns, i + 4);
        rpm.push((120 * rate * (b - a)) / (marks[mark + b] - marks[mark + a]));
        left.push(turns - 1 - i);
      }
      mark += take.marks;
      sample += take.samples;
    }
    this.from = Float64Array.from(from);
    this.long = Float64Array.from(long);
    this.rpm = Float32Array.from(rpm);
    this.left = Int32Array.from(left);
    this.count = from.length;
    // The very lowest and highest were passed in a moment, on the way to somewhere
    // else. Past these there is always something, and it stays put.
    const sorted = this.rpm.slice().sort();
    this.lowest = sorted[Math.floor(this.count * 0.06)];
    this.highest = sorted[Math.floor(this.count * 0.96)];
  }

  /** Somewhere an engine was doing about `rpm`, with a run ahead of it, that has not been heard for a while. */
  find(rpm, chance, heard) {
    let best = 0, least = Infinity;
    for (let i = 0; i < this.count; i += 1) {
      const left = this.left[i];
      if (left < 14) continue;
      // It has to suit now and a little further on: some were speeding up hard.
      const then = this.rpm[i + Math.min(left, 30)];
      const off = Math.max(Math.abs(Math.log(this.rpm[i] / rpm)), Math.abs(Math.log(then / rpm)));
      let cost = Math.max(0, off - APART * 0.6) + 0.05 * Math.abs(chance.next());
      if (left < RUN) cost += 0.05 * (1 - left / RUN);
      for (let k = 0; k < heard.length; k += 1) if (Math.abs(i - heard[k]) < NEARBY) cost += 0.05;
      if (cost < least) {
        least = cost;
        best = i;
      }
    }
    return best;
  }
}

/** A finger on one place in a recording, moving along it turn by turn. */
class Finger {
  constructor(bank, turn) {
    this.bank = bank;
    this.go(turn);
  }
  go(turn) {
    this.turn = turn;
    this.from = this.bank.from[turn];
    this.long = this.bank.long[turn];
  }
  read(u) {
    const { sound } = this.bank;
    const at = this.from + u * this.long, i = Math.floor(at), t = at - i;
    const a = sound[i - 1] / 32768, b = sound[i] / 32768, c = sound[i + 1] / 32768, d = sound[i + 2] / 32768;
    return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
  }
}

/** One engine. `render` fills a block of samples. */
class Engine {
  constructor(rate, spec, seed, bank) {
    this.rate = rate;
    this.chance = new Chance(seed + 7);
    /** How far round this turn the crank is, 0 to 1. */
    this.phase = 0;
    this.rpm = 0;
    this.load = 0;
    this.throttle = 0;
    this.spool = 0.3;
    this.release = 0;
    this.cut = 0;
    this.blip = 0;
    this.bang = 0;
    this.hit = 1;
    this.firing = 0;
    this.strength = 1;
    this.aboard = 1;
    this.behind = 0;
    this.brake = 0;
    this.speed = 0;
    this.slow = 1;
    this.motor = 0;
    this.gear = 0;
    this.flutter = 0;
    this.shade = [0, 0, 0];
    this.tear = 0;
    this.whistle = new Band();
    this.whoosh = new Band();
    this.hush = new Band();
    this.whine = new Band();
    this.air = new Float32Array(Math.ceil(rate * 0.9));
    this.airAt = 0;
    /** How long the sound takes to get here, in samples. Two of them, for when the view jumps. */
    this.delay = 0;
    this.old = 0;
    this.swap = 0;
    this.away = 0;
    this.leaving = 0;
    this.jumping = true;
    this.started = false;
    this.fade = 0;
    this.now = null;
    /** What it is on its way from, while it is, and how far along that is. */
    this.was = null;
    this.blend = 0;
    this.become(spec, bank);
  }

  /** Change what engine it is, without stopping. */
  become(spec, bank) {
    this.spec = spec;
    if (bank === this.bank) return;
    this.bank = bank;
    /** The last few places it has been. */
    this.heard = [-999, -999, -999, -999, -999];
    this.rpm = 0;
  }

  /** Go and find somewhere. */
  place() {
    const turn = this.bank.find(this.aim, this.chance, this.heard);
    this.heard.copyWithin(1, 0);
    this.heard[0] = turn;
    return new Finger(this.bank, turn);
  }

  shift(way) {
    if (way > 0) {
      this.cut = this.spec.shift.cut;
      this.bang = 0;
    } else this.blip = this.spec.shift.blip;
  }

  /** Heard from somewhere else from now on. If it is another car, what it was doing before says nothing. */
  jump(other) {
    this.jumping = true;
    if (other) this.rpm = 0;
  }

  /** The engine speed to look for: this one's, or the nearest there is. */
  get aim() {
    return clamp(this.rpm, this.bank.lowest, this.bank.highest);
  }

  /** At the end of a turn: go on to the next, or to somewhere better. */
  onward() {
    const { bank, now, was } = this;
    if (was) {
      if (was.bank.left[was.turn] > 0) was.go(was.turn + 1);
      else this.was = null;
    }
    const need = Math.ceil((BLEND * this.rpm * this.slow) / 120) + 2;
    const left = bank.left[now.turn];
    if (left > 0) now.go(now.turn + 1);
    if (this.was) return;
    if (left > need && Math.abs(Math.log(bank.rpm[now.turn] / this.aim)) < APART) return;
    this.was = now;
    this.now = this.place();
    this.blend = 0;
  }

  /** `now` is what the car is doing at the end of this block. */
  render(out, now) {
    const { spec, rate, chance } = this;
    const step = 1 / rate;
    const n = out.length;
    if (this.rpm === 0) {
      this.rpm = now.rpm;
      this.throttle = this.load = now.throttle;
      if (this.now) {
        this.was = this.now;
        this.now = this.place();
        this.blend = 0;
      }
    }
    this.now ??= this.place();
    // A lift is heard: the turbo has nowhere to send what it is still pumping. A
    // foot takes a tenth of a second to come off, and one seen five times a
    // second takes up to six, so remember where it was.
    this.throttle = this.jumping ? now.throttle : Math.max(now.throttle, this.throttle - ((n * step) / 1.3) * this.slow);
    if (spec.turbo && this.throttle > 0.55 && now.throttle < 0.2) {
      this.release = Math.min(1, this.spool);
      this.throttle = 0;
    }

    const falls = pace(0.013, rate), climbs = pace(0.03, rate);
    const follow = pace(0.012, rate), drift = pace(0.05, rate), settle = pace(0.02, rate), snap = pace(0.0012, rate);
    const spooling = spec.turbo ? pace(spec.turbo.lag, rate) : 0, unspooling = spec.turbo ? pace(spec.turbo.lag * 1.6, rate) : 0;
    const edge = softer(Math.min(3800, rate * 0.3), rate);
    const top = softer(Math.min(spec.top, rate * 0.4), rate);
    // What is heard now set out when the car was somewhere else. Going by where
    // it is would raise the note too little on the way in, and drop it too far.
    const wayOff = (distance, leaving) => {
      // A camera far down the road has a microphone nearer than that.
      const near = Math.tanh(distance / 170);
      return clamp(((170 * near) / (SOUND + leaving * (1 - near * near))) * rate, 0, this.air.length - 4);
    };
    const wants = clamp(now.leaving, -110, 110);
    if (this.jumping) {
      // The view is somewhere else now. Go from the one to the other quickly, but
      // never through silence: a gap is heard, and a change of place is not.
      this.old = this.delay;
      this.swap = this.started ? 1 : 0;
      this.away = now.distance;
      this.leaving = wants;
      this.delay = wayOff(this.away, wants);
      this.jumping = false;
      this.started = true;
    }

    const { shade } = this;
    let dull = 1, facing = 1, revs = 0, wantDelay = this.delay, breath = 0;
    for (let k = 0; k < n; k += 1) {
      this.aboard += (now.aboard - this.aboard) * drift;
      this.behind += (now.behind - this.behind) * drift;
      this.brake += (now.brake - this.brake) * follow;
      this.speed += (now.speed - this.speed) * drift;
      this.slow += (now.slow - this.slow) * follow;
      this.rpm += (now.rpm - this.rpm) * (now.rpm > this.rpm ? climbs : falls);
      this.cut = Math.max(0, this.cut - step);
      this.blip = Math.max(0, this.blip - step);
      const cutting = this.cut > 0;
      const wish = cutting ? 0.45 * now.throttle : this.blip > 0 ? Math.max(0.7, now.throttle) : now.throttle;
      this.load += (wish - this.load) * follow;
      const { load } = this;

      if (k % EVERY === 0) {
        revs = (this.rpm / 60) * this.slow;
        // Foot off, the exhaust has nothing behind it, and it sounds that way.
        dull = softer(Math.min(rate * 0.4, 1700 + 12_000 * load * load + 3000 * load), rate);
        // From in front, the car is in the way of its own exhaust.
        const open = this.aboard > 0.5 ? 0.8 : 0.5 + 0.5 * this.behind;
        facing = softer(Math.min(rate * 0.4, 2200 + 13_000 * open), rate);
        breath = (0.62 + 0.38 * clamp((this.rpm - spec.revs.low) / (spec.revs.high - spec.revs.low), 0, 1)) * (0.7 + 0.3 * open);
        if (spec.turbo) {
          const hertz = spec.turbo.hertz * (0.3 + 0.7 * this.spool) * this.slow;
          this.whistle.tune(hertz, 16, rate);
          this.whoosh.tune(hertz * 1.7, 1.4, rate);
          this.hush.tune(2100 + 1500 * this.release, 0.9, rate);
        }
        if (spec.motor) this.whine.tune(revs * spec.motor.order, 22, rate);
      }

      this.phase += (revs / 2) * step;
      if (this.phase >= 1) {
        this.phase -= 1;
        this.onward();
      }
      let raw = this.now.read(this.phase);
      if (this.was) {
        this.blend += step / BLEND;
        if (this.blend >= 1) this.was = null;
        else {
          // In step, the notes add up and the hiss does not: half way between the two rules.
          const u = 0.5 - 0.5 * Math.cos(Math.PI * this.blend);
          raw = (raw * u + this.was.read(this.phase) * (1 - u)) * (1 + 0.36 * Math.sin(Math.PI * u));
        }
      }

      // Each cylinder burns what it is given, or does not.
      const firing = Math.floor(this.phase * spec.cylinders);
      if (firing !== this.firing) {
        this.firing = firing;
        if (cutting) this.strength = 0.3;
        else if (load < 0.08) this.strength = 0.8 + 0.2 * chance.next() + (Math.abs(chance.next()) < spec.crackle ? 1.2 + 1.6 * Math.abs(chance.next()) : 0);
        else this.strength = 1 + this.bang;
        this.bang = this.bang > 0.05 ? this.bang * 0.86 : 0;
      }
      // The first few firings after a change have fuel left over from it.
      if (cutting && this.cut <= step) this.bang = spec.shift.bang;
      this.hit += (this.strength - this.hit) * snap;

      // The front of each pulse tears the air. A recording of a car driven gently
      // for a crowd has little of it, and one flat out has it over everything.
      const hiss = chance.next(), torn = hiss * Math.abs(raw) * spec.tear * load * (1 - 0.45 * this.aboard);
      this.tear += (torn - this.tear) * edge;
      raw += torn - this.tear;

      let heard = raw * this.hit * (0.4 + 0.6 * load) * breath * spec.level;
      shade[0] += (heard - shade[0]) * dull;
      shade[1] += (shade[0] - shade[1]) * top;
      shade[2] += (shade[1] - shade[2]) * facing;
      heard = shade[2];
      heard = heard / (1 + 0.22 * Math.abs(heard));
      // Nothing should ever get here. If it does, silence is better than what it would be.
      if (!(Math.abs(heard) < 50)) heard = shade[0] = shade[1] = shade[2] = this.tear = this.hit = 0;

      if (spec.turbo || spec.motor) {
        const near = 0.35 + 0.65 * this.aboard;
        if (spec.turbo) {
          const { turbo } = spec;
          const want = clamp(turbo.hold + (1 - turbo.hold) * load * (0.35 + 0.65 * (this.rpm / spec.revs.high)), 0, 1);
          this.spool += (want - this.spool) * (want > this.spool ? spooling : unspooling);
          heard += this.whistle.run(hiss) * turbo.whistle * this.spool * this.spool * (0.35 + 0.65 * load) * near;
          heard += this.whoosh.run(hiss) * turbo.whoosh * this.spool * load * near;
          if (this.release > 0.001) {
            this.release *= 1 - step / 0.11;
            this.flutter = (this.flutter + (34 - 14 * (1 - this.release)) * this.slow * step) % 1;
            const chop = 0.55 + 0.45 * Math.sin(TAU * this.flutter);
            heard += this.hush.run(hiss) * this.release * chop * turbo.release * near;
          }
        }
        if (spec.motor) {
          // It drives the car on the throttle and drags on it under braking, when
          // there is nothing else to hear.
          const work = Math.max(load * clamp(1.25 - this.speed / 105, 0.15, 1), this.brake);
          heard += this.whine.run(hiss) * spec.motor.level * work * near;
        }
      }
      // Straight-cut gears, by road speed.
      this.gear = (this.gear + (this.speed / (TAU * WHEEL)) * 41 * this.slow * step) % 1;
      heard += (Math.sin(TAU * this.gear) + 0.45 * Math.sin(2 * TAU * this.gear + 0.4)) * spec.gears * clamp(this.speed / 60, 0, 1) * (0.4 + 0.6 * Math.max(load, this.brake)) * this.aboard;

      // The way to whoever is listening. Going past, it shortens and then
      // lengthens, and that is all there is to the drop in the note.
      this.air[this.airAt] = heard;
      // It is told sixty times a second at best. In between, it goes on as it was going.
      this.leaving += (wants - this.leaving) * settle;
      this.away += (this.leaving + (now.distance - this.away) * 5) * step;
      if (k % EVERY === 0) wantDelay = wayOff(this.away, this.leaving);
      this.delay += (wantDelay - this.delay) * settle;
      let got = this.after(this.delay);
      if (this.swap > 0) {
        const u = 0.5 + 0.5 * Math.cos(Math.PI * this.swap);
        got = got * u + this.after(this.old) * (1 - u);
        this.swap = Math.max(0, this.swap - step / 0.025);
      }
      this.airAt = (this.airAt + 1) % this.air.length;
      if (this.fade < 1) this.fade = Math.min(1, this.fade + step / 0.03);
      out[k] = got * this.fade;
    }
  }

  /** What was sounding this many samples ago. */
  after(delay) {
    const { air } = this;
    let read = this.airAt - delay;
    if (read < 0) read += air.length;
    const i = Math.floor(read), u = read - i;
    return air[i] * (1 - u) + air[(i + 1) % air.length] * u;
  }
}

/**
 * What the car is going to do for the next moment, by the clock of the audio.
 *
 * The page sends one of these many times a second, but a page has bad moments:
 * told only what is so now, an engine would stick on a note and then leap.
 */
class Plan {
  constructor({ at, step, rpm, throttle, brake, speed, gear }) {
    Object.assign(this, { at, step, rpm, throttle, brake, speed, gear });
  }
  /** Fills in `now`, and returns the gear. It is in that one until it is in the next: never early, or the next plan would take it back. */
  read(time, now) {
    const last = this.rpm.length - 1;
    const f = clamp((time - this.at) / this.step, 0, last), i = Math.min(last - 1, Math.floor(f)), u = f - i;
    for (const name of ["rpm", "throttle", "brake", "speed"]) now[name] = this[name][i] * (1 - u) + this[name][i + 1] * u;
    return this.gear[Math.floor(f + 1e-6)];
  }
}

if (typeof registerProcessor === "function") {
  /** Every car reads the same recordings. */
  const banks = new Map();
  const waiting = new Set();

  registerProcessor("ghost-engine", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return [{ name: "on", defaultValue: 0, automationRate: "k-rate" }];
    }

    constructor() {
      super();
      this.engine = null;
      this.plan = null;
      this.gear = 0;
      this.now = {};
      this.port.onmessage = ({ data }) => {
        if (data.bank) {
          banks.set(data.bank, new Bank(data.sound));
          waiting.forEach((one) => one.become());
        }
        if (data.spec) {
          this.spec = data.spec;
          this.seed = data.seed;
          this.become();
        }
        // All that is said at once is so at once: where it is heard from, and the jump to there.
        if (data.place) Object.assign(this.now, data.place);
        if (data.plan) this.plan = new Plan(data.plan);
        if (data.jump) {
          this.engine?.jump(Boolean(data.spec));
          this.gear = 0;
        }
        if (data.stop) this.stopped = true;
      };
    }

    become() {
      const bank = this.spec && banks.get(this.spec.bank);
      waiting[bank ? "delete" : "add"](this);
      if (!bank) return;
      if (this.engine) this.engine.become(this.spec, bank);
      else this.engine = new Engine(sampleRate, this.spec, this.seed, bank);
    }

    process(_, outputs, parameters) {
      const out = outputs[0][0];
      // Nobody to hear it: say nothing, and cost nothing.
      if (out && this.engine && this.plan && parameters.on[0] > 0.0005) {
        const { now } = this;
        const gear = this.plan.read(currentTime, now);
        now.rpm = revsOn(this.engine.spec, now.rpm);
        if (this.gear > 0 && gear !== this.gear) this.engine.shift(Math.sign(gear - this.gear));
        this.gear = gear;
        this.engine.render(out, now);
      }
      return !this.stopped;
    }
  });
} else if (typeof module !== "undefined") {
  module.exports = { Bank, Engine, Plan, revsOn };
}
