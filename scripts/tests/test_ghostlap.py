"""Tests for the ghost lap bake (scripts/ghostlap): lining up GPS, mending the
feed, and mending the road.

    python -m unittest discover scripts/tests

Everything here is synthetic and offline. The baked rounds themselves are checked
by `frontend/src/lib/ghost/ghost.test.ts`, which drives a car round each one.
"""

from __future__ import annotations

import pathlib
import sys
import unittest
from datetime import datetime, timedelta, timezone
from unittest import mock

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from ghostlap import align, conditions, fetch, repair, road  # noqa: E402
from ghostlap.motion import RawLap  # noqa: E402


def oval(count: int = 1200, a: float = 700.0, b: float = 260.0) -> np.ndarray:
    """A closed, lopsided circuit, so only one rotation can fit it."""
    t = np.linspace(0, 2 * np.pi, count, endpoint=False)
    r = 1 + 0.16 * np.cos(2 * t + 0.4) + 0.09 * np.sin(3 * t)
    ring = np.stack([a * r * np.cos(t), b * r * np.sin(t)], axis=1)
    return align.resample_ring(ring, count)


def lap(code: str, seconds: float = 60.0, speed: float = 180.0, start: float = -3.0) -> tuple[RawLap, np.ndarray]:
    """A car at a gently varying speed, and how far round it was at each GPS sample."""
    t_car = np.arange(start, seconds + 3, 0.25)
    kmh = speed + 40 * np.sin(t_car / 4)
    raw = RawLap(
        code=code,
        seconds=seconds,
        t_loc=np.arange(start, seconds + 3, 0.27),
        xyz=np.zeros((0, 3)),
        t_car=t_car,
        speed=kmh.copy(),
        throttle=np.full(len(t_car), 80.0),
        brake=np.zeros(len(t_car)),
        gear=np.full(len(t_car), 6),
        rpm=9000 + 10 * t_car,
        sectors=(20.0, 20.0, seconds - 40.0),
    )
    fine = np.arange(start, seconds + 3, 0.01)
    metres = np.cumsum((speed + 40 * np.sin(fine / 4)) / 3.6) * 0.01
    metres -= np.interp(0.0, fine, metres)
    place = np.interp(raw.t_loc, fine, metres)
    raw.xyz = np.stack([place, np.zeros_like(place), np.zeros_like(place)], axis=1)
    return raw, place


class AlignTests(unittest.TestCase):
    def test_recovers_scale_rotation_and_offset(self):
        centre = oval()
        angle, scale = 1.1, 0.1
        turn = np.array([[np.cos(angle), -np.sin(angle)], [np.sin(angle), np.cos(angle)]])
        # Undo the transform we want back, and start the lap part-way round.
        gps = np.roll((centre - [300.0, -120.0]) @ turn / scale, -217, axis=0)
        fit = align.fit_to_centreline(gps, centre)
        self.assertTrue(fit.credible)
        self.assertAlmostEqual(fit.scale, scale, places=4)
        self.assertLess(fit.p95, 0.5)

    def test_wrong_circuit_is_not_credible(self):
        square = np.array([[0, 0], [9000, 0], [9000, 9000], [0, 9000]], float)
        self.assertFalse(align.fit_to_centreline(align.resample_ring(square, 400), oval()).credible)

    def test_lateral_is_positive_to_the_right(self):
        centre = np.array([[0, 0], [0, 100], [100, 100], [100, 0]], float)  # setting off north
        _, lateral = align.project(np.array([[4.0, 50.0]]), centre)
        self.assertAlmostEqual(lateral[0], 4.0)

    def test_a_crossover_is_settled_by_how_far_round_the_car_is(self):
        t = np.linspace(0, 2 * np.pi, 800, endpoint=False)
        eight = np.stack([400 * np.sin(t), 200 * np.sin(2 * t)], axis=1)
        total = road.ring_length(eight)
        # Both passes through the middle are at the same spot on the map.
        for expect in (0.0, total / 2):
            s, _ = align.project(np.array([[1.0, 1.0]]), eight, np.array([expect]))
            apart = abs((s[0] - expect + total / 2) % total - total / 2)
            self.assertLess(apart, 20)


class RepairTests(unittest.TestCase):
    LENGTH = 3000.0

    def freeze(self, raw: RawLap, start: float, end: float) -> None:
        stuck = (raw.t_car > start) & (raw.t_car < end)
        first = int(np.flatnonzero(stuck)[0]) - 1
        for name in ("speed", "throttle", "brake", "gear", "rpm"):
            values = getattr(raw, name)
            values[stuck] = values[first]

    def test_a_healthy_lap_has_no_frozen_runs(self):
        self.assertEqual(repair.frozen_runs(lap("AAA")[0]), [])

    def test_finds_a_freeze_and_ignores_one_after_the_flag(self):
        raw, _ = lap("AAA")
        self.freeze(raw, 20, 24)
        self.assertEqual(len(repair.frozen_runs(raw)), 1)
        after, _ = lap("BBB")
        self.freeze(after, 61, 63)
        self.assertEqual(repair.frozen_runs(after), [])

    def test_fills_a_freeze_from_another_car_at_the_same_place(self):
        truth, _ = lap("AAA")
        broken, place = lap("AAA")
        donor, donor_place = lap("BBB")
        self.freeze(broken, 20, 24)
        worst_before = np.abs(broken.speed - truth.speed).max()
        filled = repair.thaw([broken, donor], [place, donor_place], self.LENGTH)
        self.assertEqual(filled["AAA"][0][2], "BBB")
        at = np.arange(18, 26, 0.1)
        error = np.interp(at, broken.t_car, broken.speed) - np.interp(at, truth.t_car, truth.speed)
        self.assertGreater(worst_before, 20)
        self.assertLess(np.abs(error).max(), 6)
        self.assertEqual(repair.frozen_runs(broken), [])

    def test_refuses_when_nobody_can_stand_in(self):
        a, place_a = lap("AAA")
        b, place_b = lap("BBB")
        self.freeze(a, 20, 24)
        self.freeze(b, 20, 24)
        with self.assertRaises(repair.CannotRepair):
            repair.thaw([a, b], [place_a, place_b], self.LENGTH)

    def test_a_short_gap_is_joined_up_when_nobody_can_stand_in(self):
        a, place_a = lap("AAA")
        self.freeze(a, 20, 21)
        filled = repair.thaw([a], [place_a], self.LENGTH)
        self.assertIsNone(filled["AAA"][0][2])
        self.assertEqual(repair.frozen_runs(a), [])

    def test_drops_repeated_positions(self):
        raw, _ = lap("AAA")
        before = len(raw.t_loc)
        raw.xyz[50:55] = raw.xyz[50]
        repair.drop_frozen_positions(raw)
        self.assertEqual(len(raw.t_loc), before - 4)
        self.assertEqual(len(raw.xyz), len(raw.t_loc))


class RoadTests(unittest.TestCase):
    def setUp(self):
        self.centre = oval(1000)
        width = np.full(len(self.centre), 6.0)
        self.road = {
            "centre": self.centre, "left": width.copy(), "right": width.copy(),
            "up": np.zeros(len(width)), "bank": np.zeros(len(width)),
        }

    def passes_on(self, line: np.ndarray, centre: np.ndarray) -> list:
        return [align.project(line, centre)]

    def test_a_road_the_cars_fit_on_is_left_alone(self):
        out, redrawn = road.redraw_where_wrong(self.road, self.passes_on(self.centre, self.centre), self.road)
        self.assertEqual(redrawn, 0.0)
        np.testing.assert_array_equal(out["centre"], self.centre)

    def test_a_wrong_corner_is_replaced_by_the_road_that_was_driven(self):
        # A map that goes 25 m wide of the real road for 80 m or so.
        bump = np.exp(-(((np.arange(1000) - 400) / 18.0) ** 2))[:, None]
        wrong = {**self.road, "centre": self.centre + road.right_normals(self.centre) * bump * 25}
        out, redrawn = road.redraw_where_wrong(wrong, self.passes_on(self.centre, wrong["centre"]), self.road)
        self.assertGreater(redrawn, 50)
        self.assertLess(redrawn, 0.5 * road.ring_length(self.centre))
        _, off = align.project(out["centre"], self.centre)
        self.assertLess(np.abs(off).max(), 5)
        # No folds: every step still goes forwards.
        step = np.diff(np.vstack([out["centre"], out["centre"][:1]]), axis=0)
        ahead = np.roll(step, -1, axis=0)
        self.assertTrue(np.all(np.sum(step * ahead, axis=1) > 0))

    def test_nudged_road_holds_every_car(self):
        line = self.centre + road.right_normals(self.centre) * 7.0
        nudged = road.nudge_to_cars(self.road, self.passes_on(line, self.centre))
        right, left, _, _ = road.overshoot(nudged, self.passes_on(line, nudged["centre"]))
        self.assertLess(max(right.max(), left.max()), 0.35)


class ParsingTests(unittest.TestCase):
    def test_lap_times(self):
        self.assertAlmostEqual(fetch.parse_time("1:44.361"), 104.361)
        self.assertAlmostEqual(fetch.parse_time("59.999"), 59.999)
        self.assertIsNone(fetch.parse_time(""))
        self.assertIsNone(fetch.parse_time(None))


class Heights(unittest.TestCase):
    def test_height_comes_from_the_cars_and_one_bad_lap_is_outvoted(self):
        length = 4000.0
        s = np.arange(0, length, 13.0)
        hill = lambda at: 10 * np.sin(2 * np.pi * at / length)  # noqa: E731
        up = road.heights_from_cars([(s, hill(s)), (s + 5, hill(s + 5)), (s, hill(s) + 30)], 1000, length)
        self.assertLess(np.abs(up - hill(np.arange(1000) * 4.0)).max(), 0.1)

    def test_buildings_come_off_the_ground_and_it_meets_the_road(self):
        nx = ny = 40
        ground = np.full((ny, nx), 200)
        ground[18:20, 18:20] = 600  # a 40 m tower, 60 m across
        terrain = {"nx": nx, "ny": ny, "spacing_m": 30.0, "origin_e_m": 0.0, "origin_n_m": 0.0, "u_dm": ground.ravel().tolist()}
        t = np.linspace(0, 2 * np.pi, 800, endpoint=False)
        centre = np.stack([585 + 300 * np.cos(t), 585 + 300 * np.sin(t)], axis=1)
        out = road.settle_terrain(terrain, centre, np.full(800, 25.0))
        self.assertEqual({250}, set(out["u_dm"]))
        self.assertEqual(200, terrain["u_dm"][0])


class ConditionsTest(unittest.TestCase):
    """Where the sun was, and whether the road was wet."""

    def test_sun_is_overhead_at_the_equator_at_equinox_noon(self):
        # Solar noon at Greenwich on this equinox is 12:07 UTC.
        _, up = conditions.sun_position(datetime(2026, 3, 20, 12, 7, tzinfo=timezone.utc), 0.0, 0.0)
        self.assertGreater(up, 89.0)

    def test_sun_is_due_south_at_noon_in_the_north_and_west_by_evening(self):
        noon = datetime(2026, 6, 21, 12, 2, tzinfo=timezone.utc)
        bearing, up = conditions.sun_position(noon, 51.48, 0.0)
        self.assertAlmostEqual(bearing, 180.0, delta=1.5)
        self.assertAlmostEqual(up, 90 - 51.48 + 23.44, delta=0.2)
        bearing, _ = conditions.sun_position(noon + timedelta(hours=6), 51.48, 0.0)
        self.assertTrue(260 < bearing < 300, bearing)

    def test_sun_is_down_at_night(self):
        _, up = conditions.sun_position(datetime(2026, 6, 21, 0, 0, tzinfo=timezone.utc), 1.29, 0.0)
        self.assertLess(up, -40)

    def test_tyres_settle_whether_it_was_wet(self):
        when = datetime(2026, 6, 21, 14, 0, tzinfo=timezone.utc)
        shower = [{"date": (when - timedelta(minutes=10)).isoformat(), "rainfall": 1}]
        self.assertTrue(conditions.is_wet([], when, "INTERMEDIATE"))
        self.assertFalse(conditions.is_wet(shower, when, "SOFT"))
        self.assertTrue(conditions.is_wet(shower, when, None))
        long_ago = [{"date": (when - timedelta(hours=2)).isoformat(), "rainfall": 1}]
        self.assertFalse(conditions.is_wet(long_ago, when, None))

    def test_gaps_in_the_feed_leave_gaps_not_a_crash(self):
        rows = {
            "weather": [
                {"date": None, "rainfall": 1},
                {"date": "2026-06-21T14:00:30+00:00", "rainfall": None, "air_temperature": 21.44, "humidity": None},
            ],
            "stints": [
                {"driver_number": 1, "lap_start": None, "lap_end": None, "compound": None},
                {"driver_number": 4, "lap_start": 10, "lap_end": None, "compound": "SOFT"},
            ],
        }
        pole = {"date_start": "2026-06-21T14:00:00+00:00", "driver_number": 4, "lap_number": 12}
        with mock.patch.object(
            conditions.fetch, "get_json", side_effect=lambda url, **_: rows["weather" if "/weather" in url else "stints"]
        ):
            found = conditions.for_session(1, pole, 51.0, 0.0)
        self.assertEqual("SOFT", found["compound"])
        self.assertEqual(21.4, found["air_c"])
        self.assertFalse(found["rain"])
        for missing in ("track_c", "humidity", "wind_ms", "wind_from"):
            self.assertIsNone(found[missing])


class Crossover(unittest.TestCase):
    """A figure of eight, bridging itself in the middle."""

    def setUp(self):
        t = np.linspace(0, 2 * np.pi, 1400, endpoint=False) + 0.4
        self.ring = align.resample_ring(np.stack([900 * np.sin(t), 700 * np.sin(2 * t)], axis=1), 1400)
        self.length = road.ring_length(self.ring)
        self.spacing = self.length / 1400
        middle = np.argsort(np.linalg.norm(self.ring, axis=1))
        self.one = int(middle[0])
        self.other = int(next(k for k in middle if min(abs(k - self.one), 1400 - abs(k - self.one)) > 200))

    def heights(self, sag: float) -> np.ndarray:
        up = np.full(1400, 10.0)
        k = np.arange(1400)
        up += 8 * np.exp(-(((k - self.other) * self.spacing) / 220) ** 2)
        return up - sag * np.exp(-(((k - self.other) * self.spacing) / 16) ** 2)

    def test_the_bridge_does_not_sag_towards_the_road_below(self):
        level = road.level_crossover(self.ring, self.heights(2.0), self.length)
        self.assertLess(np.abs(level - self.heights(0.0)).max(), 0.5)
        self.assertEqual(level[self.one], 10.0)

    def test_a_bridge_with_nothing_wrong_with_it_is_left_alone(self):
        np.testing.assert_allclose(road.level_crossover(self.ring, self.heights(0.0), self.length), self.heights(0.0))

    def test_a_circuit_that_never_crosses_itself_is_left_alone(self):
        ring = oval()
        up = np.linspace(0, 9, len(ring))
        self.assertIs(road.level_crossover(ring, up, road.ring_length(ring)), up)


if __name__ == "__main__":
    unittest.main()
