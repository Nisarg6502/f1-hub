import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { listBests, loadBest, loadInitials, saveBest, saveInitials } from "./bests";
import { LapPlayer } from "./lap";
import { cleanInitials, decodeGhost, encodeGhost, peekGhost, type GhostContext } from "./share";
import type { GhostPayload } from "./types";

const FOLDER = join(process.cwd(), "public/ghost/2026");
const rounds = readdirSync(FOLDER).filter((name) => name.endsWith(".json"));

function setUp(name: string) {
  const payload = JSON.parse(readFileSync(join(FOLDER, name), "utf8")) as GhostPayload;
  const players = payload.laps.map(
    (lap) => new LapPlayer(lap, payload.dt, payload.track.length_m, payload.gearRatios),
  );
  const context: GhostContext = {
    season: payload.season, round: payload.round, pole: players[0],
    dt: payload.dt, ratios: payload.gearRatios, sectorLines: payload.sectorLines,
  };
  const slowest = players[players.length - 1];
  const tag = {
    season: payload.season, round: payload.round, seconds: slowest.seconds, assisted: true, initials: "ABC",
  };
  return { payload, players, context, slowest, tag };
}

describe("a lap in a link", () => {
  /** The same lap with a trip into the gravel, `metres` from the middle of the road, for a kilometre. */
  const astray = (name: string, metres: number) => {
    const { payload, context, tag } = setUp(name);
    const lap = payload.laps[payload.laps.length - 1];
    const wide = { ...lap, lat_cm: lap.lat_cm.map((lat, i) => (lap.s_dm[i] > 10_000 && lap.s_dm[i] < 20_000 ? metres * 100 : lat)) };
    const player = new LapPlayer(wide, payload.dt, payload.track.length_m, payload.gearRatios);
    const at = (text: string) => {
      const back = decodeGhost(text, context)!;
      const again = new LapPlayer(back.lap, payload.dt, payload.track.length_m, payload.gearRatios);
      return again.lateralAt(again.timeAt(1500));
    };
    return { text: encodeGhost(tag, player, context.pole)!, at };
  };

  it("takes the whole run-off with it, not only the road", () => {
    for (const metres of [-38, -14, 9, 26]) {
      const { text, at } = astray(rounds[0], metres);
      expect(Math.abs(at(text) - metres)).toBeLessThan(0.7);
    }
  });

  it("still opens a link from before, and reads it the old way", () => {
    const { text, at } = astray(rounds[0], 42);
    const bytes = Uint8Array.from(atob(text.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
    expect(bytes[0]).toBe(2);
    bytes[0] = 1;
    let sum = 0x5a;
    for (let k = 0; k < bytes.length - 1; k += 1) sum = (((sum << 1) | (sum >> 7)) & 255) ^ bytes[k];
    bytes[bytes.length - 1] = sum & 255;
    const old = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    // The first version counted in steps of ten centimetres all the way, to 12.7 m.
    expect(at(old)).toBeCloseTo(12.7, 1);
  });

  it.each(rounds)("survives the trip: %s", (name) => {
    const { payload, context, slowest, tag } = setUp(name);
    const text = encodeGhost(tag, slowest, context.pole)!;
    expect(text.length).toBeLessThan(1500);
    expect(text).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(peekGhost(text)).toEqual(tag);

    const back = decodeGhost(text, context);
    expect(back).not.toBeNull();
    const player = new LapPlayer(back!.lap, payload.dt, payload.track.length_m, payload.gearRatios);
    expect(player.seconds).toBe(slowest.seconds);
    let worst = 0;
    const sideways: number[] = [];
    let backwards = 0;
    for (let t = 0, s = -1; t < player.seconds; t += 0.1) {
      const now = player.distanceAt(t);
      if (now < s - 1e-3) backwards += 1;
      s = now;
      worst = Math.max(worst, Math.abs(now - slowest.distanceAt(t)));
      // Compared at the same place, since the line above already covers timing.
      sideways.push(Math.abs(player.lateralAt(t) - slowest.lateralAt(slowest.timeAt(now))));
    }
    expect(backwards).toBe(0);
    expect(worst).toBeLessThan(4);
    // Within a metre and a bit nearly everywhere. Only a hairpin apex, where a car
    // crosses the whole road in 20 m, gets rounded off by more.
    sideways.sort((a, b) => a - b);
    expect(sideways[Math.floor(sideways.length * 0.98)]).toBeLessThan(1.2);
    expect(sideways[sideways.length - 1]).toBeLessThan(3);
  });

  it("refuses damaged, foreign and made-up links", () => {
    const { context, slowest, tag } = setUp(rounds[0]);
    const text = encodeGhost(tag, slowest, context.pole)!;
    expect(decodeGhost(text, { ...context, round: context.round + 1 })).toBeNull();
    expect(decodeGhost(text.slice(0, -8), context)).toBeNull();
    const middle = Math.floor(text.length / 2);
    const swapped = text[middle] === "A" ? "B" : "A";
    expect(decodeGhost(text.slice(0, middle) + swapped + text.slice(middle + 1), context)).toBeNull();
    for (const junk of ["", "hello", "<script>alert(1)</script>", "A".repeat(900), "A".repeat(9000)]) {
      expect(decodeGhost(junk, context)).toBeNull();
      expect(peekGhost(junk)).toBeNull();
    }
  });

  it("only accepts three plain letters as initials", () => {
    expect(cleanInitials("max")).toBe("MAX");
    expect(cleanInitials(" a-b c4 ")).toBe("ABC");
    expect(cleanInitials("no")).toBeNull();
    expect(cleanInitials("<b>")).toBeNull();
  });
});

describe("personal bests", () => {
  const memory = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    };
  };

  it("keeps one lap per circuit", () => {
    const store = memory();
    const { context, slowest, tag } = setUp(rounds[0]);
    const text = encodeGhost(tag, slowest, context.pole)!;
    expect(loadBest(tag.season, tag.round, store)).toBeNull();
    expect(saveBest(tag.season, tag.round, text, store)).toBe(true);
    expect(loadBest(tag.season, tag.round, store)).toBe(text);
    expect(listBests(tag.season, store).get(tag.round)?.seconds).toBe(tag.seconds);
    expect(listBests(tag.season - 1, store).size).toBe(0);
  });

  it("shrugs off storage that is broken, full or tampered with", () => {
    const full = { getItem: () => "not json", setItem: () => { throw new Error("quota"); } };
    expect(loadBest(2026, 1, full)).toBeNull();
    expect(saveBest(2026, 1, "x", full)).toBe(false);
    expect(listBests(2026, full).size).toBe(0);
    const store = memory();
    store.setItem("apex.ghost.bests", '{"2026-1":"rubbish","2026-2":7}');
    expect(listBests(2026, store).size).toBe(0);
    saveInitials("ABC", store);
    expect(loadInitials(store)).toBe("ABC");
  });
});
