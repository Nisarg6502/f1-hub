"""Tests for putting the cars' measured heights on a circuit payload."""

from __future__ import annotations

import pathlib
import sys
import unittest
from unittest import mock

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from trackgeo import car_heights, curated  # noqa: E402

ORIGIN = {"lat": 1.0, "lon": 103.0}
SPEC = curated.BY_KEY["marina_bay"]


def ring(count: int, radius: float = 600.0):
    a = np.linspace(0, 2 * np.pi, count, endpoint=False)
    return a, (radius * np.cos(a) * 10).round().astype(int).tolist(), (radius * np.sin(a) * 10).round().astype(int).tolist()


def payload() -> dict:
    a, e, n = ring(1200)
    survey = np.full(1200, 100)
    survey[300:330] = 500  # a tower the satellite took for a hill
    ground = np.full((41, 41), 100)
    ground[30:33, 20:22] = 500
    return {
        "id": "marina_bay", "origin": dict(ORIGIN), "z_ref_m": 10.0,
        "sample_spacing_m": 2 * np.pi * 600 / 1200,
        "e_dm": e, "n_dm": n, "u_dm": survey.tolist(), "grade_e4": [0] * 1200,
        "terrain": {"nx": 41, "ny": 41, "spacing_m": 40.0, "origin_e_m": -800.0,
                    "origin_n_m": -800.0, "u_dm": ground.ravel().tolist()},
        "elevation": {"published_change_m": None, "confidence": "low"},
        "highlights": [], "segments": [], "sources": {"elevation": "srtm30m"}, "notes": "",
    }


def lap(**over) -> dict:
    a, e, n = ring(700)
    return {"origin": dict(ORIGIN), "e_dm": e, "n_dm": n,
            "u_dm": (20 * np.sin(a)).round().astype(int).tolist(), **over}


def apply(measured: dict, before: dict) -> dict:
    with mock.patch.object(car_heights, "measured", return_value={"marina_bay": measured}):
        return car_heights.apply(before, SPEC)


class TestApply(unittest.TestCase):
    def test_measured_shape_on_the_surveys_sea_level(self):
        after = apply(lap(), payload())
        z = np.array(after["u_dm"]) / 10 + after["z_ref_m"]
        self.assertAlmostEqual(np.ptp(z), 4.0, delta=0.2)
        self.assertAlmostEqual(np.median(z), 20.0, delta=0.3)
        self.assertTrue(after["elevation"]["measured"])
        self.assertLess(after["elevation"]["max_gradient_pct"], 1.0)

    def test_ground_loses_the_tower_and_stays_under_the_road(self):
        after = apply(lap(), payload())
        ground = np.array(after["terrain"]["u_dm"]) / 10 + after["z_ref_m"]
        self.assertLess(ground.max(), 26.0)
        self.assertGreaterEqual(min(after["terrain"]["u_dm"]), 0)

    def test_applying_twice_keeps_the_road(self):
        once = apply(lap(), payload())
        twice = apply(lap(), once)
        a, b = (np.array(p["u_dm"]) / 10 + p["z_ref_m"] for p in (once, twice))
        np.testing.assert_allclose(a, b, atol=0.11)

    def test_nothing_measured_or_another_origin_changes_nothing(self):
        before = payload()
        self.assertIs(apply(lap(origin={"lat": 2.0, "lon": 103.0}), before), before)
        with mock.patch.object(car_heights, "measured", return_value={}):
            self.assertIs(car_heights.apply(before, SPEC), before)

    def test_a_different_layout_keeps_the_survey(self):
        _, e, n = ring(700, radius=700.0)
        before = payload()
        self.assertIs(apply(lap(e_dm=e, n_dm=n), before), before)


if __name__ == "__main__":
    unittest.main()
