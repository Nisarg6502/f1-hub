import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RoadField } from "@/components/ghost/scene/build";
import { buildCrossovers, findCrossovers, overAir } from "@/components/ghost/scene/crossover";
import { buildSkirts, Ground } from "@/components/ghost/scene/ground";
import { buildBridges } from "@/components/ghost/scene/overhead";
import { Road } from "./road";
import type { GhostSurroundings } from "./surroundings";
import type { GhostPayload } from "./types";

const PUBLIC = join(__dirname, "../../../public/ghost");
const tracks = readdirSync(join(PUBLIC, "2026")).filter((name) => name.endsWith(".json"))
  .map((name) => (JSON.parse(readFileSync(join(PUBLIC, "2026", name), "utf8")) as GhostPayload).track);

describe("a lap that crosses itself", () => {
  it("is Suzuka, once, with room for a car underneath", () => {
    for (const track of tracks) {
      const road = new Road(track), found = findCrossovers(road, new RoadField(road));
      expect(found, track.id).toHaveLength(track.id === "suzuka" ? 1 : 0);
      for (const { over, under } of found) expect(road.center[over * 3 + 1] - road.center[under * 3 + 1]).toBeGreaterThan(5);
    }
  });

  it("leaves the way open below, and the road clear above", () => {
    const track = tracks.find(({ id }) => id === "suzuka")!;
    const map = JSON.parse(readFileSync(join(PUBLIC, "world", "suzuka.json"), "utf8")) as GhostSurroundings;
    const road = new Road(track), field = new RoadField(road), ground = new Ground(road, field, map);
    const crossovers = findCrossovers(road, field), { under, over } = crossovers[0];
    // Nothing between the wheels and the roll hoop for twenty metres either side, on either road.
    const solids = [
      ...buildSkirts(road, ground, (i, side) => overAir(crossovers, road.count, i, side)),
      buildCrossovers(crossovers, road, ground).build(),
      ...[buildBridges(map, road, ground, crossovers)].filter((bridge) => !bridge.empty).map((bridge) => bridge.build()),
    ];
    const reach = Math.round(20 / road.spacing);
    for (const middle of [under, over]) {
      for (const geometry of solids) {
        const at = geometry.getAttribute("position"), index = geometry.getIndex()!;
        for (let t = 0; t < index.count; t += 3) {
          const corners = [0, 1, 2].map((k) => index.getX(t + k));
          for (let i = middle - reach; i <= middle + reach; i += 1) {
            const x = road.center[i * 3], y = road.center[i * 3 + 1] + 0.8, z = road.center[i * 3 + 2];
            // Does this triangle cut the line across the road at the height of a car?
            const rx = road.right[i * 3], rz = road.right[i * 3 + 2], tx = road.tangent[i * 3], tz = road.tangent[i * 3 + 2];
            const local = corners.map((c) => {
              const dx = at.getX(c) - x, dz = at.getZ(c) - z;
              return { along: dx * tx + dz * tz, across: dx * rx + dz * rz, up: at.getY(c) - y };
            });
            if (local.every(({ along }) => along > 0) || local.every(({ along }) => along < 0)) continue;
            if (local.every(({ up }) => up > 0) || local.every(({ up }) => up < 0)) continue;
            // Only faces wholly within the road's own width can be in the way.
            const half = Math.min(road.halfLeft[i], road.halfRight[i]) - 0.5;
            expect(local.every(({ across }) => Math.abs(across) < half)).toBe(false);
            const crossing = local.every(({ across }) => across > half) || local.every(({ across }) => across < -half);
            if (!crossing) {
              // It spans the edge of the road: fine as long as it is not a wall across it.
              const spread = Math.max(...local.map(({ across }) => across)) - Math.min(...local.map(({ across }) => across));
              expect(spread, `something ${spread.toFixed(1)} m wide stands across the road at ${Math.round(i * road.spacing)} m`).toBeLessThan(half);
            }
          }
        }
      }
    }
  });
});
