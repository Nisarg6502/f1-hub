"""Put OpenF1's car positions into the same frame as our 3D circuits.

OpenF1's x/y/z are in a per-circuit local frame: tenths of a metre, with an
origin and a rotation nobody documents. Our circuits are in metres east/north.
Both describe the same loop of tarmac, so a similarity transform (rotation,
one uniform scale, translation) relates them, and the recovered scale doubles as
a sanity check: if the units really are decimetres it has to come out near 0.1.

Two stages. A coarse fit compares the two closed curves as complex signals,
which makes the best rotation and scale for EVERY cyclic offset a single FFT.
Then an ICP pass refines against true nearest points on the centreline, because
the coarse fit assumes equal arc length means the same place and a racing line
is measurably shorter than the centreline it cuts across.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from scipy.spatial import cKDTree

COARSE_SAMPLES = 1024
#: OpenF1 positions are tenths of a metre.
EXPECTED_SCALE = 0.1
#: How far the recovered scale may stray before the match is not credible.
SCALE_TOLERANCE = 0.03
#: 95th-percentile distance from the centreline a fitted racing line may have.
#: Tracks are 10-15 m wide, so a car is never legitimately further out than this.
MAX_P95_M = 11.0


@dataclass
class Fit:
    """`world = scale * rotate(points, angle) + offset`, mirrored first if set."""

    scale: float
    angle: float
    offset: np.ndarray
    mirror: bool
    #: True when the circuit payload runs opposite to the direction of racing.
    reverse: bool
    p50: float
    p95: float
    worst: float

    def apply(self, points: np.ndarray) -> np.ndarray:
        z = points[:, 0] + 1j * points[:, 1]
        if self.mirror:
            z = np.conj(z)
        w = self.scale * np.exp(1j * self.angle) * z
        return np.stack([w.real, w.imag], axis=1) + self.offset

    @property
    def credible(self) -> bool:
        return (
            abs(self.scale / EXPECTED_SCALE - 1) <= SCALE_TOLERANCE
            and self.p95 <= MAX_P95_M
        )


def resample_ring(points: np.ndarray, count: int) -> np.ndarray:
    """`count` points spaced evenly around a closed curve."""
    ring = np.vstack([points, points[:1]])
    s = np.concatenate([[0.0], np.cumsum(np.hypot(*np.diff(ring, axis=0).T))])
    at = np.linspace(0.0, s[-1], count, endpoint=False)
    return np.stack([np.interp(at, s, ring[:, k]) for k in range(2)], axis=1)


def _coarse(source: np.ndarray, target: np.ndarray) -> tuple[complex, complex, float]:
    """Best `target[k] ~ m * source[k + shift] + c` over every cyclic shift."""
    a = source - source.mean()
    b = target - target.mean()
    # correlation[shift] = sum_k conj(a[k + shift]) * b[k]
    correlation = np.conj(np.fft.ifft(np.fft.fft(a) * np.conj(np.fft.fft(b))))
    shift = int(np.argmax(np.abs(correlation)))
    energy = float(np.sum(np.abs(a) ** 2))
    m = correlation[shift] * 1.0 / energy
    residual = np.roll(a, -shift) * m - b
    c = target.mean() - m * source.mean()
    return m, c, float(np.sqrt(np.mean(np.abs(residual) ** 2)))


def fit_to_centreline(gps: np.ndarray, centre: np.ndarray) -> Fit:
    """Fit raw GPS points (one lap, in order) to a closed centreline in metres."""
    target = resample_ring(centre, COARSE_SAMPLES)
    best = None
    for reverse in (False, True):
        ring = target[::-1] if reverse else target
        t = ring[:, 0] + 1j * ring[:, 1]
        for mirror in (False, True):
            src = resample_ring(gps, COARSE_SAMPLES)
            s = src[:, 0] + 1j * src[:, 1]
            if mirror:
                s = np.conj(s)
            m, c, rmse = _coarse(s, t)
            if best is None or rmse < best[0]:
                best = (rmse, m, c, mirror, reverse)
    assert best is not None
    _, m, c, mirror, reverse = best

    z = gps[:, 0] + 1j * gps[:, 1]
    if mirror:
        z = np.conj(z)
    dense = resample_ring(centre, 8192)
    tree = cKDTree(dense)
    dense_c = dense[:, 0] + 1j * dense[:, 1]

    for _ in range(60):
        w = m * z + c
        distance, index = tree.query(np.stack([w.real, w.imag], axis=1))
        q = dense_c[index]
        # Down-weight the points furthest out: they are the apexes and exits
        # where the car really is a long way from the centreline, and letting
        # them pull the fit would rotate the whole lap to flatter them.
        weight = 1.0 / (1.0 + (distance / 6.0) ** 2)
        total = weight.sum()
        zm, qm = (weight * z).sum() / total, (weight * q).sum() / total
        m_new = (weight * np.conj(z - zm) * (q - qm)).sum() / (
            weight * np.abs(z - zm) ** 2
        ).sum()
        c_new = qm - m_new * zm
        moved = abs(m_new - m) / abs(m) + abs(c_new - c) / 1000
        m, c = m_new, c_new
        if moved < 1e-9:
            break

    w = m * z + c
    distance, _ = tree.query(np.stack([w.real, w.imag], axis=1))
    return Fit(
        scale=float(abs(m)),
        angle=float(np.angle(m)),
        offset=np.array([c.real, c.imag]),
        mirror=mirror,
        reverse=reverse,
        p50=float(np.percentile(distance, 50)),
        p95=float(np.percentile(distance, 95)),
        worst=float(distance.max()),
    )


def project(
    points: np.ndarray, centre: np.ndarray, expect: np.ndarray | None = None, reach: float = 150.0
) -> tuple[np.ndarray, np.ndarray]:
    """Arc length and signed lateral offset of each point on a closed centreline.

    Lateral is positive to the RIGHT of the direction of travel, matching the
    `lateral` vector in the frontend's `build-ribbon.ts`.

    `expect` is roughly how far round each point should be. Suzuka crosses over
    itself, so the nearest piece of road to a car on the bridge can be the one
    underneath it, two kilometres away along the lap.
    """
    ring = np.vstack([centre, centre[:1]])
    seg = np.diff(ring, axis=0)
    seg_len = np.hypot(seg[:, 0], seg[:, 1])
    s0 = np.concatenate([[0.0], np.cumsum(seg_len)])
    tree = cKDTree(centre)
    _, near = tree.query(points)

    n = len(centre)
    if expect is not None:
        total = s0[-1]
        _, options = tree.query(points, k=min(24, n))
        apart = np.abs((s0[options] - expect[:, None] + total / 2) % total - total / 2)
        plausible = apart < reach
        # Options come nearest first, so argmax finds the closest plausible one.
        near = np.where(
            plausible.any(axis=1), options[np.arange(len(points)), plausible.argmax(axis=1)], near
        )
    out_s = np.empty(len(points))
    out_d = np.empty(len(points))
    for k, (p, i) in enumerate(zip(points, near)):
        best = (np.inf, 0.0, 0.0)
        for j in ((i - 1) % n, i % n):
            if seg_len[j] < 1e-9:
                continue
            u = seg[j] / seg_len[j]
            rel = p - centre[j]
            along = float(np.clip(rel @ u, 0.0, seg_len[j]))
            off = rel - along * u
            gap = float(np.hypot(*off))
            if gap < best[0]:
                # right-hand normal of (ux, uy) is (uy, -ux)
                best = (gap, s0[j] + along, float(rel @ np.array([u[1], -u[0]])))
        out_s[k], out_d[k] = best[1], best[2]
    return out_s, out_d
