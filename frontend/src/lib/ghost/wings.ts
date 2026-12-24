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
const FLAT_OUT = 95;
const LIFTED = 88;

/** Which zone a place on the road is in, or -1. */
export function zoneAt(zones: readonly [number, number][], s: number, length: number): number {
  const at = ((s % length) + length) % length;
  return zones.findIndex(([from, to]) => (from <= to ? at >= from && at < to : at >= from || at < to));
}

export const zonesFor = (wings: WingZones | null | undefined): readonly [number, number][] =>
  !wings ? [] : wings.slippery ? wings.low : wings.normal;

/** The driver's side of it: one press per zone, ended by the first lift. */
export class WingSwitch {
  open = false;
  private spent = -1;

  /** Returns true when the flaps change their mind. */
  step(zone: number, throttle: number, braking: boolean): boolean {
    const was = this.open;
    if (zone < 0) {
      this.open = false;
      this.spent = -1;
    } else if (this.open) {
      if (braking || throttle < LIFTED) {
        this.open = false;
        this.spent = zone;
      }
    } else if (zone !== this.spent && !braking && throttle >= FLAT_OUT) this.open = true;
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
  player: LapPlayer, zones: readonly [number, number][], from: number, to: number,
): { open: boolean; moves: WingMove[] } {
  const wing = new WingSwitch();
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
