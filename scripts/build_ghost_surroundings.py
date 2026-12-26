"""Bake what stands beside each ghost lap: run-off, walls, stands, water, hills.

    python scripts/build_ghost_surroundings.py --all
    python scripts/build_ghost_surroundings.py --only silverstone,monaco
    python scripts/build_ghost_surroundings.py --only spa --look <folder>   # and draw a map to check

Reads each round's payload (`frontend/public/ghost/<season>/<round>.json`), lays
OpenStreetMap over its road and writes, per circuit,

    frontend/public/ghost/world/<circuit>.json     buildings, stands, trees, bridges
    frontend/public/ghost/world/<circuit>-a.webp   ground: gravel, tarmac, water
    frontend/public/ghost/world/<circuit>-b.webp   ground: grass, woodland, paving

and into the payload itself how far the barrier is from the road
(`track.wall_dm_l`, `track.wall_dm_r`), because that is what you hit when you
drive. A new round needs this after `build_ghost_laps.py`.

The rules are in `ghostlap/surroundings.py`. OpenStreetMap answers are cached
under `.cache/trackgeo/osm/`, elevation tiles under `.cache/ghostlap/terrain/`.

Data: © OpenStreetMap contributors, ODbL; elevation from Mapzen Terrain Tiles.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from scipy.ndimage import map_coordinates
from scipy.spatial import cKDTree

sys.path.insert(0, str(Path(__file__).resolve().parent))
from build_track_scenery import fetch_osm, parse_osm  # noqa: E402
from ghostlap import places, surroundings as sr  # noqa: E402
from ghostlap.road import settle_terrain  # noqa: E402
from trackgeo.project import to_enu, to_geo  # noqa: E402
from trackgeo.scenery import scenery_bounds  # noqa: E402

REPO = Path(__file__).resolve().parents[1]
PUBLIC = REPO / "frontend" / "public"
SEASON = 2026
PAYLOADS = PUBLIC / "ghost" / str(SEASON)
OUT = PUBLIC / "ghost" / "world"
VERSION = 1
#: Run round the streets of a town, with a wall at the edge of the road.
STREET = {"albert_park", "baku", "jeddah", "marina_bay", "miami", "monaco", "vegas", "villeneuve", "madring"}


TERRARIUM = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TILES = REPO / ".cache" / "ghostlap" / "terrain"
#: Rounds whose payload was made from GPS alone, and roughly where they were.
WHERE = {"sepang": (2.7608, 101.7382)}
#: Cities whose heights were measured off the roofs. Where the land is flat,
#: anything narrower than this is a building, however many of them stand together.
CLUTTER = {"marina_bay": 700.0, "albert_park": 600.0, "shanghai": 500.0, "rodriguez": 500.0, "yas_marina": 500.0,
           "villeneuve": 300.0, "baku": 260.0, "miami": 300.0, "interlagos": 220.0, "monaco": 100.0}
#: How high the sea is, where it is not at sea level: the Caspian has no way out.
SEA = {"baku": -27.0}
#: Metres of open road mapped between two pieces of what is really one tunnel.
TUNNEL_GAP = {"monaco": 130.0}
#: The ground the page draws reaches this far past the lap.
GROUND_MARGIN_M = 430.0
#: Rings of far country: how many, and how far out the last one is.
RINGS, SPOKES, FAR_M = 30, 192, 17_000.0
STYLES = ["plain", "pit", "shed", "canopy", "house", "flats", "office", "stone", "belle", "decks"]
ROOFS = ["", "flat", "gabled", "hipped", "pyramidal", "dome", "round", "skillion", "onion", "mansard"]
CROWNS = ["box", "drum", "dome", "spire"]
RAILS = ["fence", "wall", "hedge", "rail"]
#: Buildings beyond this many are the ones you would miss least.
MOST_BLOCKS = 1700


@lru_cache(maxsize=400)
def tile(z: int, x: int, y: int) -> np.ndarray:
    """256 x 256 heights in metres."""
    path = TILES / f"{z}-{x}-{y}.png"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        for attempt in range(4):
            try:
                with urllib.request.urlopen(TERRARIUM.format(z=z, x=x, y=y), timeout=40) as answer:
                    raw = answer.read()
                break
            except OSError:
                if attempt == 3:
                    raise
                time.sleep(2 * (attempt + 1))
        path.write_bytes(raw)
    b, g, r = [c.astype(float) for c in cv2.split(cv2.imdecode(np.frombuffer(path.read_bytes(), np.uint8), cv2.IMREAD_COLOR))]
    return r * 256 + g + b / 256 - 32768


def height_at(points: np.ndarray, origin: dict, zoom: int) -> np.ndarray:
    """Metres above the sea at (n, 2) local points."""
    lats, lons = to_geo(points[:, 0], points[:, 1], origin["lat"], origin["lon"])
    size = 256 * 2**zoom
    px = (lons + 180) / 360 * size - 0.5
    phi = np.radians(lats)
    py = (1 - np.arcsinh(np.tan(phi)) / math.pi) / 2 * size - 0.5
    x0, y0 = np.floor(px).astype(int), np.floor(py).astype(int)
    need = {(int(a) // 256, int(b) // 256) for a in np.unique(np.r_[x0, x0 + 1] // 256) * 256 for b in np.unique(np.r_[y0, y0 + 1] // 256) * 256}
    used = {(int(a), int(b)) for i in (0, 1) for j in (0, 1) for a, b in set(zip(((x0 + i) // 256).tolist(), ((y0 + j) // 256).tolist()))}
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda t: tile(zoom, *t), used & need))
    out = np.zeros(len(points))
    for i in (0, 1):
        for j in (0, 1):
            weight = np.where(i, px - x0, 1 - (px - x0)) * np.where(j, py - y0, 1 - (py - y0))
            tx, ty = (x0 + i) // 256, (y0 + j) // 256
            for a, b in set(zip(tx.tolist(), ty.tolist())):
                here = (tx == a) & (ty == b)
                out[here] += weight[here] * tile(zoom, a, b)[(y0[here] + j) % 256, (x0[here] + i) % 256]
    return out


def terrain_of(circuit: str, track: dict, road: sr.Road) -> tuple[dict, dict, object]:
    """The ground near the lap, the country beyond it, and a way to ask for a height."""
    origin = track["origin"]
    spacing = 28.0
    low, high = road.centre.min(axis=0) - GROUND_MARGIN_M, road.centre.max(axis=0) + GROUND_MARGIN_M
    nx, ny = (int(math.ceil(v / spacing)) + 1 for v in high - low)
    e, n = np.meshgrid(low[0] + np.arange(nx) * spacing, low[1] + np.arange(ny) * spacing)
    raw = height_at(np.stack([e.ravel(), n.ravel()], axis=1), origin, 14)
    near = settle_terrain(
        {"nx": nx, "ny": ny, "spacing_m": spacing, "origin_e_m": round(float(low[0]), 1), "origin_n_m": round(float(low[1]), 1),
         "u_dm": [float(v) * 10 for v in raw]}, road.centre, road.up, CLUTTER.get(circuit, 160.0))
    grid = np.array(near["u_dm"], float).reshape(ny, nx) / 10

    def heights(points: np.ndarray) -> np.ndarray:
        return map_coordinates(grid, [(points[:, 1] - near["origin_n_m"]) / spacing, (points[:, 0] - near["origin_e_m"]) / spacing], order=1, mode="nearest")

    # Heights are from the start line; the far country has to agree on what that is.
    rim = np.r_[np.arange(nx), np.arange(nx) + (ny - 1) * nx, np.arange(ny) * nx, np.arange(ny) * nx + nx - 1]
    datum = float(np.median(grid.ravel()[rim] - raw[rim]))
    centre = (low + high) / 2
    first = float(min(high - low) / 2) * 0.86
    radii = first * (FAR_M / first) ** (np.arange(RINGS) / (RINGS - 1))
    turn = np.arange(SPOKES) / SPOKES * 2 * math.pi
    rings = []
    for radius in radii:
        points = centre + radius * np.stack([np.cos(turn), np.sin(turn)], axis=1)
        zoom = 13 if radius < 3000 else 12 if radius < 7000 else 11
        rings.append(height_at(points, origin, zoom))
    far = np.array(rings)
    sea = SEA.get(circuit, 0.0)
    country = {
        "e_m": round(float(centre[0]), 1), "n_m": round(float(centre[1]), 1), "radii_m": [round(float(r), 1) for r in radii], "spokes": SPOKES,
        # Below the sea is sea. What it is that deep does not matter.
        "u_m": [round(float(v), 1) for v in (np.maximum(far, sea - 2.0) + datum).ravel()], "sea_m": round(sea + datum, 1),
    }
    return near, country, heights


def dm(points: np.ndarray) -> list[int]:
    return [int(round(v * 10)) for v in np.asarray(points, float).ravel()]


def road_of(track: dict) -> sr.Road:
    count = len(track["e_dm"])
    const = track["half_width_dm_const"] / 10
    side = lambda key: np.array(track[key]) / 10 if track.get(key) else np.full(count, const)  # noqa: E731
    return sr.Road(
        centre=np.stack([np.array(track["e_dm"]) / 10, np.array(track["n_dm"]) / 10], axis=1),
        left=side("half_width_dm_l"), right=side("half_width_dm_r"),
        up=np.array(track["u_dm"]) / 10, spacing=track["length_m"] / count,
    )


def area_of(circuit: str, track: dict) -> dict:
    """The rectangle to map: the one used last time, or by the 3D viewer, so that
    OpenStreetMap is not asked the same thing twice."""
    for path, key in ((OUT / f"{circuit}.json", "area"), (PUBLIC / "tracks" / "scenery" / f"{circuit}.json", "bounds")):
        if path.exists():
            known = json.loads(path.read_text(encoding="utf-8"))
            near = all(abs(known["origin"][k] - track["origin"][k]) < 1e-5 for k in ("lat", "lon"))
            if near and key in known:
                return known[key]
    return scenery_bounds(track)


def survey(circuit: str, payload: dict) -> dict:
    """Everything the map says about one circuit, before it is written down."""
    track = payload["track"]
    origin = track["origin"]
    box = area_of(circuit, track)
    lats, lons = to_geo(np.array([box["e_min_m"], box["e_max_m"]]), np.array([box["n_min_m"], box["n_max_m"]]), origin["lat"], origin["lon"])
    osm = sr.Osm(*parse_osm(fetch_osm(float(lons[0]), float(lats[0]), float(lons[1]), float(lats[1]))))
    road = road_of(track)
    place = sr.Placer(osm, origin["lat"], origin["lon"], road)
    areas, broken = sr.areas_of(osm, place)
    canvas = sr.Canvas((box["e_min_m"], box["n_min_m"], box["e_max_m"], box["n_max_m"]))
    ground = sr.paint_ground(canvas, osm, place, areas, broken, road)
    street = circuit in STREET
    wall, kind, known = sr.barrier_profile(road, osm, place, areas, ground, canvas, street=street)
    if circuit in places.WALLS:
        sr.hold_walls(road, wall, *places.WALLS[circuit])
    blocked = sr.corridor_mask(canvas, road, wall, 0.5)
    blocks, stands, tally = sr.build_blocks(osm, areas, road, blocked, ground["water"], canvas, places.BUILDINGS.get(circuit, ()))
    stands += sr.weekend_stands(road, wall, places.STANDS.get(circuit, ()))
    if circuit in places.PITS:
        blocks.append(sr.weekend_pits(road, wall, places.PITS[circuit]))
    bridges, tunnels = sr.over_the_road(osm, place, road, TUNNEL_GAP.get(circuit, 45.0))
    near, country, heights = terrain_of(circuit, track, road)
    pools, ground["water"] = sr.water_bodies(ground["water"], canvas, heights, road)
    for pool in pools:
        middle = pool["ring"].mean(axis=0)
        pool["swim"] = any(a.tags.get("leisure") == "swimming_pool" and np.hypot(*(a.outer.mean(axis=0) - middle)) < 14 for a in areas)
    join_the_sea(country, pools, canvas)
    if len(blocks) > MOST_BLOCKS:
        weigh = lambda b: b["h"] * math.sqrt(abs(sr.ring_area(b["ring"][:, 0], b["ring"][:, 1]))) / (40 + road.tree.query(b["ring"])[0].min())  # noqa: E731
        blocks = sorted(blocks, key=weigh, reverse=True)[:MOST_BLOCKS]
    rails = sr.far_rails(osm, place, road, sr.corridor_mask(canvas, road, wall, 1.8), canvas)
    trees = sr.tree_spots(osm, place, canvas, road, blocked)
    marks = sr.landmarks(osm, areas, place)
    solid = blocked.copy()
    for block in blocks:
        canvas.fill(solid, block["ring"])
    for stand in stands:
        canvas.fill(solid, sr.stand_ring(stand))
    if street:
        trees = np.vstack([trees, sr.street_trees(osm, place, canvas, road, solid, ground["water"], trees)])
    cars = sr.parked_cars(areas, road, canvas, solid)
    if len(cars):
        # Car parks on a cliff are really inside it.
        rise = [np.abs(heights(cars[:, :2] + d) - heights(cars[:, :2] - d)) for d in ([4.0, 0.0], [0.0, 4.0])]
        cars = cars[np.hypot(*rise) < 1.0]
    afloat = ground["water"].copy()
    for pool in pools:
        if pool["swim"]:
            cv2.fillPoly(afloat, [canvas.px(pool["ring"])], 0, cv2.LINE_8, sr.SHIFT)
    boats = sr.moored_boats(osm, place, road, cv2.morphologyEx(afloat, cv2.MORPH_OPEN, np.ones((9, 9), np.uint8)), canvas)
    shift = float(np.hypot(*place.shift.T).max())
    print(
        f"{circuit}: wall mapped {100 * known[-1].mean():.0f}% L {100 * known[1].mean():.0f}% R, "
        f"median {np.median(wall[-1]):.1f}/{np.median(wall[1]):.1f} m, most {max(wall[-1].max(), wall[1].max()):.0f} m; "
        f"map moved up to {shift:.1f} m; {len(blocks)} buildings {len(stands)} stands {tally}; "
        f"{len(bridges)} bridges, tunnels {[(round(a), round(b)) for a, b in tunnels]}; {len(rails)} rails, {len(trees)} trees, "
        f"{[m['kind'] for m in marks]}, {len(cars)} parked, {len(boats)} boats, {len(pools)} waters at {[round(p['level'], 1) for p in pools][:4]}; ground % " + ", ".join(f"{k} {100 * (v > 127).mean():.1f}" for k, v in ground.items()),
        flush=True,
    )
    return {
        "road": road, "canvas": canvas, "ground": ground, "wall": wall, "kind": kind, "known": known, "blocks": blocks,
        "stands": stands, "bridges": bridges, "tunnels": tunnels, "rails": rails, "trees": trees, "marks": marks, "box": box,
        "terrain": near, "country": country, "pools": pools, "cars": cars, "boats": boats,
    }


def join_the_sea(country: dict, pools: list[dict], canvas: sr.Canvas) -> None:
    """Give the sea beyond the map the level of the sea on it, so there is no step between them."""
    edge = 3.0
    open_ = [p for p in pools if (p["ring"][:, 0] < canvas.e0 + edge).any() or (p["ring"][:, 0] > canvas.e1 - edge).any()
             or (p["ring"][:, 1] < canvas.n0 + edge).any() or (p["ring"][:, 1] > canvas.n1 - edge).any()]
    if not open_:
        return
    level = max(open_, key=lambda p: abs(sr.ring_area(p["ring"][:, 0], p["ring"][:, 1])))["level"]
    if abs(level - country["sea_m"]) > 8:
        return  # a lake up a hill, not the sea
    country["u_m"] = [round(level, 1) if u <= country["sea_m"] + 0.4 else u for u in country["u_m"]]
    country["sea_m"] = round(level, 1)


def locate(circuit: str, track: dict) -> dict:
    """Where on Earth a lap known only from GPS is. Its axes already point north."""
    lat, lon = WHERE[circuit]
    d = 0.0125
    osm = sr.Osm(*parse_osm(fetch_osm(lon - d, lat - d, lon + d, lat + d)))
    lines = []
    for refs, tags in osm.ways.values():
        if tags.get("highway") == "raceway":
            at = np.array([osm.nodes[r] for r in refs if r in osm.nodes])
            lines.append(sr.densify(np.stack(to_enu(at[:, 0], at[:, 1], lat, lon), axis=1), 2.0))
    cloud = np.vstack(lines)
    tree = cKDTree(cloud)
    lap = road_of(track).centre
    best = (math.inf, cloud.mean(axis=0) - lap.mean(axis=0))
    for step, reach in ((25, 600), (5, 40), (1, 8), (0.25, 1.5)):
        middle = best[1]
        for dx in np.arange(-reach, reach + step, step):
            for dy in np.arange(-reach, reach + step, step):
                move = middle + [dx, dy]
                miss = float(np.minimum(tree.query(lap[::12] + move)[0], 30).mean())
                if miss < best[0]:
                    best = (miss, move)
    p95 = float(np.percentile(tree.query(lap + best[1])[0], 95))
    print(f"{circuit}: found on the map, 95% of the lap within {p95:.1f} m of its road")
    if p95 > 9:
        raise RuntimeError(f"{circuit} does not fit the map ({p95:.1f} m)")
    lats, lons = to_geo(best[1][:1], best[1][1:], lat, lon)
    return {"lat": round(float(lats[0]), 7), "lon": round(float(lons[0]), 7)}


def crown(piece: tuple) -> list:
    """What stands on a roof: its shape, middle, height above the roof, size, turn and two colours."""
    shape, e, n, up, wide, deep, tall, turn, wall, top = piece
    return [CROWNS.index(shape), *(int(round(v * 10)) for v in (e, n, up, wide, deep, tall)), int(turn), sr.colour_of(wall, True), sr.colour_of(top, True)]


def write(circuit: str, path: Path, payload: dict, found: dict) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    canvas, ground, track = found["canvas"], found["ground"], payload["track"]
    unit = lambda v: [round(float(v[0]), 3), round(float(v[1]), 3)]  # noqa: E731
    world = {
        "version": VERSION, "id": circuit, "origin": track["origin"], "area": found["box"],
        "ground": {"e_min_m": round(canvas.e0, 2), "n_max_m": round(canvas.n1, 2), "width_m": round(canvas.width * canvas.res, 2), "height_m": round(canvas.height * canvas.res, 2)},
        "terrain": found["terrain"], "country": found["country"],
        "blocks": [{"s": STYLES.index(b["style"]), "h": int(round(b["h"] * 10)), **({"l": int(round(b["low"] * 10))} if b["low"] else {}),
                    **({"r": ROOFS.index(b["roof"])} if b["roof"] else {}), **({"c": b["wall"]} if b["wall"] is not None else {}), **({"q": b["top"]} if b["top"] is not None else {}), **({"u": 1} if b.get("uphill") else {}),
                    **({"x": [crown(piece) for piece in b["crown"]]} if b["crown"] else {}), "p": dm(b["ring"])} for b in found["blocks"]],
        "stands": [{"h": int(round(s["h"] * 10)), "roof": s["roof"], "p": dm(s["front"]), "d": dm(s["depth"])} for s in found["stands"]],
        # Nobody needs to make any up.
        **({"placed": True} if circuit in places.STANDS else {}),
        "rails": [{"k": RAILS.index(r["kind"]), "p": dm(r["line"])} for r in found["rails"]],
        "trees_dm": dm(found["trees"]),
        # Bearings in whole degrees, anticlockwise from east.
        "cars": [int(v) for e, n, a in found["cars"] for v in (round(e * 10), round(n * 10), round(math.degrees(a)) % 360)],
        "boats": [int(v) for e, n, a, size in found["boats"] for v in (round(e * 10), round(n * 10), round(math.degrees(a)) % 360, round(size * 10))],
        "waters": [{"u": round(p["level"], 2), "p": dm(p["ring"]), "holes": [dm(h) for h in p["holes"]], **({"swim": True} if p.get("swim") else {})} for p in found["pools"]],
        "bridges": [{"p": dm(b["at"]), "way": unit(b["way"]), "w": int(round(b["wide"] * 10)), "s": round(b["s"], 1), "foot": bool(b["foot"])} for b in found["bridges"]],
        "tunnels": [[round(a, 1), round(b, 1)] for a, b in found["tunnels"]],
        "marks": [{"kind": m["kind"], "p": dm(m["at"]), "h": round(m["h"], 1), "size": round(m["size"], 1), "turn": round(m["turn"], 1)} for m in found["marks"]],
        "attribution": "© OpenStreetMap contributors (ODbL)",
    }
    target = OUT / f"{circuit}.json"
    target.write_text(json.dumps(world, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    sizes = [target.stat().st_size]
    for name, layers in (("a", ("gravel", "tarmac", "water")), ("b", ("grass", "wood", "paving"))):
        # Six steps along an edge are plenty, and lossless pictures like few colours.
        image = cv2.merge([(ground[k].astype(int) + 25) // 51 * 51 for k in reversed(layers)]).astype(np.uint8)
        if name == "b":
            image = (cv2.resize(image, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA).astype(int) + 25) // 51 * 51
            image = image.astype(np.uint8)
        picture = OUT / f"{circuit}-{name}.webp"
        # Over 100 means lossless: these are masks, and blocks show at their edges.
        cv2.imwrite(str(picture), image, [cv2.IMWRITE_WEBP_QUALITY, 101])
        sizes.append(picture.stat().st_size)
    for side, letter in ((-1, "l"), (1, "r")):
        track[f"wall_dm_{letter}"] = dm(found["wall"][side])
        track[f"wall_kind_{letter}"] = "".join(str(int(k)) for k in found["kind"][side])
    # The ground comes with the rest of the world now.
    track["terrain"] = None
    path.write_text(json.dumps(payload, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")
    print(f"{circuit}: wrote " + ", ".join(f"{s / 1024:.0f} KB" for s in sizes), flush=True)


def look(found: dict, path: Path) -> None:
    """A map to check by eye."""
    canvas, ground, road = found["canvas"], found["ground"], found["road"]
    image = np.full((canvas.height, canvas.width, 3), (120, 140, 120), np.uint8)
    for name, colour in (("grass", (90, 160, 90)), ("paving", (165, 165, 170)), ("wood", (50, 100, 50)), ("tarmac", (95, 95, 95)), ("gravel", (150, 205, 230)), ("water", (200, 130, 50))):
        a = ground[name][..., None] / 255
        image = (image * (1 - a) + np.array(colour) * a).astype(np.uint8)
    draw = lambda line, colour, closed=False, thick=1: cv2.polylines(image, [canvas.px(line)], closed, colour, thick, cv2.LINE_AA, sr.SHIFT)  # noqa: E731
    tint = {"pit": (255, 0, 255), "shed": (170, 120, 90), "canopy": (240, 240, 240), "house": (80, 80, 200), "flats": (70, 120, 220), "office": (200, 160, 60), "stone": (120, 200, 220), "plain": (130, 130, 150), "belle": (150, 230, 250), "decks": (250, 250, 250)}
    for block in found["blocks"]:
        cv2.fillPoly(image, [canvas.px(block["ring"])], tint[block["style"]], cv2.LINE_AA, sr.SHIFT)
    left = road.centre - road.normal * road.left[:, None]
    right = road.centre + road.normal * road.right[:, None]
    for i in range(road.count):
        j = (i + 1) % road.count
        cv2.fillConvexPoly(image, canvas.px(np.stack([left[i], left[j], right[j], right[i]])), (40, 40, 40), cv2.LINE_AA, sr.SHIFT)
    for side, edge in ((-1, left), (1, right)):
        line = edge + road.normal * side * found["wall"][side][:, None]
        for i in range(road.count):
            draw(line[[i, (i + 1) % road.count]], (0, 0, 255) if found["known"][side][i] else (0, 200, 255), thick=2)
    for stand in found["stands"]:
        front, along = stand["front"], np.gradient(stand["front"], axis=0)
        along /= np.maximum(np.hypot(*along.T)[:, None], 1e-9)
        back = front - np.stack([along[:, 1], -along[:, 0]], axis=1) * stand["depth"][:, None]
        cv2.fillPoly(image, [canvas.px(np.vstack([front, back[::-1]]))], (0, 140, 255), cv2.LINE_AA, sr.SHIFT)
        draw(front, (255, 255, 255), thick=2)
    for rail in found["rails"]:
        draw(rail["line"], {"fence": (220, 200, 160), "wall": (60, 60, 120), "hedge": (30, 120, 30), "rail": (200, 60, 60)}[rail["kind"]])
    for x, y in canvas.px(found["trees"]) >> sr.SHIFT:
        cv2.circle(image, (int(x), int(y)), 3, (20, 90, 20), -1)
    for bridge in found["bridges"]:
        draw(np.stack([bridge["at"] - bridge["way"] * 25, bridge["at"] + bridge["way"] * 25]), (255, 0, 255), thick=5)
    for start, end in found["tunnels"]:
        pick = (np.arange(int(start / road.spacing), int(end / road.spacing)) % road.count)
        draw(road.centre[pick], (255, 0, 200), thick=6)
    cv2.imwrite(str(path), image, [cv2.IMWRITE_JPEG_QUALITY, 88])


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--all", action="store_true")
    group.add_argument("--only", help="circuit ids, comma separated")
    parser.add_argument("--look", type=Path, help="folder to draw a map of each circuit into")
    parser.add_argument("--dry", action="store_true", help="write nothing but the maps")
    args = parser.parse_args()
    wanted = set(args.only.split(",")) if args.only else None
    for path in sorted(PAYLOADS.glob("*.json"), key=lambda p: int(p.stem)):
        payload = json.loads(path.read_text(encoding="utf-8"))
        circuit = payload["circuitId"]
        if wanted is not None and circuit not in wanted:
            continue
        if not payload["track"].get("origin"):
            if circuit not in WHERE:
                print(f"{circuit}: nobody knows where on Earth it is, skipped")
                continue
            payload["track"]["origin"] = locate(circuit, payload["track"])
        found = survey(circuit, payload)
        if args.look:
            args.look.mkdir(parents=True, exist_ok=True)
            look(found, args.look / f"{circuit}.jpg")
        if not args.dry:
            write(circuit, path, payload, found)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
