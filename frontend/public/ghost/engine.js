/**
 * A racing engine, one firing at a time. Runs on the browser's audio thread.
 *
 * Nothing here is a recording. The crank turns at the car's real rpm; each
 * cylinder lets go when it reaches its own angle; what comes out goes down an
 * exhaust of a real length and rings there. Which notes are loud, and which are
 * missing, follows from the angles. What the engine is comes from
 * `src/lib/ghost/engines.ts`; this file knows how one works.
 *
 * Plain JavaScript, served as it is: the page may only run scripts from its own
 * address, so it cannot be bundled into the rest.
 */

const TAU = Math.PI * 2;
/** Metres a second, in air and in a hot exhaust. */
const SOUND = 343;
const HOT_SOUND = 590;
/** Radius of a rear wheel, metres. */
const WHEEL = 0.36;

/** Whatever changes slowly is worked out once in this many samples. */
const EVERY = 16;

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
/** How far a one-pole filter moves in a sample, for a time constant in seconds. */
const pace = (seconds, rate) => 1 - Math.exp(-1 / Math.max(1e-6, seconds * rate));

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
  /** Roughly a bell curve, standard deviation about one. */
  bell() {
    return (this.next() + this.next() + this.next()) * 1.0;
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

/** An open-ended pipe: what reaches the end comes back upside down, duller. */
class Pipe {
  constructor(metres, back, dull, rate) {
    this.length = Math.max(4, ((2 * metres) / HOT_SOUND) * rate);
    this.buffer = new Float32Array(Math.ceil(this.length) + 4);
    this.at = 0;
    this.back = back;
    this.pace = 1 - Math.exp((-TAU * dull) / rate);
    this.soft = 0;
  }
  run(x) {
    const n = this.buffer.length;
    let read = this.at - this.length;
    if (read < 0) read += n;
    const i = Math.floor(read), u = read - i;
    const echo = this.buffer[i] * (1 - u) + this.buffer[(i + 1) % n] * u;
    this.soft += (echo - this.soft) * this.pace;
    const out = x - this.back * this.soft;
    this.buffer[this.at] = out;
    this.at = (this.at + 1) % n;
    return out;
  }
}

/** One engine. `render` fills a block of samples. */
class Engine {
  constructor(rate, spec, seed) {
    this.rate = rate;
    this.chance = new Chance(seed + 7);
    this.phase = Math.abs(this.chance.next()) * 720;
    this.rpm = 0;
    this.load = 0;
    this.throttle = 0;
    this.spool = 0.3;
    this.release = 0;
    this.cut = 0;
    this.blip = 0;
    this.bang = 0;
    this.wander = 0;
    this.delay = 0;
    this.away = 0;
    this.leaving = 0;
    this.fade = 1;
    this.turning = { turbo: 0, motor: 0, gear: 0, flutter: 0 };
    this.aboard = 1;
    this.behind = 0;
    this.brake = 0;
    this.speed = 0;
    this.slow = 1;
    this.jumping = true;
    this.air = new Float32Array(Math.ceil(rate * 0.9));
    this.airAt = 0;
    this.dc = 0;
    this.become(spec, seed);
  }

  /** Change what engine it is, without stopping. */
  become(spec, seed) {
    this.spec = spec;
    const own = new Chance(seed * 31 + 3);
    // No two cylinders are quite alike, nor two cars.
    this.each = spec.fires.map(() => 1 + own.next() * spec.uneven);
    const cycle = Math.floor(this.phase / 720) * 720;
    this.next = spec.fires.map(({ at }) => cycle + at + (cycle + at < this.phase ? 720 : 0));
    const stretch = 1 + own.next() * 0.04;
    this.pipes = spec.pipes.map(({ metres, back, dull }) => new Pipe(metres * stretch, back, dull, this.rate));
    /** Two decays a bank: the difference between them is one puff of gas. */
    this.fast = [0, 0];
    this.gone = [0, 0];
    this.breath = 0;
    this.gulp = 0;
    this.smooth = [0, 0];
    this.last = [0, 0];
    this.rings = spec.rings.map(({ hertz, q }) => {
      const ring = new Band();
      ring.tune(hertz, q, this.rate);
      return ring;
    });
    this.box = new Band();
    this.whoosh = new Band();
    this.hush = new Band();
    this.shade = 0;
  }

  shift(way) {
    if (way > 0) {
      this.cut = this.spec.shift.cut;
      this.bang = 0;
    } else this.blip = this.spec.shift.blip;
  }

  jump() {
    this.jumping = true;
  }

  /** `now` is what the car is doing at the end of this block. */
  render(out, now) {
    const { spec, rate, chance } = this;
    const step = 1 / rate;
    const n = out.length;
    if (this.rpm === 0) {
      this.rpm = now.rpm;
      this.throttle = now.throttle;
    }
    // A lift is heard: the turbo has nowhere to send what it is still pumping. A
    // foot takes a tenth of a second to come off, and one seen five times a
    // second takes up to six, so remember where it was.
    this.throttle = this.jumping ? now.throttle : Math.max(now.throttle, this.throttle - ((n * step) / 1.3) * this.slow);
    if (spec.turbo && this.throttle > 0.55 && now.throttle < 0.2) {
      this.release = Math.min(1, this.spool);
      this.throttle = 0;
    }

    const falls = pace(0.013, rate), climbs = pace(0.03, rate);
    const follow = pace(0.012, rate), drift = pace(0.05, rate), settle = pace(0.02, rate);
    const spooling = spec.turbo ? pace(spec.turbo.lag, rate) : 0, unspooling = spec.turbo ? pace(spec.turbo.lag * 1.6, rate) : 0;
    const turbine = 1 - Math.exp((-TAU * spec.muffle) / rate);
    // What is heard now set out when the car was somewhere else. Going by where
    // it is would raise the note too little on the way in, and drop it too far.
    const wayOff = (distance, leaving) => {
      // A camera far down the road has a microphone nearer than that.
      const near = Math.tanh(distance / 170);
      return clamp(((170 * near) / (SOUND + leaving * (1 - near * near))) * rate, 0, this.air.length - 4);
    };
    const wants = clamp(now.leaving, -110, 110);

    let revs = 0, degrees = 0, long = 1, short = 1, keepLong = 0, keepShort = 0, keepGulp = 0, sip = 0, open = 0, facing = 0, hertz = 0, wantDelay = this.delay;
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
      const wish = cutting ? 0 : this.blip > 0 ? Math.max(0.75, now.throttle) : now.throttle;
      this.load += (wish - this.load) * follow;
      const { load } = this;

      // The crank. It never runs perfectly evenly.
      this.wander += (chance.next() * 0.02 - this.wander) * 0.002;
      if (k % EVERY === 0) {
        revs = (this.rpm / 60) * this.slow * (1 + this.wander);
        degrees = revs * 360 * step;
        // The puff leaves in part of a turn and part of a millisecond, so the
        // note gets smoother as the revs climb, as it does.
        long = spec.puff.degrees + spec.puff.ms * revs * 0.36;
        short = spec.puff.snap + 0.02 * revs * 0.36;
        keepLong = Math.exp(-degrees / long);
        keepShort = Math.exp(-degrees / short);
        keepGulp = Math.exp(-degrees / 62);
        sip = 1 - Math.exp(-degrees / 24);
        // From in front, the car is in the way of its own exhaust.
        open = this.aboard > 0.5 ? 0.62 : 0.5 + 0.5 * this.behind;
        facing = 1 - Math.exp((-TAU * (1500 + 8500 * open)) / rate);
        this.box.tune(spec.intake.hertz * (0.8 + 0.4 * (this.rpm / spec.revs.high)), spec.intake.q, rate);
        if (spec.turbo) {
          hertz = spec.turbo.hertz * (0.3 + 0.7 * this.spool) * this.slow;
          this.whoosh.tune(hertz * 1.7, 1.4, rate);
          this.hush.tune(2100 + 1500 * this.release, 0.9, rate);
        }
      }
      this.phase += degrees;
      for (let b = 0; b < 2; b += 1) {
        this.fast[b] *= keepShort;
        this.gone[b] *= keepLong;
      }
      this.gulp *= keepGulp;
      this.breath += (this.gulp - this.breath) * sip;

      for (let c = 0; c < spec.fires.length; c += 1) {
        if (this.phase < this.next[c]) continue;
        const late = this.phase - this.next[c];
        this.next[c] += 720;
        let strength;
        if (cutting) strength = 0.04;
        else if (load < 0.05) {
          // Foot off: hardly anything burns, but now and then something does, late.
          strength = 0.1 + (Math.abs(chance.next()) < spec.crackle ? 0.5 + Math.abs(chance.next()) * 1.1 : 0);
        } else strength = 0.16 + 0.84 * Math.pow(load, 0.85);
        if (this.bang > 0) {
          strength *= 1 + this.bang;
          this.bang = this.bang > 0.2 ? this.bang * 0.55 : 0;
        }
        strength *= this.each[c] * (1 + chance.bell() * (0.035 + 0.09 * (1 - load)));
        const { bank } = spec.fires[c];
        this.gone[bank] += strength * Math.exp(-late / long);
        this.fast[bank] += strength * Math.exp(-late / short);
        this.gulp += 0.3 + 0.7 * load;
      }
      if (this.phase >= 720 * 64) {
        this.phase -= 720 * 64;
        for (let c = 0; c < this.next.length; c += 1) this.next[c] -= 720 * 64;
      }
      // The first few firings after a change have fuel left over from it.
      if (cutting && this.cut <= step) this.bang = spec.shift.bang;

      const hiss = chance.next();
      let a = this.gone[0] - this.fast[0], b = this.gone[1] - this.fast[1];
      a += a * hiss * spec.rough;
      b += b * hiss * spec.rough;
      let exhaust = 0;
      if (spec.turbo) {
        // Both banks go through one turbine, which takes the edge off them. What
        // the wastegate lets past keeps it.
        const all = a + b;
        this.smooth[0] += (all - this.smooth[0]) * turbine;
        this.smooth[1] += (this.smooth[0] - this.smooth[1]) * turbine;
        const mixed = this.smooth[1] * (1 - spec.bypass) + all * spec.bypass;
        const end = this.pipes[0].run(mixed);
        exhaust = end - this.last[0] * spec.bright;
        this.last[0] = end;
      } else {
        const one = this.pipes[0].run(a), two = this.pipes[1].run(b);
        exhaust = one - this.last[0] * spec.bright + (two - this.last[1] * spec.bright);
        this.last[0] = one;
        this.last[1] = two;
      }
      // Loud enough and the front of each wave steepens. That is the tearing in it.
      const push = exhaust * spec.drive * (0.55 + 0.45 * load);
      let sound = push / (1 + Math.abs(push)) + 0.12 * push * Math.abs(push) / (1 + push * push);
      for (let r = 0; r < spec.rings.length; r += 1) {
        sound += this.rings[r].run(sound) * spec.rings[r].gain;
      }
      this.shade += (sound - this.shade) * facing;
      let heard = this.shade * (0.6 + 0.4 * open);

      // What it breathes in, right over the driver's head.
      const air = this.box.run(this.breath * (1 + hiss * 0.5));
      heard += air * spec.intake.level * (0.25 + 0.75 * load) * (0.22 + 0.78 * this.aboard);

      const turn = this.turning;
      if (spec.turbo) {
        const { turbo } = spec;
        const want = clamp(turbo.hold + (1 - turbo.hold) * load * (0.35 + 0.65 * (this.rpm / spec.revs.high)), 0, 1);
        this.spool += (want - this.spool) * (want > this.spool ? spooling : unspooling);
        turn.turbo = (turn.turbo + hertz * step) % 1;
        const whistle = Math.sin(TAU * turn.turbo) + 0.35 * Math.sin(2 * TAU * turn.turbo + 0.7);
        const near = 0.45 + 0.55 * this.aboard;
        heard += whistle * turbo.whistle * this.spool * this.spool * (0.35 + 0.65 * load) * near;
        heard += this.whoosh.run(hiss) * turbo.whoosh * this.spool * load * near;
        if (this.release > 0.001) {
          this.release *= 1 - step / 0.11;
          turn.flutter = (turn.flutter + (34 - 14 * (1 - this.release)) * this.slow * step) % 1;
          const chop = 0.55 + 0.45 * Math.sin(TAU * turn.flutter);
          heard += this.hush.run(hiss) * this.release * chop * turbo.release * near;
        }
      }
      if (spec.motor) {
        // It drives the car on the throttle and drags on it under braking, when
        // there is nothing else to hear.
        turn.motor = (turn.motor + revs * spec.motor.order * step) % 1;
        const work = Math.max(load * clamp(1.25 - this.speed / 105, 0.15, 1), this.brake);
        const whine = Math.sin(TAU * turn.motor) + 0.3 * Math.sin(2 * TAU * turn.motor) + 0.18 * Math.sin(3 * TAU * turn.motor + 1);
        heard += whine * spec.motor.level * work * (0.3 + 0.7 * this.aboard);
      }
      // Straight-cut gears, by road speed.
      turn.gear = (turn.gear + (this.speed / (TAU * WHEEL)) * 41 * this.slow * step) % 1;
      heard += (Math.sin(TAU * turn.gear) + 0.45 * Math.sin(2 * TAU * turn.gear + 0.4)) * spec.gears * clamp(this.speed / 60, 0, 1) * (0.4 + 0.6 * Math.max(load, this.brake)) * this.aboard;

      // The way to whoever is listening. Going past, it shortens and then
      // lengthens, and that is all there is to the drop in the note.
      this.air[this.airAt] = heard;
      if (this.jumping) {
        this.fade -= step / 0.006;
        if (this.fade <= 0) {
          this.fade = 0;
          this.away = now.distance;
          this.leaving = wants;
          this.delay = wayOff(this.away, wants);
          this.jumping = false;
        }
      } else {
        // It is told sixty times a second. In between, it goes on as it was going.
        this.leaving += (wants - this.leaving) * settle;
        this.away += (this.leaving + (now.distance - this.away) * 5) * step;
        if (k % EVERY === 0) wantDelay = wayOff(this.away, this.leaving);
        this.delay += (wantDelay - this.delay) * settle;
        if (this.fade < 1) this.fade = Math.min(1, this.fade + step / 0.012);
      }
      let read = this.airAt - this.delay;
      if (read < 0) read += this.air.length;
      const i = Math.floor(read), u = read - i;
      let got = this.air[i] * (1 - u) + this.air[(i + 1) % this.air.length] * u;
      // Nothing should ever get here. If it does, silence is better than what it would be.
      if (!(Math.abs(got) < 50)) {
        this.air.fill(0);
        this.dc = got = 0;
        this.shade = 0;
        this.become(spec, 1);
      }
      this.airAt = (this.airAt + 1) % this.air.length;
      this.dc += (got - this.dc) * 0.0012;
      out[k] = (got - this.dc) * this.fade * spec.level;
    }
  }
}

if (typeof registerProcessor === "function") {
  registerProcessor("ghost-engine", class extends AudioWorkletProcessor {
    static get parameterDescriptors() {
      return ["rpm", "throttle", "brake", "speed", "aboard", "behind", "distance", "leaving", "slow", "on"].map((name) => ({
        name, defaultValue: name === "slow" ? 1 : 0, automationRate: "k-rate",
      }));
    }

    constructor(options) {
      super();
      const { spec, seed } = options.processorOptions;
      this.engine = new Engine(sampleRate, spec, seed);
      this.now = {};
      this.port.onmessage = ({ data }) => {
        if (data.spec) this.engine.become(data.spec, data.seed);
        if (data.shift) this.engine.shift(data.shift);
        if (data.jump) this.engine.jump();
        if (data.stop) this.stopped = true;
      };
    }

    process(_, outputs, parameters) {
      const out = outputs[0][0];
      // Nobody to hear it: say nothing, and cost nothing.
      if (out && parameters.on[0] > 0.0005) {
        for (const name in parameters) this.now[name] = parameters[name][0];
        this.engine.render(out, this.now);
      }
      return !this.stopped;
    }
  });
} else if (typeof module !== "undefined") {
  module.exports = { Engine };
}
