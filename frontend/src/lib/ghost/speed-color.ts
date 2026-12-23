/**
 * Speed as colour: the same ramp the 3D road uses, for everything drawn in 2D.
 *
 * Violet is slow, red is quick, pale gold is flat out. It gets lighter all the
 * way up, so it still reads in greyscale and to colour-blind eyes.
 */

type Rgb = [number, number, number];
const STOPS: [number, Rgb][] = [
  [0, [104, 74, 255]],
  [0.5, [255, 92, 64]],
  [1, [255, 228, 150]],
];

/** 0..1 for a speed, on the scale used everywhere. */
export function speedShare(kmh: number): number {
  return Math.min(1, Math.max(0, (kmh - 70) / 250));
}

export function speedColor(kmh: number): string {
  const t = speedShare(kmh);
  const k = t < 0.5 ? 0 : 1;
  const [from, a] = STOPS[k];
  const [to, b] = STOPS[k + 1];
  const u = (t - from) / (to - from);
  return `rgb(${a.map((value, i) => Math.round(value + (b[i] - value) * u)).join(" ")})`;
}

/**
 * `[x, y, km/h, ...]` as a few paths, one per band of speed.
 *
 * One path per segment would be 150 elements a circuit, and the index draws 23
 * of them. Ten bands look the same and cost ten.
 */
export function speedPaths(outline: number[], bands = 10): { color: string; d: string }[] {
  const count = Math.floor(outline.length / 3);
  const groups: string[] = Array.from({ length: bands }, () => "");
  let last = -1;
  for (let k = 0; k < count; k += 1) {
    const a = k * 3;
    const b = ((k + 1) % count) * 3;
    const share = speedShare((outline[a + 2] + outline[b + 2]) / 2);
    const band = Math.min(bands - 1, Math.floor(share * bands));
    const to = `L${outline[b]} ${outline[b + 1]}`;
    groups[band] += band === last ? to : `M${outline[a]} ${outline[a + 1]}${to}`;
    last = band;
  }
  return groups
    .map((d, band) => ({ d, color: speedColor(70 + (250 * (band + 0.5)) / bands) }))
    .filter((group) => group.d !== "");
}

/** The whole outline as one closed path. */
export function outlinePath(outline: number[]): string {
  let d = "";
  for (let k = 0; k < outline.length; k += 3) d += `${k ? "L" : "M"}${outline[k]} ${outline[k + 1]}`;
  return `${d}Z`;
}
