"""Replace a circuit's satellite elevation with the height its cars reported.

The satellite datasets are surface models: they include buildings and trees, and
no along-track filter can tell a grandstand from a hill (see `elevation.hampel`).
F1's position feed carries height as well, and ten cars agree on it to within a
few centimetres. `scripts/build_car_heights.py` collects those.

This works on a finished payload, so a fresh build and a payload baked before
the measurements existed go through exactly the same step.
"""

from __future__ import annotations

import functools
import json
import pathlib

import numpy as np

from ghostlap.align import project
from ghostlap.road import arc, settle_terrain

from . import elevation as elev, emit, terrain as terr
from .features import derive_segments, measure_highlight

PATH = pathlib.Path(__file__).with_name("car_heights.json")
SOURCE = "OpenF1 car positions"
#: The two start lines may differ by this much along the lap. Only needed to
#: tell apart the two levels of a circuit that crosses itself.
REACH_M = 300.0
#: Beyond this the measured lap is not of the same layout.
MAX_OFFSET_M = 25.0


@functools.lru_cache(maxsize=1)
def measured() -> dict:
    return json.loads(PATH.read_text(encoding="utf-8")) if PATH.exists() else {}


def heights_for(payload: dict, lap: dict) -> np.ndarray | None:
    """The measured height at each of the payload's samples, on its own datum.

    None if the measured lap does not follow this layout.
    """
    ring = np.stack([np.array(lap["e_dm"]), np.array(lap["n_dm"])], axis=1) / 10
    points = np.stack([np.array(payload["e_dm"]), np.array(payload["n_dm"])], axis=1) / 10
    s = arc(ring)
    expect = np.arange(len(points)) / len(points) * s[-1]
    at, offset = project(points, ring, expect, REACH_M)
    if np.percentile(np.abs(offset), 95) > MAX_OFFSET_M:
        return None
    up = np.array(lap["u_dm"]) / 10
    return elev.lowpass(np.interp(at, s, np.append(up, up[0])), 7)


def apply(payload: dict, spec) -> dict:
    """The payload with measured heights, or the same object if there are none."""
    lap = measured().get(payload["id"])
    if lap is None or lap["origin"] != payload["origin"]:
        return payload
    spacing = payload["sample_spacing_m"]
    survey = np.array(payload["u_dm"]) / 10 + payload["z_ref_m"]
    z = heights_for(payload, lap)
    if z is None:
        print(f"{payload['id']}: the measured lap does not follow this layout, keeping satellite heights")
        return payload
    # The feed's zero is arbitrary, so sea level still comes from the survey.
    z += np.median(survey - z)
    grad = elev.gradient(z, spacing)
    s = np.arange(len(z)) * spacing

    z_ref = float(np.floor(z.min()))
    terrain = payload["terrain"]
    if terrain:
        e, n = np.array(payload["e_dm"]) / 10, np.array(payload["n_dm"]) / 10
        level = {**terrain, "u_dm": np.array(terrain["u_dm"]) + payload["z_ref_m"] * 10}
        ground = np.array(settle_terrain(level, np.stack([e, n], axis=1), z)["u_dm"]) / 10
        cols, rows = np.meshgrid(np.arange(terrain["nx"]), np.arange(terrain["ny"]))
        ground = terr.blend_to_track(
            ground,
            terrain["origin_e_m"] + cols.ravel() * terrain["spacing_m"],
            terrain["origin_n_m"] + rows.ravel() * terrain["spacing_m"],
            e, n, z,
        )
        z_ref = float(np.floor(min(z.min(), ground.min())))
        terrain = emit.terrain_payload(terrain, ground, z_ref)

    published = payload["elevation"]["published_change_m"]
    stats = {key: round(value, 2) for key, value in elev.summarize(z, grad, spacing).items()}
    return {
        **payload,
        "z_ref_m": round(z_ref, 2),
        "u_dm": emit._dm(z - z_ref),
        "grade_e4": emit._e4(grad),
        "terrain": terrain,
        "elevation": {
            **payload["elevation"],
            **stats,
            "confidence": "high",
            "confidence_reasons": [],
            "source": SOURCE,
            "measured": True,
            "published_ratio": round(stats["total_change_m"] / published, 3) if published else None,
        },
        "highlights": [h for h in (measure_highlight(hl, s, z, spacing) for hl in spec.highlights) if h],
        "segments": derive_segments(s, z),
        "sources": {**payload["sources"], "elevation": SOURCE},
        "notes": spec.notes,
    }
