/**
 * Which ghost laps are hidden from this visitor. Server components only.
 *
 * Not `getSpoilerContext`: that reports nothing hidden when the calendar cannot
 * be fetched, which is safe only where the results come from the same backend.
 * Ghost laps are static files. With the backend down they are still here, pole
 * and all, so a round the calendar is silent about is judged by its own date.
 */

import { getSeasonRaces, type Race } from "../api";
import { findHiddenRound, firstResultSessionMs, hiddenRounds, type HiddenRound } from "../spoilers";
import { getSpoilerPrefs } from "../spoilers-server";
import { ghostRounds } from "./manifest";
import type { GhostManifestEntry } from "./types";

/**
 * The calendar row we would have had. `entry.date` is qualifying day; without
 * one the round counts as brand new, so it stays covered. The race is put two
 * days later, never sooner than it really is, because auto-reveal counts from it
 * and must not come early.
 */
function standIn(entry: GhostManifestEntry, season: number, nowMs: number): Race {
  const qualifying = entry.date ?? new Date(nowMs).toISOString().slice(0, 10);
  const race = new Date(`${qualifying}T00:00:00Z`);
  race.setUTCDate(race.getUTCDate() + 2);
  return {
    season: String(season),
    round: String(entry.round),
    raceName: entry.raceName,
    date: race.toISOString().slice(0, 10),
    Qualifying: { date: qualifying },
  };
}

export interface GhostSpoilers {
  /** Hidden rounds of the season, in round order. */
  hidden: HiddenRound[];
  round: (round: string | number) => HiddenRound | null;
}

export async function getGhostSpoilers(season: number, nowMs = Date.now()): Promise<GhostSpoilers> {
  const prefs = await getSpoilerPrefs();
  if (!prefs.on) return { hidden: [], round: () => null };
  let races: Race[] = [];
  try {
    races = (await getSeasonRaces(season)).races ?? [];
  } catch {
    // Every round falls back to its own date.
  }
  const dated = new Set(races.filter((race) => firstResultSessionMs(race) !== null).map((race) => Number(race.round)));
  const missing = ghostRounds(season).filter((entry) => !dated.has(entry.round));
  const hidden = hiddenRounds([...races, ...missing.map((entry) => standIn(entry, season, nowMs))], prefs, nowMs, season);
  return { hidden, round: (round) => findHiddenRound(hidden, season, round) };
}
