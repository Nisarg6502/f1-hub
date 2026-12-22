import type { Mood } from "./materials";

/**
 * Every circuit is run at night, but not the same night.
 *
 * Only the sky and the ground colour change, so the cars and the light they
 * throw read the same everywhere.
 */
const EMBER: Mood = {
  id: "ember",
  zenith: "#05060c",
  horizon: "#1c1118",
  glow: "#7a2a10",
  ground: "#0b0807",
  fog: "#150d0f",
  key: "#a9bbff",
  keyIntensity: 0.75,
  ambient: 0.55,
  stars: 0.9,
  land: "#141c13",
  verge: "#26352a",
};

const FOREST: Mood = {
  ...EMBER,
  id: "forest",
  zenith: "#04070f",
  horizon: "#141a26",
  glow: "#5e2a1a",
  fog: "#0d1118",
  land: "#101f15",
  verge: "#233c26",
};

const DESERT: Mood = {
  ...EMBER,
  id: "desert",
  zenith: "#070510",
  horizon: "#2a1518",
  glow: "#93381a",
  fog: "#1a1010",
  land: "#2b1e13",
  verge: "#453425",
};

const NEON: Mood = {
  ...EMBER,
  id: "neon",
  zenith: "#06050f",
  horizon: "#1d1029",
  glow: "#6a1f3c",
  fog: "#130d18",
  stars: 0.4,
  land: "#181820",
  verge: "#2c2c34",
};

const BY_CIRCUIT: Record<string, Mood> = {
  spa: FOREST, suzuka: FOREST, red_bull_ring: FOREST, monza: FOREST, silverstone: FOREST,
  losail: DESERT, yas_marina: DESERT, americas: DESERT, zandvoort: DESERT, sepang: FOREST,
  vegas: NEON, marina_bay: NEON, miami: NEON, monaco: NEON, baku: NEON, madring: NEON,
};

export const moodFor = (circuitId: string): Mood => BY_CIRCUIT[circuitId] ?? EMBER;
