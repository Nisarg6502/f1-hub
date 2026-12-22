import { beforeEach, describe, expect, it, vi } from "vitest";

import type { Race } from "../api";
import { DEFAULT_SPOILER_PREFS, SPOILER_COOKIE, serializeSpoilerPrefs, type SpoilerPrefs } from "../spoilers";
import { findRound, ghostHref, ghostRounds } from "./manifest";
import { getGhostSpoilers } from "./spoilers";

const world = vi.hoisted(() => ({ cookie: "", races: null as unknown[] | null }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (world.cookie ? { name: SPOILER_COOKIE, value: world.cookie } : undefined) }),
}));
vi.mock("../api", () => ({
  getActiveSeasonYear: () => 2026,
  getSeasonRaces: async () => {
    if (world.races === null) throw new Error("backend down");
    return { races: world.races };
  },
}));

const last = ghostRounds(2026).at(-1)!;
const qualified = Date.parse(`${last.date}T14:00:00Z`);
const DAY = 86_400_000;
const calendar = (): Race[] =>
  ghostRounds(2026).map((entry) => ({
    season: "2026", round: String(entry.round), raceName: entry.raceName,
    date: new Date(Date.parse(`${entry.date}T00:00:00Z`) + DAY).toISOString().slice(0, 10), time: "13:00:00Z",
    Qualifying: { date: entry.date!, time: "13:00:00Z" },
  }));
const visitor = (prefs: Partial<SpoilerPrefs>) => {
  world.cookie = serializeSpoilerPrefs({ ...DEFAULT_SPOILER_PREFS, on: true, since: qualified, ...prefs });
};

describe("ghost laps in spoiler-free mode", () => {
  beforeEach(() => {
    world.cookie = "";
    world.races = calendar();
  });

  it("hides nothing with the mode off, even with the backend down", async () => {
    world.races = null;
    expect((await getGhostSpoilers(2026, qualified)).hidden).toEqual([]);
  });

  it.each([
    ["the calendar", () => calendar()],
    ["no backend", () => null],
    ["an empty calendar", () => []],
    ["a calendar without the round", () => calendar().slice(0, -1)],
  ])("hides the round just run with %s", async (_, races) => {
    world.races = races();
    visitor({});
    const spoilers = await getGhostSpoilers(2026, qualified);
    expect(spoilers.round(last.round)?.raceKey).toBe(`2026-${last.round}`);
    expect(spoilers.round(1)).toBeNull();
  });

  it("shows a round the visitor revealed, backend or not", async () => {
    visitor({ revealed: [`2026-${last.round}`] });
    expect((await getGhostSpoilers(2026, qualified)).round(last.round)).toBeNull();
    world.races = null;
    expect((await getGhostSpoilers(2026, qualified)).round(last.round)).toBeNull();
  });

  it("never reveals sooner without the calendar than with it", async () => {
    visitor({ autoRevealDays: 3 });
    for (let hours = 0; hours < 24 * 8; hours += 1) {
      const now = qualified + hours * 3_600_000;
      world.races = calendar();
      const known = (await getGhostSpoilers(2026, now)).round(last.round);
      world.races = null;
      const guessed = (await getGhostSpoilers(2026, now)).round(last.round);
      if (known) expect(guessed).not.toBeNull();
    }
    expect((await getGhostSpoilers(2026, qualified + 8 * DAY)).round(last.round)).toBeNull();
  });

  it("still covers last season's finale in January", async () => {
    visitor({ autoRevealDays: null });
    const january = Date.parse("2027-01-03T12:00:00Z");
    expect((await getGhostSpoilers(2026, january)).round(last.round)).not.toBeNull();
  });
});

describe("addresses nobody meant to type", () => {
  it.each(["constructor", "toString", "__proto__", "hasOwnProperty", "", "2025"])("%s has no rounds", (season) => {
    expect(ghostRounds(season)).toEqual([]);
    expect(findRound(season, 1)).toBeNull();
    expect(ghostHref(season, 1)).toBeNull();
  });
});
