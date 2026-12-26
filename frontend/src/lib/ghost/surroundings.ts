/**
 * What stands beside the lap, as written by `scripts/build_ghost_surroundings.py`.
 *
 * One file per circuit under `public/ghost/world/`, with two pictures of the
 * ground beside it. Positions are tenths of a metre east and north of the
 * payload's origin; the scene's z is minus north.
 */

import type { TrackTerrain } from "@/lib/circuit-geometry";

/** In the order the script writes them. */
export const STYLES = ["plain", "pit", "shed", "canopy", "house", "flats", "office", "stone", "belle", "decks"] as const;
export type Style = (typeof STYLES)[number];
export const ROOFS = ["", "flat", "gabled", "hipped", "pyramidal", "dome", "round", "skillion", "onion", "mansard"] as const;
export const CROWNS = ["box", "drum", "dome", "spire"] as const;
export const RAILS = ["fence", "wall", "hedge", "rail"] as const;

export interface GhostBlock {
  s: number;
  /** Height and, for something held up off the ground, its underside. Tenths of a metre. */
  h: number;
  l?: number;
  r?: number;
  /** Colours of its walls and its roof, where somebody knows them. */
  c?: number;
  q?: number;
  /** Its height is from the ground at its highest, not its lowest. */
  u?: 1;
  /**
   * Towers and domes on top of it: shape, east, north, height above the roof,
   * width, depth and height in tenths of a metre, degrees turned, two colours.
   */
  x?: number[][];
  p: number[];
}

export interface GhostStand {
  h: number;
  roof: boolean;
  /** Along the front, so that the seats are on the left of travel. */
  p: number[];
  /** How deep it is behind each of those. */
  d: number[];
}

export interface GhostSurroundings {
  version: number;
  id: string;
  origin: { lat: number; lon: number };
  /** The rectangle the two pictures cover. */
  ground: { e_min_m: number; n_max_m: number; width_m: number; height_m: number };
  terrain: TrackTerrain;
  /** Rings of heights round the circuit, nearest first, out to where the haze ends it. */
  country: { e_m: number; n_m: number; radii_m: number[]; spokes: number; u_m: number[]; sea_m: number };
  blocks: GhostBlock[];
  stands: GhostStand[];
  /** Those are all of them, though this is a street circuit. */
  placed?: boolean;
  rails: { k: number; p: number[] }[];
  trees_dm: number[];
  /** Threes: east, north, and bearing in degrees anticlockwise from east. */
  cars: number[];
  /** Fours: the same, and how long. */
  boats: number[];
  waters: { u: number; p: number[]; holes: number[][]; swim?: boolean }[];
  bridges: { p: [number, number]; way: [number, number]; w: number; s: number; foot: boolean }[];
  /** Stretches of the lap in a tunnel, metres. `to` can run past the line. */
  tunnels: [number, number][];
  marks: { kind: "wheel" | "sphere"; p: [number, number]; h: number; size: number; turn: number }[];
  attribution: string;
}

export const surroundingsUrl = (circuitId: string) => `/ghost/world/${circuitId}.json`;
/** `a` is gravel, tarmac and water in red, green and blue; `b` grass, woodland and paving. */
export const groundUrl = (circuitId: string, part: "a" | "b") => `/ghost/world/${circuitId}-${part}.webp`;
