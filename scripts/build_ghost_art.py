"""Pack the photographs the ghost lap circuits are built from.

Surfaces (tarmac, grass, gravel, concrete, roofs) are Poly Haven's scanned
materials, building fronts are ambientCG's, and the trees are pictures of Poly
Haven's scanned trees taken by `ghostart/shoot.mjs`. All of it is public domain
(CC0): https://polyhaven.com/license and https://docs.ambientcg.com/license.

    python scripts/build_ghost_art.py --raw <folder>

`<folder>` holds `tex/<name>/{diffuse,nor_gl,rough,ao}.jpg` (1K JPGs),
`fronts/<name>_1K-JPG_{Color,NormalGL,Roughness,Metalness}.jpg` and
`trees/<name>-<side>-{colour,normal}.png`. The raw files are a few hundred
megabytes and stay out of the repository; what is written is about four:

    frontend/public/ghost/art/skin-<n>-{c,n}.webp    colour; slope x, slope y, roughness
    frontend/public/ghost/art/front-<n>-{c,n}.webp   colour with roughness; slope, and where the glass is
    frontend/public/ghost/art/trees-{c,n}.webp       colour with cover; the way it faces
    frontend/public/ghost/art/s/                     all of it again, smaller, for phones
    frontend/src/lib/ghost/art.json                  what is where, and how big it is in life
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

REPO = Path(__file__).resolve().parents[1]
OUT = REPO / "frontend" / "public" / "ghost" / "art"
TABLE = REPO / "frontend" / "src" / "lib" / "ghost" / "art.json"

#: name, source, pixels a side, metres a side, evened out, colour kept
SKINS = [
    ("tarmac", "asphalt_pit_lane", 1024, 2.6, 0.8, 0.5),
    ("worn", "worn_asphalt", 512, 2.8, 0.7, 0.6),
    ("lawn", "leafy_grass", 1024, 2.6, 0.75, 0.42),
    ("meadow", "forrest_ground_01", 512, 3.4, 0.6, 0.7),
    ("gravel", "gravel_floor", 1024, 2.0, 0.8, 0.9),
    ("litter", "sparse_grass", 512, 2.8, 0.6, 0.9),
    ("concrete", "concrete_wall_007", 1024, 3.2, 0.6, 0.8),
    ("pavers", "concrete_pavers", 512, 2.4, 0.6, 0.8),
    ("plaster", "painted_plaster_wall", 512, 3.0, 0.4, 0.8),
    ("sheet", "corrugated_iron_02", 512, 2.6, 0.6, 0.7),
    ("tiles", "clay_roof_tiles_02", 512, 3.4, 0.4, 1.0),
    ("sand", "gravelly_sand", 512, 2.6, 0.7, 1.0),
]
#: name, source, metres across, metres up
FRONTS = [
    ("brick", "Facade018A", 15.0, 17.5),
    ("stone", "Facade019A", 16.0, 18.0),
    ("dark", "Facade020A", 16.0, 18.0),
    ("bands", "Facade006", 21.0, 24.0),
    ("glass", "Facade001", 18.0, 26.0),
]
SHEET = 2048
#: name, left, top, width, height on the sheet
TREES = [
    ("oak", 0, 0, 0, 512, 512), ("oak", 1, 512, 0, 512, 512), ("beech", 0, 1024, 0, 512, 512), ("beech", 1, 1536, 0, 512, 512),
    ("fir0", 0, 0, 512, 340, 680), ("fir1", 0, 340, 512, 340, 680), ("fir2", 0, 680, 512, 340, 680), ("fir0", 1, 1020, 512, 340, 680),
    ("poplar", 0, 1360, 512, 340, 680), ("palm", 0, 1704, 512, 340, 680),
    ("tree_small_02", 0, 0, 1192, 480, 480), ("tree_small_02", 1, 480, 1192, 480, 480),
    ("island_tree_01", 0, 960, 1192, 480, 480), ("island_tree_01", 1, 1440, 1192, 480, 480),
    ("bush", 0, 0, 1672, 752, 376), ("bush", 1, 752, 1672, 752, 376),
]
KINDS = {
    "oak": "oak", "beech": "beech", "fir0": "fir", "fir1": "fir", "fir2": "fir", "poplar": "poplar", "palm": "palm",
    "tree_small_02": "gum", "island_tree_01": "olive", "bush": "bush",
}

to_linear = lambda c: np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)  # noqa: E731
to_srgb = lambda c: np.where(c <= 0.0031308, c * 12.92, 1.055 * np.clip(c, 0.0031308, None) ** (1 / 2.4) - 0.055)  # noqa: E731


def read(path: Path, size: int, mode: str = "RGB") -> np.ndarray:
    return np.asarray(Image.open(path).convert(mode).resize((size, size), Image.LANCZOS), dtype=float) / 255


def save(array: np.ndarray, name: str, quality: int, small: int) -> int:
    """Write it twice: as it is, and `small` pixels across in `s/`, for phones."""
    picture = Image.fromarray(np.clip(array * 255 + 0.5, 0, 255).astype(np.uint8))
    picture.save(OUT / name, quality=quality, method=4)
    if small < picture.width:
        picture = picture.resize((small, small), Image.LANCZOS)
    picture.save(OUT / "s" / name, quality=quality - 4, method=4)
    return (OUT / name).stat().st_size


def even(colour: np.ndarray, amount: float) -> np.ndarray:
    """Take out the slow light and dark patches, which are what shows a repeat."""
    grey = colour @ [0.2126, 0.7152, 0.0722]
    small = grey.reshape(64, len(grey) // 64, 64, len(grey) // 64).mean(axis=(1, 3))
    slow = ndimage.zoom(np.pad(ndimage.gaussian_filter(small, 7, mode="wrap"), 2, mode="wrap"), len(grey) // 64, order=1, grid_mode=True, mode="nearest")
    slow = slow[2 * len(grey) // 64: -2 * len(grey) // 64, 2 * len(grey) // 64: -2 * len(grey) // 64]
    return colour * ((grey.mean() / np.maximum(slow, 1e-4)) ** amount)[..., None]


def skins(raw: Path) -> list[dict]:
    table = []
    for index, (name, source, size, metres, level, keep) in enumerate(SKINS):
        folder = raw / "tex" / source
        colour = to_linear(read(folder / "diffuse.jpg", size)) * (0.35 + 0.65 * read(folder / "ao.jpg", size, "L")[..., None])
        colour = even(colour, level)
        mean = colour.reshape(-1, 3).mean(axis=0)
        grey = colour @ [0.2126, 0.7152, 0.0722]
        # Less hue than the photograph has: leaves on a lawn are not confetti.
        colour = (grey / grey.mean())[..., None] * mean * (1 - keep) + colour * keep
        normal = read(folder / "nor_gl.jpg", size)
        rough = read(folder / "rough.jpg", size, "L")
        total = save(to_srgb(colour), f"skin-{index}-c.webp", 64, 512)
        total += save(np.dstack([normal[..., 0], normal[..., 1], rough]), f"skin-{index}-n.webp", 60, 512)
        table.append({"name": name, "metres": metres, "mean": [round(float(v), 4) for v in colour.reshape(-1, 3).mean(axis=0)]})
        print(f"skin {index} {name}: {total / 1024:.0f} KB, mean {table[-1]['mean']}", flush=True)
    return table


def fronts(raw: Path) -> list[dict]:
    table = []
    for index, (name, source, across, up) in enumerate(FRONTS):
        part = lambda kind, mode="RGB": read(raw / "fronts" / f"{source}_1K-JPG_{kind}.jpg", 512, mode)  # noqa: E731,B023
        colour = to_linear(part("Color"))
        normal = part("NormalGL")
        rough = part("Roughness", "L")
        # What is metal on these is the glass: that is what is lit after dark.
        glass = part("Metalness", "L")
        total = save(np.dstack([to_srgb(colour), rough]), f"front-{index}-c.webp", 70, 256)
        total += save(np.dstack([normal[..., 0], normal[..., 1], glass]), f"front-{index}-n.webp", 66, 256)
        table.append({"name": name, "across": across, "up": up})
        print(f"front {index} {name}: {total / 1024:.0f} KB, glass {glass.mean():.2f}")
    return table


def spread(colour: np.ndarray, cover: np.ndarray) -> np.ndarray:
    """Colour under the clear parts, so that small copies have no dark rim."""
    out = colour * cover[..., None]
    weight = cover.copy()
    full = np.where(cover[..., None] > 0.02, out / np.maximum(cover, 1e-3)[..., None], 0)
    have = cover > 0.02
    for sigma in (2, 7, 24):
        w = ndimage.gaussian_filter(weight, sigma)
        c = np.dstack([ndimage.gaussian_filter(out[..., k], sigma) for k in range(3)]) / np.maximum(w, 1e-6)[..., None]
        ok = ~have & (w > 1e-3)
        full[ok] = c[ok]
        have |= ok
    full[~have] = (out.sum(axis=(0, 1)) / max(weight.sum(), 1e-6))
    return full


def trees(raw: Path) -> dict:
    sheet = np.zeros((SHEET, SHEET, 4))
    faces = np.zeros((SHEET, SHEET, 3))
    faces[...] = (0.5, 0.5, 1.0)
    cells: dict[str, list] = {}
    for name, side, x, y, w, h in TREES:
        colour = Image.open(raw / "trees" / f"{name}-{side}-colour.png").convert("RGBA")
        normal = Image.open(raw / "trees" / f"{name}-{side}-normal.png").convert("RGBA")
        # Shrink with the cover multiplied in, or the empty parts bleed.
        big = np.asarray(colour, float) / 255
        over = np.dstack([big[..., :3] * big[..., 3:], big[..., 3]])
        facing = np.asarray(normal, float)[..., :3] / 255 * big[..., 3:]
        shrink = lambda a: np.dstack([np.asarray(Image.fromarray(a[..., k].astype(np.float32)).resize((w, h), Image.BOX if a.shape[0] % h == 0 else Image.LANCZOS), float) for k in range(a.shape[2])])  # noqa: E731,B023
        small, away = np.clip(shrink(over), 0, 1), np.clip(shrink(facing), 0, 1)
        cover = small[..., 3]
        sheet[y:y + h, x:x + w, :3] = spread(np.where(cover[..., None] > 0, small[..., :3] / np.maximum(cover, 1e-4)[..., None], 0), cover)
        sheet[y:y + h, x:x + w, 3] = cover
        faces[y:y + h, x:x + w] = spread(np.where(cover[..., None] > 0, away / np.maximum(cover, 1e-4)[..., None], 0), cover)
        # How much of its own picture the tree fills, bottom centre.
        rows, cols = np.nonzero(cover > 0.3)
        cells.setdefault(KINDS[name], []).append([x, y, w, h, round((h - rows.min()) / h, 3), round((cols.max() - cols.min()) / w, 3)])
    a = save(sheet, "trees-c.webp", 78, SHEET // 2)
    b = save(faces, "trees-n.webp", 56, SHEET // 4)
    print(f"trees: {a / 1024:.0f} + {b / 1024:.0f} KB")
    return {"sheet": SHEET, "cells": cells}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--raw", type=Path, required=True)
    args = parser.parse_args()
    (OUT / "s").mkdir(parents=True, exist_ok=True)
    table = {"skins": skins(args.raw), "fronts": fronts(args.raw), "trees": trees(args.raw)}
    TABLE.write_text(json.dumps(table, indent=1) + "\n", encoding="utf-8")
    print(" and ".join(f"{sum(p.stat().st_size for p in folder.glob('*.webp')) / 1e6:.1f} MB" for folder in (OUT, OUT / "s")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
