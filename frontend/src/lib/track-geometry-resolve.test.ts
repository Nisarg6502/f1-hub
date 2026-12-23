import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { getBundledTrackGeometryId, listTrackGeometryIds, type TrackGeometryPayload } from "./circuit-geometry";
import { resolveTrackGeometry } from "./track-geometry-api";

const availability = {
  circuits: [
    { circuit_id: "monaco", ergast_circuit_id: "monaco", display_name: "Circuit de Monaco", url: "https://bucket/monaco.json" },
    { circuit_id: "suzuka", ergast_circuit_id: "suzuka", display_name: "Suzuka", url: "https://bucket/suzuka.json" },
  ],
  buildable: ["baku"],
} as unknown as Parameters<typeof resolveTrackGeometry>[1];

const resolve = (id: string) => resolveTrackGeometry(id, availability, getBundledTrackGeometryId(id));

describe("resolveTrackGeometry", () => {
  it("prefers the corrected bundled copy, then the bucket, then a build", () => {
    expect(resolve("monaco")).toMatchObject({ state: "ready", url: null, displayName: "Circuit de Monaco" });
    expect(resolve("suzuka")).toMatchObject({ state: "ready", url: "https://bucket/suzuka.json" });
    expect(resolve("baku").state).toBe("buildable");
    expect(resolve("nowhere").state).toBe("unavailable");
  });

  it("ships a payload with measured heights for every bundled circuit", () => {
    for (const id of listTrackGeometryIds()) {
      const path = fileURLToPath(new URL(`../../public/tracks/${id}.json`, import.meta.url));
      expect(existsSync(path), id).toBe(true);
      const payload = JSON.parse(readFileSync(path, "utf8")) as TrackGeometryPayload;
      expect(payload.id).toBe(id);
      expect(payload.elevation.measured, id).toBe(true);
    }
  });
});
