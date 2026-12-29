/**
 * What is behind the driver, for each generation of car.
 *
 * `public/ghost/engine.js` turns one of these into sound. The angles are the
 * engine's own: when each cylinder fires decides which notes there are, so a V8
 * sounds like a V8 because it is one. The rest (pipe lengths, how much gets past
 * the turbine, how loud the whistle is) is set by ear and by what engineers have
 * said, because nobody publishes it.
 */

export type EngineId = "v6-2026" | "v6-hybrid" | "v8" | "v10";

export interface EngineSpec {
  /** When each cylinder's exhaust opens, degrees of crank in a 720 degree cycle, and which bank it is on. */
  fires: { at: number; bank: 0 | 1 }[];
  /** Where the revs of a 2026 lap go on this engine's own scale. */
  revs: { low: number; high: number };
  /** One firing: how fast it starts and dies away, in degrees and in milliseconds. */
  puff: { snap: number; degrees: number; ms: number };
  /** One where a turbine takes both banks, one a bank where nothing does. */
  pipes: { metres: number; back: number; dull: number }[];
  /** Resonances of what the pipes are bolted to. */
  rings: { hertz: number; q: number; gain: number }[];
  /** What a turbine leaves of the top end, Hz, and the share that goes round it. */
  muffle: number;
  bypass: number;
  turbo: {
    /** Shaft speed at full boost, turns a second. */
    hertz: number;
    lag: number;
    /** How much of its speed it keeps off the throttle. The MGU-H used to see to that. */
    hold: number;
    whistle: number;
    whoosh: number;
    release: number;
  } | null;
  /** The electric motor on the crank: its note per turn of the engine. */
  motor: { order: number; level: number } | null;
  intake: { hertz: number; q: number; level: number };
  gears: number;
  /** Seconds without fuel on the way up, of extra on the way down, and how hard it comes back. */
  shift: { cut: number; blip: number; bang: number };
  /** Chance of a late bang at each firing with the foot off. */
  crackle: number;
  uneven: number;
  rough: number;
  bright: number;
  drive: number;
  level: number;
}

export interface EngineChoice {
  id: EngineId;
  label: string;
  /** What to call it in a sentence. */
  name: string;
  years: string;
  spec: EngineSpec;
}

/**
 * Two banks of cylinders on one crank. Each bank fires evenly; the second does it
 * `apart` degrees after the first, which is the angle of the V.
 */
function vee(cylinders: number, apart: number): EngineSpec["fires"] {
  const every = 1440 / cylinders;
  return Array.from({ length: cylinders }, (_, i) => ({
    at: (Math.floor(i / 2) * every + (i % 2) * apart) % 720, bank: (i % 2) as 0 | 1,
  })).sort((a, b) => a.at - b.at);
}

/**
 * A 90 degree V6 with three crank pins fires after 90 degrees, then 150, then 90.
 * That is where its growl comes from, a note at half the firing rate, and why
 * there is hardly anything at twice it.
 */
const V6: Omit<EngineSpec, "bypass" | "turbo" | "motor" | "muffle" | "level" | "crackle" | "drive"> = {
  fires: vee(6, 90),
  revs: { low: 4200, high: 12_000 },
  puff: { snap: 4, degrees: 17, ms: 0.22 },
  pipes: [{ metres: 1.05, back: 0.52, dull: 2600 }],
  rings: [{ hertz: 310, q: 1.6, gain: 0.5 }, { hertz: 1150, q: 2.2, gain: 0.55 }, { hertz: 2700, q: 2.0, gain: 0.35 }],
  intake: { hertz: 640, q: 1.2, level: 0.16 },
  gears: 0.004,
  shift: { cut: 0.03, blip: 0.09, bang: 0.9 },
  uneven: 0.07,
  rough: 0.15,
  bright: 0.9,
};

export const ENGINES: Record<EngineId, EngineChoice> = {
  // No MGU-H: nothing takes energy out of the exhaust but the turbine, more of it
  // goes round, and the turbo has to spin itself up. Three times the electric
  // power, so the motor is there to be heard, braking most of all.
  "v6-2026": {
    id: "v6-2026", label: "2026", name: "2026 V6 hybrid", years: "2026",
    spec: {
      ...V6, muffle: 3000, bypass: 0.42, drive: 3.2, crackle: 0.02, level: 2.05,
      turbo: { hertz: 2050, lag: 0.42, hold: 0.16, whistle: 0.007, whoosh: 0.030, release: 0.12 },
      motor: { order: 19.2, level: 0.010 },
    },
  },
  "v6-hybrid": {
    id: "v6-hybrid", label: "2014–25", name: "2014 to 2025 V6 hybrid", years: "2014–2025",
    spec: {
      ...V6, muffle: 1700, bypass: 0.16, drive: 2.6, crackle: 0.008, level: 2.2,
      turbo: { hertz: 1950, lag: 0.16, hold: 0.62, whistle: 0.012, whoosh: 0.035, release: 0.05 },
      motor: { order: 16.4, level: 0.004 },
    },
  },
  // Even firing, a flat crank and nothing in the way of it.
  v8: {
    id: "v8", label: "V8", name: "2006 to 2013 V8", years: "2006–2013",
    spec: {
      fires: vee(8, 90), revs: { low: 7600, high: 18_000 },
      puff: { snap: 6, degrees: 16, ms: 0.16 },
      pipes: [{ metres: 0.62, back: 0.6, dull: 5200 }, { metres: 0.64, back: 0.6, dull: 5200 }],
      rings: [{ hertz: 520, q: 1.5, gain: 0.4 }, { hertz: 1300, q: 2.4, gain: 0.7 }, { hertz: 3300, q: 2.0, gain: 0.45 }],
      muffle: 20_000, bypass: 1, turbo: null, motor: null,
      intake: { hertz: 1050, q: 1.5, level: 0.34 }, gears: 0.006,
      shift: { cut: 0.02, blip: 0.08, bang: 0.8 }, crackle: 0.03,
      uneven: 0.08, rough: 0.12, bright: 0.9, drive: 2.1, level: 1.25,
    },
  },
  // At 72 degrees, like the Renault that won the last title with ten cylinders,
  // it fires every 72 without fail: five times a turn, sixteen hundred a second.
  v10: {
    id: "v10", label: "V10", name: "V10 of the early 2000s", years: "to 2005",
    spec: {
      fires: vee(10, 72), revs: { low: 7800, high: 19_000 },
      puff: { snap: 6, degrees: 15, ms: 0.14 },
      pipes: [{ metres: 0.56, back: 0.62, dull: 6200 }, { metres: 0.566, back: 0.62, dull: 6200 }],
      rings: [{ hertz: 640, q: 1.5, gain: 0.4 }, { hertz: 1600, q: 2.6, gain: 0.8 }, { hertz: 3900, q: 2.0, gain: 0.5 }],
      muffle: 20_000, bypass: 1, turbo: null, motor: null,
      intake: { hertz: 1250, q: 1.6, level: 0.38 }, gears: 0.006,
      shift: { cut: 0.024, blip: 0.10, bang: 0.8 }, crackle: 0.02,
      uneven: 0.05, rough: 0.10, bright: 0.91, drive: 2.3, level: 1.5,
    },
  },
};

export const ENGINE_CHOICES: readonly EngineChoice[] = Object.values(ENGINES);

/** What the cars of a season really had. */
export function engineOf(season: number): EngineId {
  if (season >= 2026) return "v6-2026";
  if (season >= 2014) return "v6-hybrid";
  return season >= 2006 ? "v8" : "v10";
}

/** The revs of these laps are a 2026 engine's. Another one makes the same journey up its own scale. */
export function revsOn(spec: EngineSpec, rpm: number): number {
  const { low, high } = ENGINES["v6-2026"].spec.revs;
  return spec.revs.low + ((rpm - low) / (high - low)) * (spec.revs.high - spec.revs.low);
}
