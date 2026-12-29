/**
 * What is behind the driver, for each generation of car.
 *
 * The sound of each comes from recordings of real Formula 1 cars, cut into turns
 * by `scripts/build_ghost_engines.py` and played by `public/ghost/engine.js`.
 * What is set here is what the recording cannot know: how far up its range this
 * car is, how it changes gear, and what is bolted to it.
 */

export type EngineId = "v6-2026" | "v6-hybrid" | "v8" | "v10";
export type BankId = "v6" | "v8" | "v10";

export interface EngineSpec {
  /** Which recordings: `public/ghost/engines/<bank>.bin`. */
  bank: BankId;
  cylinders: number;
  /** Where the revs of a 2026 lap go on this engine's own scale. */
  revs: { low: number; high: number };
  /** What is left of the top end, Hz. A turbine takes some of it. */
  top: number;
  /** How much each firing tears the air, over what the recording has. */
  tear: number;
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
  gears: number;
  /** Seconds without fuel on the way up, of extra on the way down, and how hard it comes back. */
  shift: { cut: number; blip: number; bang: number };
  /** Chance of a late bang at each firing with the foot off. */
  crackle: number;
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
 * The recordings, and what their makers ask for in return. This has to be on the
 * page wherever the sound is.
 */
export const RECORDINGS: Record<BankId, { cars: string; by: string; licence: string; terms: string; page: string }[]> = {
  v6: [{
    cars: "McLaren-Honda MP4/4 (1988)", by: "Edvvc", licence: "CC BY-SA 3.0", terms: "https://creativecommons.org/licenses/by-sa/3.0/",
    page: "https://commons.wikimedia.org/wiki/File:McLaren-Honda_MP4_4_(1988)_driven_by_Bruno_Senna.ogg",
  }],
  v8: [{
    cars: "Red Bull-Renault RB5 (2009)", by: "Edvvc", licence: "CC BY-SA 3.0", terms: "https://creativecommons.org/licenses/by-sa/3.0/",
    page: "https://commons.wikimedia.org/wiki/File:Red_Bull-Renault_RB5_(2009).ogg",
  }, {
    cars: "Williams-Cosworth FW32 (2010)", by: "Edvvc", licence: "CC BY-SA 3.0", terms: "https://creativecommons.org/licenses/by-sa/3.0/",
    page: "https://commons.wikimedia.org/wiki/File:Williams-Cosworth_FW32_(2010).ogg",
  }, {
    cars: "Red Bull-Renault (2012)", by: "Ears68", licence: "CC0", terms: "https://creativecommons.org/publicdomain/zero/1.0/",
    page: "https://freesound.org/people/Ears68/sounds/181187/",
  }],
  v10: [{
    cars: "Red Bull-Cosworth RB1 (2005)", by: "Edvvc", licence: "CC BY-SA 3.0", terms: "https://creativecommons.org/licenses/by-sa/3.0/",
    page: "https://commons.wikimedia.org/wiki/File:Red_Bull-Cosworth_RB1_(2005).ogg",
  }, {
    cars: "Toro Rosso-Cosworth STR1 (2006)", by: "Edvvc", licence: "CC BY-SA 3.0", terms: "https://creativecommons.org/licenses/by-sa/3.0/",
    page: "https://commons.wikimedia.org/wiki/File:Red-Bull-Cosworth-STR1-2006-David-Coulthard.ogg",
  }, {
    cars: "Williams-Renault FW18 (1996)", by: "Edvvc", licence: "CC BY-SA 3.0", terms: "https://creativecommons.org/licenses/by-sa/3.0/",
    page: "https://commons.wikimedia.org/wiki/File:Williams-Renault_FW18_(1996).ogg",
  }],
};

/** Who to thank for the engine being heard, in a line, for a clip that carries the sound away with it. */
export function thanks(engine: EngineId): string {
  const by = new Map(RECORDINGS[ENGINES[engine].spec.bank].map((one) => [one.by, one.licence]));
  return `Engine recorded by ${Array.from(by, ([name, licence]) => `${name} (${licence})`).join(" and ")}`;
}

/**
 * There is no recording of a modern V6 that this site may use, so both
 * hybrids start from the last turbo V6 before them, a Honda that did much the
 * same revs. Their three loudest notes are the same as in a 2024 car's.
 */
const V6: Pick<EngineSpec, "bank" | "cylinders" | "revs" | "gears"> = {
  bank: "v6", cylinders: 6, revs: { low: 4200, high: 12_000 }, gears: 0.002,
};

export const ENGINES: Record<EngineId, EngineChoice> = {
  // No MGU-H: nothing takes energy out of the exhaust but the turbine, more of it
  // goes round, and the turbo has to spin itself up. Three times the electric
  // power, so the motor is there to be heard, braking most of all.
  "v6-2026": {
    id: "v6-2026", label: "2026", name: "2026 V6 hybrid", years: "2026",
    spec: {
      ...V6, top: 14_000, tear: 2.6, crackle: 0.03, level: 1.85,
      turbo: { hertz: 2050, lag: 0.42, hold: 0.16, whistle: 0.05, whoosh: 0.03, release: 0.14 },
      motor: { order: 19.2, level: 0.10 }, shift: { cut: 0.03, blip: 0.09, bang: 0.7 },
    },
  },
  "v6-hybrid": {
    id: "v6-hybrid", label: "2014–25", name: "2014 to 2025 V6 hybrid", years: "2014–2025",
    spec: {
      ...V6, top: 6500, tear: 2.2, crackle: 0.008, level: 2.0,
      turbo: { hertz: 1950, lag: 0.16, hold: 0.62, whistle: 0.12, whoosh: 0.04, release: 0.05 },
      motor: { order: 16.4, level: 0.04 }, shift: { cut: 0.026, blip: 0.08, bang: 0.45 },
    },
  },
  v8: {
    id: "v8", label: "V8", name: "2006 to 2013 V8", years: "2006–2013",
    spec: {
      bank: "v8", cylinders: 8, revs: { low: 7600, high: 18_000 }, top: 16_000, tear: 0.8, turbo: null, motor: null, gears: 0.002,
      shift: { cut: 0.02, blip: 0.08, bang: 0.6 }, crackle: 0.04, level: 1.95,
    },
  },
  v10: {
    id: "v10", label: "V10", name: "V10 of the early 2000s", years: "to 2005",
    spec: {
      bank: "v10", cylinders: 10, revs: { low: 7800, high: 18_000 }, top: 16_000, tear: 0.6, turbo: null, motor: null, gears: 0.002,
      shift: { cut: 0.024, blip: 0.10, bang: 0.6 }, crackle: 0.03, level: 1.95,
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
