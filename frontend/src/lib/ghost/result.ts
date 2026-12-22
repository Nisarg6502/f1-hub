/**
 * What a lap you drove is worth: where it would have put you on the real grid,
 * and turning it into a ghost of its own.
 */

import type { GhostLap, GridSlot } from "./types";

export interface GridResult {
  /** Where the time slots into the 22 classified laps, 1-based. */
  position: number;
  /** Drivers with a classified time, i.e. how many you were compared with. */
  field: number;
  /** The driver directly ahead, or null if you took pole. */
  ahead: GridSlot | null;
  /** The quickest driver you beat, or null if you beat nobody. */
  beat: GridSlot | null;
  /** Seconds to pole. Negative means you beat it. */
  toPole: number;
}

/**
 * Slot a time into the real session.
 *
 * Compared on each driver's own classified lap time, so the answer is "how many
 * drivers were quicker than this?". It is deliberately not a simulation of
 * knockout qualifying, where a slow Q2 lap can outrank a faster Q1 one.
 */
export function slotOnGrid(seconds: number, grid: GridSlot[]): GridResult {
  const timed = grid
    .filter((slot): slot is GridSlot & { seconds: number } => slot.seconds !== null)
    .sort((a, b) => a.seconds - b.seconds);
  const quicker = timed.filter((slot) => slot.seconds <= seconds);
  return {
    position: quicker.length + 1,
    field: timed.length,
    ahead: quicker[quicker.length - 1] ?? null,
    beat: timed[quicker.length] ?? null,
    toPole: timed.length ? seconds - timed[0].seconds : 0,
  };
}

export const ordinal = (n: number): string => {
  const tail = n % 100;
  if (tail >= 11 && tail <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
};

/** Records a driven lap on the same grid the real ones are stored on. */
export class LapRecorder {
  private s: number[] = [];
  private lat: number[] = [];
  private v: number[] = [];
  private th: number[] = [];
  private br: number[] = [];
  private gears: [number, number][] = [];
  private next = 0;
  private lastGear = 0;

  constructor(private readonly dt: number) {}

  /** Call every physics step with the lap clock. Stores one sample per `dt`. */
  push(t: number, car: { progress: number; lat: number; speed: number; throttle: number; brake: number; gear: number }) {
    if (car.gear !== this.lastGear) {
      this.gears.push([Math.max(0, Number(t.toFixed(2))), car.gear]);
      this.lastGear = car.gear;
    }
    if (t + 1e-6 < this.next) return;
    this.store(car);
    this.next += this.dt;
  }

  private store(car: { progress: number; lat: number; speed: number; throttle: number; brake: number }) {
    this.s.push(Math.round(Math.max(0, car.progress) * 10));
    this.lat.push(Math.round(car.lat * 100));
    this.v.push(Math.round(car.speed * 3.6));
    this.th.push(Math.round(car.throttle * 100));
    this.br.push(car.brake > 0.1 ? 1 : 0);
  }

  finish(
    seconds: number,
    length: number,
    car: { progress: number; lat: number; speed: number; throttle: number; brake: number },
    sectors: [number, number, number] | null,
  ): GhostLap {
    // The stored grid must end exactly on the lap time, like a real lap's does.
    while (this.s.length > 1 && (this.s.length - 1) * this.dt >= seconds - 1e-6) {
      for (const channel of [this.s, this.lat, this.v, this.th, this.br]) channel.pop();
    }
    this.store({ ...car, progress: length });
    return {
      code: "YOU",
      driverId: "you",
      given: "",
      family: "You",
      number: 0,
      team: "",
      pos: 0,
      seconds,
      segment: "Q3",
      sectors,
      s_dm: this.s,
      lat_cm: this.lat,
      v: this.v,
      th: this.th,
      br: this.br,
      gears: this.gears,
      filled: [],
    };
  }
}
