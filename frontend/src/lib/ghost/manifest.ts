/** Which rounds have a ghost lap. Written by `scripts/build_ghost_laps.py`. */

import data from "./manifest.json";
import type { GhostManifest, GhostManifestEntry } from "./types";

const manifest = data as unknown as GhostManifest;

/** Newest first. */
export const GHOST_SEASONS: number[] = Object.keys(manifest.seasons).map(Number).sort((a, b) => b - a);

export function ghostRounds(season: number | string): GhostManifestEntry[] {
  // `season` comes from the address bar, where "constructor" is as good a guess as any.
  return Object.hasOwn(manifest.seasons, String(season)) ? manifest.seasons[String(season)] : [];
}

export function findRound(season: number | string, round: number | string): GhostManifestEntry | null {
  return ghostRounds(season).find((entry) => String(entry.round) === String(round)) ?? null;
}

/** Newest ghost lap at each circuit, by Ergast circuit id. */
export function ghostLapsByCircuit(): Record<string, string> {
  const pages: Record<string, string> = {};
  for (const season of GHOST_SEASONS) {
    for (const entry of ghostRounds(season)) pages[entry.circuitId] ??= `/ghost/${season}/${entry.round}`;
  }
  return pages;
}

/** The page for a round, or null if that round has no ghost lap. */
export function ghostHref(season: number | string, round: number | string): string | null {
  return findRound(season, round) ? `/ghost/${season}/${round}` : null;
}
