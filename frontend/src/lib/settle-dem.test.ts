import { describe, expect, it } from "vitest";

import { settleDem, type RoadPoint } from "./settle-dem";

const SIZE = 200;
const METRES = 6;

function ring(height: (angle: number) => number): RoadPoint[] {
  return Array.from({ length: 600 }, (_, k) => {
    const a = (k / 600) * Math.PI * 2;
    return { px: 100 + 60 * Math.cos(a), py: 100 + 60 * Math.sin(a), height: height(a) };
  });
}

const pixel = (p: { px: number; py: number }) => Math.round(p.py) * SIZE + Math.round(p.px);

describe("settleDem", () => {
  it("takes off a tower beside the road and lands on the road's datum", () => {
    const ground = new Float32Array(SIZE * SIZE).fill(20);
    for (let y = 95; y < 110; y += 1) for (let x = 150; x < 165; x += 1) ground[y * SIZE + x] = 60;
    settleDem(ground, SIZE, SIZE, METRES, ring(() => 5));
    expect(Math.max(...ground)).toBeCloseTo(5, 3);
    expect(Math.min(...ground)).toBeCloseTo(5, 3);
  });

  it("meets a road that climbs, and keeps a real hill beyond it", () => {
    const ground = new Float32Array(SIZE * SIZE);
    for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) ground[y * SIZE + x] = x * 0.3;
    const road = ring((a) => 30 + 18 * Math.cos(a));
    settleDem(ground, SIZE, SIZE, METRES, road);
    for (const point of road) expect(Math.abs(ground[pixel(point)] - point.height)).toBeLessThan(0.6);
    expect(ground[100 * SIZE + 195] - ground[100 * SIZE + 5]).toBeGreaterThan(45);
  });

  it("keeps the ground under both of two legs side by side", () => {
    const ground = new Float32Array(SIZE * SIZE).fill(8);
    const out = Array.from({ length: 150 }, (_, k) => ({ px: 25 + k, py: 100, height: 4 }));
    const back = Array.from({ length: 150 }, (_, k) => ({ px: 174 - k, py: 103, height: 12 }));
    settleDem(ground, SIZE, SIZE, METRES, [...out, ...back]);
    expect(ground[100 * SIZE + 100]).toBeCloseTo(4, 3);
    expect(ground[103 * SIZE + 100]).toBeCloseTo(12, 3);
  });

  it("gives the ground to the lower road where two cross", () => {
    const ground = new Float32Array(SIZE * SIZE).fill(8);
    const across = Array.from({ length: 150 }, (_, k) => ({ px: 25 + k, py: 100, height: 4 }));
    const over = Array.from({ length: 150 }, (_, k) => ({ px: 100, py: 25 + k, height: 12 }));
    for (const road of [[...across, ...over], [...over, ...across]]) {
      const copy = ground.slice();
      settleDem(copy, SIZE, SIZE, METRES, road);
      expect(copy[100 * SIZE + 100]).toBeCloseTo(4, 3);
    }
  });
});
