"""What the map gets wrong, or does not say, about the places everybody knows.

OpenStreetMap has the Hotel de Paris at two storeys and the Casino as a flat
slab. These are corrections to it, building by building, and the few things a
circuit puts up for its weekend that nobody maps: the stands and the pits.

Buildings are found by the name on the map or, for those without one, by a point
inside them: metres east and north of the payload's origin. Heights and colours
are from photographs, to the nearest storey. Where the stands go follows the
event's own seating plan, to the nearest few metres.
"""

from __future__ import annotations

import math

COPPER, SLATE, ZINC, CREAM, IVORY = "#66806f", "#5d6469", "#a9aaa4", "#ead9b4", "#f1e8d6"


def _along(at: tuple[float, float], turn: float):
    """Local to map: metres along a front, and metres back from it."""
    c, s = math.cos(math.radians(turn)), math.sin(math.radians(turn))

    def place(along: float, back: float) -> tuple[float, float]:
        return round(at[0] + c * along + s * back, 1), round(at[1] + s * along - c * back, 1)

    return place


def _casino() -> list[tuple]:
    """Garnier's front on the square, with its pair of towers, and his opera
    house behind it with another pair looking out to sea."""
    turn = 56.3
    at = _along((215.0, 220.5), turn)
    out: list[tuple] = []

    def tower(along: float, back: float, wide: float, tall: float) -> None:
        e, n = at(along, back)
        out.extend([
            ("box", e, n, -1.0, wide, wide, tall, turn, CREAM, COPPER),
            ("box", e, n, tall - 1.0, wide + 1.0, wide + 1.0, 0.6, turn, IVORY, COPPER),
            ("box", e, n, tall - 0.4, wide * 0.72, wide * 0.72, 3.4, turn, CREAM, COPPER),
            ("dome", e, n, tall + 3.0, wide * 0.78, wide * 0.78, wide * 0.62, turn, COPPER, COPPER),
            ("spire", e, n, tall + 3.0 + wide * 0.55, 0.9, 0.9, 3.2, turn, COPPER, COPPER),
        ])

    for side in (-1, 1):
        tower(side * 10.5, 4.0, 5.4, 9.0)
    e, n = at(0, 3.0)
    out.append(("box", e, n, 0.0, 15.0, 4.0, 4.6, turn, IVORY, COPPER))
    e, n = at(0, 24.0)
    out.append(("drum", e, n, 0.0, 17.0, 17.0, 3.0, turn, CREAM, COPPER))
    out.append(("dome", e, n, 3.0, 17.4, 17.4, 5.2, turn, COPPER, COPPER))
    e, n = at(4, 62.0)
    out.append(("box", e, n, 0.0, 26.0, 30.0, 5.0, turn, CREAM, COPPER))
    out.append(("dome", e, n, 5.0, 25.0, 29.0, 5.5, turn, COPPER, COPPER))
    for side in (-1, 1):
        tower(4 + side * 13.0, 80.0, 5.0, 8.0)
    return out


def _palace() -> list[tuple]:
    stone, tile = "#e9cfa0", "#a9603c"
    out: list[tuple] = []
    for e, n, wide, tall in ((-372, -652, 9, 9), (-398, -622, 8, 7), (-440, -640, 10, 8), (-418, -668, 8, 6)):
        out.append(("box", e, n, 0.0, wide, wide, tall, 38, stone, tile))
        # Battlements.
        for a in (-1, 0, 1):
            for b in (-1, 1):
                x, y = _along((e, n), 38)(a * wide * 0.38, b * wide * 0.44)
                out.append(("box", x, y, tall, wide * 0.18, 0.8, 1.3, 38, stone, stone))
    return out


#: Name or place, then what to believe instead. `h` metres, `style` and `roof` as
#: the map script has them, `wall` and `top` colours, `crown` what stands on it.
#: `uphill` is for a front door at the top of a slope: the height is from there.
BUILDINGS: dict[str, list[tuple[str | tuple[float, float], dict]]] = {
    "monaco": [
        ((162, 185), {"h": 27.0, "style": "belle", "roof": "mansard", "wall": IVORY, "top": SLATE, "crown": [
            ("dome", 174.0, 151.0, 0.0, 19.0, 19.0, 9.0, 0, SLATE, SLATE), ("dome", 137.0, 234.0, 2.0, 9.0, 9.0, 6.5, 0, SLATE, SLATE)], "uphill": True}),
        ((128, 195), {"h": 24.0, "style": "belle", "wall": IVORY}),
        ((261, 232), {"h": 15.0, "style": "belle", "wall": CREAM, "top": ZINC, "crown": _casino(), "uphill": True}),
        ((217, 310), {"h": 9.0, "style": "belle", "roof": "mansard", "wall": IVORY, "top": ZINC, "uphill": True}),
        ((40, 113), {"h": 24.0, "style": "belle", "roof": "mansard", "wall": IVORY, "top": SLATE}),
        ((23, 112), {"h": 24.0, "style": "belle", "roof": "mansard", "wall": IVORY, "top": SLATE}),
        ("Belle Epoque", {"h": 22.0, "style": "belle", "roof": "mansard", "wall": CREAM, "top": SLATE}),
        ((86, 122), {"h": 21.0, "style": "belle", "wall": IVORY}),
        ("Palais de la Scala", {"h": 21.0, "style": "belle", "wall": IVORY}),
        ((48, 49), {"h": 9.0, "style": "belle", "wall": CREAM}),
        ((131, 52), {"h": 10.0, "style": "belle", "wall": IVORY}),
        ("Centre Cardio Thoracique de Monaco", {"h": 22.0, "style": "flats", "wall": IVORY}),
        ("Le Castellara", {"h": 18.0, "style": "flats"}), ("Le Portobello", {"h": 18.0, "style": "flats"}), ("Quai Kennedy", {"h": 9.0}),
        ("Yacht Club de Monaco", {"h": 15.0, "style": "decks", "wall": "#f4f3ef", "top": "#c9b48c"}),
        ((372, 270), {"h": 21.0, "style": "flats", "wall": "#eadfca"}),
        ("Monte Carlo Star", {"h": 17.0, "style": "flats", "wall": "#eee3cf"}),
        ("Neuehouse", {"h": 9.0}),
        ((-170, -511), {"h": 7.5, "style": "flats", "wall": "#e6c7a0", "top": "#a9603c"}),
        ("Salle d'Exposition", {"h": 9.0, "style": "belle", "wall": "#e8dcc2"}),
        ("Chapelle Sainte-Dévote", {"h": 11.0, "style": "stone", "wall": "#efe3c4", "top": "#a9603c"}),
        ("Palais princier de Monaco", {"h": 13.0, "style": "stone", "wall": "#e9cfa0", "top": "#a9603c", "crown": _palace()}),
        ("Cathédrale Notre-Dame-Immaculée", {"h": 21.0, "style": "stone", "wall": "#efeade", "top": "#b9b4a6", "crown": [
            ("box", -214.0, -735.0, 0.0, 6.0, 6.0, 8.0, 20, "#efeade", "#b9b4a6"), ("box", -199.0, -741.0, 0.0, 6.0, 6.0, 8.0, 20, "#efeade", "#b9b4a6"),
            ("dome", -207.0, -755.0, 0.0, 13.0, 13.0, 8.0, 0, "#c9c4b6", "#c9c4b6")]}),
        ("Musée Océanographique", {"h": 27.0, "style": "stone", "wall": "#e4dcc6"}),
        ("Sûreté Publique de Monaco", {"h": 19.0, "style": "flats"}), ("Ecole de la Condamine", {"h": 14.0, "style": "flats"}),
        ("La Frégate", {"h": 19.0, "style": "flats"}), ("Ministère d'État", {"h": 13.0, "style": "belle", "wall": CREAM}),
    ],
}

#: Put up for the weekend: from and to, metres round the lap; side of the road, 1
#: for right; how deep and how high, metres; and how far behind the barrier.
STANDS: dict[str, list[tuple[float, float, int, float, float, float]]] = {
    # K looks over the harbour before the pool; O and N stand round the pool; T
    # faces the pits' exit road and looks down to Rascasse.
    "monaco": [
        (2352, 2482, 1, 15.0, 11.5, 2.5), (2570, 2636, 1, 4.6, 4.2, 0.9), (2706, 2752, 1, 10.0, 7.5, 2.5), (2768, 2856, 1, 13.0, 10.5, 2.5),
        (92, 146, 1, 11.0, 8.0, 3.0),
    ],
}

#: Barriers that stand right by the road: how far off, metres, and the stretches
#: where there is room to run on, as from, to, side and how far. The map knows the
#: streets here, not where the steel goes up for one week in May.
WALLS: dict[str, tuple[float, list[tuple[float, float, int, float]]]] = {
    # Sainte-Devote, Mirabeau, the escape road at the chicane, and Rascasse.
    "monaco": (1.7, [(150, 212, -1, 7.0), (1084, 1122, -1, 5.0), (2022, 2070, 1, 9.0), (2868, 2900, -1, 4.0)]),
}

#: The pit building: from, to, side, metres behind the barrier, depth and height.
PITS: dict[str, tuple[float, float, int, float, float, float]] = {"monaco": (3118, 3296, 1, 9.0, 11.0, 10.5)}
