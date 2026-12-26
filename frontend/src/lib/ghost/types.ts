/**
 * The Ghost Lap payload, as written by `scripts/build_ghost_laps.py`.
 *
 * One file per round under `public/ghost/<season>/<round>.json`. Everything is
 * measured from the start line: `track` sample 0 is the line, and every `s` is
 * metres past it.
 */

import type { TrackTerrain } from "@/lib/circuit-geometry";
import type { GhostConditions } from "./conditions";
import type { WingZones } from "./wings";

export interface GhostTrack {
  id: string;
  length_m: number;
  sample_spacing_m: number;
  e_dm: number[];
  n_dm: number[];
  u_dm: number[];
  grade_e4: number[];
  curv_e4: number[];
  half_width_dm_const: number;
  half_width_dm_l: number[] | null;
  half_width_dm_r: number[] | null;
  /**
   * From the edge of the road to the barrier, and what it is made of ("1" steel,
   * "2" concrete, a digit a sample). By `scripts/build_ghost_surroundings.py`.
   */
  wall_dm_l?: number[] | null;
  wall_dm_r?: number[] | null;
  wall_kind_l?: string | null;
  wall_kind_r?: string | null;
  bank_ddeg: number[] | null;
  terrain: TrackTerrain | null;
  origin: { lat: number; lon: number } | null;
  z_ref_m: number;
  corners: { name: string; s_m: number; direction: "left" | "right"; radius_m: number }[];
}

export interface GhostLap {
  code: string;
  driverId: string;
  given: string;
  family: string;
  number: number;
  team: string;
  /** Official qualifying position. */
  pos: number;
  seconds: number;
  segment: "Q1" | "Q2" | "Q3";
  sectors: [number, number, number] | null;
  /** Metres from the line x10, one every `dt` seconds, plus a last one at `seconds`. */
  s_dm: number[];
  /** Offset from the centreline in cm, positive to the right of travel. */
  lat_cm: number[];
  /** km/h. */
  v: number[];
  /** Throttle, 0-100. */
  th: number[];
  /** Brake, 0 or 1. The feed is on/off; it is never a pressure. */
  br: number[];
  /** `[seconds, gear]` at each change. */
  gears: [number, number][];
  /**
   * `[from, to]` seconds where F1's feed froze and a rival's data at the same
   * place on the road stands in. Usually empty.
   */
  filled: [number, number][];
}

export interface GridSlot {
  pos: number;
  code: string;
  family: string;
  team: string;
  seconds: number | null;
  segment: "Q1" | "Q2" | "Q3" | null;
}

export interface GhostPayload {
  version: number;
  season: number;
  round: number;
  raceName: string;
  circuitId: string;
  circuitName: string;
  locality: string;
  country: string;
  date: string | null;
  /** `gps` means the road was reconstructed from the cars; its width is an estimate. */
  roadSource: "surveyed" | "gps";
  dt: number;
  sectorLines: [number, number] | null;
  /** The light and the weather when the pole lap began. */
  conditions?: GhostConditions;
  /**
   * Where the wings may lie flat, from the FIA's circuit map by
   * `scripts/build_ghost_wings.py`. Missing or null where that is not known.
   */
  wings?: WingZones | null;
  /** rpm per km/h, by gear. */
  gearRatios: Record<string, number>;
  track: GhostTrack;
  laps: GhostLap[];
  grid: GridSlot[];
}

export interface GhostManifestEntry {
  round: number;
  raceName: string;
  circuitId: string;
  circuitName: string;
  locality: string;
  country: string;
  date: string | null;
  roadSource: "surveyed" | "gps";
  lengthM: number;
  topSpeed: number;
  laps: number;
  pole: {
    code: string;
    given: string;
    family: string;
    team: string;
    seconds: number;
    pos: number;
  };
  /** Seconds from pole to second. */
  gap: number;
  /** x, y, km/h triples in a 1000 x 1000 box, north up. */
  outline: number[];
}

export interface GhostManifest {
  version: number;
  seasons: Record<string, GhostManifestEntry[]>;
}

export function ghostUrl(season: number, round: number): string {
  return `/ghost/${season}/${round}.json`;
}
