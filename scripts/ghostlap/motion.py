"""Turn two 4 Hz telemetry feeds into one continuous lap.

A position every quarter of a second is a position every twenty metres at top
speed, and GPS noise of a metre or two between samples would read on screen as a
car that twitches. The speed trace is far smoother and far more accurate, so the
motion comes from **integrating speed**, with the positions only correcting its
slow drift.

Then the lap is pinned to official timing. OpenF1 publishes each lap's three
sector times to the millisecond, so every ghost is made to cross the two sector
lines and the finish line at exactly the moment it really did. Gaps between
ghosts are therefore exact at those three points and interpolated in between.
"""

from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np
from scipy.interpolate import PchipInterpolator
from scipy.ndimage import gaussian_filter1d

FINE_DT = 0.05
OUT_DT = 0.2
#: Width of the drift correction. Wide enough to ignore GPS noise, narrow enough
#: to follow a real difference between path length and centreline length.
DRIFT_SIGMA_S = 1.6
LATERAL_SIGMA_S = 0.22


@dataclass
class RawLap:
    """One lap's telemetry with times in seconds from the lap's nominal start."""

    code: str
    seconds: float
    sectors: tuple[float, float, float] | None
    t_loc: np.ndarray
    xyz: np.ndarray
    t_car: np.ndarray
    speed: np.ndarray  # km/h
    throttle: np.ndarray
    brake: np.ndarray
    gear: np.ndarray
    rpm: np.ndarray
    meta: dict = field(default_factory=dict)


@dataclass
class Motion:
    """A lap on a road, sampled every FINE_DT from 0 to the lap time."""

    t: np.ndarray
    s: np.ndarray  # metres from the start line, 0 .. lap length
    lateral: np.ndarray
    time_shift: float


def integrate_speed(raw: RawLap, at: np.ndarray) -> np.ndarray:
    """Metres driven by time `at`, from the speed trace alone."""
    v = raw.speed / 3.6
    driven = np.concatenate(
        [[0.0], np.cumsum(np.diff(raw.t_car) * (v[1:] + v[:-1]) / 2)]
    )
    return np.interp(at, raw.t_car, driven)


def smooth_progress(raw: RawLap, s_loc: np.ndarray, at: np.ndarray) -> np.ndarray:
    """Arc length at times `at`: integrated speed plus a slow GPS correction."""
    residual = s_loc - integrate_speed(raw, raw.t_loc)
    # Kernel regression rather than a filter: the samples are unevenly spaced
    # and occasionally drop out for a second. Local-linear, so the first and
    # last moments of the lap are not biased by having data on one side only.
    out = np.empty(len(at))
    for k, t in enumerate(at):
        dt = raw.t_loc - t
        w = np.exp(-0.5 * (dt / DRIFT_SIGMA_S) ** 2)
        sw, swx, swy = w.sum(), (w * dt).sum(), (w * residual).sum()
        swxx, swxy = (w * dt * dt).sum(), (w * dt * residual).sum()
        denominator = sw * swxx - swx * swx
        out[k] = (
            (swxx * swy - swx * swxy) / denominator if abs(denominator) > 1e-9 else swy / sw
        )
    return integrate_speed(raw, at) + out


def build_motion(
    raw: RawLap,
    s_loc: np.ndarray,
    lateral: np.ndarray,
    s_start: float,
    length: float,
) -> Motion:
    """Lap progress with the start and finish pinned to the line.

    `s_loc` must be unwrapped. The nominal lap start OpenF1 gives is only good to
    a tenth or two, which at 270 km/h is ten metres, so the telemetry clock is
    first shifted until the car is on the line at both ends as nearly as one
    shift can manage. What is left over after that is a few metres of GPS error
    and is spread along the lap.
    """
    lap = raw.seconds
    base = s_start + round((np.interp(0.0, raw.t_loc, s_loc) - s_start) / length) * length

    probe = np.arange(-1.5, lap + 1.5, FINE_DT)
    progress = smooth_progress(raw, s_loc, probe) - base
    at = lambda t: np.interp(t, probe, progress)  # noqa: E731
    v0 = (at(0.25) - at(-0.25)) / 0.5
    v1 = (at(lap + 0.25) - at(lap - 0.25)) / 0.5
    shift = float(np.clip(-(at(0.0) / v0 + (at(lap) - length) / v1) / 2, -1.0, 1.0))

    t = np.append(np.arange(0.0, lap, FINE_DT), lap)
    s = np.interp(t + shift, probe, progress)
    s = s + PchipInterpolator([0.0, lap], [-s[0], length - s[-1]])(t)

    lat = np.interp(t + shift, raw.t_loc, lateral)
    lat = gaussian_filter1d(lat, LATERAL_SIGMA_S / FINE_DT, mode="nearest")
    return Motion(t=t, s=np.maximum.accumulate(s), lateral=lat, time_shift=shift)


def pin_to_sectors(motions: list[Motion], raws: list[RawLap], length: float):
    """Make every lap cross the sector lines at its official times.

    Nobody publishes where the sector lines are. But each lap says when it
    reached them, so ten laps give ten estimates of each position, and their
    median is the line. The spread of those estimates is the honest accuracy of
    everything above, so it is returned for the bake report.
    """
    timed = [i for i, r in enumerate(raws) if r.sectors]
    if len(timed) < 3:
        return None, None
    estimates = np.array(
        [
            [
                np.interp(raws[i].sectors[0], motions[i].t, motions[i].s),
                np.interp(sum(raws[i].sectors[:2]), motions[i].t, motions[i].s),
            ]
            for i in timed
        ]
    )
    lines = np.median(estimates, axis=0)
    spread = np.median(np.abs(estimates - lines), axis=0)

    for i in timed:
        m, r = motions[i], raws[i]
        knots_t = [0.0, r.sectors[0], sum(r.sectors[:2]), r.seconds]
        off = [
            0.0,
            lines[0] - np.interp(knots_t[1], m.t, m.s),
            lines[1] - np.interp(knots_t[2], m.t, m.s),
            0.0,
        ]
        m.s = np.maximum.accumulate(m.s + PchipInterpolator(knots_t, off)(m.t))
        m.s[-1] = length
    return lines, spread


def gear_events(raw: RawLap, shift: float) -> list[list[float]]:
    """`[t, gear]` whenever the gear changes, on the lap's own clock."""
    events: list[list[float]] = []
    last = None
    for k, (t, g) in enumerate(zip(raw.t_car - shift, raw.gear)):
        g = int(g)
        if g < 1 or g > 8 or t > raw.seconds:
            continue
        if g != last:
            # The change happened somewhere since the previous sample; the middle
            # of that interval is the least wrong single answer.
            at = t if k == 0 or last is None else t - (raw.t_car[k] - raw.t_car[k - 1]) / 2
            events.append([round(max(0.0, float(at)), 2), g])
            last = g
    # Keep one event at or before zero, and none earlier than that.
    while len(events) > 1 and events[1][0] <= 0:
        events.pop(0)
    if events:
        events[0][0] = 0.0
    return events


def gear_ratios(raws: list[RawLap]) -> dict[int, float]:
    """rpm per km/h for each gear, from every lap of the round.

    A 4 Hz feed cannot show the engine note climbing through a gear and dropping
    on the shift. Speed is smooth and the gearbox is a fixed ratio, so the rpm at
    any instant is recovered as speed times this number.
    """
    ratios: dict[int, float] = {}
    for gear in range(1, 9):
        found = [
            r.rpm[k] / r.speed[k]
            for r in raws
            for k in range(len(r.gear))
            if int(r.gear[k]) == gear and r.speed[k] > 40 and r.rpm[k] > 4000
        ]
        if len(found) >= 3:
            ratios[gear] = float(np.median(found))
    # A gear nobody used long enough to measure sits between its neighbours.
    known = sorted(ratios)
    for gear in range(1, 9):
        if gear not in ratios and known:
            ratios[gear] = float(np.interp(gear, known, [ratios[g] for g in known]))
    return ratios
