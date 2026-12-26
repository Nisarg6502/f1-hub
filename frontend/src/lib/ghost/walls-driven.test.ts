import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RoadField } from "@/components/ghost/scene/build";
import { Ground } from "@/components/ghost/scene/ground";
import { calibrate, autopilot, settleGear, spawn, step, type DriveWorld } from "./physics";
import { LapPlayer } from "./lap";
import { emptyPose, Road, STREET_CIRCUITS } from "./road";
import type { GhostSurroundings } from "./surroundings";
import type { GhostPayload } from "./types";

const PUBLIC = join(__dirname, "../../../public/ghost");
const rounds = readdirSync(join(PUBLIC, "2026")).filter((name) => name.endsWith(".json"))
  .map((name) => JSON.parse(readFileSync(join(PUBLIC, "2026", name), "utf8")) as GhostPayload)
  .sort((a, b) => a.round - b.round);

describe.each(rounds.map((payload) => [payload.circuitId, payload] as const))("%s", (id, payload) => {
  const road = new Road(payload.track);

  it("has a barrier on both sides all the way round", () => {
    const { wall_dm_l: left, wall_dm_r: right, wall_kind_l: kinds, e_dm: east } = payload.track;
    expect(left).toHaveLength(east.length);
    expect(right).toHaveLength(east.length);
    expect(kinds).toMatch(/^[12]+$/);
    for (const side of [road.wallLeft, road.wallRight]) {
      expect(Math.min(...side)).toBeGreaterThan(STREET_CIRCUITS.has(id) ? 1.2 : 2.2);
      expect(Math.max(...side)).toBeLessThan(35);
    }
  });

  it("comes with the surroundings that were measured from the same place", () => {
    const map = JSON.parse(readFileSync(join(PUBLIC, "world", `${id}.json`), "utf8")) as GhostSurroundings;
    expect(map.id).toBe(id);
    expect(map.origin).toEqual(payload.track.origin);
    expect(map.terrain.u_dm).toHaveLength(map.terrain.nx * map.terrain.ny);
    expect(map.country.u_m).toHaveLength(map.country.radii_m.length * map.country.spokes);
    expect(map.blocks.length + map.stands.length).toBeGreaterThan(20);
    // Nothing stands on the road.
    for (const block of map.blocks) {
      for (let k = 0; k < block.p.length; k += 2) {
        const x = block.p[k] / 10, z = -block.p[k + 1] / 10;
        for (let i = 0; i < road.count; i += 2) {
          const away = Math.hypot(road.center[i * 3] - x, road.center[i * 3 + 2] - z);
          if (away < 5) throw new Error(`${id}: a building stands ${away.toFixed(1)} m from the middle of the road at ${Math.round(i * road.spacing)} m`);
        }
      }
    }
  });

  it("lies under its own run-off, right out to the barrier", () => {
    const map = JSON.parse(readFileSync(join(PUBLIC, "world", `${id}.json`), "utf8")) as GhostSurroundings;
    const ground = new Ground(road, new RoadField(road), map);
    let worst = -Infinity, where = "";
    for (let i = 0; i < road.count; i += 3) {
      for (const side of [-1, 1]) {
        const reach = side === 1 ? road.halfRight[i] + road.wallRight[i] : road.halfLeft[i] + road.wallLeft[i];
        for (let lat = 0; lat <= reach; lat += 2) {
          const x = road.center[i * 3] + road.right[i * 3] * lat * side, z = road.center[i * 3 + 2] + road.right[i * 3 + 2] * lat * side;
          const over = ground.heightAt(x, z) - (road.center[i * 3 + 1] + road.rise(i, lat * side));
          if (over > worst) { worst = over; where = `${Math.round(i * road.spacing)} m, ${Math.round(lat * side)} m across`; }
        }
      }
    }
    expect(worst, where).toBeLessThan(0.05);
  });

  it("puts a car that has gone off at the same height live and in the replay", () => {
    const pose = emptyPose();
    for (let i = 0; i < road.count; i += 11) {
      for (const lat of [-road.halfLeft[i] - road.wallLeft[i], -3, 0, 4, road.halfRight[i] + road.wallRight[i]]) {
        road.pose(i * road.spacing + 1e-4, lat, pose);
        expect(Math.abs(pose.y - road.center[i * 3 + 1] - road.rise(i, lat))).toBeLessThan(0.02);
        expect(Math.hypot(pose.nx, pose.ny, pose.nz)).toBeCloseTo(1, 1);
      }
    }
  });

  it("does not carry you round if you only hold the throttle", () => {
    const pole = new LapPlayer(payload.laps[0], payload.dt, road.length, payload.gearRatios);
    const { spec } = calibrate(road, pole, 340);
    const world: DriveWorld = { road, spec, ratios: payload.gearRatios };
    const car = spawn(road, 0, 0, 50);
    settleGear(car, payload.gearRatios);
    const from = car.progress;
    let t = 0;
    for (; t < pole.seconds * 1.3 && car.progress - from < road.length; t += 1 / 120) step(car, { steer: 0, throttle: 1, brake: 0 }, world, 1 / 120);
    expect(car.progress - from).toBeLessThan(road.length);
    // Slow, but never stuck: steering away from the barrier gets you going again.
    const away = car.lat > 0 ? -1 : 1, before = { x: car.x, z: car.z };
    for (let k = 0; k < 120 * 6; k += 1) step(car, { steer: k < 90 ? away * 0.5 : 0, throttle: 1, brake: 0 }, world, 1 / 120);
    expect(Math.hypot(car.x - before.x, car.z - before.z)).toBeGreaterThan(15);
  });

  it("does not reward going straight on", () => {
    const pole = payload.laps.map((lap) => new LapPlayer(lap, payload.dt, road.length, payload.gearRatios))
      .reduce((a, b) => (b.seconds < a.seconds ? b : a));
    const { spec, ideal } = calibrate(road, pole, Math.max(...payload.laps.flatMap((lap) => lap.v)));
    const world: DriveWorld = { road, spec, ratios: payload.gearRatios };
    // Flat out, steering for the road a long way ahead, whatever lies between.
    const drive = (cut: boolean) => {
      const car = spawn(road, 0, pole.lateralAt(0), pole.speedAt(0) / 3.6);
      settleGear(car, world.ratios);
      const dt = 1 / 120;
      let t = 0;
      while (car.progress < road.length && t < pole.seconds * 2) {
        const input = autopilot(car, world, ideal);
        if (cut) {
          const i = road.indexAt(car.s + 45 + car.speed * 1.1);
          const to = Math.atan2(road.center[i * 3 + 2] - car.z, road.center[i * 3] - car.x) - car.heading;
          input.steer = Math.max(-1, Math.min(1, Math.sin(to) * 6));
          input.throttle = 1;
          input.brake = 0;
        }
        step(car, input, world, dt);
        t += dt;
      }
      return t;
    };
    expect(drive(true)).toBeGreaterThan(drive(false));
  });
});
