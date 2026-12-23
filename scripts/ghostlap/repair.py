"""Mend the places where F1's own feed froze.

Every so often a car's telemetry stops updating while its timestamps keep coming:
Antonelli's pole lap at Suzuka reads exactly 189 km/h for four seconds, through a
stretch the GPS says he took at nearly 300. Left alone, that is a ghost that
crawls and then teleports.

A frozen stretch is filled from another car in the same session, at the same place
on the road, stretched to take the time this car really took. That is an
estimate, so the seconds it covers are recorded and shipped with the lap.
"""

from __future__ import annotations

import numpy as np

from .motion import RawLap, integrate_speed, smooth_progress

#: Real rpm never sits still for this long.
FROZEN_S = 0.7
FROZEN_SAMPLES = 4
#: A donor this much quicker or slower over the stretch is not a fair stand-in.
MAX_STRETCH = 0.3
FILL_DT = 0.25
#: A gap this short can be crossed with a straight line if nobody matches.
BRIDGE_S = 1.6


class CannotRepair(RuntimeError):
    """No other car can stand in for the missing stretch."""


def drop_frozen_positions(raw: RawLap) -> None:
    """Remove GPS samples that repeat the one before while the car was moving."""
    moved = np.any(np.diff(raw.xyz, axis=0) != 0, axis=1)
    keep = np.concatenate([[True], moved])
    raw.t_loc, raw.xyz = raw.t_loc[keep], raw.xyz[keep]


def frozen_runs(raw: RawLap) -> list[tuple[int, int]]:
    """`(first, last)` sample indices of each stretch where nothing changed.

    `first` is the last value that was really measured; the ones after it are
    copies.
    """
    same = (np.diff(raw.speed) == 0) & (np.diff(raw.rpm) == 0) & (raw.speed[1:] > 0)
    runs = []
    k = 0
    while k < len(same):
        if not same[k]:
            k += 1
            continue
        start = k
        while k < len(same) and same[k]:
            k += 1
        if raw.t_car[k] < -0.5 or raw.t_car[start] > raw.seconds + 0.5:
            continue  # nothing to do with this lap
        long_enough = raw.t_car[k] - raw.t_car[start] >= FROZEN_S
        if long_enough and k - start + 1 >= FROZEN_SAMPLES:
            runs.append((start, k))
    return runs


def _place_at(raw: RawLap, s_loc: np.ndarray, t: float, window: tuple[float, float]) -> float:
    """Where the car was at `t`, from GPS on the healthy side of a freeze."""
    near = (raw.t_loc >= t + window[0]) & (raw.t_loc <= t + window[1])
    if not near.any():
        return float(np.interp(t, raw.t_loc, s_loc))
    carried = integrate_speed(raw, np.array([t]))[0] - integrate_speed(raw, raw.t_loc[near])
    return float(np.median(s_loc[near] + carried))


def thaw(raws: list[RawLap], places: list[np.ndarray], length: float) -> dict[str, list]:
    """Fill every frozen stretch in place. Returns what was filled, by driver."""
    frozen = [frozen_runs(r) for r in raws]
    # Laps as they came, so one repair is never built on another.
    before = [
        (r.t_car.copy(), r.speed.copy(), r.throttle.copy(), r.brake.copy(), r.gear.copy(), r.rpm.copy())
        for r in raws
    ]
    progress = [smooth_progress(r, s, r.t_car) for r, s in zip(raws, places)]
    # Unwrapped distances can start a lap apart. Compare them all from the line.
    progress = [p - round(np.interp(0.0, r.t_car, p) / length) * length for p, r in zip(progress, raws)]
    bad = [
        [(progress[i][a] - 5, progress[i][b] + 25) for a, b in runs] for i, runs in enumerate(frozen)
    ]

    filled: dict[str, list] = {}
    for i, (raw, runs) in enumerate(zip(raws, frozen)):
        if not runs:
            continue
        base = round(np.interp(0.0, raw.t_loc, places[i]) / length) * length
        s_loc = places[i] - base
        t_car, *channels = before[i]
        keep = np.ones(len(t_car), bool)
        extra = []
        for first, last in runs:
            ta = float(t_car[first])
            tb = float(t_car[min(last + 1, len(t_car) - 1)])
            open_start, open_end = first == 0, last + 1 >= len(t_car)
            # Only the lap itself has to be covered, not the slack around it.
            if open_start:
                ta = max(ta, -1.0)
            if open_end:
                tb = min(tb, raw.seconds + 1.0)
            sa = np.interp(ta, raw.t_loc, s_loc) if open_start else _place_at(raw, s_loc, ta, (-1.6, 0.2))
            sb = np.interp(tb, raw.t_loc, s_loc) if open_end else _place_at(raw, s_loc, tb, (-0.2, 1.6))
            best = None
            for j in range(len(raws)):
                if j == i or any(lo < sb and hi > sa for lo, hi in bad[j]):
                    continue
                if progress[j][0] > sa or progress[j][-1] < sb:
                    continue
                climbing = np.maximum.accumulate(progress[j]) + np.arange(len(progress[j])) * 1e-6
                t0, t1 = np.interp([sa, sb], climbing, before[j][0])
                stretch = (t1 - t0) / (tb - ta)
                cost = abs(stretch - 1)
                if best is None or cost < best[0]:
                    best = (cost, j, t0, stretch)
            if (best is None or best[0] > MAX_STRETCH) and tb - ta <= BRIDGE_S:
                # Short, and GPS too ragged to match against: join the two ends.
                keep[first + 1 : last + 1] = False
                filled.setdefault(raw.code, []).append((ta, tb, None))
                continue
            if best is None or best[0] > MAX_STRETCH:
                raise CannotRepair(f"{raw.code}: feed frozen {ta:.1f}-{tb:.1f} s and nobody to fill it from")
            _, j, t0, stretch = best
            # An open end has no healthy sample beyond it, so the last copy goes too.
            at = np.arange(ta if open_start else ta + FILL_DT, tb if open_end else tb - FILL_DT / 2, FILL_DT)
            donor_t, d_speed, d_throttle, d_brake, d_gear, d_rpm = before[j]
            tau = t0 + (at - ta) * stretch
            near = np.abs(donor_t[None, :] - tau[:, None]).argmin(axis=1)
            extra.append(
                (
                    at,
                    np.interp(tau, donor_t, d_speed) * stretch,
                    np.interp(tau, donor_t, d_throttle),
                    d_brake[near],
                    d_gear[near],
                    np.interp(tau, donor_t, d_rpm) * stretch,
                )
            )
            keep[first if open_start else first + 1 : last + 1] = False
            filled.setdefault(raw.code, []).append((ta, tb, raws[j].code))
        columns = [
            np.concatenate([column[keep], *[e[k] for e in extra]])
            for k, column in enumerate([t_car, *channels])
        ]
        order = np.argsort(columns[0], kind="stable")
        raw.t_car, raw.speed, raw.throttle, raw.brake, raw.gear, raw.rpm = (c[order] for c in columns)
    return filled
