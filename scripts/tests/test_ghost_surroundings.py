"""Unit tests for what stands beside a ghost lap (`ghostlap/surroundings.py`).

    python -m unittest discover scripts/tests

Hand-built maps, no network. The lap is a circle of 300 m, driven clockwise, so
its left is always the outside.
"""

from __future__ import annotations

import math
import pathlib
import sys
import unittest

import numpy as np

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from ghostlap import surroundings as sr  # noqa: E402
from trackgeo.project import to_geo  # noqa: E402

LAT0, LON0 = 50.0, 6.0
RADIUS = 300.0


def lap(count: int = 470) -> sr.Road:
    turn = -np.arange(count) / count * 2 * math.pi
    centre = RADIUS * np.stack([np.cos(turn), np.sin(turn)], axis=1)
    return sr.Road(centre, np.full(count, 6.0), np.full(count, 6.0), np.zeros(count), 2 * math.pi * RADIUS / count)


class Map:
    """A pretend OpenStreetMap, drawn in metres."""

    def __init__(self) -> None:
        self.osm = sr.Osm({}, {}, {}, {})

    def way(self, points, **tags) -> str:
        points = np.asarray(points, float)
        lats, lons = to_geo(points[:, 0], points[:, 1], LAT0, LON0)
        refs = []
        for lat, lon in zip(lats, lons):
            ref = f"n{len(self.osm.nodes)}"
            self.osm.nodes[ref] = (float(lat), float(lon))
            refs.append(ref)
        if np.hypot(*(points[0] - points[-1])) < 1e-6:
            refs[-1] = refs[0]
        name = f"w{len(self.osm.ways)}"
        self.osm.ways[name] = (refs, {k.replace("__", ":"): v for k, v in tags.items()})
        return name

    def box(self, x, y, w, h, **tags) -> str:
        return self.way([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], **tags)

    def ring(self, radius: float, **tags) -> str:
        turn = np.linspace(0, 2 * math.pi, 240)
        ring = radius * np.stack([np.cos(turn), np.sin(turn)], axis=1)
        ring[-1] = ring[0]
        return self.way(ring, **tags)


class Surroundings(unittest.TestCase):
    def setUp(self) -> None:
        self.map = Map()
        self.map.ring(RADIUS, highway="raceway")
        self.road = lap()
        self.canvas = sr.Canvas((-420.0, -420.0, 420.0, 420.0))

    def ready(self):
        place = sr.Placer(self.map.osm, LAT0, LON0, self.road)
        areas, broken = sr.areas_of(self.map.osm, place)
        ground = sr.paint_ground(self.canvas, self.map.osm, place, areas, broken, self.road)
        return place, areas, ground

    def walls(self, street=False):
        place, areas, ground = self.ready()
        return sr.barrier_profile(self.road, self.map.osm, place, areas, ground, self.canvas, street=street)

    def test_road_knows_its_left_from_its_right(self) -> None:
        # Clockwise: to the right is inwards, and every bend is to the right.
        self.assertTrue((((self.road.centre + self.road.normal * 10) ** 2).sum(axis=1) < RADIUS**2).all())
        self.assertAlmostEqual(float(np.median(self.road.bend)), 1 / RADIUS, places=4)

    def test_wall_stands_where_the_map_has_it(self) -> None:
        self.map.ring(RADIUS + 6 + 14, barrier="guard_rail")
        wall, kind, known = self.walls()
        self.assertTrue(known[-1].all())
        np.testing.assert_allclose(wall[-1], 14.0, atol=0.6)
        self.assertEqual(set(kind[-1]), {sr.ARMCO})
        # Nothing is mapped inside, so that side gets the usual distance.
        self.assertFalse(known[1].any())
        np.testing.assert_allclose(wall[1], 9.0, atol=0.1)

    def test_nearest_solid_thing_wins_and_a_fence_does_not_beat_a_wall(self) -> None:
        self.map.ring(RADIUS + 6 + 8, barrier="fence")
        self.map.ring(RADIUS + 6 + 12, barrier="wall")
        wall, kind, _ = self.walls()
        np.testing.assert_allclose(wall[-1], 12.0, atol=0.6)
        self.assertEqual(set(kind[-1]), {sr.CONCRETE})

    def test_wall_is_behind_the_gravel_and_never_past_the_limit(self) -> None:
        self.map.box(306, -60, 20, 120, natural="sand")
        self.map.ring(RADIUS + 6 + 90, barrier="wall")
        wall, _, _ = self.walls()
        east = int(np.argmax(self.road.centre[:, 0]))
        self.assertGreater(wall[-1][east], 19.0)
        self.assertLessEqual(wall[-1].max(), sr.WALL_MAX_M)

    def test_wall_moves_sideways_gently(self) -> None:
        self.map.ring(RADIUS + 6 + 20, barrier="wall")
        self.map.way([[308.5, -30], [308.5, 30]], barrier="wall")
        wall, _, _ = self.walls()
        steps = np.abs(np.diff(np.r_[wall[-1], wall[-1][:1]]))
        self.assertLess(steps.max(), sr.WALL_SLOPE * self.road.spacing * 1.05)

    def test_building_on_the_road_is_cut_back_not_left_out(self) -> None:
        self.map.box(300, -20, 60, 40, building="apartments")
        place, areas, ground = self.ready()
        wall, _, _ = sr.barrier_profile(self.road, self.map.osm, place, areas, ground, self.canvas, street=True)
        blocked = sr.corridor_mask(self.canvas, self.road, wall, 0.5)
        blocks, stands, tally = sr.build_blocks(self.map.osm, areas, self.road, blocked, ground["water"], self.canvas)
        self.assertEqual((len(blocks), len(stands), tally["cut"]), (1, 0, 1))
        self.assertGreater(np.hypot(*blocks[0]["ring"].T).min(), RADIUS + 6 + 1.0)
        self.assertEqual(blocks[0]["style"], "flats")

    def test_stand_looks_at_the_road(self) -> None:
        self.map.box(330, -40, 15, 80, building="grandstand")
        place, areas, ground = self.ready()
        wall, _, _ = sr.barrier_profile(self.road, self.map.osm, place, areas, ground, self.canvas, street=False)
        blocked = sr.corridor_mask(self.canvas, self.road, wall, 0.5)
        blocks, stands, _ = sr.build_blocks(self.map.osm, areas, self.road, blocked, ground["water"], self.canvas)
        self.assertEqual((len(blocks), len(stands)), (0, 1))
        front, depth = stands[0]["front"], stands[0]["depth"]
        np.testing.assert_allclose(front[:, 0], 330, atol=0.8)
        np.testing.assert_allclose(depth, 15, atol=0.8)
        # Outside is on the right of travel along the front: west, towards the road.
        along = front[-1] - front[0]
        self.assertLess(along[1], 0)

    def test_a_stand_is_known_by_its_name(self) -> None:
        for name, wanted in (("Copse A", True), ("Tribune F1", True), ("Silverstone Wing", False), ("Medical Centre", False), ("Hilton Garden Inn", False)):
            self.assertEqual(sr.is_stand({"building": "yes", "name": name}), wanted, name)

    def test_sea_is_on_the_right_of_the_coast(self) -> None:
        self.map.way([[-300, -450], [-380, 0], [-300, 450]], natural="coastline")
        self.map.box(-200, 0, 20, 20, building="house")
        _, _, ground = self.ready()
        # Heading north with the land on the left puts the sea to the east. Turn it round.
        self.assertEqual(self.canvas.at(ground["water"], np.array([[-410.0, 0.0]]))[0], 0)
        self.setUp()
        self.map.way([[-300, 450], [-380, 0], [-300, -450]], natural="coastline")
        self.map.box(-200, 0, 20, 20, building="house")
        _, _, ground = self.ready()
        self.assertEqual(self.canvas.at(ground["water"], np.array([[-410.0, 0.0]]))[0], 255)
        self.assertEqual(self.canvas.at(ground["water"], np.array([[-190.0, 60.0]]))[0], 0)

    def test_bridge_and_tunnel(self) -> None:
        self.map.way([[270, 5], [330, 5]], highway="footway", bridge="yes")
        turn = np.radians(np.arange(80, 101, 2.0))
        self.map.way(RADIUS * np.stack([np.cos(turn), np.sin(turn)], axis=1), highway="secondary", tunnel="yes")
        place, _, _ = self.ready()
        bridges, tunnels = sr.over_the_road(self.map.osm, place, self.road)
        self.assertEqual(len(bridges), 1)
        np.testing.assert_allclose(bridges[0]["at"], [300, 5], atol=1.0)
        self.assertEqual(len(tunnels), 1)
        self.assertAlmostEqual(tunnels[0][1] - tunnels[0][0], RADIUS * math.radians(20), delta=10)

    def test_map_moves_with_the_road(self) -> None:
        # The cars say the whole road is four metres further out than it was drawn.
        self.road = sr.Road(self.road.centre * (RADIUS + 4) / RADIUS, self.road.left, self.road.right, self.road.up, self.road.spacing)
        self.map.ring(RADIUS + 6 + 14, barrier="guard_rail")
        wall, _, _ = self.walls()
        np.testing.assert_allclose(wall[-1], 14.0, atol=0.7)

    def test_stretches_side_by_side_share_the_run_off(self) -> None:
        # Two 600 m straights, 40 m apart, with a hairpin at each end.
        step = 4.0
        along = np.arange(-300, 300, step)
        turn = np.arange(0, math.pi, step / 20)
        ends = lambda x, way: np.stack([x + way * 20 * np.sin(turn), way * 20 * np.cos(turn)], axis=1)  # noqa: E731
        centre = np.vstack([np.stack([along, np.full(len(along), 20.0)], axis=1), ends(300, 1), np.stack([along[::-1], np.full(len(along), -20.0)], axis=1), ends(-300, -1)])
        half = np.full(len(centre), 6.0)
        road = sr.Road(centre, half, half, np.zeros(len(centre)), step)
        wall = {-1: np.full(len(centre), 30.0), 1: np.full(len(centre), 30.0)}
        sr._give_way(road, wall, 2.6)
        middle = np.abs(centre[:, 0]) < 200
        # 28 m of ground between them, and a wall each.
        self.assertLess(wall[1][middle].max(), 14.0)
        self.assertGreater(wall[1][middle].min(), 11.0)
        np.testing.assert_allclose(wall[-1][middle], 30.0)
        # A bridge over the top is not run-off.
        above = sr.Road(centre, half, half, np.where(centre[:, 1] > 0, 8.0, 0.0), step)
        wall = {-1: np.full(len(centre), 30.0), 1: np.full(len(centre), 30.0)}
        sr._give_way(above, wall, 2.6)
        self.assertGreater(wall[1][np.abs(centre[:, 0]) < 100].min(), 29.0)

    def test_lakes_are_poured_and_streams_are_painted(self) -> None:
        self.map.box(-150, -100, 120, 90, natural="water")
        self.map.way([[-350, 200], [100, 230]], waterway="stream")
        _, _, ground = self.ready()
        bodies, water = sr.water_bodies(ground["water"], self.canvas, lambda points: np.zeros(len(points)), self.road)
        self.assertEqual(len(bodies), 1)
        self.assertEqual(self.canvas.at(water, np.array([[-90.0, -50.0]]))[0], 255)
        stream = self.canvas.at(water, np.array([[-125.0, 215.0]]))[0]
        self.assertTrue(0 < stream <= sr.PAINTED)
        # Below the level the page cuts a hole at, everywhere no water was poured.
        far = np.hypot(*(np.stack(np.meshgrid(np.arange(water.shape[1]), np.arange(water.shape[0])), axis=-1) * sr.RES_M - [330, 470]).transpose(2, 0, 1)) > 140
        self.assertLessEqual(water[far].max(), sr.PAINTED)

    def test_unmeasured_buildings_are_as_tall_as_their_neighbours(self) -> None:
        for k in range(6):
            self.map.box(-300 + k * 40, 200, 20, 20, building="apartments", **{"building:levels": "8"})
        self.map.box(-300, 240, 20, 20, building="yes")
        self.map.box(-260, 240, 20, 20, building="yes", height="5")
        self.map.box(-220, 240, 20, 20, building="shed")
        self.map.box(-180, 240, 5, 5, building="yes")
        _, areas, ground = self.ready()
        blocks, _, tally = sr.build_blocks(self.map.osm, areas, self.road, self.canvas.blank(), ground["water"], self.canvas)
        tall = {(round(b["ring"][:, 0].min()), round(b["ring"][:, 1].min())): b["h"] for b in blocks}
        self.assertEqual(tally["like"], 1)
        self.assertLess(tall.get((-180, 240), 0), 9)
        self.assertGreater(tall[-300, 240], 20)
        self.assertEqual(tall[-260, 240], 5)
        self.assertLess(tall[-220, 240], 10)

    def test_a_building_mapped_in_parts_is_drawn_as_its_parts(self) -> None:
        self.map.box(-300, 200, 60, 40, building="yes", height="10", name="Podium")
        self.map.box(-300, 200, 30, 40, **{"building:part": "yes", "height": "80", "building:colour": "yellow"})
        self.map.box(-270, 200, 30, 40, **{"building:part": "yes"})
        _, areas, ground = self.ready()
        blocks, _, _ = sr.build_blocks(self.map.osm, areas, self.road, self.canvas.blank(), ground["water"], self.canvas)
        self.assertEqual(sorted(b["h"] for b in blocks), [10, 80])
        # And a yellow building is not the yellow of a road sign.
        tower = next(b for b in blocks if b["h"] == 80)
        self.assertGreater(tower["wall"] & 255, 100)

    def test_a_stand_is_one_stand_however_many_roofs_it_is_mapped_with(self) -> None:
        self.map.box(330, -30, 20, 60, building="grandstand", height="14")
        self.map.box(330, -30, 20, 30, **{"building:part": "roof", "height": "20", "min_height": "14"})
        self.map.box(330, 0, 20, 30, **{"building:part": "roof", "height": "20", "min_height": "14"})
        # A big wheel is built by something else, not from its slices.
        self.map.box(-300, 200, 60, 40, building="yes", height="165", attraction="big_wheel")
        self.map.box(-300, 200, 30, 40, **{"building:part": "yes", "height": "150"})
        _, areas, ground = self.ready()
        blocks, stands, _ = sr.build_blocks(self.map.osm, areas, self.road, self.canvas.blank(), ground["water"], self.canvas)
        self.assertEqual(len(stands), 1)
        self.assertEqual(len(blocks), 1)

    def test_a_piece_inside_two_outlines_is_drawn_once(self) -> None:
        self.map.box(-300, 200, 60, 40, building="yes", height="10")
        self.map.box(-310, 190, 90, 70, building="yes", height="6")
        self.map.box(-298, 202, 50, 36, **{"building:part": "yes", "height": "40"})
        _, areas, ground = self.ready()
        blocks, _, _ = sr.build_blocks(self.map.osm, areas, self.road, self.canvas.blank(), ground["water"], self.canvas)
        self.assertEqual(sorted(b["h"] for b in blocks), [6, 40])

    def test_street_trees_stand_on_the_pavement(self) -> None:
        self.map.way([[-380, 330], [380, 330]], highway="residential")
        self.map.way([[0, 310], [0, 410]], highway="secondary")
        place, _, ground = self.ready()
        trees = sr.street_trees(self.map.osm, place, self.canvas, self.road, self.canvas.blank(), ground, np.zeros((0, 2)))
        self.assertGreater(len(trees), 10)
        self.assertLess(self.canvas.at(ground["tarmac"], trees).max(), 60)

    def test_what_we_know_better_replaces_what_the_map_says(self) -> None:
        self.map.box(-300, 200, 60, 40, building="hotel", name="Grand", **{"building:levels": "2"})
        self.map.box(-200, 200, 60, 40, building="yes")
        _, areas, ground = self.ready()
        known = [("Grand", {"h": 27.0, "style": "belle", "roof": "mansard", "wall": "#f1e8d6"}), ((-170, 220), {"h": 12.0})]
        blocks, _, tally = sr.build_blocks(self.map.osm, areas, self.road, self.canvas.blank(), ground["water"], self.canvas, known)
        self.assertEqual(tally["known"], 2)
        self.assertEqual([(b["h"], b["style"]) for b in blocks][0], (27.0, "belle"))
        self.assertEqual(blocks[0]["wall"], 0xF1E8D6)
        self.assertEqual(blocks[1]["h"], 12.0)

    def test_weekend_stands_and_pits_stand_behind_the_barrier(self) -> None:
        self.ready()
        wall = {-1: np.full(self.road.count, 2.0), 1: np.full(self.road.count, 2.0)}
        stand, = sr.weekend_stands(self.road, wall, [(100, 160, 1, 10.0, 8.0, 2.5)])
        ring = np.vstack([sr.stand_ring(stand), sr.weekend_pits(self.road, wall, (200, 300, -1, 9.0, 11.0, 10.0))["ring"]])
        self.assertGreater((self.road.tree.query(ring)[0] - self.road.right.max()).min(), 3.5)

    def test_cars_park_inside_the_car_park(self) -> None:
        self.map.box(340, -50, 60, 100, amenity="parking")
        _, areas, _ = self.ready()
        cars = sr.parked_cars(areas, self.road, self.canvas, self.canvas.blank())
        self.assertGreater(len(cars), 60)
        self.assertTrue(((cars[:, 0] > 340) & (cars[:, 0] < 400) & (np.abs(cars[:, 1]) < 50)).all())

    def test_boats_float(self) -> None:
        self.map.box(-150, -100, 200, 160, natural="water")
        self.map.way([[-50, -100], [-50, 0]], man_made="pier")
        place, _, ground = self.ready()
        boats = sr.moored_boats(self.map.osm, place, self.road, ground["water"], self.canvas)
        self.assertGreater(len(boats), 6)
        self.assertTrue((self.canvas.at(ground["water"], boats[:, :2]) > 127).all())


if __name__ == "__main__":
    unittest.main()
