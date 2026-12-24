import type { Land } from "./materials";

/** What grows and what is painted at a circuit. The light comes from the data. */
export interface Mood {
  land: Land;
  /** Columns of the tree sheet, repeated for how common each is. */
  trees: readonly number[];
  /** How much of the country is wooded, where nobody has mapped it. */
  wooded: number;
  kerbs: readonly [string, string];
}

const RED: Mood["kerbs"] = ["#a5161c", "#d9d7d0"];
const PARK: Mood = {
  land: { grass: "#4d5834", wild: "#474f33", gravel: "#b3a27f" }, trees: [0, 1, 0, 1, 1], wooded: 0.6, kerbs: RED,
};
const FOREST: Mood = {
  land: { grass: "#4a5832", wild: "#363f28", gravel: "#a99c82" }, trees: [2, 2, 0, 2, 1], wooded: 0.95, kerbs: RED,
};
const DRY: Mood = {
  land: { grass: "#696341", wild: "#7d7050", gravel: "#bda77c" }, trees: [1, 0, 1], wooded: 0.3, kerbs: RED,
};
const DESERT: Mood = {
  land: { grass: "#8d7a55", wild: "#a38a60", gravel: "#c2a878" }, trees: [3], wooded: 0.12, kerbs: ["#2657a8", "#d9d7d0"],
};
const TROPIC: Mood = {
  land: { grass: "#46552f", wild: "#3b482b", gravel: "#b3a27f" }, trees: [3, 0, 1, 0], wooded: 0.45, kerbs: RED,
};

/** Paving, with a little planting. */
const CITY: Mood = {
  land: { grass: "#57564c", wild: "#5e5c51", gravel: "#a89f8c" }, trees: [1, 3, 0], wooded: 0.3, kerbs: RED,
};

const BY_CIRCUIT: Record<string, Mood> = {
  spa: FOREST, red_bull_ring: { ...FOREST, trees: [2, 0, 2, 1] }, suzuka: { ...FOREST, trees: [0, 1, 0, 2] },
  monza: { ...FOREST, trees: [0, 1, 0] },
  losail: DESERT, yas_marina: DESERT, vegas: { ...CITY, land: { grass: "#625b4e", wild: "#6d6353", gravel: "#b39d78" }, trees: [3], wooded: 0.12 },
  americas: { ...DRY, kerbs: ["#a5161c", "#2657a8"] }, zandvoort: { ...DRY, kerbs: ["#c8641c", "#d9d7d0"] },
  madring: DRY, baku: { ...CITY, trees: [1, 0] }, catalunya: DRY, hungaroring: { ...PARK, kerbs: ["#a5161c", "#d9d7d0"] },
  marina_bay: TROPIC, sepang: { ...TROPIC, wooded: 0.7 }, miami: { ...TROPIC, trees: [3, 3, 0] },
  monaco: CITY, interlagos: { ...PARK, kerbs: ["#1f7a3c", "#d6b52a"] },
};

export const moodFor = (circuitId: string): Mood => BY_CIRCUIT[circuitId] ?? PARK;
