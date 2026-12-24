/**
 * Which cars to let thin out, when ghosts drive through each other.
 *
 * Laps set minutes apart are shown at once, so cars are often in the same place.
 * Drawn solid they would merge into one car with two airboxes. The first in the
 * list always stays; each of the others gives way to those before it.
 */

export interface Spot {
  x: number;
  y: number;
  z: number;
}

export interface Standing {
  /** 0 is gone, 1 is solid. */
  solid: number;
  /** When to draw it: solid cars first, then thin ones over them, far to near. */
  order: number;
}

/** Room each thin car has in the order: unseen first, then its paint. */
export const PAINT_AFTER = 0.02;

const SOLID_ORDER = 4.5;
const fade = (value: number, from: number, over: number) => Math.min(1, Math.max(0, (value - from) / over));

/** `size` is how many times larger than life the cars are being drawn. */
export function thinOut(cars: readonly Spot[], eye: Spot, size = 1): Standing[] {
  const away = cars.map((car) => Math.hypot(eye.x - car.x, eye.y - car.y, eye.z - car.z) / size);
  // Nor should one fill the lens, when the camera rides where it is driving:
  // chasing a car, whoever is between it and you has to go.
  const nearest = away[0] > 3 && away[0] < 12 ? away[0] + 0.4 : 3.6;
  const solid: number[] = [];
  cars.forEach((car, i) => {
    if (i === 0) {
      solid.push(1);
      return;
    }
    let room = 1;
    for (let j = 0; j < i; j += 1) {
      const apart = Math.hypot(car.x - cars[j].x, car.z - cars[j].z) / size;
      // There is no need to make way for a car that is not showing either.
      room = Math.min(room, 1 - solid[j] * (1 - fade(apart, 3, 2.2)));
    }
    solid.push(room * fade(away[i], nearest, 1.8));
  });
  const thin = cars.map((_, i) => i).filter((i) => solid[i] < 0.99).sort((a, b) => away[b] - away[a]);
  return solid.map((value, i) => ({
    solid: value,
    order: value < 0.99 ? 5 + thin.indexOf(i) * PAINT_AFTER * 2 : SOLID_ORDER,
  }));
}
