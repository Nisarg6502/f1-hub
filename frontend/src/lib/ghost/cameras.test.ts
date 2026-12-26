import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { fenceAlong, planShots, raiseBarriers, RoadField, Skyline } from "@/components/ghost/scene/build";
import { clearFromAbove, flightAt, isUnder, perchOffset, planFlight } from "@/components/ghost/scene/flight";
import { Ground } from "@/components/ghost/scene/ground";
import { moodFor } from "@/components/ghost/scene/moods";
import { tunnelsOf } from "@/components/ghost/scene/overhead";
import { mappedStands, standBlocks } from "@/components/ghost/scene/stands";
import { buildTown } from "@/components/ghost/scene/town";
import { LapPlayer } from "./lap";
import { Road, STREET_CIRCUITS } from "./road";
import type { GhostSurroundings } from "./surroundings";
import type { GhostPayload } from "./types";

const PUBLIC = join(__dirname, "../../../public/ghost");
const rounds = readdirSync(join(PUBLIC, "2026")).filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(join(PUBLIC, "2026", name), "utf8")) as GhostPayload)
  .sort((a, b) => a.round - b.round);

type Spot = readonly [x: number, y: number, z: number];

/** Asks the outlines of what stands there, not the map of heights the cameras were planned with. */
function behind(blocks: readonly { ring: number[]; top: number }[]) {
  const boxes = blocks.map(({ ring, top }) => {
    const xs = ring.filter((_, i) => i % 2 === 0), zs = ring.filter((_, i) => i % 2 === 1);
    return { ring, top, x0: Math.min(...xs), x1: Math.max(...xs), z0: Math.min(...zs), z1: Math.max(...zs) };
  });
  return ([ax, ay, az]: Spot, [bx, by, bz]: Spot): boolean => {
    const near = boxes.filter((b) => b.x1 > Math.min(ax, bx) && b.x0 < Math.max(ax, bx) && b.z1 > Math.min(az, bz) && b.z0 < Math.max(az, bz));
    const steps = near.length ? Math.ceil(Math.hypot(bx - ax, bz - az)) : -1;
    for (let k = 0; k <= steps; k += 1) {
      const u = k / steps, x = ax + (bx - ax) * u, y = ay + (by - ay) * u, z = az + (bz - az) * u;
      for (const { ring, top, x0, x1, z0, z1 } of near) {
        if (y >= top || x <= x0 || x >= x1 || z <= z0 || z >= z1) continue;
        let inside = false;
        for (let i = 0, j = ring.length - 2; i < ring.length; j = i, i += 2) {
          if (ring[i + 1] > z !== ring[j + 1] > z && x < ((ring[j] - ring[i]) * (z - ring[i + 1])) / (ring[j + 1] - ring[i + 1]) + ring[i]) inside = !inside;
        }
        if (inside) return true;
      }
    }
    return false;
  };
}

describe.each(rounds.map((payload) => [payload.circuitId, payload] as const))("%s", (id, payload) => {
  it("never points a camera at a building or a grandstand with the car behind it", () => {
    const map = JSON.parse(readFileSync(join(PUBLIC, "world", `${id}.json`), "utf8")) as GhostSurroundings;
    const road = new Road(payload.track), field = new RoadField(road), ground = new Ground(road, field, map), mood = moodFor(id);
    const pole = new LapPlayer(payload.laps[0], payload.dt, road.length, payload.gearRatios);
    const blocks = [
      ...buildTown(map, ground, { southern: mood.southern, downtown: mood.downtown, fronts: mood.fronts })?.blocks ?? [],
      ...mappedStands(map, field).flatMap((stand) => standBlocks(stand, ground)),
    ];
    const skyline = new Skyline(ground, road), tunnels = tunnelsOf(map);
    blocks.forEach(({ ring, top }) => skyline.addRing(ring, top));
    raiseBarriers(skyline, road, field, fenceAlong(road, field, STREET_CIRCUITS.has(id) ? null : []));
    const flight = planFlight(road, skyline, pole, tunnels);
    const shots = planShots(road, field, skyline, pole, [], tunnels, flight);
    const hidden = behind(blocks);

    const perch = { turn: 0, tilt: 0, sway: 0 }, from = { x: 0, y: 0, z: 0 };
    let lost = 0, blind = 0, unseen = 0, turned = 0, last = NaN;
    for (let t = 0; t < pole.seconds; t += 0.2) {
      // Where the car really was, not down the middle of the road.
      const s = pole.distanceAt(t), i = road.indexAt(s), lat = pole.lateralAt(t);
      const car: Spot = [road.center[i * 3] + road.right[i * 3] * lat, road.center[i * 3 + 1] + 0.6, road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat];
      flightAt(flight, road, s, perch);
      if (!Number.isNaN(last)) turned = Math.max(turned, Math.abs(perch.turn - last) / 0.2);
      last = perch.turn;
      if (clearFromAbove(flight, road, s, s)) {
        for (const way of [-1, 0, 1]) {
          perchOffset(Math.atan2(road.tangent[i * 3 + 2], road.tangent[i * 3]) + perch.turn + way * perch.sway, perch.tilt, from);
          if (hidden([car[0] + from.x, car[1] + from.y, car[2] + from.z], car)) lost += 0.2 / 3;
        }
      } else if (!isUnder(tunnels, road, s)) unseen += 0.2;
      const shot = shots.find((one) => s >= one.from && s < one.to) ?? shots[shots.length - 1];
      if (!shot.camera) blind += 0.2;
      else if (hidden([shot.camera.x, shot.camera.y, shot.camera.z], car)) lost += 0.2;
    }
    expect(lost).toBeLessThan(0.3);
    // Giving up is for tunnels, and for roofs that reach out over the road.
    expect(unseen).toBeLessThan(2);
    // It works its way round. It never whips round.
    expect(turned).toBeLessThan(1.2);
    // Somewhere beside the road can see nearly all of it, narrow streets included.
    expect(blind).toBeLessThan(6);
  });
});

it("holds the overhead view still while the lap is being wound", () => {
  const road = new Road(rounds[0].track), bins = 40;
  const ramp = Float32Array.from({ length: bins }, (_, k) => k / bins);
  const flight = { turn: ramp, tilt: ramp, sway: ramp, clear: new Uint8Array(bins).fill(1), under: [] };
  const perch = { turn: 0.7, tilt: 0.65, sway: 0.5 };
  for (let s = 0; s < road.length; s += 50) flightAt(flight, road, s, perch, 0);
  expect(perch).toEqual({ turn: 0.7, tilt: 0.65, sway: 0.5 });
  // And goes straight to its place on a cut.
  flightAt(flight, road, road.length / 2, perch, 1);
  expect(perch.turn).toBeCloseTo(0.5, 2);
});

it("writes on buildings so that the street can read it", () => {
  // Outlines on the map run either way round, and a sign follows the wall.
  const { circuitId: id, track } = rounds.find((payload) => payload.circuitId === "marina_bay")!;
  const map = JSON.parse(readFileSync(join(PUBLIC, "world", `${id}.json`), "utf8")) as GhostSurroundings;
  const road = new Road(track), ground = new Ground(road, new RoadField(road), map);
  const walls = buildTown(map, ground, { southern: false, downtown: true })!.walls;
  const at = walls.getAttribute("position"), out = walls.getAttribute("normal"), uv = walls.getAttribute("uv");
  let right = 0, wrong = 0;
  for (let v = 0; v < at.count; v += 4) {
    const along = uv.getX(v + 1) - uv.getX(v);
    if (Math.abs(out.getY(v)) > 0.1 || Math.abs(along) < 8) continue;
    // Facing the wall, right is up crossed with the way it faces.
    const across = (at.getX(v + 1) - at.getX(v)) * out.getZ(v) - (at.getZ(v + 1) - at.getZ(v)) * out.getX(v);
    if (across * along > 0) right += 1;
    else wrong += 1;
  }
  expect(right).toBeGreaterThan(1000);
  expect(wrong).toBe(0);
});
