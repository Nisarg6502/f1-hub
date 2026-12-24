/**
 * When the wings lie flat.
 *
 * There is no DRS in 2026. Every car opens its front and rear wing flaps on the
 * straights ("Straight Mode"), in zones the FIA marks on each circuit map, and
 * they come back up by themselves as soon as the driver lifts or brakes. No
 * timing feed says when a wing moved, so this is worked out: open from the
 * moment a car is in a zone and flat out, shut at the first lift, the first
 * touch of the brake or the end of the zone, whichever is first.
 *
 * In low grip only the front wing may move, and most zones start later.
 * (Sporting regulations B7.1; the flaps may take 0.4 s, technical C3.10 and C3.11.)
 */

import type { LapPlayer } from "./lap";

export interface WingZones {
  /** `[from, to]` in metres round the lap. `to` is less than `from` across the line. */
  normal: [number, number][];
  low: [number, number][];
  /** Race control had declared low grip when these laps were set. */
  slippery: boolean;
  /** How far off the FIA's map sits from our road, in metres. */
  fit_m: number;
}

/** Seconds from up to flat, or back. The rules allow 0.4. */
export const SWING = 0.3;

/** Throttle, in percent, that counts as flat out, and below which it is a lift. */
export interface Foot {
  flat: number;
  lifted: number;
  /** After a lift the wings stay up until the next zone. */
  once: boolean;
}
export const RACER: Foot = { flat: 95, lifted: 88, once: true };
/**
 * Whoever drives here has a key or a thumb, and a braking aid that holds the
 * car to a safe speed by dabbing at the pedals. Neither is a lift, and one dab
 * too hard should not cost them the rest of the straight.
 */
export const VISITOR: Foot = { flat: 80, lifted: 55, once: false };

/** Which zone a place on the road is in, or -1. */
export function zoneAt(zones: readonly [number, number][], s: number, length: number): number {
  const at = ((s % length) + length) % length;
  return zones.findIndex(([from, to]) => (from <= to ? at >= from && at < to : at >= from || at < to));
}

export const zonesFor = (wings: WingZones | null | undefined): readonly [number, number][] =>
  !wings ? [] : wings.slippery ? wings.low : wings.normal;

/** The driver's side of it: flat out in a zone opens them, a lift ends it. */
export class WingSwitch {
  open = false;
  private spent = -1;

  constructor(private readonly foot: Foot = RACER) {}

  /** Returns true when the flaps change their mind. */
  step(zone: number, throttle: number, braking: boolean): boolean {
    const was = this.open;
    if (zone < 0) {
      this.open = false;
      this.spent = -1;
    } else if (this.open) {
      if (braking || throttle < this.foot.lifted) {
        this.open = false;
        if (this.foot.once) this.spent = zone;
      }
    } else if (zone !== this.spent && !braking && throttle >= this.foot.flat) this.open = true;
    return was !== this.open;
  }
}

export interface WingMove {
  /** Seconds into the lap. */
  t: number;
  open: boolean;
}

/** Every time the wings move on a lap, from a run-up before it to a roll-out after. */
export function wingMoves(
  player: LapPlayer, zones: readonly [number, number][], from: number, to: number, foot = RACER,
): { open: boolean; moves: WingMove[] } {
  const wing = new WingSwitch(foot);
  const step = 0.04;
  const look = (t: number) => {
    const { throttle, braking } = player.pedalsAt(t);
    return wing.step(zoneAt(zones, player.distanceAt(t), player.length), throttle, braking);
  };
  look(from);
  const { open } = wing;
  const moves: WingMove[] = [];
  for (let t = from + step; t <= to; t += step) if (look(t)) moves.push({ t, open: wing.open });
  return { open, moves };
}

const ease = (u: number) => u * u * (3 - 2 * u);

/** 0 with the wings up, 1 with them flat, at any moment. */
export function wingAt({ open, moves }: { open: boolean; moves: readonly WingMove[] }, t: number): number {
  let at = open ? 1 : 0;
  for (const move of moves) {
    if (move.t > t) break;
    const u = ease(Math.min(1, (t - move.t) / SWING));
    at += ((move.open ? 1 : 0) - at) * u;
  }
  return at;
}
