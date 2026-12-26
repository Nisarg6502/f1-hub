/**
 * A driven lap, small enough to put in a link.
 *
 * "Beat my time" is a number. This sends the car: whoever opens the link races
 * the lap itself, corner by corner. There is no server in the middle; the whole
 * thing rides in the URL fragment, which browsers never send anywhere.
 *
 * It stays small by storing the lap as a difference from pole. Both cars slow
 * for the same corners, so the difference changes gently, and one sample every
 * 20 metres is enough to rebuild the lap to within a couple of metres.
 */

import type { LapPlayer } from "./lap";
import type { GhostLap } from "./types";

const VERSION = 2;
/** Links and saved laps from before run-off was thirty metres wide. */
const FIRST_VERSION = 1;
const HEADER = 9;
const STEP_M = 20;
const DELTA_UNIT = 0.004;
const LATERAL_UNIT = 0.1;
/** A lap slower than this is not one anybody meant to send. */
const MAX_SECONDS = 600;
const UPSHIFT_RPM = 11_500;
const DOWNSHIFT_RPM = 7_600;

export interface GhostTag {
  season: number;
  round: number;
  seconds: number;
  assisted: boolean;
  /** Three letters, like a timing screen. */
  initials: string;
}

export const DEFAULT_INITIALS = "YOU";

/** Up to three letters A-Z, or null if there is nothing usable. */
export function cleanInitials(text: string): string | null {
  const letters = text.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 3);
  return letters.length === 3 ? letters : null;
}

function checksum(bytes: Uint8Array): number {
  let sum = 0x5a;
  for (let i = 0; i < bytes.length - 1; i += 1) sum = (((sum << 1) | (sum >> 7)) & 255) ^ bytes[i];
  return sum & 255;
}

function toText(bytes: Uint8Array): string {
  let raw = "";
  for (const byte of bytes) raw += String.fromCharCode(byte);
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function toBytes(text: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]{16,4000}$/.test(text)) return null;
  try {
    const raw = atob(text.replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** To ten metres from the middle of the road, ten centimetres a step. Beyond that somebody is in the gravel, and it matters less. */
const NEAR_STEPS = 100;
const FAR_UNIT = 1.2;

function packLateral(metres: number): number {
  const steps = Math.abs(metres) / LATERAL_UNIT;
  const packed = steps <= NEAR_STEPS ? steps : NEAR_STEPS + (Math.abs(metres) - NEAR_STEPS * LATERAL_UNIT) / FAR_UNIT;
  return Math.sign(metres) * Math.min(127, Math.round(packed));
}

/** The first version had one step size all the way out, and stopped at 12.7 m. */
function unpackLateral(packed: number, version: number): number {
  const steps = Math.abs(packed);
  if (version === FIRST_VERSION || steps <= NEAR_STEPS) return packed * LATERAL_UNIT;
  return Math.sign(packed) * (NEAR_STEPS * LATERAL_UNIT + (steps - NEAR_STEPS) * FAR_UNIT);
}

/**
 * `lap` as text. `player` plays it; `pole` is the lap it is measured against.
 *
 * Null for a lap so slow that its distance from pole does not fit, which takes
 * two minutes parked on the grass. Better no link than one that lies.
 */
export function encodeGhost(tag: GhostTag, player: LapPlayer, pole: LapPlayer): string | null {
  if (!(tag.seconds < MAX_SECONDS)) return null;
  const points = Math.floor(player.length / STEP_M);
  const bytes = new Uint8Array(HEADER + points * 3 + 1);
  const view = new DataView(bytes.buffer);
  const letters = cleanInitials(tag.initials) ?? DEFAULT_INITIALS;
  const packed = [...letters].reduce((sum, char) => sum * 26 + char.charCodeAt(0) - 65, 0);
  view.setUint8(0, VERSION);
  view.setUint8(1, tag.season - 2000);
  view.setUint8(2, tag.round);
  view.setUint32(3, Math.round(tag.seconds * 1000));
  view.setUint16(7, packed | (tag.assisted ? 0x8000 : 0));
  for (let k = 0; k < points; k += 1) {
    const s = (k + 1) * STEP_M;
    const t = player.timeAt(s);
    const delta = Math.round((t - pole.timeAt(s)) / DELTA_UNIT);
    if (Math.abs(delta) > 32767) return null;
    view.setInt16(HEADER + k * 3, delta);
    view.setInt8(HEADER + k * 3 + 2, packLateral(player.lateralAt(t)));
  }
  bytes[bytes.length - 1] = checksum(bytes);
  return toText(bytes);
}

function readTag(bytes: Uint8Array): GhostTag | null {
  if (bytes.length < HEADER + 4 || (bytes[0] !== VERSION && bytes[0] !== FIRST_VERSION)) return null;
  if (bytes[bytes.length - 1] !== checksum(bytes)) return null;
  const view = new DataView(bytes.buffer);
  const packed = view.getUint16(7);
  let letters = packed & 0x7fff;
  if (letters >= 26 ** 3) return null;
  let initials = "";
  for (let k = 0; k < 3; k += 1) {
    initials = String.fromCharCode(65 + (letters % 26)) + initials;
    letters = Math.floor(letters / 26);
  }
  const seconds = view.getUint32(3) / 1000;
  if (!(seconds > 20 && seconds < MAX_SECONDS)) return null;
  return {
    season: 2000 + view.getUint8(1),
    round: view.getUint8(2),
    seconds,
    assisted: (packed & 0x8000) !== 0,
    initials,
  };
}

/** Just the headline facts, without needing the circuit to hand. */
export function peekGhost(text: string): GhostTag | null {
  const bytes = toBytes(text);
  return bytes ? readTag(bytes) : null;
}

export interface GhostContext {
  season: number;
  round: number;
  pole: LapPlayer;
  dt: number;
  ratios: Record<string, number>;
  sectorLines: [number, number] | null;
}

/**
 * Rebuild a lap. Null for anything damaged, invented, or for another circuit:
 * this text came from a stranger's link.
 */
export function decodeGhost(text: string, context: GhostContext): { tag: GhostTag; lap: GhostLap } | null {
  const bytes = toBytes(text);
  const tag = bytes ? readTag(bytes) : null;
  if (!bytes || !tag || tag.season !== context.season || tag.round !== context.round) return null;
  const { pole, dt, ratios } = context;
  const { length } = pole;
  const points = Math.floor(length / STEP_M);
  if (bytes.length !== HEADER + points * 3 + 1) return null;

  const view = new DataView(bytes.buffer);
  const at = [0];
  const delta = [0];
  const lateral = [0];
  for (let k = 0; k < points; k += 1) {
    const s = (k + 1) * STEP_M;
    if (s >= length - 1) break;
    at.push(s);
    delta.push(view.getInt16(HEADER + k * 3) * DELTA_UNIT);
    lateral.push(unpackLateral(view.getInt8(HEADER + k * 3 + 2), bytes[0]));
  }
  lateral[0] = lateral[1];
  at.push(length);
  delta.push(tag.seconds - pole.seconds);
  lateral.push(lateral[lateral.length - 1]);

  const locate = (s: number) => {
    const i = clamp(Math.floor(s / STEP_M), 0, at.length - 2);
    return { i, u: clamp((s - at[i]) / (at[i + 1] - at[i]), 0, 1) };
  };
  const lost = (s: number) => {
    const { i, u } = locate(s);
    return delta[i] + (delta[i + 1] - delta[i]) * u;
  };
  // Curved, because this one is seen: straight joins would show as a kinked line.
  const across = (s: number) => {
    const { i, u } = locate(s);
    const [p0, p1, p2, p3] = [lateral[Math.max(0, i - 1)], lateral[i], lateral[i + 1], lateral[Math.min(at.length - 1, i + 2)]];
    return 0.5 * (2 * p1 + (p2 - p0) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u * u + (3 * p1 - p0 - 3 * p2 + p3) * u * u * u);
  };

  const fine = 4;
  const count = Math.ceil(length / fine);
  const times = new Float64Array(count + 1);
  for (let k = 1; k <= count; k += 1) {
    const s = Math.min(length, k * fine);
    times[k] = pole.timeAt(s) + lost(s);
    // Nobody covers four metres in no time, and nobody drives backwards.
    if (!(times[k] > times[k - 1] + fine / 140)) {
      if (times[k] < times[k - 1] - 0.5) return null;
      times[k] = times[k - 1] + fine / 140;
    }
  }
  const stretch = tag.seconds / times[count];
  if (!(stretch > 0.98 && stretch < 1.02)) return null;
  for (let k = 0; k <= count; k += 1) times[k] *= stretch;

  const s_dm: number[] = [];
  const lat_cm: number[] = [];
  let k = 0;
  const distance = (t: number) => {
    while (k < count - 1 && times[k + 1] < t) k += 1;
    const u = clamp((t - times[k]) / Math.max(1e-6, times[k + 1] - times[k]), 0, 1);
    return Math.min(length, (k + u) * fine);
  };
  for (let n = 0; n * dt < tag.seconds - 1e-6; n += 1) {
    const s = distance(n * dt);
    s_dm.push(Math.round(s * 10));
    lat_cm.push(Math.round(across(s) * 100));
  }
  s_dm.push(Math.round(length * 10));
  lat_cm.push(Math.round(lateral[lateral.length - 1] * 100));

  // Speed and pedals follow from how the distance changes.
  const last = s_dm.length - 1;
  const clock = (n: number) => (n >= last ? tag.seconds : n * dt);
  const raw = s_dm.map((_, n) => {
    const a = Math.max(0, n - 1);
    const b = Math.min(last, n + 1);
    return ((s_dm[b] - s_dm[a]) / 10 / Math.max(1e-3, clock(b) - clock(a))) * 3.6;
  });
  const v = raw.map((value, n) =>
    Math.round((raw[Math.max(0, n - 1)] + 2 * value + raw[Math.min(last, n + 1)]) / 4),
  );
  const th: number[] = [];
  const br: number[] = [];
  const gears: [number, number][] = [];
  let gear = 1;
  v.forEach((kmh, n) => {
    const a = Math.max(0, n - 1);
    const b = Math.min(last, n + 1);
    const accel = (v[b] - v[a]) / 3.6 / Math.max(1e-3, clock(b) - clock(a));
    br.push(accel < -7 ? 1 : 0);
    th.push(accel < -4 ? 0 : Math.round(clamp((accel + 4) / 5, 0, 1) * 100));
    const rpm = (g: number) => kmh * (ratios[String(g)] ?? 40);
    while (gear < 8 && rpm(gear) > UPSHIFT_RPM) gear += 1;
    while (gear > 1 && rpm(gear) < DOWNSHIFT_RPM && rpm(gear - 1) < UPSHIFT_RPM - 400) gear -= 1;
    if (gears.length === 0 || gears[gears.length - 1][1] !== gear) gears.push([Number(clock(n).toFixed(2)), gear]);
  });

  return {
    tag,
    lap: {
      code: tag.initials, driverId: "guest", given: "", family: tag.initials, number: 0, team: "", pos: 0,
      seconds: tag.seconds, segment: "Q3", sectors: null,
      s_dm, lat_cm, v, th, br, gears, filled: [],
    },
  };
}
