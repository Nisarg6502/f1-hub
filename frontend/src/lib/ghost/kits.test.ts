import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { kitFor } from "./kits";
import type { GhostPayload } from "./types";

const folder = join(process.cwd(), "public/ghost/2026");
const laps = readdirSync(folder)
  .filter((name) => /^\d+\.json$/.test(name))
  .flatMap((name) => (JSON.parse(readFileSync(join(folder, name), "utf8")) as GhostPayload).laps);

describe("the liveries", () => {
  it("has a sheet for every team that set a lap", () => {
    for (const team of new Set(laps.map((lap) => lap.team))) {
      const kit = kitFor(team);
      expect(kit, team).not.toBeNull();
      expect(existsSync(join(process.cwd(), "public", kit!.file)), kit!.file).toBe(true);
    }
  });

  it("has a number and a helmet for everyone who drove", () => {
    for (const { team, number, code } of laps) {
      const own = kitFor(team)?.drivers[number];
      expect(own?.patches.length, `${code} in the ${team}`).toBeGreaterThan(0);
      // A pattern the car shader knows, and three colours for it.
      expect(own?.helmet, code).toHaveLength(4);
      expect(["stripes", "squiggle", "swirl", "plain", "cap", "shards", "lion"], code).toContain(own!.helmet[0]);
      own!.helmet.slice(1).forEach((colour) => expect(colour, code).toMatch(/^#[0-9a-f]{6}$/));
    }
  });

  it("knows nothing of anyone else's", () => {
    expect(kitFor("")).toBeNull();
    expect(kitFor("APEX")).toBeNull();
  });
});
