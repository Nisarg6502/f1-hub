/**
 * Which engine plays which car.
 *
 * There are more cars than engines to go round, and a car should keep the one it
 * has: handing it to another restarts both, and with cars this close together
 * they change places dozens of times a lap.
 */

/** Someone already heard has to be this much further away (squared) before somebody else is heard instead. */
const LOYALTY = 0.6;

/**
 * Who sits where, given who has each seat now. The first of `cars` is always
 * heard, then the nearest. An empty seat is null.
 */
export function seat(cars: readonly { id: string; away: number }[], seats: readonly (string | null)[]): (string | null)[] {
  const [first, ...rest] = cars;
  const heard = first
    ? [first, ...rest
      .map(({ id, away }) => ({ id, away: seats.includes(id) ? away * LOYALTY : away }))
      .sort((a, b) => a.away - b.away)
      .slice(0, seats.length - 1)].map(({ id }) => id)
    : [];
  const waiting = heard.filter((id) => !seats.includes(id));
  return seats.map((id) => (id !== null && heard.includes(id) ? id : waiting.shift() ?? null));
}
