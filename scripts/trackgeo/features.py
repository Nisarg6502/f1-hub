"""Named climbs and descents, measured on a finished height profile."""

from __future__ import annotations

import numpy as np


def measure_highlight(
    highlight, s: np.ndarray, z: np.ndarray, spacing_m: float
) -> dict | None:
    """Measure a named elevation feature near its expected position.

    Highlights are *measured*, never curated: expect_dz_m only validates.

    The search is over windows of roughly the feature's physical length rather
    than over the whole monotone run. That distinction matters: Spa's climb from
    the Eau Rouge compression to Les Combes is one continuous 64.8 m ascent, so
    taking the full run reports Eau Rouge as "+64.8 m at 5.8%" — technically true
    of the whole climb, and completely wrong about the corner. Constraining the
    window to ~380 m isolates the steep core instead.

    Everything is done on rolled (contiguous) arrays so a window spanning s=0
    works. The earlier index-mask version silently produced spans like
    "s 470-5514" because np.where returns a non-contiguous index set when the
    window wraps.
    """
    total = float(s[-1]) + spacing_m if len(s) else 0.0
    count = len(z)
    if highlight.expect_s_m is None or total <= 0 or count < 10:
        return None

    half_search = highlight.search_window_m / 2.0
    start_s = highlight.expect_s_m - half_search
    roll = int(round(start_s / spacing_m))
    span = int(round(highlight.search_window_m / spacing_m))
    span = min(span, count - 1)
    if span < 4:
        return None

    zr = np.roll(z, -roll)[: span + 1]
    base_s = roll * spacing_m

    # Window lengths bracketing the expected physical length.
    lo_len = max(2, int(round(0.6 * highlight.expect_len_m / spacing_m)))
    hi_len = max(lo_len + 1, int(round(1.6 * highlight.expect_len_m / spacing_m)))
    hi_len = min(hi_len, span)

    want_climb = highlight.kind != "descent"
    best: tuple[float, int, int] | None = None
    for width in range(lo_len, hi_len + 1):
        deltas = zr[width:] - zr[:-width]
        if not len(deltas):
            continue
        idx = int(np.argmax(deltas) if want_climb else np.argmin(deltas))
        score = float(deltas[idx] if want_climb else -deltas[idx])
        if best is None or score > best[0]:
            best = (score, idx, idx + width)

    if best is None:
        return None
    _, a, b = best
    delta_z = float(zr[b] - zr[a])
    run = float((b - a) * spacing_m)
    s0 = (base_s + a * spacing_m) % total
    s1 = (base_s + b * spacing_m) % total

    result = {
        "id": highlight.id,
        "name": highlight.name,
        "kind": highlight.kind,
        "s_start_m": round(s0, 1),
        "s_end_m": round(s1, 1),
        "run_m": round(run, 1),
        "delta_z_m": round(delta_z, 1),
        "gradient_pct": round(100.0 * delta_z / run, 1) if run > 0 else 0.0,
        "blurb": highlight.blurb,
    }
    if highlight.expect_dz_m is not None:
        low, high = highlight.expect_dz_m
        result["expected_dz_m"] = [low, high]
        result["within_expectation"] = bool(low <= delta_z <= high)
    return result


def derive_segments(
    s: np.ndarray, z: np.ndarray, min_len_m: float = 120.0, min_dz_m: float = 4.0
) -> list[dict]:
    """Split the lap into sustained climb / descent / flat runs."""
    if len(s) < 10:
        return []
    dz = np.diff(z, append=z[0])
    sign = np.sign(np.where(np.abs(dz) < 1e-6, 0.0, dz))
    segments: list[dict] = []
    start = 0
    for i in range(1, len(sign) + 1):
        if i == len(sign) or sign[i] != sign[start]:
            run = float(s[min(i, len(s) - 1)] - s[start])
            delta = float(z[min(i, len(z) - 1)] - z[start])
            if run >= min_len_m and abs(delta) >= min_dz_m:
                segments.append(
                    {
                        "s_start_m": round(float(s[start]), 1),
                        "s_end_m": round(float(s[min(i, len(s) - 1)]), 1),
                        "delta_z_m": round(delta, 1),
                        "gradient_pct": round(100.0 * delta / run, 1),
                        "kind": "climb" if delta > 0 else "descent",
                    }
                )
            start = i
    return segments
