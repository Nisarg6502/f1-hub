"""The road a ghost lap is drawn on.

Two ways to get one:

- **surveyed**: the circuit's own 3D payload (`frontend/public/tracks`, or the
  same build run locally). Real centreline, real elevation, measured widths
  where they exist.
- **gps**: no payload exists, so the road is reconstructed from the cars that
  drove it. OpenF1 reports height as well as position, so even the elevation is
  real; only the width is an estimate, and the page says so.

Either way the result is nudged sideways wherever ten cars agree the tarmac is
somewhere other than where the map drew it. The upstream centrelines are traced
by hand and are out by several metres in places (Monaco's harbour section most
visibly); a ghost driving through a wall is a worse lie than moving the wall.
"""

from __future__ import annotations

import numpy as np
from scipy.ndimage import gaussian_filter1d, maximum_filter1d

from .align import project

SPACING_M = 4.0
#: Half an F1 car, plus a little so tyres sit on the tarmac and not on its edge.
CAR_CLEARANCE_M = 1.15
GPS_HALF_WIDTH_M = 6.2
#: Furthest a road edge may be widened to contain the cars, before the
#: remaining difference is treated as GPS error instead.
MAX_HALF_WIDTH_M = 9.0
#: Cars this far past the drawn edge mean the map is wrong, not the GPS.
REDRAW_BEYOND_M = 5.5
REDRAW_MARGIN_M = 45.0


def ring_length(points: np.ndarray) -> float:
    return float(np.hypot(*np.diff(np.vstack([points, points[:1]]), axis=0).T).sum())


def arc(points: np.ndarray) -> np.ndarray:
    """Cumulative length at each point, plus the closing segment (n + 1 values)."""
    return np.concatenate(
        [[0.0], np.cumsum(np.hypot(*np.diff(np.vstack([points, points[:1]]), axis=0).T))]
    )


def resample_closed(points: np.ndarray, columns: list[np.ndarray], spacing: float):
    """Even arc-length samples of a ring and of any per-point columns with it."""
    s = arc(points)
    total = s[-1]
    count = max(64, int(round(total / spacing)))
    at = np.linspace(0.0, total, count, endpoint=False)
    wrap = lambda col: np.interp(at, s, np.concatenate([col, col[:1]]))  # noqa: E731
    ring = np.stack([wrap(points[:, 0]), wrap(points[:, 1])], axis=1)
    return ring, [wrap(np.asarray(c, float)) for c in columns], total / count


def right_normals(points: np.ndarray) -> np.ndarray:
    tangent = np.roll(points, -1, axis=0) - np.roll(points, 1, axis=0)
    tangent /= np.maximum(np.hypot(tangent[:, 0], tangent[:, 1])[:, None], 1e-9)
    return np.stack([tangent[:, 1], -tangent[:, 0]], axis=1)


def curvature(points: np.ndarray, spacing: float, smooth_m: float = 12.0) -> np.ndarray:
    """Signed curvature, positive turning LEFT, in 1/m."""
    e = gaussian_filter1d(points[:, 0], smooth_m / spacing, mode="wrap")
    n = gaussian_filter1d(points[:, 1], smooth_m / spacing, mode="wrap")
    de = (np.roll(e, -1) - np.roll(e, 1)) / (2 * spacing)
    dn = (np.roll(n, -1) - np.roll(n, 1)) / (2 * spacing)
    dde = (np.roll(e, -1) - 2 * e + np.roll(e, 1)) / spacing**2
    ddn = (np.roll(n, -1) - 2 * n + np.roll(n, 1)) / spacing**2
    return (de * ddn - dn * dde) / np.maximum((de**2 + dn**2) ** 1.5, 1e-9)


def from_payload(payload: dict) -> dict:
    centre = np.stack(
        [np.array(payload["e_dm"]) / 10, np.array(payload["n_dm"]) / 10], axis=1
    )
    count = len(centre)
    const = payload["half_width_dm_const"] / 10
    left = payload.get("half_width_dm_l")
    right = payload.get("half_width_dm_r")
    bank = payload.get("bank_ddeg")
    return {
        "centre": centre,
        "up": np.array(payload["u_dm"]) / 10,
        "left": np.array(left) / 10 if left else np.full(count, const),
        "right": np.array(right) / 10 if right else np.full(count, const),
        "bank": np.array(bank) / 10 if bank else np.zeros(count),
    }


def from_gps(laps: list[np.ndarray]) -> dict:
    """Reconstruct a road from several laps of `[east, north, up]` in metres.

    The mean of ten racing lines is still a racing line: it touches the inside
    kerb at every apex. Used as a centreline it would put every car in the
    middle of the road for the whole lap, which is not what driving looks like.
    So the road is moved outward where the line bends hardest and inward on the
    way in and out, which is the same relationship a real line has to its road.
    """
    count = 2400
    grid = np.linspace(0.0, 1.0, count, endpoint=False)
    stack = []
    for lap in laps:
        s = arc(lap[:, :2])
        u = s / s[-1]
        ring = np.vstack([lap, lap[:1]])
        stack.append(np.stack([np.interp(grid, u, ring[:, k]) for k in range(3)], axis=1))
    mean = np.median(np.array(stack), axis=0)
    spacing = ring_length(mean[:, :2]) / count
    for k, metres in ((0, 9.0), (1, 9.0), (2, 45.0)):
        mean[:, k] = gaussian_filter1d(mean[:, k], metres / spacing, mode="wrap")

    bend = np.tanh(curvature(mean[:, :2], spacing) / 0.012)
    bend = gaussian_filter1d(bend, 18.0 / spacing, mode="wrap")
    trend = gaussian_filter1d(bend, 110.0 / spacing, mode="wrap")
    # Positive curvature turns left, so outward is to the right.
    outward = (bend - trend) * (GPS_HALF_WIDTH_M - CAR_CLEARANCE_M) * 0.9
    centre = mean[:, :2] + right_normals(mean[:, :2]) * outward[:, None]
    return {
        "centre": centre,
        "up": mean[:, 2],
        "left": np.full(count, GPS_HALF_WIDTH_M),
        "right": np.full(count, GPS_HALF_WIDTH_M),
        "bank": np.zeros(count),
    }


def overshoot(road: dict, passes: list[tuple[np.ndarray, np.ndarray]]):
    """How far cars stray past each edge, per road sample: (right, left, hi, lo)."""
    s_nodes = arc(road["centre"])[:-1]
    total = ring_length(road["centre"])
    hi = np.full(len(s_nodes), -np.inf)
    lo = np.full(len(s_nodes), np.inf)
    for s, lateral in passes:
        order = np.argsort(s % total)
        at = np.interp(s_nodes, (s % total)[order], lateral[order], period=total)
        hi = np.maximum(hi, at)
        lo = np.minimum(lo, at)
    over_right = np.maximum(0.0, hi + CAR_CLEARANCE_M - road["right"])
    over_left = np.maximum(0.0, -(lo - CAR_CLEARANCE_M) - road["left"])
    return over_right, over_left, hi, lo


def redraw_where_wrong(road: dict, passes: list, driven: dict) -> tuple[dict, float]:
    """Swap in the road the cars drove wherever the map is plainly wrong.

    A few metres out is a shift. Further than that the map has the wrong corner:
    the Las Vegas survey draws a square junction where the track sweeps through a
    wide arc, and shifting that sideways folds the road over itself. `driven` is
    the `from_gps` road in the same frame. Returns the road and metres redrawn.
    """
    centre = road["centre"]
    count = len(centre)
    spacing = ring_length(centre) / count
    over_right, over_left, _, _ = overshoot(road, passes)
    wrong = np.maximum(over_right, over_left) > REDRAW_BEYOND_M
    if not wrong.any():
        return road, 0.0
    window = int(round(2 * REDRAW_MARGIN_M / spacing)) | 1
    region = maximum_filter1d(wrong.astype(np.uint8), window, mode="wrap") > 0
    if region.all():
        return road, 0.0

    out = {k: v.copy() for k, v in road.items() if isinstance(v, np.ndarray)}
    ring, s_ring = driven["centre"], arc(driven["centre"])
    total = s_ring[-1]
    closed = np.vstack([ring, ring[:1]])
    starts = np.flatnonzero(region & ~np.roll(region, 1))
    for a in starts:
        size = 1
        while region[(a + size) % count]:
            size += 1
        at = (a + np.arange(size)) % count
        (sa, sb), _ = project(centre[at[[0, -1]]], ring)
        along = (sa + np.linspace(0.0, (sb - sa) % total, size)) % total
        fresh = np.stack([np.interp(along, s_ring, closed[:, k]) for k in (0, 1)], axis=1)
        # Hold on to the map at both ends and let go of it over the margin.
        reach = max(2, min(size // 2, int(round(REDRAW_MARGIN_M / spacing))))
        ramp = np.clip(np.arange(size) / reach, 0, 1)
        ramp = np.minimum(ramp, ramp[::-1])
        ramp = ramp * ramp * (3 - 2 * ramp)
        out["centre"][at] = centre[at] * (1 - ramp[:, None]) + fresh * ramp[:, None]
        for side in ("left", "right"):
            out[side][at] = road[side][at] * (1 - ramp) + GPS_HALF_WIDTH_M * ramp
    return out, float(region.sum() * spacing)


def nudge_to_cars(road: dict, passes: list[tuple[np.ndarray, np.ndarray]]) -> dict:
    """Shift, then if necessary widen, the road until every lap fits on it.

    `passes` holds one `(s, lateral)` pair per lap, measured on `road`.
    Returns a new road; `moved_max` records the largest shift that was needed.
    """
    centre = road["centre"]
    spacing = ring_length(centre) / len(centre)
    over_right, over_left, hi, lo = overshoot(road, passes)
    window = max(3, int(round(40.0 / spacing)) | 1)
    spread = lambda a: gaussian_filter1d(  # noqa: E731
        maximum_filter1d(a, window, mode="wrap"), 14.0 / spacing, mode="wrap"
    )
    shift = spread(over_right) - spread(over_left)
    moved = centre + right_normals(centre) * shift[:, None]

    # Whatever the shift could not absorb (cars using both edges of a road the
    # map draws too narrow) becomes width.
    left = np.maximum(road["left"], np.minimum(-(lo - shift) + CAR_CLEARANCE_M, MAX_HALF_WIDTH_M))
    right = np.maximum(road["right"], np.minimum(hi - shift + CAR_CLEARANCE_M, MAX_HALF_WIDTH_M))
    left = gaussian_filter1d(maximum_filter1d(left, window, mode="wrap"), 10.0 / spacing, mode="wrap")
    right = gaussian_filter1d(maximum_filter1d(right, window, mode="wrap"), 10.0 / spacing, mode="wrap")
    return {
        "centre": moved,
        "up": road["up"],
        "left": left,
        "right": right,
        "bank": road["bank"],
        "moved_max": float(np.abs(shift).max()),
    }


def start_at(road: dict, s0: float, spacing: float = SPACING_M) -> dict:
    """Even samples with sample 0 exactly on the start line."""
    centre, s = road["centre"], arc(road["centre"])
    total = s[-1]
    count = int(round(total / spacing))
    at = (s0 + np.linspace(0.0, total, count, endpoint=False)) % total
    pick = lambda col: np.interp(at, s, np.concatenate([col, col[:1]]))  # noqa: E731
    ring = np.stack([pick(centre[:, 0]), pick(centre[:, 1])], axis=1)
    out = {k: pick(road[k]) for k in ("up", "left", "right", "bank")}
    out["centre"] = ring
    out["moved_max"] = road.get("moved_max", 0.0)
    return out
