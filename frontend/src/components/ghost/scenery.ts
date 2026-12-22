import type { GhostPayload } from "@/lib/ghost/types";
import { trackSceneryUrls, type TrackSceneryPayload } from "@/lib/track-scenery";

/**
 * Circuits whose buildings were mapped for this page. The 3D viewer has its own
 * set, and adding to that would change how those circuits look there.
 */
const MAPPED_HERE = new Set([
  "baku", "losail", "madring", "marina_bay", "miami", "suzuka", "vegas", "yas_marina",
]);

const sceneryUrls = (id: string) => (MAPPED_HERE.has(id) ? [`/ghost/scenery/${id}.json`] : trackSceneryUrls(id));

const METRES_PER_DEGREE = 111_320;

/**
 * Mapped buildings, woods and trees around a circuit, or null.
 *
 * Optional by design: a circuit without them still has a road, barriers, crowds
 * and trees, so nothing here is allowed to fail the page.
 */
export async function loadGhostScenery(payload: GhostPayload): Promise<TrackSceneryPayload | null> {
  const { origin } = payload.track;
  if (!origin) return null;
  for (const url of sceneryUrls(payload.circuitId)) {
    try {
      const response = await fetch(url);
      if (!response.ok) continue;
      const scenery = (await response.json()) as TrackSceneryPayload;
      // Both are metres about an origin. If a circuit's payload was ever rebuilt
      // around a different one, buildings would land on the track.
      const north = Math.abs(scenery.origin.lat - origin.lat) * METRES_PER_DEGREE;
      const east =
        Math.abs(scenery.origin.lon - origin.lon) * METRES_PER_DEGREE * Math.cos((origin.lat * Math.PI) / 180);
      if (Math.hypot(north, east) < 1) return scenery;
    } catch {
      // Offline, or not JSON. Try the next place, then do without.
    }
  }
  return null;
}
