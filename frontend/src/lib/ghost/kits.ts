/**
 * The teams' liveries: where each sheet is, and what each driver adds to it.
 *
 * `scripts/build_ghost_liveries.py` makes the sheets and the list. This file
 * draws nothing, so the page can start fetching before the 3D code is here.
 */
import LIVERIES from "./liveries.json";

interface Patch {
  /** Where the number is kept on the sheet, and where it goes. */
  from: number[];
  to: number[];
}

interface Kit {
  file: string;
  /** 0 is high gloss, 1 is satin. */
  satin: number;
  drivers: Record<string, { patches: Patch[]; helmet: string[] }>;
}

const KITS = LIVERIES as unknown as Record<string, Kit>;

export const kitFor = (team: string): Kit | null => KITS[team] ?? null;

const pictures = new Map<string, Promise<HTMLImageElement>>();

/** Start fetching a team's sheet, once. */
export function fetchKit(team: string): Promise<HTMLImageElement> | null {
  const kit = kitFor(team);
  if (!kit) return null;
  let picture = pictures.get(kit.file);
  if (!picture) {
    picture = new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.decoding = "async";
      image.onload = () => resolve(image);
      image.onerror = () => {
        // Leave the way open for another try.
        pictures.delete(kit.file);
        reject(new Error(`No livery at ${kit.file}`));
      };
      image.src = kit.file;
    });
    pictures.set(kit.file, picture);
  }
  return picture;
}
