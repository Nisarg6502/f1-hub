/**
 * The lap as a film: which shot to cut to, and when.
 *
 * The whole edit is worked out in advance from the lap itself, so a moment
 * always gets the same shot, however it was reached: played, paused, rewound.
 * Nothing here knows about the 3D scene. A shot says where the camera is and
 * where it looks in metres from the car; the camera rig does the rest.
 */

export type CinemaShot =
  | "charge" | "whip" | "wheel" | "lookback" | "tail" | "helmet" | "drone" | "nose" | "plume" | "vanish" | "long";

/** Metres from the car: along the road, to one side of it, and up. */
export interface Key {
  eye: readonly [ahead: number, across: number, up: number];
  look: readonly [ahead: number, across: number, up: number];
  fov: number;
}

export interface Recipe {
  from: Key;
  to: Key;
  /** Seconds of lap it may last. */
  lasts: readonly [number, number];
  /** Stands beside the road and lets the car go by, instead of going with it. */
  stands?: "for" | "after";
  /** Follow the road ahead rather than the car's own nose. */
  onRoad?: boolean;
  /** Bolted to the car. */
  fixed?: boolean;
  /** How fast the film runs. Under 1 is slow motion. */
  pace: number;
  /** How shallow the focus is, 0 to 1. */
  soft: number;
  /** How much rain lands on the lens, 0 to 1. */
  glass: number;
  /** How much of the car's own water to leave out from in front of it, 0 to 1. */
  clear: number;
}

const still = (key: Key) => ({ from: key, to: key });

export const RECIPES: Record<CinemaShot, Recipe> = {
  // Down at the road in front of it, with the car filling the lens.
  charge: {
    from: { eye: [11.5, 2.5, 0.5], look: [0.4, 0, 0.62], fov: 33 },
    to: { eye: [6.6, 1.5, 0.4], look: [0.9, 0, 0.56], fov: 36 },
    lasts: [1.8, 2.5], onRoad: true, pace: 0.8, soft: 0.7, glass: 0,
  clear: 0, },
  // On the kerb as it comes past, close enough to flinch.
  whip: {
    from: { eye: [0, 0.35, 0.42], look: [0.6, 0, 0.6], fov: 17 },
    to: { eye: [0, 0.35, 0.42], look: [0, 0, 0.6], fov: 52 },
    lasts: [1.5, 2.0], stands: "for", pace: 0.62, soft: 0.8, glass: 0,
  clear: 0, },
  // Alongside, no higher than the hub, sliding from the back wheel to the front.
  wheel: {
    from: { eye: [-1.5, 4.0, 0.52], look: [-0.9, 0, 0.5], fov: 40 },
    to: { eye: [1.5, 3.7, 0.46], look: [0.9, 0, 0.47], fov: 42 },
    lasts: [1.9, 2.6], pace: 0.85, soft: 0.45, glass: 0,
  clear: 0.6, },
  // Over its own rear wing, at whoever is behind.
  lookback: {
    ...still({ eye: [-0.95, 0.1, 1.27], look: [-9, 0, 0.5], fov: 58 }),
    lasts: [1.9, 2.6], fixed: true, pace: 1, soft: 0, glass: 0.35,
  clear: 0.35, },
  // Tucked in behind a back wheel, looking up the road past it.
  tail: {
    from: { eye: [-7.4, 1.9, 0.5], look: [4, 0.2, 0.75], fov: 42 },
    to: { eye: [-5.6, 1.4, 0.44], look: [4, 0.1, 0.7], fov: 47 },
    lasts: [1.9, 2.6], pace: 1, soft: 0.25, glass: 0.2,
  clear: 0.8, },
  helmet: {
    ...still({ eye: [-0.13, 0, 1.13], look: [15, 0, -0.55], fov: 72 }),
    lasts: [2.2, 3.0], fixed: true, pace: 1, soft: 0, glass: 1,
  clear: 1, },
  // Straight down, turning slowly over it.
  drone: {
    from: { eye: [-4, 1.2, 21], look: [1.5, 0, 0], fov: 36 },
    to: { eye: [1, -1.0, 17], look: [3, 0, 0], fov: 36 },
    lasts: [2.4, 3.2], onRoad: true, pace: 1, soft: 0, glass: 0,
  clear: 0, },
  // The front wheel and wing, with the stands going by behind.
  nose: {
    from: { eye: [4.4, 3.0, 0.6], look: [1.7, 0, 0.42], fov: 36 },
    to: { eye: [3.1, 3.3, 0.5], look: [1.0, 0, 0.42], fov: 34 },
    lasts: [1.7, 2.3], pace: 0.75, soft: 0.6, glass: 0,
  clear: 0.6, },
  // Further off and wider: room above the car for all the water behind it.
  plume: {
    from: { eye: [17, 4.4, 1.1], look: [-2, 0, 1.6], fov: 36 },
    to: { eye: [12, 3.4, 0.9], look: [-1, 0, 1.4], fov: 40 },
    lasts: [2.0, 2.8], onRoad: true, pace: 0.9, soft: 0.5, glass: 0,
  clear: 0, },
  // It has gone by, and the camera watches it leave.
  vanish: {
    from: { eye: [0, 0.4, 0.62], look: [0, 0, 0.7], fov: 46 },
    to: { eye: [0, 0.4, 0.62], look: [0, 0, 0.8], fov: 15 },
    lasts: [2.0, 2.8], stands: "after", pace: 1, soft: 0.3, glass: 0,
  clear: 0, },
  // One of the long lenses round the outside of the circuit.
  long: {
    ...still({ eye: [0, 0, 0], look: [1.5, 0, 0.6], fov: 14 }),
    lasts: [2.2, 3.4], pace: 1, soft: 0.8, glass: 0,
  clear: 0, },
};

/** What the editor can see of a moment. */
export interface Moment {
  /** km/h */
  speed: number;
  /** Which way the road is turning, 1/m, positive right. */
  bend: number;
  /** Metres from the car to the barrier on each side. */
  left: number;
  right: number;
  /** Metres to the nearest car behind and ahead, if there is one near. */
  behind: number;
  ahead: number;
  /** Which trackside camera could take it, or -1. */
  station: number;
}

export interface Cut {
  from: number;
  to: number;
  shot: CinemaShot;
  /** Which side of the car the camera is on: 1 is its right. */
  side: 1 | -1;
}

const noise = (n: number) => {
  const v = Math.sin(n * 91.7 + 11.3) * 43758.5453;
  return v - Math.floor(v);
};

/** How much each shot has to offer here. Zero is not possible. */
function worth(shot: CinemaShot, m: Moment, room: number): number {
  const fast = Math.min(1, Math.max(0, (m.speed - 110) / 170));
  const turning = Math.min(1, Math.abs(m.bend) * 70);
  const reach = Math.max(
    Math.abs(RECIPES[shot].from.eye[1]), Math.abs(RECIPES[shot].to.eye[1]),
  );
  if (shot !== "long" && shot !== "drone" && shot !== "whip" && shot !== "vanish" && room < reach + 0.7) return 0;
  switch (shot) {
    // A car in between would be all you saw.
    case "charge": return m.ahead < 16 ? 0 : 1.1 + 0.4 * fast;
    case "plume": return m.ahead < 22 ? 0 : 0.9 + 0.8 * fast;
    case "whip": return m.speed < 130 ? 0 : 0.9 + 0.6 * fast - 0.5 * turning;
    case "vanish": return m.speed < 110 ? 0 : 0.8 + 0.4 * fast - 0.3 * turning;
    case "wheel": return 1.0 + 0.5 * fast - 0.3 * turning;
    case "nose": return 0.95 + 0.3 * fast + 0.2 * turning;
    case "lookback": return 0.55 + (m.behind > 7 && m.behind < 70 ? 1.0 : 0);
    case "tail": return 0.8 + (m.ahead > 6 && m.ahead < 60 ? 0.8 : 0) + 0.2 * turning;
    case "helmet": return 0.8 + 0.5 * turning;
    case "drone": return 0.5 + 0.9 * turning;
    case "long": return m.station < 0 ? 0 : 0.95;
  }
}

/**
 * Cut a lap into shots, from `start` to `end` on its own clock.
 *
 * `at` describes any moment. `finish` is when the car crosses the line, which
 * always gets the camera standing at it.
 */
export function editLap(start: number, end: number, finish: number, at: (t: number) => Moment): Cut[] {
  const cuts: Cut[] = [];
  const last = new Map<CinemaShot, number>();
  const shots = Object.keys(RECIPES) as CinemaShot[];
  let t = start;
  while (t < end - 0.01) {
    const n = cuts.length;
    const crossing = finish - 1.45;
    const middle = at(t + 1);
    const later = at(t + 2);
    let choice: CinemaShot = "helmet";
    let length = 0;
    let side: 1 | -1 = 1;
    if (Math.abs(t - crossing) < 0.01) {
      choice = "whip";
      length = 1.75;
      side = middle.right >= middle.left ? 1 : -1;
    } else {
      let best = 0;
      for (const [k, shot] of shots.entries()) {
        const seen = last.get(shot);
        // Not the same thing twice in a short while.
        const stale = seen === undefined ? 0.35 : Math.min(0, (n - seen - 5) * 0.45);
        for (const way of [1, -1] as const) {
          const room = way === 1 ? Math.min(middle.right, later.right) : Math.min(middle.left, later.left);
          const base = worth(shot, middle, room);
          if (base <= 0) continue;
          // The outside of a bend shows more of the car and the road.
          const outside = Math.sign(middle.bend) === -way ? 0.12 * Math.min(1, Math.abs(middle.bend) * 70) : 0;
          const crossed = cuts[n - 1]?.side === -way ? 0.04 : 0;
          const score = base + stale + outside + crossed + noise(n * 13.1 + k * 3.7) * 0.45 + Math.min(room, 6) * 0.01;
          if (score > best) {
            best = score;
            choice = shot;
            side = way;
          }
        }
      }
      const [low, high] = RECIPES[choice].lasts;
      length = low + (high - low) * noise(n * 7.9 + 0.4);
      // Land exactly on the cut to the line, never leaving a sliver before it.
      if (t < crossing) {
        const left = crossing - t;
        if (left < length + 1.2) length = left < 3.4 ? left : left / 2;
      }
    }
    const to = Math.min(end, t + length);
    cuts.push({ from: t, to: end - to < 0.9 ? end : to, shot: choice, side });
    last.set(choice, n);
    t = cuts[n].to;
  }
  return cuts;
}

/** The cut on screen at `t`. */
export function cutAt(cuts: readonly Cut[], t: number): number {
  let low = 0, high = cuts.length - 1;
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (cuts[middle].from <= t) low = middle;
    else high = middle - 1;
  }
  return Math.max(0, low);
}

/** Where a shot has got to. Eases away and never quite stops. */
export function keyAt(cut: Cut, t: number): Key {
  const { from, to, stands } = RECIPES[cut.shot];
  const u = Math.min(1, Math.max(0, (t - cut.from) / Math.max(1e-6, cut.to - cut.from)));
  // A camera that stands still zooms with the car, which arrives in a rush.
  const e = stands === "for" ? u ** 3.2 : stands === "after" ? 1 - (1 - u) ** 2.2 : u * (1.35 - 0.35 * u);
  const mix = (a: number, b: number) => a + (b - a) * e;
  const three = (a: Key["eye"], b: Key["eye"]) =>
    [mix(a[0], b[0]), mix(a[1], b[1]), mix(a[2], b[2])] as const;
  return { eye: three(from.eye, to.eye), look: three(from.look, to.look), fov: mix(from.fov, to.fov) };
}

/** When the car passes a camera that stands still. */
export function passing(cut: Cut): number {
  return RECIPES[cut.shot].stands === "for" ? cut.to - 0.24 : cut.from - 0.05;
}
