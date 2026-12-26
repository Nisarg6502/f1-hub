"""Paint one team's car for `/ghost`, as a flat sheet the car shader looks up.

A livery is written in the pixels of the real car's side view (1920 across, nose
to the left). Colour blocks are drawn as shapes, so they come out clean. Badges
are lifted from the picture: whatever is not the paint behind them is badge. The
wheel faces are the picture's own. The rest of it never reaches the car, because
its light is baked in.

The layout must match `frontend/src/components/ghost/scene/livery.ts`.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy.ndimage import gaussian_filter, label, map_coordinates

WIDTH, HEIGHT = 3072, 2048
SCALE = 512  # pixels to a metre on the body
FRONT, BACK = 2.7, -2.45
FLOOR, ROOF = 0.02, 1.06
LONG = round((FRONT - BACK) * SCALE)
TALL = round((ROOF - FLOOR) * SCALE)
TOP_AT, TOP_HALF = 1064, 0.68
WING_AT, WING_SCALE, WING_HALF, WING_FROM, WING_TO = 1764, 400, 0.95, 2.0, 2.7
FLAP_AT, FLAP_SCALE, FLAP_HALF, FLAP_TALL = (768, 1764), 880, 0.52, 0.16
BLOCKS_AT, BLOCKS_SCALE = (1690, 1764), 256
RIM_AT, RIM_SIZE = (2644, 0), 426
NUMBERS_AT, NUMBER_CELL, NUMBER_ROWS = (2646, 430), (212, 140), 3
SPUN_AT = (2644, 856)
SWATCH_AT = (2644, 880)
TYRE_AT, TYRE_OUT, TYRE_ROUND = (2784, 880), 288, 850

#: The hoop over the driver, unrolled, in the corners above the nose where the
#: sides have nothing: half on each. Two strips of it, the outer face and the
#: side the camera behind the driver sees.
HOOP_LONG, HOOP_HALF, HOOP_MARGIN = 1.72, 860, 4
HOOP_ROWS = {"out": (6, 60), "top": (74, 76)}
#: What is written on the front of the mirrors.
MIRROR_AT, MIRROR_SIZE = (2648, 1090), (128, 38)

CROP = (24, 1, 1895, 421)  # where the car sits in the reference picture


def hexed(colour: str) -> tuple[int, int, int]:
    return tuple(int(colour[i : i + 2], 16) for i in (1, 3, 5))


def metres(px: float, py: float) -> tuple[float, float]:
    """A point on the side view, as metres ahead of the middle and up."""
    along = (px - 355) / 1270
    return 1.72 - (px - 355) / 373.2, (407 + along * 14 - py) / (365 + along * 19)


def scale_at(px: float) -> float:
    return 365 + (px - 355) / 1270 * 19


@dataclass
class Decal:
    ink: Image.Image  # RGBA, straight alpha
    wide: float  # metres
    tall: float
    lean: float = 0.0  # degrees it falls towards the back of the car
    flips: bool = False  # drawn the other way round on the right-hand side

    def tinted(self, colour: str) -> "Decal":
        flat = Image.new("RGBA", self.ink.size, hexed(colour) + (0,))
        flat.putalpha(self.ink.getchannel("A"))
        return Decal(flat, self.wide, self.tall, self.lean, self.flips)


class Livery:
    OVER = 2

    def __init__(self, pictures: Path, team: str, base: str = "#0b0c0e"):
        self.pictures = pictures
        self.picture = self._load(pictures / f"{team}-left.webp")
        k = SCALE * self.OVER
        self.k = k
        size = (LONG * self.OVER, TALL * self.OVER)
        self.sides = [Image.new("RGB", size, hexed(base)) for _ in range(2)]
        self.blocks = Image.new("RGB", size, hexed(base))
        self.top = Image.new("RGBA", (LONG * self.OVER, round(TOP_HALF * 2 * k)), (0, 0, 0, 0))
        self.wing = Image.new("RGB", (round(WING_HALF * 2 * WING_SCALE) * 2, round((WING_TO - WING_FROM) * WING_SCALE) * 2), hexed(base))
        self.flaps = [
            Image.new("RGB", (round(FLAP_HALF * 2 * FLAP_SCALE) * 2, round(FLAP_TALL * FLAP_SCALE) * 2), hexed(base))
            for _ in range(2)
        ]
        self.swatches = {"plane": base, "mirror": base, "nut": "#9a7326"}
        self.hoop = {row: Image.new("RGB", (HOOP_HALF * 4, tall * 2), hexed(base)) for row, (_, tall) in HOOP_ROWS.items()}
        self.badge: tuple[str, str, float] | None = None
        self.ring: str | None = None
        self.decals: dict[str, Decal] = {}
        self.satin = 0.0
        self.numbers: list[Image.Image] = []
        self.drivers: dict[str, dict] = {}

    @staticmethod
    def _load(path: Path) -> Image.Image:
        """Bring every picture to the same frame, wherever the car sits in it."""
        image = Image.open(path).convert("RGBA")
        alpha = np.asarray(image)[..., 3]
        ys, xs = np.where(alpha > 128)
        x0, y0, x1, y1 = CROP
        car = image.crop((xs.min(), ys.min(), xs.max() + 1, ys.max() + 1)).resize((x1 - x0, y1 - y0), Image.LANCZOS)
        out = Image.new("RGBA", (1920, 423), (0, 0, 0, 0))
        out.paste(car, (x0, y0))
        return out

    # ---- the sides ------------------------------------------------------

    def _spot(self, side: int, z: float, y: float) -> tuple[float, float]:
        along = FRONT - z if side == 0 else z - BACK
        return along * self.k, (ROOF - y) * self.k

    def shape(self, colour: str, points, on: str = "both") -> None:
        """A block of colour. `on`: "both", "side" (boards and endplates) or
        "blocks" (the nose, and what sits behind a board)."""
        spots = [metres(*p) for p in points]
        if on != "blocks":
            for side in (0, 1):
                ImageDraw.Draw(self.sides[side]).polygon([self._spot(side, *s) for s in spots], fill=hexed(colour))
        if on != "side":
            ImageDraw.Draw(self.blocks).polygon([self._spot(0, *s) for s in spots], fill=hexed(colour))

    def stripe(self, colour: str, points, wide: float, on: str = "both") -> None:
        """A line `wide` pixels of the picture across."""
        spots = [metres(*p) for p in points]
        w = round(wide / 373 * self.k)
        if on != "blocks":
            for side in (0, 1):
                ImageDraw.Draw(self.sides[side]).line([self._spot(side, *s) for s in spots], fill=hexed(colour), width=w, joint="curve")
        if on != "side":
            ImageDraw.Draw(self.blocks).line([self._spot(0, *s) for s in spots], fill=hexed(colour), width=w, joint="curve")

    # ---- logos ----------------------------------------------------------

    def _lift(self, box, ink: str | None, soft: float, specks: float, level: tuple[int, int] | None, of: str | None = None) -> Decal:
        """Separate a logo from the paint behind it."""
        x0, y0, x1, y1 = box
        big = 4
        picture = self._load(self.pictures / f"{of}-left.webp") if of else self.picture
        crop = picture.crop((x0, y0, x1, y1)).convert("RGB").resize(((x1 - x0) * big, (y1 - y0) * big), Image.LANCZOS)
        c = np.asarray(crop, dtype=np.float32)
        h, w, _ = c.shape
        yy, xx = np.mgrid[0:h, 0:w]
        # The paint is whatever runs round the edge, shaded smoothly across.
        rim = np.zeros((h, w), bool)
        e = max(4, big * 2)
        rim[:e], rim[-e:], rim[:, :e], rim[:, -e:] = True, True, True, True
        plane = np.stack([np.ones(h * w), xx.ravel() / w - 0.5, yy.ravel() / h - 0.5, (yy.ravel() / h - 0.5) ** 2], 1)
        keep = rim.ravel()
        flat = c.reshape(-1, 3)
        for _ in range(5):
            fit, *_ = np.linalg.lstsq(plane[keep], flat[keep], rcond=None)
            off = np.linalg.norm(flat - plane @ fit, axis=1)
            keep = off < max(14.0, np.percentile(off[keep], 80))
        paint = (plane @ fit).reshape(h, w, 3)
        if level:
            # Told outright how bright is paint and how bright is logo, or how dark.
            low, high = level
            # White is bright in every colour; anything else only in its own.
            tone = c.min(2) if high < low or (ink and min(hexed(ink)) > 150) else c.max(2)
            a = np.clip((tone - low) / (high - low), 0, 1)
            back = np.broadcast_to(np.median(flat[keep], 0), c.shape)
            rgb = np.broadcast_to(np.array(hexed(ink), np.float32), c.shape) if ink else np.clip(back + (c - back) / np.maximum(a, 0.35)[..., None], 0, 255)
            soft = 0.0
        elif ink:
            # One colour: how far each pixel has got from the paint to the ink.
            away = c - paint
            far = np.linalg.norm(away, axis=2)
            strong = away[far > np.percentile(far, 97)].mean(0)
            a = (away @ strong) / max(1.0, float(strong @ strong))
            rgb = np.broadcast_to(np.array(hexed(ink), np.float32), c.shape)
        else:
            a = np.linalg.norm(c - paint, axis=2) / 80.0
            rgb = c
        a = np.clip((a - soft) / (1 - 2 * soft), 0, 1)
        # A logo stands clear of its box. What runs off the edge is a reflection
        # or a panel line, and so is anything the size of a rivet.
        found, count = label(a > 0.5)
        edge = np.unique(np.concatenate([found[0], found[-1], found[:, 0], found[:, -1]]))
        good = np.bincount(found.ravel(), minlength=count + 1) >= specks * big * big
        good[edge] = False
        good[0] = False
        a = a * np.clip(gaussian_filter(good[found].astype(np.float32), 2.5) * 6, 0, 1)
        out = np.dstack([rgb, a * 255]).astype(np.uint8)
        k = scale_at((x0 + x1) / 2)
        return Decal(Image.fromarray(out, "RGBA"), (x1 - x0) / k, (y1 - y0) / k)

    def logo(self, name: str, box, ink: str | None = None, lean: float = 0.0, flips: bool = False, soft: float = 0.25, specks: float = 3.0,
             level: tuple[int, int] | None = None, place: bool = True, of: str | None = None) -> None:
        """Lift what is in `box` and paint it back where it was, on both sides.
        `of` lifts it from another team's car, where a wheel is not in the way."""
        x0, y0, x1, y1 = box
        decal = self._lift(box, ink, soft, specks, level, of)
        decal.lean, decal.flips = lean, flips
        self.decals[name] = decal
        if place:
            self.side_stamp(name, ((x0 + x1) / 2, (y0 + y1) / 2))

    def art(self, name: str, points, palette: dict[str, str | None], lean: float = 0.0, flips: bool = False, place: bool = True) -> None:
        """A picture in a few flat colours, traced: `palette` maps the colours it
        has on the side view, in its light, to what they really are, or to None
        for the paint it sits on. For what `logo` cannot part from its surroundings."""
        xs, ys = [p[0] for p in points], [p[1] for p in points]
        x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
        big = 6
        crop = self.picture.crop((x0, y0, x1, y1)).resize(((x1 - x0) * big, (y1 - y0) * big), Image.LANCZOS)
        c = np.asarray(crop, dtype=np.float32)
        seen = np.array([hexed(k) for k in palette], np.float32)
        real = np.array([hexed(v or "#000000") for v in palette.values()], np.float32)
        there = np.array([v is not None for v in palette.values()])
        # Hue counts for more than brightness, which is mostly the light.
        def spread(v):
            grey = v.mean(-1, keepdims=True)
            return np.concatenate([(v - grey) * 1.6, grey * 0.8], -1)
        nearest = np.linalg.norm(spread(c[..., :3])[:, :, None] - spread(seen)[None, None], axis=-1).argmin(-1)
        mask = Image.new("L", crop.size, 0)
        ImageDraw.Draw(mask).polygon([((x - x0) * big, (y - y0) * big) for x, y in points], fill=255)
        solid = np.asarray(mask, dtype=np.float32) * (c[..., 3] > 235) * there[nearest]
        out = np.dstack([real[nearest], solid]).astype(np.uint8)
        k = scale_at((x0 + x1) / 2)
        self.decals[name] = Decal(Image.fromarray(out, "RGBA"), (x1 - x0) / k, (y1 - y0) / k, lean, flips)
        if place:
            self.side_stamp(name, ((x0 + x1) / 2, (y0 + y1) / 2))

    def side_stamp(self, name: str, at, wide: float | None = None, colour: str | None = None, on: str = "side") -> None:
        """A logo at a point on the side view, `wide` pixels of it across."""
        z, y = metres(*at)
        decal = self.decals[name]
        across = wide / scale_at(at[0]) if wide else None
        if on == "blocks":
            self._paste(self.blocks, decal, *self._spot(0, z, y), self.k, across, colour)
            return
        self._paste(self.sides[0], decal, *self._spot(0, z, y), self.k, across, colour)
        # The words read the same way round, but lean the other way.
        other = decal
        if decal.flips:
            other = Decal(decal.ink.transpose(Image.FLIP_LEFT_RIGHT), decal.wide, decal.tall)
        self._paste(self.sides[1], other, *self._spot(1, z, y), self.k, across, colour, 0 if decal.flips else 2 * decal.lean)

    @staticmethod
    def _paste(on: Image.Image, decal: Decal, x: float, y: float, k: float, wide: float | None = None, colour: str | None = None, turn: float = 0, squash: float = 1.0) -> None:
        if colour:
            decal = decal.tinted(colour)
        w = wide or decal.wide
        h = w * decal.tall / decal.wide * squash
        size = (max(1, round(w * k)), max(1, round(h * k)))
        # Weigh colours by how solid they are, or edges pick up what was behind.
        ink = decal.ink.convert("RGBa").resize(size, Image.LANCZOS).convert("RGBA")
        if turn:
            ink = ink.convert("RGBa").rotate(turn, Image.BICUBIC, expand=True).convert("RGBA")
        spot = (round(x - ink.width / 2), round(y - ink.height / 2))
        if on.mode == "RGBA":
            layer = Image.new("RGBA", on.size, (0, 0, 0, 0))
            layer.paste(ink, spot)
            on.alpha_composite(layer)
        else:
            on.paste(ink, spot, ink)

    def level(self, name: str) -> Decal:
        """The same logo without its lean, for flat places."""
        decal = self.decals[name]
        if not decal.lean:
            return decal
        turned = decal.ink.convert("RGBa").rotate(decal.lean, Image.BICUBIC, expand=True).convert("RGBA")
        box = turned.getchannel("A").point(lambda v: 255 if v > 24 else 0).getbbox()
        k = decal.ink.width / decal.wide
        turned = turned.crop(box)
        return Decal(turned, turned.width / k, turned.height / k)

    def write(self, name: str, text: str, font: str = "arialbd.ttf", colour: str = "#f4f4f2") -> None:
        """A word nobody's side view has, set in plain type."""
        face = ImageFont.truetype(font, 160)
        x0, y0, x1, y1 = face.getbbox(text)
        ink = Image.new("RGBA", (x1 - x0 + 8, y1 - y0 + 8), hexed(colour) + (0,))
        mask = Image.new("L", ink.size, 0)
        ImageDraw.Draw(mask).text((4 - x0, 4 - y0), text, font=face, fill=255)
        ink.putalpha(mask)
        self.decals[name] = Decal(ink, ink.width / 1000, ink.height / 1000)

    # ---- seen from above ------------------------------------------------

    def _above(self, z: float, x: float) -> tuple[float, float]:
        return (FRONT - z) * self.k, (TOP_HALF + x) * self.k

    def top_shape(self, colour: str, points) -> None:
        """Points are metres ahead and metres out; both sides get it."""
        for sign in (1, -1):
            ImageDraw.Draw(self.top).polygon([self._above(z, x * sign) for z, x in points], fill=hexed(colour) + (255,))

    def top_logo(self, name: str, z: float, wide: float, x: float = 0.0, colour: str | None = None, squash: float = 1.0) -> None:
        """Read from ahead, looking back at the car."""
        self._paste(self.top, self.level(name), *self._above(z, x), self.k, wide, colour, -90, squash)

    # ---- the hoop over the driver ---------------------------------------

    def hoop_paint(self, colour: str, start: float = 0.0, end: float = 1.0) -> None:
        """From `start` to `end` metres back from the front of it, on both sides."""
        for image in self.hoop.values():
            k = image.width / HOOP_LONG
            for sign in (1, -1):
                a, b = sorted((image.width / 2 + sign * start * k, image.width / 2 + sign * end * k))
                ImageDraw.Draw(image).rectangle((a, 0, b, image.height), fill=hexed(colour))

    def hoop_logo(self, name: str, back: float, wide: float, colour: str | None = None, row: str = "out", up: float = 0.5) -> None:
        """`back` is metres from the front. Anything not at the front goes on both sides."""
        image = self.hoop[row]
        k = image.width / HOOP_LONG
        for sign in (1, -1) if back else (1,):
            self._paste(image, self.level(name), image.width / 2 + sign * back * k, image.height * (1 - up), k, wide, colour)

    # ---- wings ----------------------------------------------------------

    def wing_shape(self, colour: str, points) -> None:
        k = WING_SCALE * 2
        for sign in (1, -1):
            ImageDraw.Draw(self.wing).polygon([((WING_HALF + x * sign) * k, (WING_TO - z) * k) for z, x in points], fill=hexed(colour))

    def wing_logo(self, name: str, z: float, x: float, wide: float, colour: str | None = None) -> None:
        """On both halves of the front wing, read from ahead."""
        k = WING_SCALE * 2
        for sign in (1, -1):
            # From ahead the car's left is on the right, and further back is
            # further up, which is a mirror image of how the sheet is laid out.
            flat = self.level(name)
            flat = Decal(flat.ink.transpose(Image.FLIP_TOP_BOTTOM), flat.wide, flat.tall)
            self._paste(self.wing, flat, (WING_HALF + x * sign) * k, (WING_TO - z) * k, k, wide, colour)

    def flap(self, colour: str, name: str | None = None, wide: float = 0.8, ink: str | None = None, face: str = "both", up: float = 0.5, squash: float = 1.0, shift: float = 0.0) -> None:
        """The rear wing's upper flap, from behind and from ahead."""
        k = FLAP_SCALE * 2
        for i, which in enumerate(("behind", "ahead")):
            if face not in ("both", which):
                continue
            image = self.flaps[i]
            ImageDraw.Draw(image).rectangle((0, 0, *image.size), fill=hexed(colour))
            if name:
                self._paste(image, self.level(name), (FLAP_HALF + shift) * k, (1 - up) * FLAP_TALL * k, k, wide, ink, 0, squash)

    # ---- drivers --------------------------------------------------------

    def driver(self, number: int, helmet: tuple, font: str, ink: str, slant: float = 0.0, edge: str | None = None,
               side: tuple[float, float, float] | None = None, top: tuple[float, float] | None = None, top_ink: str | None = None) -> None:
        """A driver's own marks: numbers on the fin and the nose, and a helmet.

        `side` is x, y and height in pixels of the side view; `top` is metres
        ahead and height in metres. `helmet` is a pattern and its three colours,
        most of it first: see `HELMETS` in car-material.ts. They are kept to one corner of the sheet
        and put in place when the car is known.
        """
        patches = []
        for place, colour in ((side, ink), (top, top_ink or ink)):
            if place is None:
                continue
            art = self._figure(str(number), font, colour, slant, edge)
            row, column = divmod(len(self.numbers), 2)
            if row >= NUMBER_ROWS:
                raise ValueError(f"no room on the sheet for number {number}: it holds {NUMBER_ROWS * 2} figures, two a driver")
            x = NUMBERS_AT[0] + column * NUMBER_CELL[0]
            y = NUMBERS_AT[1] + row * NUMBER_CELL[1]
            self.numbers.append(art)
            where = [x + 2, y + 2, art.width, art.height]
            if place is side:
                z, up = metres(side[0], side[1])
                tall = side[2] / scale_at(side[0]) * SCALE
                for s in (0, 1):
                    cx, cy = (v / self.OVER for v in self._spot(s, z, up))
                    patches.append({"from": where, "to": [round(cx, 1), round(cy + s * TALL, 1), round(tall * art.width / art.height, 1), round(tall, 1), 0]})
            else:
                tall = top[1] * SCALE
                patches.append({"from": where, "to": [round((FRONT - top[0]) * SCALE, 1), round(TOP_AT + TOP_HALF * SCALE, 1), round(tall * art.width / art.height, 1), round(tall, 1), 1.5708]})
        self.drivers[str(number)] = {"patches": patches, "helmet": list(helmet)}

    @staticmethod
    def _figure(text: str, font: str, colour: str, slant: float, edge: str | None) -> Image.Image:
        face = ImageFont.truetype(font, 420)
        stroke = 26 if edge else 0
        x0, y0, x1, y1 = face.getbbox(text, stroke_width=stroke)
        tall, lean = y1 - y0, slant * (y1 - y0)
        art = Image.new("RGBA", (round(x1 - x0 + abs(lean)), round(tall)), hexed(edge or colour) + (0,))
        ImageDraw.Draw(art).text((-x0, -y0), text, font=face, fill=hexed(colour) + (255,), stroke_width=stroke, stroke_fill=hexed(edge) + (255,) if edge else None)
        if slant:
            art = art.convert("RGBa").transform(art.size, Image.AFFINE, (1, slant, -max(0.0, lean), 0, 1, 0), Image.BICUBIC).convert("RGBA")
        fit = min((NUMBER_CELL[0] - 4) / art.width, (NUMBER_CELL[1] - 4) / art.height)
        return art.convert("RGBa").resize((round(art.width * fit), round(art.height * fit)), Image.LANCZOS).convert("RGBA")

    # ---- wheels ---------------------------------------------------------

    def _rim(self) -> Image.Image:
        """The rear wheel's face, straight from the picture and made round."""
        cx, cy, rx, ry = 1631.5, 286, 87.5, 86
        rim = self.picture.convert("RGB").resize((RIM_SIZE, RIM_SIZE), Image.LANCZOS, box=(cx - rx, cy - ry, cx + rx, cy + ry))
        if self.ring:
            big = rim.resize((RIM_SIZE * 4, RIM_SIZE * 4), Image.LANCZOS)
            edge = RIM_SIZE * 4 * 0.055
            ImageDraw.Draw(big).ellipse((edge, edge, big.width - edge, big.height - edge), outline=hexed(self.ring), width=round(RIM_SIZE * 4 * 0.06))
            rim = big.resize(rim.size, Image.LANCZOS)
        return rim

    @staticmethod
    def _spin(rim: Image.Image, wide: int) -> np.ndarray:
        """What a wheel face blurs to at speed: its colour at each radius."""
        c = (np.asarray(rim, dtype=np.float32) / 255) ** 2.2
        half = rim.width / 2
        yy, xx = np.mgrid[0 : rim.width, 0 : rim.width] - half + 0.5
        r = np.hypot(xx, yy) / half
        out = np.zeros((wide, 3), np.float32)
        for i in range(wide):
            ring = np.abs(r - (i + 0.5) / wide) < 1.2 / wide
            out[i] = c[ring].mean(0)
        return (np.clip(out, 0, 1) ** (1 / 2.2) * 255).astype(np.uint8)

    # ---- all of it ------------------------------------------------------

    def sheet(self, tyre: Image.Image) -> Image.Image:
        out = Image.new("RGBA", (WIDTH, HEIGHT), (0, 0, 0, 255))
        for i, side in enumerate(self.sides):
            out.paste(side.resize((LONG, TALL), Image.LANCZOS), (0, i * TALL))
        top = self.top.convert("RGBa").resize((LONG, round(TOP_HALF * 2 * SCALE)), Image.LANCZOS).convert("RGBA")
        out.paste(top, (0, TOP_AT))
        out.paste(self.wing.resize((self.wing.width // 2, self.wing.height // 2), Image.LANCZOS), (0, WING_AT))
        for i, flap in enumerate(self.flaps):
            small = flap.resize((flap.width // 2, flap.height // 2), Image.LANCZOS)
            out.paste(small, (FLAP_AT[0], FLAP_AT[1] + i * small.height))
        out.paste(self.blocks.resize((round((FRONT - BACK) * BLOCKS_SCALE), round((ROOF - FLOOR) * BLOCKS_SCALE)), Image.LANCZOS), BLOCKS_AT)
        rim = self._rim()
        out.paste(rim, RIM_AT)
        out.paste(Image.fromarray(np.repeat(self._spin(rim, RIM_SIZE)[None], 10, 0)), SPUN_AT)
        for i, art in enumerate(self.numbers):
            row, column = divmod(i, 2)
            x, y = NUMBERS_AT[0] + column * NUMBER_CELL[0], NUMBERS_AT[1] + row * NUMBER_CELL[1]
            out.paste((0, 0, 0, 0), (x, y, x + NUMBER_CELL[0], y + NUMBER_CELL[1]))
            out.paste(art, (x + 2, y + 2))
        for i, colour in enumerate(self.swatches.values()):
            out.paste(hexed(colour) + (255,), (SWATCH_AT[0], SWATCH_AT[1] + i * 64, SWATCH_AT[0] + 128, SWATCH_AT[1] + i * 64 + 64))
        for row, (y, tall) in HOOP_ROWS.items():
            strip = self.hoop[row].resize((HOOP_HALF * 2, tall), Image.LANCZOS)
            # Run the ends on a little, so the edge does not pick up what is next to it.
            for half, x in ((0, HOOP_MARGIN), (1, LONG - HOOP_HALF - HOOP_MARGIN)):
                piece = strip.crop((half * HOOP_HALF, 0, (half + 1) * HOOP_HALF, tall))
                spot = half * TALL + y
                out.paste(piece.resize((HOOP_HALF + 2 * HOOP_MARGIN, tall + 6)), (x - HOOP_MARGIN, spot - 3))
                out.paste(piece, (x, spot))
        plaque = Image.new("RGB", tuple(v * 4 for v in MIRROR_SIZE), hexed(self.swatches["mirror"]))
        if self.badge:
            name, colour, wide = self.badge
            self._paste(plaque, self.level(name), plaque.width / 2, plaque.height / 2, plaque.width, wide, colour)
        out.paste(plaque.resize(MIRROR_SIZE, Image.LANCZOS), MIRROR_AT)
        wall = tyre.resize((TYRE_OUT, TYRE_ROUND), Image.LANCZOS)
        out.paste(wall, TYRE_AT)
        smear = np.asarray(wall, dtype=np.float32).mean(0, keepdims=True)
        out.paste(Image.fromarray(np.repeat(smear, 10, 0).astype(np.uint8)), (SPUN_AT[0], SPUN_AT[1] + 12))
        return out


def tyre_letters(picture: Image.Image) -> Image.Image:
    """The sidewall unrolled: across is out from the rim, down is round the tyre.
    White where there is lettering, to be tinted with the compound's colour."""
    grey = np.asarray(picture.convert("L"), dtype=np.float32)
    wide, tall = TYRE_OUT * 2, TYRE_ROUND * 2
    r = 0.62 + 0.36 * (np.arange(wide) + 0.5) / wide
    a = 2 * np.pi * (np.arange(tall) + 0.5) / tall
    rr, aa = np.meshgrid(r, a)
    # The rear wheel: centre and outer edge measured on the picture.
    x = 1630 + rr * 141 * np.cos(aa)
    y = 286 - rr * 139 * np.sin(aa)
    flat = map_coordinates(grey, [y, x], order=3)
    # The rubber's own shine is broad; the letters are not.
    ink = np.clip((flat - 118) / 60, 0, 1)
    ink = np.clip((gaussian_filter(ink, 1.0) - 0.3) / 0.4, 0, 1)
    return Image.fromarray((ink * 255).astype(np.uint8), "L").convert("RGB")
