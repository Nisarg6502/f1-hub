/**
 * How much to draw, from everything down to what the smallest graphics chip can
 * do in time. `Pacer` decides which.
 *
 * Geometry is built for the device once. Only what is cheap to change is here.
 */

export interface Detail {
  /** The most device pixels to a CSS pixel, and the fewest. */
  most: number;
  least: number;
  /** Samples for smooth edges. */
  samples: number;
  /** Rows of the mist, and steps through the sunbeams and the blur. */
  rows: number;
  beams: number;
  taps: number;
  glow: boolean;
  /** Size of the reflection in a wet road, or none. */
  mirror: number;
  /** Whether the paint reflects what is really round it. The dearest thing here. */
  probe: boolean;
  /** Cars that throw up spray. */
  wakes: number;
}

export const DETAIL: Record<"high" | "low", readonly Detail[]> = {
  high: [
    { most: 1.5, least: 1, samples: 4, rows: 540, beams: 18, taps: 14, glow: true, mirror: 0.5, probe: true, wakes: 4 },
    { most: 1.2, least: 1, samples: 4, rows: 460, beams: 18, taps: 14, glow: true, mirror: 0.36, probe: true, wakes: 4 },
    { most: 1, least: 1, samples: 0, rows: 360, beams: 10, taps: 9, glow: true, mirror: 0.36, probe: false, wakes: 3 },
    { most: 0.85, least: 0.85, samples: 0, rows: 300, beams: 10, taps: 9, glow: true, mirror: 0.36, probe: false, wakes: 3 },
    { most: 0.75, least: 0.75, samples: 0, rows: 240, beams: 8, taps: 6, glow: false, mirror: 0, probe: false, wakes: 2 },
    { most: 0.6, least: 0.6, samples: 0, rows: 200, beams: 8, taps: 6, glow: false, mirror: 0, probe: false, wakes: 2 },
  ],
  low: [
    { most: 1.5, least: 1, samples: 4, rows: 300, beams: 8, taps: 6, glow: true, mirror: 0, probe: false, wakes: 2 },
    { most: 1.2, least: 1, samples: 0, rows: 260, beams: 8, taps: 6, glow: true, mirror: 0, probe: false, wakes: 2 },
    { most: 1, least: 1, samples: 0, rows: 220, beams: 8, taps: 6, glow: true, mirror: 0, probe: false, wakes: 2 },
    { most: 0.8, least: 0.8, samples: 0, rows: 180, beams: 8, taps: 6, glow: false, mirror: 0, probe: false, wakes: 2 },
  ],
};

/**
 * About how long each takes next to the others, on a screen with this many
 * pixels to a CSS pixel. Measured at Monaco on a laptop's built-in graphics,
 * where these are milliseconds.
 */
export function costs(levels: readonly Detail[], ratio: number): number[] {
  return levels.map(({ most, least, samples, glow, probe }) => {
    const pixels = Math.min(most, Math.max(least, ratio)) ** 2;
    return 9 + (24 + (samples ? 8 : 0) + (glow ? 2 : 0)) * pixels + (probe ? 10 : 0);
  });
}
