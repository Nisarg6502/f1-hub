import type { TreeKind } from "./trees";

/** Colours of the land. Averages: the blades and stones are in the photographs. */
export interface Land {
  /** Kept grass beside the track. */
  lawn: string;
  /** The same, where it has had no water. */
  dry: string;
  /** Rougher ground further off. */
  meadow: string;
  gravel: string;
  /** Under trees. */
  soil: string;
  /** Tree tops from far away. */
  trees: string;
  /** 1 where unmapped ground is pavement rather than grass. */
  urban: number;
  /** Unmapped ground is sand. */
  sandy?: boolean;
}

/** What grows and what is painted at a circuit. The light comes from the data. */
export interface Mood {
  land: Land;
  /** What grows there, repeated for how common each is. */
  trees: readonly TreeKind[];
  /** How much of the country is wooded, where nobody has mapped it. */
  wooded: number;
  kerbs: readonly [string, string];
  /** Tarmac run-off, where it is painted. */
  paint: readonly [string, string] | null;
  /** Terracotta and shutters. */
  southern: boolean;
  /** What the fronts are painted, where they have shutters, and balconies all the way up. */
  fronts?: readonly string[];
  /** Tall buildings are glass. */
  downtown: boolean;
  /** Far country: how built up, and how rocky. */
  built: number;
  bare: number;
  water: string;
  /** How much the buildings show off after dark. */
  neon: number;
}

const RED: Mood["kerbs"] = ["#b3141b", "#e4e2dc"];
const PARK: Mood = {
  land: { lawn: "#5f7038", dry: "#8c8458", meadow: "#666d3c", gravel: "#b7a27a", soil: "#4c4029", trees: "#36442a", urban: 0 },
  trees: ["oak", "beech", "oak", "beech", "poplar"], wooded: 0.55, kerbs: RED, paint: null,
  southern: false, downtown: false, built: 0.25, bare: 0, water: "#141c18", neon: 0,
};
const FOREST: Mood = {
  ...PARK, land: { ...PARK.land, lawn: "#5a6b38", meadow: "#5d673a", soil: "#43381f", trees: "#28351f" },
  trees: ["fir", "fir", "beech", "fir", "oak"], wooded: 0.85, built: 0.1,
};
const DRY: Mood = {
  ...PARK, land: { lawn: "#737444", dry: "#a39363", meadow: "#857c50", gravel: "#bba177", soil: "#5a4a2f", trees: "#434a2c", urban: 0 },
  trees: ["olive", "gum", "oak", "olive"], wooded: 0.35, southern: true, bare: 0.3,
};
const DESERT: Mood = {
  ...PARK, land: { lawn: "#6e743f", dry: "#c0a372", meadow: "#c2a474", gravel: "#cfb283", soil: "#a88a5e", trees: "#5d6238", urban: 0, sandy: true },
  trees: ["palm"], wooded: 0.02, kerbs: ["#1f56ad", "#e4e2dc"], bare: 0.5, built: 0.15, water: "#0b2c33",
};
const TROPIC: Mood = {
  ...PARK, land: { lawn: "#586c33", dry: "#8f8c50", meadow: "#546633", gravel: "#c4ac82", soil: "#4a3c24", trees: "#2a3d20", urban: 0 },
  trees: ["palm", "gum", "beech", "palm"], wooded: 0.6, water: "#13251f",
};
/** Paving, with a little planting. */
const CITY: Mood = {
  ...PARK, land: { ...PARK.land, urban: 1 }, trees: ["oak", "gum", "beech"], wooded: 0.25, downtown: true, built: 0.8,
};

const BY_CIRCUIT: Record<string, Mood> = {
  spa: FOREST,
  red_bull_ring: { ...FOREST, trees: ["fir", "fir", "beech", "fir"], bare: 0.35, built: 0.15 },
  suzuka: { ...FOREST, trees: ["oak", "beech", "fir", "oak"], built: 0.4, kerbs: ["#b3141b", "#e4e2dc"] },
  monza: { ...PARK, land: { ...PARK.land, lawn: "#5c6e36" }, trees: ["oak", "beech", "poplar", "oak"], wooded: 0.7, southern: true, built: 0.45, bare: 0.2, kerbs: ["#b3141b", "#e8e6df"] },
  silverstone: { ...PARK, wooded: 0.3, built: 0.08 },
  losail: { ...DESERT, paint: ["#1d6f86", "#2e93a5"] },
  yas_marina: { ...DESERT, land: { ...DESERT.land, lawn: "#5f7539" }, paint: ["#1d63a8", "#2a86bd"], built: 0.35, downtown: true, neon: 0.6 },
  vegas: { ...CITY, land: { ...DESERT.land, urban: 1, sandy: false, meadow: "#a08a68" }, trees: ["palm"], wooded: 0.02, bare: 0.9, built: 0.75, neon: 1 },
  americas: { ...DRY, southern: false, kerbs: ["#b3141b", "#24479c"], paint: ["#a81e26", "#24479c"], bare: 0, built: 0.12 },
  zandvoort: { ...DRY, land: { ...DRY.land, lawn: "#6f7644", meadow: "#958d60", gravel: "#c8b48b" }, southern: false, kerbs: ["#d0641a", "#e4e2dc"], wooded: 0.12, built: 0.3, bare: 0, water: "#1c2c30", trees: ["gum", "olive", "bush"] },
  madring: { ...DRY, land: { ...DRY.land, urban: 0.0 }, built: 0.6, kerbs: ["#b3141b", "#e9c23a"] },
  baku: { ...CITY, trees: ["poplar", "oak", "olive"], southern: true, fronts: ["#d9c39a", "#e2d0ab", "#cbb384", "#d8c7a8", "#e8dcc2", "#c9ae80"], bare: 0.7, water: "#1a2d2e" },
  catalunya: { ...DRY, wooded: 0.5, trees: ["olive", "gum", "poplar", "oak"], built: 0.5 },
  hungaroring: { ...PARK, land: { ...PARK.land, lawn: "#69733e", meadow: "#7b7848" }, wooded: 0.5, kerbs: ["#b3141b", "#e4e2dc"] },
  albert_park: { ...PARK, land: { ...PARK.land, lawn: "#6b783f" }, trees: ["gum", "gum", "oak", "palm"], wooded: 0.4, built: 0.85, downtown: true, water: "#1b2a28" },
  villeneuve: { ...PARK, trees: ["beech", "oak", "poplar", "gum"], built: 0.7, downtown: true, water: "#16262b" },
  marina_bay: { ...CITY, land: { ...TROPIC.land, urban: 1 }, trees: ["palm", "gum", "beech"], water: "#0f2224", neon: 0.7 },
  sepang: { ...TROPIC, wooded: 0.8, built: 0.15 },
  miami: { ...TROPIC, land: { ...TROPIC.land, urban: 1 }, trees: ["palm", "palm", "gum"], built: 0.7, wooded: 0.25, paint: ["#1f7f86", "#2b8f93"], water: "#12353a", neon: 0.4 },
  monaco: { ...CITY, land: { ...DRY.land, urban: 1, lawn: "#4c6a30", dry: "#6f7440", meadow: "#51683a", trees: "#3f5230" }, trees: ["olive", "palm", "gum", "palm"], southern: true, downtown: false, fronts: ["#f0e2c4", "#f4ecdc", "#eccfa0", "#f2dcae", "#f3f0e8", "#e6b48e", "#edd3b4", "#f0e6cf"], built: 1, bare: 0.75, water: "#0a2a38" },
  interlagos: { ...PARK, land: { ...PARK.land, lawn: "#5a6e35" }, trees: ["gum", "oak", "palm", "gum"], kerbs: ["#1f7f3f", "#e0ba2e"], southern: true, built: 0.95, downtown: true, water: "#1d2a22" },
  shanghai: { ...PARK, land: { ...PARK.land, lawn: "#62713a" }, built: 0.6, downtown: true, trees: ["beech", "poplar", "oak"] },
  rodriguez: { ...DRY, land: { ...DRY.land, lawn: "#68753f" }, trees: ["gum", "oak", "poplar"], built: 1, bare: 0.4 },
};

export const moodFor = (circuitId: string): Mood => BY_CIRCUIT[circuitId] ?? PARK;
