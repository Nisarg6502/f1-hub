import art from "@/lib/ghost/art.json";
import { groundUrl, surroundingsUrl, type GhostSurroundings } from "@/lib/ghost/surroundings";
import type { GhostPayload } from "@/lib/ghost/types";

/** A circuit's surroundings, and pictures of what its ground is made of. */
export interface GhostWorld {
  map: GhostSurroundings;
  land: [ImageBitmap, ImageBitmap];
}

/** The photographs every circuit is papered with. */
export interface GhostArt {
  skins: { colour: ImageBitmap[]; slope: ImageBitmap[] };
  fronts: { colour: ImageBitmap[]; slope: ImageBitmap[] };
  trees: { colour: ImageBitmap; slope: ImageBitmap };
}

const METRES_PER_DEGREE = 111_320;

/** The numbers in the picture, not the picture as this screen would show it. */
async function picture(url: string, side?: number, tall?: number): Promise<ImageBitmap> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const blob = await response.blob();
  const plain: ImageBitmapOptions = { colorSpaceConversion: "none", premultiplyAlpha: "none" };
  return createImageBitmap(blob, side ? { ...plain, resizeWidth: side, resizeHeight: tall ?? side, resizeQuality: "high" } : plain);
}

/**
 * Null if any of it is missing. A circuit without its surroundings still has a
 * road, barriers, crowds and trees, so nothing here is allowed to fail the page.
 */
export async function loadGhostWorld(payload: GhostPayload, small: boolean): Promise<GhostWorld | null> {
  const { circuitId, track: { origin } } = payload;
  if (!origin) return null;
  try {
    const mapped = fetch(surroundingsUrl(circuitId)).then((response) => {
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.json() as Promise<GhostSurroundings>;
    });
    const ground = async (part: "a" | "b") => {
      if (!small) return picture(groundUrl(circuitId, part));
      // Baku's is thirteen million pixels, which is more than a phone should be asked to hold.
      const { ground: { width_m: width, height_m: height } } = await mapped;
      const longest = part === "a" ? 1536 : 768, scale = longest / Math.max(width, height);
      return picture(groundUrl(circuitId, part), Math.round(width * scale), Math.round(height * scale));
    };
    const [map, a, b] = await Promise.all([mapped, ground("a"), ground("b")]);
    // Both are metres about an origin. If one was ever rebuilt around a
    // different one, buildings would land on the track.
    const north = Math.abs(map.origin.lat - origin.lat) * METRES_PER_DEGREE;
    const east = Math.abs(map.origin.lon - origin.lon) * METRES_PER_DEGREE * Math.cos((origin.lat * Math.PI) / 180);
    return Math.hypot(north, east) < 1 ? { map, land: [a, b] } : null;
  } catch {
    return null;
  }
}

/** Every photograph, `side` pixels square whatever size it was sent at. */
async function fetchArt(side: number): Promise<GhostArt> {
  // Phones are sent smaller files, not left to shrink the big ones.
  const from = side > 512 ? "/ghost/art" : "/ghost/art/s";
  const all = (name: string, count: number, size: number) => {
    const part = (which: "c" | "n") =>
      Promise.all(Array.from({ length: count }, (_, i) => picture(`${from}/${name}-${i}-${which}.webp`, size)));
    return Promise.all([part("c"), part("n")]).then(([colour, slope]) => ({ colour, slope }));
  };
  const [skins, fronts, treeColour, treeSlope] = await Promise.all([
    all("skin", art.skins.length, side),
    all("front", art.fronts.length, side / 2),
    picture(`${from}/trees-c.webp`, side * 2),
    picture(`${from}/trees-n.webp`, side),
  ]);
  return { skins, fronts, trees: { colour: treeColour, slope: treeSlope } };
}

let kept: { side: number; art: Promise<GhostArt | null> } | null = null;

/** Fetched once a visit, however many circuits are looked at. */
export function loadGhostArt(side: number): Promise<GhostArt | null> {
  if (kept?.side !== side) kept = { side, art: fetchArt(side).catch(() => { kept = null; return null; }) };
  return kept.art;
}
