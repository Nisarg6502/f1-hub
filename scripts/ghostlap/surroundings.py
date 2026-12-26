"""OpenStreetMap -> what stands beside a ghost lap.

The 3D viewer's scenery (`trackgeo/scenery.py`) is buildings and woods seen from
the air. From trackside that is not enough: the run-off, the wall, the lake and
the grandstand are what a circuit looks like. This reads the same map for those:

- how far the barrier stands from the road, for every few metres of the lap
- what the ground is: gravel, tarmac, paving, grass, woodland, water
- grandstands as a front line and a depth, so that they can be given seats
- other buildings, by kind, cut back from the road rather than left out
- bridges over the lap, and stretches of it that are in a tunnel
- walls, fences and hedges further off, big wheels, piers and trees

Everything here is a pure function of parsed OSM data and a road, with no
network and no files. `scripts/build_ghost_surroundings.py` does those.

Axes: metres east and north of the payload's origin.
"""

from __future__ import annotations

import math
import re
from dataclasses import dataclass, field
from typing import Iterable

import cv2
import numpy as np
from PIL import ImageColor
from scipy import ndimage
from scipy.spatial import cKDTree

from trackgeo.project import to_enu
from trackgeo.scenery import assemble_rings, parse_height, ring_area, simplify_ring

Tags = dict[str, str]

#: Metres to a pixel of the ground map.
RES_M = 0.75
#: Subpixel bits OpenCV draws with.
SHIFT = 4
#: Furthest from the road a barrier is believed, and drawn.
WALL_MAX_M = 34.0
#: Metres a barrier may move sideways per metre along the road.
WALL_SLOPE = 0.35

ARMCO, CONCRETE = 1, 2

STRONG = {
    "guard_rail": ARMCO, "wall": CONCRETE, "retaining_wall": CONCRETE, "jersey_barrier": CONCRETE,
    "city_wall": CONCRETE, "tyres": ARMCO, "tires": ARMCO,
}

STAND_NAME = re.compile(
    r"grandstand|\bstand\b|tribun|arquibancad|gradin|grada|graderia|bleacher|terrace stand", re.I
)
#: "Stowe B", "Copse A": how a circuit numbers its seats.
STAND_LETTER = re.compile(r"^[A-Z][\w'.-]+( [A-Z][\w'.-]+)? [A-K]\d?$")
PIT_NAME = re.compile(r"\bpits?\b|\bbox(es)?\b|stand (f1|endurance)|silverstone wing|paddock (club|building)|race control|pit building|boxen", re.I)

#: Metres wide, where the map gives neither `width` nor `lanes`.
ROAD_WIDTH = {
    "motorway": 11.0, "trunk": 9.5, "primary": 9.0, "secondary": 8.0, "tertiary": 7.0, "unclassified": 5.5,
    "residential": 6.0, "living_street": 5.0, "service": 4.4, "raceway": 11.0, "road": 5.5, "busway": 7.0,
    "track": 3.0, "pedestrian": 5.0, "footway": 2.0, "path": 1.4, "cycleway": 2.4, "bridleway": 2.0,
}
LOOSE = {"gravel", "fine_gravel", "compacted", "unpaved", "dirt", "ground", "earth", "sand", "pebblestone", "grass", "mud"}
ON_FOOT = {"pedestrian", "footway", "path", "cycleway", "bridleway", "steps", "corridor"}


@dataclass
class Osm:
    nodes: dict[str, tuple[float, float]]
    node_tags: dict[str, Tags]
    ways: dict[str, tuple[list[str], Tags]]
    relations: dict[str, tuple[list[tuple[str, str]], Tags]]


@dataclass
class Road:
    """The lap, in the frame everything else is given in."""

    centre: np.ndarray  # (n, 2) east, north
    left: np.ndarray
    right: np.ndarray
    up: np.ndarray
    spacing: float
    normal: np.ndarray = field(init=False)  # to the right of travel
    tangent: np.ndarray = field(init=False)
    bend: np.ndarray = field(init=False)  # positive turning right, 1/m
    tree: cKDTree = field(init=False)

    def __post_init__(self) -> None:
        tangent = np.roll(self.centre, -1, axis=0) - np.roll(self.centre, 1, axis=0)
        tangent /= np.maximum(np.hypot(*tangent.T)[:, None], 1e-9)
        self.tangent = tangent
        self.normal = np.stack([tangent[:, 1], -tangent[:, 0]], axis=1)
        heading = np.unwrap(np.arctan2(tangent[:, 1], tangent[:, 0]))
        turn = np.empty(len(heading))
        reach = max(1, int(round(6 / self.spacing)))
        wide = np.concatenate([heading[-reach:] - (heading[-1] - heading[0] + _step(heading)), heading,
                               heading[:reach] + (heading[-1] - heading[0] + _step(heading))])
        turn = (wide[2 * reach:] - wide[: -2 * reach]) / (2 * reach * self.spacing)
        self.bend = -ndimage.uniform_filter1d(turn, 3, mode="wrap")
        self.tree = cKDTree(self.centre)

    @property
    def count(self) -> int:
        return len(self.centre)

    def half(self, side: int) -> np.ndarray:
        return self.right if side > 0 else self.left


def _step(heading: np.ndarray) -> float:
    """Turn between the last sample and the first, going on round the lap."""
    total = heading[-1] - heading[0]
    laps = round(total / (2 * math.pi))
    return laps * 2 * math.pi - total if abs(laps * 2 * math.pi - total) < 0.6 else 0.0


# ---------------------------------------------------------------------------
# Laying the map over the road
# ---------------------------------------------------------------------------


class Placer:
    """OSM coordinates to local metres, moved to where the cars say the road is.

    The ghost road was shifted wherever ten cars agreed the map had it in the
    wrong place. What is mapped beside that stretch was traced from the same
    photograph and is out by the same amount, so it moves with it.
    """

    def __init__(self, osm: Osm, lat0: float, lon0: float, road: Road):
        self.osm = osm
        self.road = road
        ids = list(osm.nodes)
        coords = np.array([osm.nodes[i] for i in ids], dtype=float).reshape(-1, 2)
        east, north = to_enu(coords[:, 0], coords[:, 1], lat0, lon0)
        self.index = {ref: k for k, ref in enumerate(ids)}
        self.points = np.stack([east, north], axis=1)
        self.shift = self._shift()
        far, near = road.tree.query(self.points)
        fall = np.clip((160.0 - far) / 110.0, 0.0, 1.0)
        self.points = self.points + self.shift[near] * fall[:, None]

    def _shift(self) -> np.ndarray:
        """How far the road was moved off the mapped one, per sample."""
        road = self.road
        lines = [refs for refs, tags in self.osm.ways.values()
                 if tags.get("highway") in {"raceway", "primary", "secondary", "tertiary", "residential", "service",
                                            "unclassified", "trunk", "primary_link", "secondary_link", "pedestrian"}
                 and tags.get("area") != "yes"]
        dots = [densify(self.points[[self.index[r] for r in refs if r in self.index]], 2.0) for refs in lines]
        dots = [d for d in dots if len(d)]
        if not dots:
            return np.zeros((road.count, 2))
        cloud = np.vstack(dots)
        away, at = cKDTree(cloud).query(road.centre)
        across = ((road.centre - cloud[at]) * road.normal).sum(axis=1)
        # A match far to one side is another road, not this one drawn wrong.
        good = away < 7.0
        if good.sum() < road.count * 0.3:
            return np.zeros((road.count, 2))
        x = np.arange(road.count)
        across = np.interp(x, x[good], across[good], period=road.count)
        across = ndimage.median_filter(across, size=max(3, int(60 / road.spacing) | 1), mode="wrap")
        across = ndimage.gaussian_filter1d(across, 30 / road.spacing, mode="wrap")
        return road.normal * across[:, None]

    def line(self, refs: Iterable[str]) -> np.ndarray:
        return self.points[[self.index[r] for r in refs if r in self.index]].reshape(-1, 2)


def densify(line: np.ndarray, step: float) -> np.ndarray:
    if len(line) < 2:
        return line
    parts = [line[:1]]
    for a, b in zip(line[:-1], line[1:]):
        count = max(1, int(math.ceil(float(np.hypot(*(b - a))) / step)))
        parts.append(a + (b - a) * (np.arange(1, count + 1) / count)[:, None])
    return np.vstack(parts)


@dataclass
class Area:
    outer: np.ndarray
    inners: list[np.ndarray]
    tags: Tags
    ref: str


def areas_of(osm: Osm, place: Placer) -> tuple[list[Area], list[tuple[list[np.ndarray], Tags]]]:
    """Closed shapes, and the outlines of those that run off the edge of the map."""
    out: list[Area] = []
    broken: list[tuple[list[np.ndarray], Tags]] = []
    claimed: set[str] = set()
    for ref, (members, tags) in osm.relations.items():
        if tags.get("type") != "multipolygon":
            continue
        outers = [r for r, role in members if role != "inner"]
        have = [osm.ways[r][0] for r in outers if r in osm.ways]
        rings = assemble_rings(have)
        holes = assemble_rings(osm.ways[r][0] for r, role in members if role == "inner" and r in osm.ways)
        whole = all(r in osm.ways for r in outers) and rings
        if whole:
            claimed.update(outers)
            for ring in rings:
                line = place.line(ring[:-1])
                if len(line) >= 3:
                    out.append(Area(line, [h for h in (place.line(hole[:-1]) for hole in holes) if len(h) >= 3], tags, f"r{ref}"))
        elif have:
            broken.append(([place.line(refs) for refs in have] + [place.line(hole) for hole in holes], tags))
    for ref, (refs, tags) in osm.ways.items():
        if len(refs) < 4 or refs[0] != refs[-1] or not tags:
            continue
        if ref in claimed and not tags.get("building"):
            continue
        line = place.line(refs[:-1])
        if len(line) >= 3:
            out.append(Area(line, [], tags, f"w{ref}"))
    return out, broken


# ---------------------------------------------------------------------------
# The ground
# ---------------------------------------------------------------------------


class Canvas:
    """One picture of the ground, north at the top."""

    def __init__(self, bounds: tuple[float, float, float, float], res: float = RES_M):
        self.e0, self.n0, self.e1, self.n1 = bounds
        self.res = res
        self.width = int(math.ceil((self.e1 - self.e0) / res))
        self.height = int(math.ceil((self.n1 - self.n0) / res))

    def blank(self) -> np.ndarray:
        return np.zeros((self.height, self.width), np.uint8)

    def px(self, line: np.ndarray) -> np.ndarray:
        x = (line[:, 0] - self.e0) / self.res - 0.5
        y = (self.n1 - line[:, 1]) / self.res - 0.5
        return np.round(np.stack([x, y], axis=1) * (1 << SHIFT)).astype(np.int32)

    def fill(self, mask: np.ndarray, outer: np.ndarray, inners: Iterable[np.ndarray] = (), value: int = 255) -> None:
        cv2.fillPoly(mask, [self.px(outer), *(self.px(h) for h in inners)], value, cv2.LINE_AA, SHIFT)

    def stroke(self, mask: np.ndarray, line: np.ndarray, width: float, value: int = 255) -> None:
        if len(line) >= 2:
            thick = max(1, int(round(width / self.res)))
            cv2.polylines(mask, [self.px(line)], False, value, thick, cv2.LINE_AA, SHIFT)

    def at(self, mask: np.ndarray, points: np.ndarray) -> np.ndarray:
        x = np.clip(((points[..., 0] - self.e0) / self.res).astype(int), 0, self.width - 1)
        y = np.clip(((self.n1 - points[..., 1]) / self.res).astype(int), 0, self.height - 1)
        return mask[y, x]


def is_water(tags: Tags) -> bool:
    return (
        tags.get("natural") == "water" or tags.get("waterway") in {"riverbank", "dock", "canal"} and tags.get("area") == "yes"
        or tags.get("waterway") in {"riverbank", "dock"} or tags.get("landuse") in {"reservoir", "basin"}
        or tags.get("leisure") == "swimming_pool"
    ) and tags.get("location") != "underground" and tags.get("intermittent") != "yes" and tags.get("tunnel") != "yes"


def is_loose(tags: Tags) -> bool:
    """Gravel traps and sand, which the map has under half a dozen names."""
    if tags.get("highway") or tags.get("building") or tags.get("leisure") in {"pitch", "track", "playground"}:
        return False
    return (
        tags.get("natural") in {"sand", "shingle", "beach", "gravel", "scree", "bare_rock"} or tags.get("golf") == "bunker"
        or tags.get("surface") in {"gravel", "sand", "fine_gravel", "pebblestone"} and tags.get("amenity") != "parking"
        or tags.get("landuse") in {"gravel_trap", "gravel"}
    )


def is_tarmac(tags: Tags) -> bool:
    if tags.get("building") or tags.get("layer", "0").startswith("-") or tags.get("parking") in {"underground", "multi-storey"}:
        return False
    if tags.get("amenity") in {"parking", "fuel", "bus_station"}:
        return tags.get("surface") not in {"grass", "ground", "gravel", "unpaved", "dirt", "sand"}
    if tags.get("area:highway") or tags.get("aeroway") in {"apron", "helipad", "runway"}:
        return True
    return (tags.get("area") == "yes" and tags.get("highway") in {"service", "raceway", "unclassified", "residential"}) or (
        tags.get("surface") == "asphalt" and not tags.get("highway") and tags.get("leisure") not in {"pitch", "park"})


def is_grass(tags: Tags) -> bool:
    return (
        tags.get("landuse") in {"grass", "meadow", "village_green", "recreation_ground", "cemetery", "farmland", "orchard", "greenfield", "flowerbed"}
        or tags.get("leisure") in {"park", "garden", "golf_course", "pitch", "dog_park", "nature_reserve"}
        and tags.get("surface") not in {"asphalt", "concrete", "acrylic", "tartan", "clay"}
        or tags.get("natural") in {"grassland", "scrub", "heath", "wetland"} or tags.get("golf") in {"fairway", "green", "rough", "tee"}
        or tags.get("surface") in {"grass", "artificial_turf"}
    )


def is_wood(tags: Tags) -> bool:
    return tags.get("natural") == "wood" or tags.get("landuse") == "forest"


def is_paving(tags: Tags) -> bool:
    return not tags.get("building") and (
        tags.get("highway") in {"pedestrian", "footway", "platform"} or tags.get("place") == "square"
        or tags.get("man_made") in {"pier", "quay", "breakwater"}
        or tags.get("surface") in {"paving_stones", "concrete", "sett", "concrete:plates"} and not tags.get("highway")
        or tags.get("landuse") in {"commercial", "retail", "industrial", "harbour"}
    )


def road_width(tags: Tags) -> float | None:
    """Metres across a way that is something to drive or walk on, else None."""
    kind = tags.get("highway")
    if kind is None or tags.get("tunnel") in {"yes", "building_passage"} or tags.get("indoor") == "yes":
        return None
    base = ROAD_WIDTH.get(kind.removesuffix("_link"))
    if base is None:
        return None
    if tags.get("raceway") == "pit_lane" or tags.get("service") == "pit_lane":
        return 12.0
    for name, each in (("width", 1.0), ("lanes", 3.4)):
        try:
            wide = float(tags[name].replace("m", "").replace(",", ".")) * each
            if 1.0 <= wide <= 30.0:
                return max(wide, 2.0)
        except (KeyError, ValueError):
            pass
    return base * (0.72 if kind.endswith("_link") else 1.0)


def paint_ground(canvas: Canvas, osm: Osm, place: Placer, areas: list[Area], broken, road: Road) -> dict[str, np.ndarray]:
    """What the ground is made of: one mask per material."""
    out = {name: canvas.blank() for name in ("gravel", "tarmac", "water", "grass", "wood", "paving")}

    def put(name: str, area: Area, over: Iterable[str] = ()) -> None:
        canvas.fill(out[name], area.outer, area.inners)
        for other in over:
            canvas.fill(out[other], area.outer, area.inners, 0)

    size = lambda area: -abs(ring_area(area.outer[:, 0], area.outer[:, 1]))  # noqa: E731
    # Big things first: a car park inside a park is drawn on top of it.
    for area in sorted(areas, key=size):
        tags = area.tags
        if tags.get("building"):
            continue
        if is_wood(tags):
            put("wood", area, ("grass", "paving"))
        elif is_loose(tags):
            put("gravel", area, ("grass", "tarmac", "paving", "wood"))
        elif is_tarmac(tags):
            put("tarmac", area, ("grass", "gravel", "paving", "wood"))
        elif is_grass(tags):
            put("grass", area, ("paving", "tarmac", "gravel"))
        elif is_paving(tags):
            put("paving", area, ("grass",))
    out["water"] = paint_water(canvas, osm, place, areas, broken, road)

    for refs, tags in osm.ways.values():
        wide = road_width(tags)
        if wide is None or tags.get("area") == "yes":
            if tags.get("railway") in {"rail", "light_rail"} and tags.get("tunnel") != "yes":
                canvas.stroke(out["gravel"], place.line(refs), 4.0)
            continue
        line = place.line(refs)
        kind = tags["highway"]
        loose = tags.get("surface") in LOOSE or (kind in {"track", "path", "bridleway"} and tags.get("surface") not in {"asphalt", "paved", "concrete"})
        name = "gravel" if loose else "paving" if kind in ON_FOOT else "tarmac"
        canvas.stroke(out[name], line, wide)
        for other in out:
            # A road on a bridge does not dry up the river, but it is drawn over it.
            if other != name and (other != "water" or tags.get("bridge") == "yes"):
                canvas.stroke(out[other], line, wide, 0)
    return out


def paint_water(canvas: Canvas, osm: Osm, place: Placer, areas: list[Area], broken, road: Road) -> np.ndarray:
    water = canvas.blank()
    for area in areas:
        if is_water(area.tags):
            canvas.fill(water, area.outer, area.inners)
    # The sea, and rivers that run off the edge, are only mapped as a bank. Cut
    # the picture along it and ask of each piece whether anybody lives there.
    banks = [line for lines, tags in broken if is_water(tags) for line in lines]
    coast = [place.line(refs) for refs, tags in osm.ways.values() if tags.get("natural") == "coastline"]
    if banks or coast:
        cut = canvas.blank()
        for line in banks + coast:
            if len(line) >= 2:
                cv2.polylines(cut, [canvas.px(line)], False, 255, 1, cv2.LINE_8, SHIFT)
        labels, count = ndimage.label(cut == 0)
        lived = np.zeros(count + 1)
        for refs, tags in osm.ways.values():
            if tags.get("building") and tags.get("building") != "no" or (
                tags.get("highway") and tags.get("bridge") != "yes" and tags.get("tunnel") != "yes" and not tags.get("layer")
            ):
                line = place.line(refs)
                inside = line[(line[:, 0] > canvas.e0) & (line[:, 0] < canvas.e1) & (line[:, 1] > canvas.n0) & (line[:, 1] < canvas.n1)]
                if len(inside):
                    np.add.at(lived, canvas.at(labels, inside), 1)
        for at in canvas.at(labels, road.centre):
            lived[at] += 50
        # The sea lies to the right of a coastline, which settles most of it.
        wet = np.zeros(count + 1)
        for line in coast:
            dense = densify(line, 6.0)
            if len(dense) < 2:
                continue
            along = np.gradient(dense, axis=0)
            along /= np.maximum(np.hypot(*along.T)[:, None], 1e-9)
            right = np.stack([along[:, 1], -along[:, 0]], axis=1)
            for way, by in ((1, 1), (-1, -1)):
                probe = dense + right * 3.0 * way
                ok = (probe[:, 0] > canvas.e0) & (probe[:, 0] < canvas.e1) & (probe[:, 1] > canvas.n0) & (probe[:, 1] < canvas.n1)
                if ok.any():
                    np.add.at(wet, canvas.at(labels, probe[ok]), by)
        sizes = np.bincount(labels.ravel(), minlength=count + 1)
        for k in range(1, count + 1):
            if sizes[k] * canvas.res**2 < 120:
                continue
            per = lived[k] / (sizes[k] * canvas.res**2 / 10_000)
            if wet[k] > 3 or (wet[k] >= -3 and per < 1.0):
                water[labels == k] = 255
        water = cv2.morphologyEx(water, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    for refs, tags in osm.ways.values():
        if tags.get("waterway") in {"stream", "ditch", "river", "canal"} and tags.get("tunnel") not in {"yes", "culvert"}:
            canvas.stroke(water, place.line(refs), {"river": 9.0, "canal": 9.0, "stream": 1.8}.get(tags["waterway"], 1.2))
    # Dry land under the lap itself, whatever the map says it crosses.
    canvas.stroke(water, np.vstack([road.centre, road.centre[:1]]), 2 * float(np.median(road.left + road.right) / 2 + 3.0), 0)
    return water


# ---------------------------------------------------------------------------
# The barrier
# ---------------------------------------------------------------------------


def _segments(lines: Iterable[tuple[np.ndarray, int]]) -> tuple[np.ndarray, np.ndarray]:
    parts, kinds = [], []
    for line, kind in lines:
        if len(line) >= 2:
            parts.append(np.hstack([line[:-1], line[1:]]))
            kinds.append(np.full(len(line) - 1, kind))
    if not parts:
        return np.zeros((0, 4)), np.zeros(0, int)
    return np.vstack(parts), np.concatenate(kinds)


def first_hit(origin: np.ndarray, way: np.ndarray, segments: np.ndarray, kinds: np.ndarray, reach: float):
    """Distance from each origin to the first segment along its ray, and its kind."""
    far = np.full(len(origin), np.inf)
    kind = np.zeros(len(origin), int)
    if not len(segments):
        return far, kind
    middle = (segments[:, :2] + segments[:, 2:]) / 2
    length = np.hypot(*(segments[:, 2:] - segments[:, :2]).T)
    tree = cKDTree(origin)
    close = tree.query(middle)[0] < reach + length / 2
    segments, kinds = segments[close], kinds[close]
    if not len(segments):
        return far, kind
    a = segments[:, :2]
    along = segments[:, 2:] - a
    for i in range(len(origin)):
        rel = a - origin[i]
        d = way[i]
        cross = d[0] * along[:, 1] - d[1] * along[:, 0]
        with np.errstate(divide="ignore", invalid="ignore"):
            t = (rel[:, 0] * along[:, 1] - rel[:, 1] * along[:, 0]) / cross
            u = (rel[:, 0] * d[1] - rel[:, 1] * d[0]) / cross
        ok = (np.abs(cross) > 1e-9) & (t > 0) & (t < reach) & (u >= -0.001) & (u <= 1.001)
        if ok.any():
            k = np.argmin(np.where(ok, t, np.inf))
            far[i], kind[i] = t[k], kinds[k]
    return far, kind


def barrier_profile(road: Road, osm: Osm, place: Placer, areas: list[Area], ground: dict[str, np.ndarray], canvas: Canvas, *, street: bool):
    """Metres from the road's edge to the barrier, either side, all the way round.

    Returns `(wall, kind, known)`, each keyed by side (-1 left, 1 right).
    """
    strong, weak = [], []
    for refs, tags in osm.ways.values():
        what = tags.get("barrier")
        if not what or tags.get("tunnel") == "yes":
            continue
        if what in STRONG:
            strong.append((place.line(refs), STRONG[what]))
        elif what in {"fence", "hedge", "handrail"}:
            weak.append((place.line(refs), ARMCO))
    strong_s, strong_k = _segments(strong)
    weak_s, weak_k = _segments(weak)
    solid_s, solid_k = _segments(
        (np.vstack([area.outer, area.outer[:1]]), CONCRETE) for area in areas
        if area.tags.get("building") not in {None, "no", "roof", "bridge"} and area.tags.get("layer", "0") in {"0", "1"}
    )

    usual = 2.6 if street else 9.0
    least = 1.5 if street else 2.6
    apart = int(round(80 / road.spacing))
    wall, kind, known = {}, {}, {}
    for side in (-1, 1):
        half = road.half(side)
        way = road.normal * side
        edge = road.centre + way * half[:, None]
        start = edge + way * 0.6
        hard, hard_kind = first_hit(start, way, strong_s, strong_k, 60.0)
        soft, _ = first_hit(start, way, weak_s, weak_k, 45.0)
        house, _ = first_hit(start, way, solid_s, solid_k, 60.0)
        hard, soft, house = hard + 0.6, soft + 0.6, house + 0.6

        # Where the gravel stops there is something to stop you.
        steps = np.arange(0.5, 60.0, 0.75)
        probe = edge[:, None, :] + way[:, None, :] * steps[None, :, None]
        stones = canvas.at(ground["gravel"], probe) > 127
        last = np.where(stones.any(axis=1), steps[stones.shape[1] - 1 - np.argmax(stones[:, ::-1], axis=1)], np.nan)
        wet = canvas.at(ground["water"], probe) > 127
        shore = np.where(wet.any(axis=1), steps[np.argmax(wet, axis=1)], np.inf)

        out = np.where(np.isfinite(hard), hard, np.nan)
        out = np.where(np.isnan(out) & np.isfinite(soft), soft, out)
        # A wall this side of the gravel is on the inside of it, not at the back.
        out = np.where(~np.isnan(last), np.fmax(out, last + 1.2), out)
        sure = ~np.isnan(out)
        x = np.arange(road.count)
        if sure.sum() >= 4:
            gap = np.abs(x - x[sure][np.argmin(np.abs(((x[:, None] - x[sure][None, :] + road.count / 2) % road.count) - road.count / 2), axis=1)])
            gap = np.minimum(gap, road.count - gap) * road.spacing
            filled = np.interp(x, x[sure], out[sure], period=road.count)
            trust = np.clip(1.4 - gap / 50.0, 0.0, 1.0)
            out = np.where(sure, out, filled * trust + usual * (1 - trust))
        else:
            out = np.full(road.count, usual)

        limit = np.minimum(house - 0.8, shore - 1.2)
        # Halfway to the next piece of road, less room for the thing itself.
        for i in range(road.count):
            for j in road.tree.query_ball_point(edge[i] + way[i] * 14, 34.0):
                along = abs(j - i)
                if min(along, road.count - along) < apart:
                    continue
                rel = road.centre[j] - edge[i]
                ahead = float(rel @ way[i])
                if ahead > 0 and abs(float(rel @ road.tangent[i])) < road.spacing * 1.5:
                    limit[i] = min(limit[i], (ahead - max(road.left[j], road.right[j])) / 2 - 0.3)
        out = np.minimum(out, np.maximum(limit, least))
        # Openings for marshals and gates are not bays in the wall.
        out = ndimage.median_filter(out, size=max(3, int(round(28 / road.spacing)) | 1), mode="wrap")
        out = np.minimum(out, np.maximum(limit, least))
        out = np.clip(out, least, WALL_MAX_M)
        inside = road.bend * side
        with np.errstate(divide="ignore"):
            out = np.where(inside > 1e-4, np.minimum(out, np.maximum(0.78 / np.maximum(inside, 1e-6) - half, least)), out)
        wall[side] = _gentle(out, WALL_SLOPE * road.spacing)
        wall[side] = np.maximum(ndimage.gaussian_filter1d(wall[side], 5 / road.spacing, mode="wrap"), least)
        wall[side] = np.minimum(wall[side], np.maximum(limit, least))
        usual_kind = CONCRETE if street else ARMCO
        kinds = np.where(np.isfinite(hard), hard_kind, 0)
        kinds = np.where(kinds == 0, usual_kind, kinds)
        kind[side] = ndimage.median_filter(kinds, size=max(3, int(round(60 / road.spacing)) | 1), mode="wrap")
        known[side] = sure
    _give_way(road, wall, least)
    return wall, kind, known


def hold_walls(road: Road, wall: dict[int, np.ndarray], usual: float, open_: Iterable[tuple[float, float, int, float]]) -> None:
    """Keep barriers beside the road, but for the places with room to run on."""
    s = np.arange(road.count) * road.spacing
    limit = {side: np.full(road.count, usual) for side in (-1, 1)}
    for start, end, side, metres in open_:
        limit[side][(s >= start) & (s <= end)] = metres
    for side in (-1, 1):
        wall[side] = _gentle(np.minimum(wall[side], limit[side]), WALL_SLOPE * road.spacing)


def _give_way(road: Road, wall: dict[int, np.ndarray], least: float) -> None:
    """Pull barriers back out of the run-off of any other piece of the lap.

    Two stretches that run side by side share what is between them. Each was
    measured without knowing about the other, so where they overlap both move
    back by half, until nothing does.
    """
    apart = int(round(60 / road.spacing))
    half = {-1: road.left, 1: road.right}
    for _ in range(12):
        clash = {side: np.zeros(road.count) for side in (-1, 1)}
        for side in (-1, 1):
            at = road.centre + road.normal * (side * (half[side] + wall[side]))[:, None]
            for i, close in enumerate(road.tree.query_ball_point(at, 52.0)):
                j = np.asarray(close)
                along = np.abs(j - i)
                j = j[np.minimum(along, road.count - along) >= apart]
                # One over the other is a bridge, and nobody's run-off.
                j = j[np.abs(road.up[j] - road.up[i]) < 4.0]
                if not len(j):
                    continue
                rel = at[i] - road.centre[j]
                beside = np.abs((rel * road.tangent[j]).sum(axis=1)) < road.spacing
                across = (rel * road.normal[j]).sum(axis=1)
                other = np.where(across > 0, 1, -1)
                reach = np.where(across > 0, half[1][j] + wall[1][j], half[-1][j] + wall[-1][j])
                deep = np.where(beside, reach - np.abs(across) + 0.6, 0.0)
                k = int(np.argmax(deep))
                if deep[k] > 0.05:
                    clash[side][i] = max(clash[side][i], deep[k] / 2)
                    clash[int(other[k])][j[k]] = max(clash[int(other[k])][j[k]], deep[k] / 2)
        if max(c.max() for c in clash.values()) < 0.1:
            break
        for side in (-1, 1):
            wall[side] = _gentle(np.maximum(wall[side] - clash[side], least), WALL_SLOPE * road.spacing)


def _gentle(values: np.ndarray, step: float) -> np.ndarray:
    """The nearest the wall comes, eased out at no more than `step` a sample."""
    out = np.concatenate([values, values, values])
    for i in range(1, len(out)):
        out[i] = min(out[i], out[i - 1] + step)
    for i in range(len(out) - 2, -1, -1):
        out[i] = min(out[i], out[i + 1] + step)
    n = len(values)
    return out[n: 2 * n]


# ---------------------------------------------------------------------------
# Buildings and stands
# ---------------------------------------------------------------------------


def corridor_mask(canvas: Canvas, road: Road, wall: dict[int, np.ndarray], beyond: float) -> np.ndarray:
    """The road, its run-off and the barrier, as a picture."""
    mask = canvas.blank()
    left = road.centre - road.normal * (road.left + wall[-1] + beyond)[:, None]
    right = road.centre + road.normal * (road.right + wall[1] + beyond)[:, None]
    n = road.count
    for i in range(n):
        j = (i + 1) % n
        quad = np.stack([left[i], left[j], right[j], right[i]])
        cv2.fillConvexPoly(mask, canvas.px(quad), 255, cv2.LINE_8, SHIFT)
    return mask


def style_of(tags: Tags, area: float) -> str:
    """How a building should look, from what it is."""
    kind = tags.get("building", "yes")
    name = tags.get("name", "")
    if PIT_NAME.search(name):
        return "pit"
    if kind in {"industrial", "warehouse", "hangar", "shed", "garage", "garages", "service", "barn", "storage_tank", "farm_auxiliary", "greenhouse"}:
        return "shed"
    if kind in {"roof", "carport", "tent", "canopy"} or tags.get("tent"):
        return "canopy"
    if kind in {"house", "detached", "semidetached_house", "terrace", "bungalow", "residential", "farm", "cabin"} and area < 900:
        return "house"
    if kind in {"apartments", "hotel", "residential", "dormitory"} or tags.get("tourism") in {"hotel", "apartment"}:
        return "flats"
    if kind in {"office", "commercial", "retail", "supermarket", "public", "civic", "hospital", "university", "school", "museum", "transportation", "train_station"}:
        return "office"
    if kind in {"church", "chapel", "cathedral", "mosque", "temple", "palace", "castle", "historic"}:
        return "stone"
    return "plain"


def is_stand(tags: Tags) -> bool:
    return (
        tags.get("building") in {"grandstand", "bleachers"} or tags.get("leisure") == "bleachers"
        or (bool(tags.get("building")) and not PIT_NAME.search(tags.get("name", ""))
            and bool(STAND_NAME.search(tags.get("name", "")) or STAND_LETTER.search(tags.get("name", ""))))
    )


def stand_front(ring: np.ndarray, road: Road, step: float = 5.0) -> dict | None:
    """The side of a stand people look out of, and how deep it is behind that.

    A footprint does not say which way it faces. The seats face the road, so the
    front is the run of edge that looks at the nearest piece of it.
    """
    area = ring_area(ring[:, 0], ring[:, 1])
    if area < 0:
        ring = ring[::-1]
    closed = np.vstack([ring, ring[:1]])
    edge = densify(closed, 1.5)[:-1]
    if len(edge) < 8:
        return None
    along = np.roll(edge, -1, axis=0) - np.roll(edge, 1, axis=0)
    along /= np.maximum(np.hypot(*along.T)[:, None], 1e-9)
    outward = np.stack([along[:, 1], -along[:, 0]], axis=1)
    middle = ring.mean(axis=0)
    _, at = road.tree.query(middle)
    # Look at the road over the length of the building, not at one point of it.
    reach = float(np.hypot(*(ring - middle).T).max())
    away, near = road.tree.query(edge)
    if away.min() > 140:
        return None
    to = road.centre[near] - edge
    to /= np.maximum(np.hypot(*to.T)[:, None], 1e-9)
    looks = (outward * to).sum(axis=1)
    toward = road.centre[at] - middle
    toward /= max(float(np.hypot(*toward)), 1e-9)
    looks = np.minimum(looks, (outward @ toward) + 0.35)
    front = looks > 0.55
    if not front.any():
        return None
    # The longest unbroken run, bridging the odd corner.
    n = len(front)
    bridged = ndimage.binary_closing(np.tile(front, 3), np.ones(5))[n: 2 * n]
    if bridged.all():
        return None
    first = int(np.argmin(bridged))
    rolled = np.roll(bridged, -first)
    labels, count = ndimage.label(rolled)
    if not count:
        return None
    sizes = np.bincount(labels.ravel())[1:]
    pick = np.flatnonzero(labels == 1 + int(np.argmax(sizes)))
    line = np.roll(edge, -first, axis=0)[pick]
    out = np.roll(outward, -first, axis=0)[pick]
    if len(line) < 3:
        return None
    segments, kinds = _segments([(closed, 1)])
    depth, _ = first_hit(line - out * 0.4, -out, segments, kinds, 80.0)
    depth = np.where(np.isfinite(depth), depth + 0.4, np.nan)
    if np.isnan(depth).all():
        return None
    depth = np.where(np.isnan(depth), np.nanmedian(depth), depth)
    depth = np.minimum(ndimage.median_filter(depth, 7, mode="nearest"), np.median(depth) * 1.4)
    # At a corner the way in is a diagonal, which is longer than the stand is deep.
    ends = min(3, len(depth) // 3)
    depth[:ends], depth[-ends:] = depth[ends], depth[-ends - 1]
    length = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(line, axis=0).T))])
    if length[-1] < 6 or np.median(depth) < 2.5:
        return None
    count = max(2, int(round(length[-1] / step)) + 1)
    s = np.linspace(0, length[-1], count)
    pts = np.stack([np.interp(s, length, line[:, 0]), np.interp(s, length, line[:, 1])], axis=1)
    deep = np.interp(s, length, depth)
    # Which way along it is "to the right, looking out": the ring runs
    # anticlockwise, so its outside is on the right of travel.
    return {"front": pts, "depth": deep, "reach": reach}


def stand_ring(stand: dict) -> np.ndarray:
    """The ground a stand covers."""
    front = np.asarray(stand["front"], float)
    along = np.gradient(front, axis=0)
    along /= np.maximum(np.hypot(*along.T)[:, None], 1e-9)
    back = front - np.stack([along[:, 1], -along[:, 0]], axis=1) * np.asarray(stand["depth"])[:, None]
    return np.vstack([front, back[::-1]])


def cut_back(ring: np.ndarray, blocked: np.ndarray, canvas: Canvas) -> list[np.ndarray]:
    """What is left of a footprint once the road and its run-off are taken out."""
    low, high = ring.min(axis=0) - 2, ring.max(axis=0) + 2
    fine = Canvas((low[0], low[1], high[0], high[1]), 0.25)
    if fine.width * fine.height > 6_000_000:
        return []
    shape = fine.blank()
    fine.fill(shape, ring)
    x = low[0] + (np.arange(fine.width) + 0.5) * fine.res
    y = high[1] - (np.arange(fine.height) + 0.5) * fine.res
    gx, gy = np.meshgrid(x, y)
    shape[canvas.at(blocked, np.stack([gx, gy], axis=-1)) > 0] = 0
    shape = cv2.morphologyEx((shape > 127).astype(np.uint8), cv2.MORPH_OPEN, np.ones((7, 7), np.uint8))
    out = []
    for contour in cv2.findContours(shape, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)[0]:
        slim = cv2.approxPolyDP(contour, 3.0, True)[:, 0, :].astype(float)
        if len(slim) < 3:
            continue
        ground = np.stack([low[0] + (slim[:, 0] + 0.5) * fine.res, high[1] - (slim[:, 1] + 0.5) * fine.res], axis=1)
        if abs(ring_area(ground[:, 0], ground[:, 1])) > 14:
            out.append(ground)
    return out


def _roof(tags: Tags) -> str:
    shape = tags.get("roof:shape", "")
    return shape if shape in {"flat", "gabled", "hipped", "pyramidal", "dome", "round", "skillion", "onion"} else ""


#: What people mean by the name of a colour when it is a wall.
PAINTED_WALLS = {
    "yellow": "#ecd8a2", "orange": "#dca880", "red": "#b0705c", "green": "#a3b19c", "blue": "#a2b3c3", "pink": "#e5c3b8", "purple": "#a99cb0",
    "brown": "#9a7f68", "beige": "#e2d6bd", "cream": "#ece0c4", "white": "#efece4", "black": "#34353a", "grey": "#a9a8a4", "gray": "#a9a8a4", "gold": "#d3b77c",
}


def colour_of(text: str | None, plain: bool = False) -> int | None:
    """A colour somebody wrote on the map, as one number.

    People write "yellow" for a wall the colour of custard. Unless it is
    `plain`, it is taken as that sort of colour, not as a paint.
    """
    if not text:
        return None
    try:
        name = text.strip().lower().replace("_", "").replace(" ", "")
        r, g, b = ImageColor.getrgb(name if plain else PAINTED_WALLS.get(name.removeprefix("light").removeprefix("dark"), name))[:3]
    except ValueError:
        return None
    if not plain:
        grey = 0.35 * r + 0.5 * g + 0.15 * b
        strong = (max(r, g, b) - min(r, g, b)) / max(1, max(r, g, b))
        keep = min(1.0, 0.42 / max(strong, 1e-6))
        r, g, b = (min(235, max(38, round(grey + (v - grey) * keep))) for v in (r, g, b))
    return r << 16 | g << 8 | b


def in_parts(areas: list[Area]) -> list[Area]:
    """Buildings that somebody has mapped piece by piece, as their pieces.

    A tower on a podium is one outline with one height, and wrong. Where the
    pieces are there too, and between them cover it, they are used instead.
    """
    pieces = [a for a in areas if a.tags.get("building:part", "no") != "no" and not a.tags.get("building") and not a.tags.get("layer", "0").startswith("-")]
    if not pieces:
        return areas
    middles = np.array([a.outer.mean(axis=0) for a in pieces])
    sizes = np.array([abs(ring_area(a.outer[:, 0], a.outer[:, 1])) for a in pieces])
    used = np.zeros(len(pieces), bool)
    out: list[Area] = [a for a in areas if a.tags.get("building", "no") == "no" and a.tags.get("building:part", "no") == "no"]
    whole_ones = [a for a in areas if a.tags.get("building", "no") != "no"]
    # The tightest outline first, so a piece inside two of them belongs to one.
    for area in sorted(whole_ones, key=lambda a: abs(ring_area(a.outer[:, 0], a.outer[:, 1]))):
        ring = area.outer.astype(np.float32)
        near = np.flatnonzero(((middles >= ring.min(axis=0)) & (middles <= ring.max(axis=0))).all(axis=1))
        mine = [i for i in near if not used[i] and cv2.pointPolygonTest(ring[:, None], (float(middles[i][0]), float(middles[i][1])), False) >= 0]
        used[mine] = True
        if is_stand(area.tags) or area.tags.get("attraction") == "big_wheel" or area.tags.get("man_made"):
            # These are built from their outline, by something that knows how.
            out.append(area)
            continue
        if sizes[mine].sum() < 0.6 * abs(ring_area(ring[:, 0], ring[:, 1])):
            out.append(area)
        # What the whole of it says goes for each piece that does not say otherwise.
        whole = {k: v for k, v in area.tags.items() if k not in {"min_height", "roof:shape"}}
        for i in mine:
            own = {k: v for k, v in pieces[i].tags.items() if k != "building:part"}
            sized = {"height", "building:levels", "building:height"}
            base = {k: v for k, v in whole.items() if k not in sized} if sized & own.keys() else whole
            out.append(Area(pieces[i].outer, pieces[i].inners, {**base, **own, "building": area.tags["building"]}, pieces[i].ref))
    return out


#: Buildings whose height says nothing about the house next door.
ODD_ONES = {"shed", "canopy", "house", "stone", "pit"}


class Heights:
    """How tall buildings are round here, for the ones nobody has measured."""

    def __init__(self, areas: list[Area]):
        at, tall = [], []
        for area in areas:
            size = abs(ring_area(area.outer[:, 0], area.outer[:, 1]))
            if not area.tags.get("building") or size < 60 or style_of(area.tags, size) in ODD_ONES:
                continue
            height, source = parse_height(area.tags)
            if source != "guess":
                at.append(area.outer.mean(axis=0))
                tall.append(height)
        self.tall = np.array(tall)
        self.tree = cKDTree(np.array(at)) if at else None

    def like(self, point: np.ndarray, size: float) -> float | None:
        if self.tree is None:
            return None
        near = self.tree.query_ball_point(point, 170.0)
        if len(near) < 5:
            return None
        usual = float(np.median(self.tall[near]))
        # What covers a whole block is a market or a school, not a tower lying down,
        # and what covers a parking space is a kiosk, not one standing up.
        most = 14.0 if size > 2200 else 5.0 if size < 90 else 9.5 if size < 170 else 34.0
        return float(np.clip(usual, 4.0, most))


def build_blocks(osm: Osm, areas: list[Area], road: Road, blocked: np.ndarray, water: np.ndarray, canvas: Canvas, known=()) -> tuple[list[dict], list[dict], dict]:
    """Every building worth drawing, and the stands among them. `known` corrects the map: see places.py."""
    blocks: list[dict] = []
    stands: list[dict] = []
    tally = {"mapped": 0, "stands": 0, "cut": 0, "gone": 0, "far": 0, "like": 0, "known": 0}
    around = Heights(areas)
    for area in in_parts(areas):
        tags = area.tags
        kind = tags.get("building")
        if tags.get("leisure") != "bleachers" and (not kind or kind in {"no", "bridge"}):
            continue
        if tags.get("location") == "underground" or tags.get("layer", "0").startswith("-"):
            continue
        ring = area.outer
        if ring[:, 0].min() < canvas.e0 or ring[:, 0].max() > canvas.e1 or ring[:, 1].min() < canvas.n0 or ring[:, 1].max() > canvas.n1:
            continue
        size = abs(ring_area(ring[:, 0], ring[:, 1]))
        if size < 12:
            continue
        tally["mapped"] += 1
        height, source = parse_height(tags)
        told = next((say for where, say in known if (where == tags.get("name") if isinstance(where, str) else
                     cv2.pointPolygonTest(ring.astype(np.float32)[:, None], (float(where[0]), float(where[1])), False) >= 0)), {})
        tally["known"] += bool(told)
        if source == "guess" and not told and style_of(tags, size) not in ODD_ONES and size > 45:
            usual = around.like(ring.mean(axis=0), size)
            if usual is not None:
                height, source = usual, "like"
                tally["like"] += 1
        if "h" in told:
            height, source = told["h"], "known"
        far = float(road.tree.query(densify(np.vstack([ring, ring[:1]]), 4.0))[0].min())
        # From trackside a shed half a kilometre off is not there.
        if far > 300 and size * height < 1200 or far > 600 and size * height < 5000:
            tally["far"] += 1
            continue
        if is_stand(tags):
            cleared = cut_back(ring, blocked, canvas) if canvas.at(blocked, densify(ring, 1.0)).any() else [ring]
            for piece in cleared:
                shape = stand_front(piece, road)
                if shape is not None:
                    if source == "guess":
                        # Nobody writes a stand's height down. It follows its depth.
                        height = float(np.clip(4.0 + 0.62 * np.median(shape["depth"]), 5.0, 26.0))
                    covered = tags.get("covered") != "no" and tags.get("leisure") != "bleachers" and np.median(shape["depth"]) > 9
                    stands.append({"front": shape["front"], "depth": shape["depth"], "h": height, "roof": bool(covered)})
                    tally["stands"] += 1
                else:
                    blocks.append({"ring": piece, "h": height, "style": "plain", "roof": "", "low": 0.0, "wall": None, "top": None, "crown": []})
            continue
        pieces = [ring]
        if kind != "roof" and canvas.at(blocked, densify(np.vstack([ring, ring[:1]]), 0.7)).any():
            pieces = cut_back(ring, blocked, canvas)
            tally["cut" if pieces else "gone"] += 1
        elif kind == "roof" and canvas.at(blocked, densify(ring, 0.7)).any():
            tally["gone"] += 1
            continue
        try:
            low = float(tags.get("min_height", "0").replace("m", "") or 0)
        except ValueError:
            low = 0.0
        style = told.get("style") or style_of(tags, size)
        if source == "guess" and style == "house":
            height = 6.5
        for i, piece in enumerate(pieces):
            east, north = simplify_ring(piece[:, 0], piece[:, 1], 0.4 if far < 120 else 1.2)
            blocks.append({
                "ring": np.stack([east, north], axis=1), "h": height, "style": style, "roof": told.get("roof") or _roof(tags), "low": low if low < height - 2 else 0.0,
                "wall": colour_of(told.get("wall"), True) if "wall" in told else colour_of(tags.get("building:colour") if tags.get("building:material") not in {"glass", "mirror"} else None),
                "top": colour_of(told.get("top"), True) if "top" in told else colour_of(tags.get("roof:colour")), "uphill": told.get("uphill", False),
                "crown": told.get("crown", []) if i == 0 else [],
            })
    return blocks, stands, tally


def _beside(road: Road, wall: dict[int, np.ndarray], start: float, end: float, side: int, back: float, step: float = 5.0) -> np.ndarray:
    """A line along the lap, `back` metres behind the barrier."""
    i = np.arange(round(start / road.spacing), round(end / road.spacing) + 1, max(1, round(step / road.spacing))) % road.count
    # The barrier wanders in and out. What stands behind it is put up straight.
    out = ndimage.gaussian_filter1d((road.half(side) + wall[side])[i], 3, mode="nearest") + back
    out = np.maximum(out, (road.half(side) + wall[side])[i] + 0.8)
    return road.centre[i] + road.normal[i] * (side * out)[:, None]


def weekend_stands(road: Road, wall: dict[int, np.ndarray], spots) -> list[dict]:
    """Stands that are only there for the race, from a list of where they go."""
    out = []
    for start, end, side, depth, height, back in spots:
        line = _beside(road, wall, start, end, side, back)
        # Seats are on the left of travel along it, looking back at the road.
        out.append({"front": line[::-1] if side > 0 else line, "depth": np.full(len(line), depth), "h": height, "roof": False})
    return out


def weekend_pits(road: Road, wall: dict[int, np.ndarray], spot) -> dict:
    start, end, side, back, depth, height = spot
    near, far = _beside(road, wall, start, end, side, back, 12.0), _beside(road, wall, start, end, side, back + depth, 12.0)
    return {"ring": np.vstack([near, far[::-1]]), "h": height, "style": "pit", "roof": "flat", "low": 0.0, "wall": None, "top": None, "crown": []}


# ---------------------------------------------------------------------------
# Things over the road
# ---------------------------------------------------------------------------


def over_the_road(osm: Osm, place: Placer, road: Road, bridge_m: float = 45.0) -> tuple[list[dict], list[tuple[float, float]]]:
    """Bridges that cross the lap, and stretches of the lap in a tunnel."""
    bridges: list[dict] = []
    covered = np.zeros(road.count, bool)
    ring = np.vstack([road.centre, road.centre[:1]])
    lap = np.hstack([ring[:-1], ring[1:]])
    for refs, tags in osm.ways.values():
        line = place.line(refs)
        if len(line) < 2:
            continue
        # Suzuka is marked "covered" for two hundred metres because it passes under itself.
        under = tags.get("tunnel") in {"yes", "building_passage", "covered"} or (tags.get("covered") == "yes" and tags.get("highway") != "raceway")
        if under and tags.get("highway") not in {None, "service", "footway", "steps", "corridor", "path", "cycleway"}:
            dense = densify(line, 2.0)
            along = np.gradient(dense, axis=0)
            along /= np.maximum(np.hypot(*along.T)[:, None], 1e-9)
            away, at = road.tree.query(dense)
            # The same road, not one that dives under it.
            same = (away < 6) & (np.abs((along * road.tangent[at]).sum(axis=1)) > 0.92)
            if same.mean() > 0.6:
                covered[at[same]] = True
            continue
        if tags.get("bridge") in {None, "no"} or not (tags.get("highway") or tags.get("man_made") == "bridge"):
            continue
        if tags.get("highway") == "raceway" and len(line) > 30:
            continue
        hits = _crossings(line, lap)
        for index, point, cosine in hits:
            if abs(cosine) > 0.8:
                continue  # runs along the lap: it is the lap
            wide = road_width(tags) or 3.0
            if any(np.hypot(*(b["at"] - point)) < 9 for b in bridges):
                continue
            way = _way_at(line, point)
            bridges.append({"at": point, "way": way, "wide": min(wide, 14.0), "s": index * road.spacing, "foot": tags.get("highway") in ON_FOOT | {None}})
    # A tunnel is mapped in pieces, with the gaps in between left open.
    # Where the lap passes under itself there is a bridge, and it is drawn.
    for point in (p for k in range(road.count) for _, p, cosine in _crossings(ring[k: k + 2], lap) if abs(cosine) < 0.95):
        covered[np.hypot(*(road.centre - point).T) < 60] = False
    joined = ndimage.binary_closing(np.tile(covered, 3), np.ones(max(3, int(bridge_m / road.spacing))))[road.count: 2 * road.count]
    spans: list[tuple[float, float]] = []
    if joined.any() and not joined.all():
        first = int(np.argmin(joined))
        labels, count = ndimage.label(np.roll(joined, -first))
        for k in range(1, count + 1):
            pick = np.flatnonzero(labels == k)
            if len(pick) * road.spacing > 24:
                start = (pick[0] + first) % road.count
                spans.append((start * road.spacing, start * road.spacing + len(pick) * road.spacing))
    return bridges, spans


def _way_at(line: np.ndarray, point: np.ndarray) -> np.ndarray:
    a, b = line[:-1], line[1:]
    d = b - a
    t = np.clip(((point - a) * d).sum(axis=1) / np.maximum((d**2).sum(axis=1), 1e-9), 0, 1)
    k = int(np.argmin(np.hypot(*(a + d * t[:, None] - point).T)))
    return d[k] / max(float(np.hypot(*d[k])), 1e-9)


def _crossings(line: np.ndarray, lap: np.ndarray) -> list[tuple[int, np.ndarray, float]]:
    out = []
    p, r = lap[:, :2], lap[:, 2:] - lap[:, :2]
    for a, b in zip(line[:-1], line[1:]):
        s = b - a
        cross = r[:, 0] * s[1] - r[:, 1] * s[0]
        with np.errstate(divide="ignore", invalid="ignore"):
            t = ((a[0] - p[:, 0]) * s[1] - (a[1] - p[:, 1]) * s[0]) / cross
            u = ((a[0] - p[:, 0]) * r[:, 1] - (a[1] - p[:, 1]) * r[:, 0]) / cross
        for k in np.flatnonzero((np.abs(cross) > 1e-9) & (t >= 0) & (t < 1) & (u >= 0) & (u < 1)):
            cosine = float((r[k] @ s) / max(float(np.hypot(*r[k]) * np.hypot(*s)), 1e-9))
            out.append((int(k), p[k] + r[k] * t[k], cosine))
    return out


# ---------------------------------------------------------------------------
# Odds and ends beyond the barrier
# ---------------------------------------------------------------------------

RAIL_KINDS = {"fence": "fence", "wall": "wall", "retaining_wall": "wall", "city_wall": "wall", "hedge": "hedge", "guard_rail": "rail", "jersey_barrier": "wall"}


def far_rails(osm: Osm, place: Placer, road: Road, blocked: np.ndarray, canvas: Canvas, reach: float = 150.0) -> list[dict]:
    """Fences, walls and hedges that are not the lap's own barrier."""
    out = []
    for refs, tags in osm.ways.values():
        kind = RAIL_KINDS.get(tags.get("barrier", ""))
        if kind is None:
            continue
        line = densify(place.line(refs), 4.0)
        if len(line) < 2:
            continue
        inside = (line[:, 0] > canvas.e0) & (line[:, 0] < canvas.e1) & (line[:, 1] > canvas.n0) & (line[:, 1] < canvas.n1)
        keep = inside & (road.tree.query(line)[0] < reach) & (canvas.at(blocked, line) == 0)
        labels, count = ndimage.label(keep)
        for k in range(1, count + 1):
            piece = line[labels == k]
            if len(piece) < 2 or float(np.hypot(*np.diff(piece, axis=0).T).sum()) < 8:
                continue
            out.append({"kind": kind, "line": _slim(piece, 0.35)})
    return out


def _slim(line: np.ndarray, tolerance: float) -> np.ndarray:
    """Douglas-Peucker on an open line."""
    keep = np.zeros(len(line), bool)
    keep[[0, -1]] = True
    stack = [(0, len(line) - 1)]
    while stack:
        lo, hi = stack.pop()
        if hi - lo < 2:
            continue
        a, b = line[lo], line[hi]
        d = b - a
        size = float(np.hypot(*d))
        rel = line[lo + 1: hi] - a
        away = np.hypot(*rel.T) if size < 1e-9 else np.abs(d[0] * rel[:, 1] - d[1] * rel[:, 0]) / size
        k = int(np.argmax(away))
        if away[k] > tolerance:
            keep[lo + 1 + k] = True
            stack += [(lo, lo + 1 + k), (lo + 1 + k, hi)]
    return line[keep]


def landmarks(osm: Osm, areas: list[Area], place: Placer) -> list[dict]:
    """Big wheels, which are mapped with their height, and are what you remember."""
    out = []
    seen: list[np.ndarray] = []
    shapes = [(a.outer.mean(axis=0), a.outer, a.tags) for a in areas]
    shapes += [(place.points[place.index[ref]], None, tags) for ref, tags in osm.node_tags.items() if ref in place.index]
    shapes += [(place.line(refs).mean(axis=0), place.line(refs), tags) for refs, tags in osm.ways.values()
               if tags.get("attraction") == "big_wheel" and len(place.line(refs)) >= 2]
    for at, ring, tags in shapes:
        kind = None
        if tags.get("attraction") == "big_wheel":
            kind = "wheel"
        elif tags.get("name") in {"Sphere", "MSG Sphere", "Sphere at The Venetian Resort"} and tags.get("building"):
            kind = "sphere"
        if kind is None or any(np.hypot(*(at - other)) < 60 for other in seen):
            continue
        seen.append(at)
        height = 0.0
        try:
            height = float(tags.get("height", "0").replace("m", "").strip())
        except ValueError:
            pass
        turn = 0.0
        size = 0.0
        if ring is not None and len(ring) >= 2:
            rel = ring - ring.mean(axis=0)
            _, _, axes = np.linalg.svd(rel, full_matrices=False)
            turn = math.degrees(math.atan2(axes[0][1], axes[0][0]))
            size = float(np.abs(rel @ axes[0]).max() * 2)
        if kind == "wheel":
            height = height or max(size, 45.0)
        out.append({"kind": kind, "at": at, "h": height or size or 50.0, "size": size, "turn": turn})
    return out


def tree_spots(osm: Osm, place: Placer, canvas: Canvas, road: Road, blocked: np.ndarray, reach: float = 320.0) -> np.ndarray:
    """Single trees, and rows of them, as the map has them."""
    spots = [place.points[place.index[ref]] for ref, tags in osm.node_tags.items() if tags.get("natural") == "tree" and ref in place.index]
    for refs, tags in osm.ways.values():
        if tags.get("natural") == "tree_row":
            spots.extend(densify(place.line(refs), 8.0))
    if not spots:
        return np.zeros((0, 2))
    points = np.array(spots)
    inside = (points[:, 0] > canvas.e0) & (points[:, 0] < canvas.e1) & (points[:, 1] > canvas.n0) & (points[:, 1] < canvas.n1)
    points = points[inside]
    points = points[(road.tree.query(points)[0] < reach) & (canvas.at(blocked, points) == 0)]
    return points


#: What a stream is in the ground map: enough to be painted, too little to be a hole.
PAINTED = 102


#: Streets with room for a row of trees.
AVENUES = {"primary", "secondary", "tertiary", "residential", "unclassified", "pedestrian", "living_street", "footway"}


def street_trees(osm: Osm, place: Placer, canvas: Canvas, road: Road, solid: np.ndarray, ground: dict[str, np.ndarray], taken: np.ndarray, reach: float = 420.0, most: int = 700) -> np.ndarray:
    """Trees along the pavements of a town. Nobody has mapped each one, so which
    streets have them is made up; that they stand clear of the road is not."""
    rng = np.random.default_rng(len(osm.ways))
    out = []
    for refs, tags in osm.ways.values():
        kind = tags.get("highway")
        if kind not in AVENUES or tags.get("tunnel") or tags.get("bridge") or tags.get("indoor") or tags.get("covered") == "yes" or tags.get("layer", "0") != "0":
            continue
        line = place.line(refs)
        if len(line) < 2 or road.tree.query(line)[0].min() > reach or rng.random() > (0.35 if kind == "footway" else 0.62):
            continue
        spots = densify(line, 13.0)
        way = np.gradient(spots, axis=0)
        way /= np.maximum(np.hypot(*way.T)[:, None], 1e-9)
        off = (road_width(tags) or 4.0) / 2 + 1.3
        for side in ((1,) if kind == "footway" else (-1, 1)):
            out.append(spots + np.stack([way[:, 1], -way[:, 0]], axis=1) * side * off + rng.normal(0, 0.5, spots.shape))
    if not out:
        return np.zeros((0, 2))
    trees = np.vstack(out)
    inside = (trees[:, 0] > canvas.e0 + 4) & (trees[:, 0] < canvas.e1 - 4) & (trees[:, 1] > canvas.n0 + 4) & (trees[:, 1] < canvas.n1 - 4)
    trees = trees[inside]
    # Not against a wall, not in a basin, and nowhere near the racing.
    walls = cv2.dilate(solid, np.ones((9, 9), np.uint8))
    clear = (canvas.at(walls, trees) == 0) & (canvas.at(ground["water"], trees) == 0) & (canvas.at(ground["tarmac"], trees) < 60) & (road.tree.query(trees)[0] > 13)
    trees = trees[clear]
    kept: list[np.ndarray] = []
    near = cKDTree(taken) if len(taken) else None
    cells: set[tuple[int, int]] = set()
    for tree in trees[np.argsort(road.tree.query(trees)[0])]:
        cell = (int(tree[0] // 8), int(tree[1] // 8))
        if cell in cells or near is not None and near.query(tree)[0] < 6:
            continue
        cells.add(cell)
        kept.append(tree)
        if len(kept) >= most:
            break
    return np.array(kept).reshape(-1, 2)


def water_bodies(mask: np.ndarray, canvas: Canvas, heights, road: Road, least_m2: float = 140.0) -> tuple[list[dict], np.ndarray]:
    """Lakes and sea as outlines, each with the level its surface lies at, and the
    map of water with everything that has no surface of its own turned down.

    `heights` gives the ground's height at (n, 2) points. A surface model reads
    water as flat, so the middle of the body is its level, unless the road
    beside it says the bank is lower than that.
    """
    out = []
    poured = np.zeros_like(mask)
    labels, count = ndimage.label(mask > 127)
    sizes = np.bincount(labels.ravel(), minlength=count + 1) * canvas.res**2
    for k in range(1, count + 1):
        if sizes[k] < least_m2:
            continue
        piece = (labels == k).astype(np.uint8)
        # Streams come out as a string of puddles. Those are painted, not poured.
        if sizes[k] < 4000 and cv2.erode(piece, np.ones((5, 5), np.uint8)).sum() * canvas.res**2 < 0.25 * sizes[k]:
            continue
        rows, cols = np.nonzero(piece)
        pick = np.linspace(0, len(rows) - 1, min(400, len(rows))).astype(int)
        spots = np.stack([canvas.e0 + (cols[pick] + 0.5) * canvas.res, canvas.n1 - (rows[pick] + 0.5) * canvas.res], axis=1)
        level = float(np.percentile(heights(spots), 30))
        away, near = road.tree.query(spots)
        if away.min() < 70:
            level = min(level, float(road.up[near[away < 70]].min()) - 1.1)
        # The least step down from any bank.
        rim = piece - cv2.erode(piece, np.ones((3, 3), np.uint8))
        r_rows, r_cols = np.nonzero(rim)
        pick = np.linspace(0, len(r_rows) - 1, min(300, len(r_rows))).astype(int)
        bank = np.stack([canvas.e0 + (r_cols[pick] + 0.5) * canvas.res, canvas.n1 - (r_rows[pick] + 0.5) * canvas.res], axis=1)
        level = min(level, float(np.percentile(heights(bank), 12)) - 0.3)
        contours, tree = cv2.findContours(piece, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
        if tree is None:
            continue
        rings: dict[int, dict] = {}
        for index, contour in enumerate(contours):
            slim = cv2.approxPolyDP(contour, 1.1, True)[:, 0, :].astype(float)
            if len(slim) < 3:
                continue
            ring = np.stack([canvas.e0 + (slim[:, 0] + 0.5) * canvas.res, canvas.n1 - (slim[:, 1] + 0.5) * canvas.res], axis=1)
            if tree[0][index][3] < 0:
                rings.setdefault(index, {"ring": ring, "holes": [], "level": level})["ring"] = ring
            elif abs(ring_area(ring[:, 0], ring[:, 1])) > 30:
                rings.setdefault(int(tree[0][index][3]), {"ring": None, "holes": [], "level": level})["holes"].append(ring)
        bodies = [body for body in rings.values() if body["ring"] is not None]
        if bodies:
            out.extend(bodies)
            poured |= piece
    around = cv2.dilate(poured, np.ones((5, 5), np.uint8)) > 0
    return out, np.where(around, mask, np.minimum(mask, PAINTED)).astype(np.uint8)


def parked_cars(areas: list[Area], road: Road, canvas: Canvas, blocked: np.ndarray, most: int = 1500, reach: float = 330.0) -> np.ndarray:
    """Cars in the car parks: (n, 3) of east, north and bearing in radians.

    In rows along the longest side, two rows to an aisle, as people park.
    """
    rng = np.random.default_rng(len(areas))
    out = []
    for area in areas:
        tags = area.tags
        if tags.get("amenity") != "parking" or tags.get("parking") in {"underground", "multi-storey", "rooftop"} or tags.get("building"):
            continue
        ring = area.outer
        if abs(ring_area(ring[:, 0], ring[:, 1])) < 220 or road.tree.query(ring)[0].min() > reach:
            continue
        closed = np.vstack([ring, ring[:1]])
        sides = np.diff(closed, axis=0)
        way = sides[np.argmax(np.hypot(*sides.T))]
        way = way / np.hypot(*way)
        across = np.array([-way[1], way[0]])
        a, b = ring @ way, ring @ across
        low, high = ring.min(axis=0) - 4, ring.max(axis=0) + 4
        small = Canvas((low[0], low[1], high[0], high[1]), 0.5)
        mask = small.blank()
        small.fill(mask, ring, area.inners)
        mask = cv2.erode(mask, np.ones((7, 7), np.uint8))
        rows = np.arange(b.min() + 3.0, b.max() - 2.0, 16.5)
        for row in rows:
            for offset, turn in ((0.0, 0.0), (5.2, math.pi)):
                spots = np.arange(a.min() + 1.6, a.max() - 1.2, 2.65)
                points = way * spots[:, None] + across * (row + offset)
                keep = (small.at(mask, points) > 127) & (rng.random(len(points)) < 0.78) & (canvas.at(blocked, points) == 0)
                points = points[keep]
                heading = math.atan2(across[1], across[0]) + turn
                out.append(np.column_stack([points, np.full(len(points), heading)]))
    if not out:
        return np.zeros((0, 3))
    cars = np.vstack(out)
    away = road.tree.query(cars[:, :2])[0]
    return cars[(away < reach) & (away > 12)][np.argsort(away[(away < reach) & (away > 12)])][:most]


def moored_boats(osm: Osm, place: Placer, road: Road, water: np.ndarray, canvas: Canvas, most: int = 260) -> np.ndarray:
    """Boats at piers and along quays: (n, 4) of east, north, bearing and length."""
    room = cv2.distanceTransform((water > 127).astype(np.uint8), cv2.DIST_L2, 5) * canvas.res
    rng = np.random.default_rng(int(water.sum() % 9973))
    lines = [(place.line(refs), 1.0) for refs, tags in osm.ways.values()
             if tags.get("man_made") in {"pier", "quay"} or tags.get("floating") == "yes" or tags.get("mooring") in {"yes", "private", "commercial"}]
    # Where the lap itself runs along a harbour, the biggest boats are beside it.
    edge = cv2.findContours((water > 127).astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)[0]
    if lines:
        for contour in edge:
            at = contour[:, 0, :].astype(float)
            shore = np.stack([canvas.e0 + (at[:, 0] + 0.5) * canvas.res, canvas.n1 - (at[:, 1] + 0.5) * canvas.res], axis=1)
            near = road.tree.query(shore)[0] < 45
            labels, count = ndimage.label(near)
            for k in range(1, count + 1):
                piece = shore[labels == k][::6]
                if len(piece) > 6:
                    lines.append((piece, 1.8))
    out: list[tuple[float, float, float, float]] = []
    taken: list[np.ndarray] = []
    for line, scale in lines:
        if len(line) < 2:
            continue
        dense = densify(line, 1.0)
        along = np.gradient(dense, axis=0)
        along /= np.maximum(np.hypot(*along.T)[:, None], 1e-9)
        for side in (-1, 1):
            k = 3
            while k < len(dense) - 2:
                length = float(rng.uniform(9, 17)) * scale
                out_ = np.array([along[k][1], -along[k][0]]) * side
                middle = dense[k] + out_ * (length / 2 + 2.4)
                ends = np.stack([middle - out_ * length * 0.42, middle, middle + out_ * length * 0.42])
                inside = (ends[:, 0] > canvas.e0) & (ends[:, 0] < canvas.e1) & (ends[:, 1] > canvas.n0) & (ends[:, 1] < canvas.n1)
                wide = length * 0.27
                if inside.all() and canvas.at(room, ends).min() > wide * 0.45 and rng.random() < 0.86 and road.tree.query(middle)[0] < 600:
                    if all(np.hypot(*(middle - other)) > wide + 1.0 for other in taken[-80:]):
                        out.append((middle[0], middle[1], math.atan2(out_[1], out_[0]), length))
                        taken.append(middle)
                k += max(3, int(wide + 1.6))
    out.sort(key=lambda b: float(road.tree.query(np.array(b[:2]))[0]))
    return np.array(out[:most]).reshape(-1, 4)
