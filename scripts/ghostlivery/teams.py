"""The 2026 liveries. Points and boxes are pixels on each car's side view."""

from __future__ import annotations

from .sheet import Livery

BLACK = "#0b0c0e"
WHITE = "#f1f1ee"


#: Where the hoop over the driver stops being its own colour and joins the car.
JOIN = 0.575


def halo(car: Livery, colour: str, body: str | None = None) -> None:
    car.shape(colour, [(650, 164), (650, 80), (935, 80), (935, 128), (912, 122), (896, 140), (888, 164)])
    car.hoop_paint(colour)
    if body:
        car.hoop_paint(body, JOIN, 0.9)


def hoop_words(car: Livery, *words: tuple[str, str, str, float, float]) -> None:
    """Each is what it says, a typeface, a colour, how far back and how wide.
    The first is also on the side the onboard camera looks at."""
    for i, (text, font, colour, back, wide) in enumerate(words):
        car.write(f"hoop-{i}", text, font, colour)
        car.hoop_logo(f"hoop-{i}", back, wide)
        if i == 0:
            car.hoop_logo("hoop-0", 0, min(0.24, wide * 1.6, 0.042 * car.decals["hoop-0"].wide / car.decals["hoop-0"].tall), row="top", up=0.44)


def mclaren(car: Livery) -> None:
    papaya, teal, navy = "#ff7a10", "#0d6478", "#14104f"
    car.shape(papaya, [(490, 233), (545, 233), (575, 205), (722, 205), (728, 197), (800, 199), (1062, 199), (1120, 152), (1175, 114),
                       (1188, 95), (1018, 95), (925, 95), (400, 95), (400, 240)])
    car.shape(papaya, [(270, 95), (420, 95), (420, 238), (270, 258), (195, 284), (110, 300), (60, 300), (60, 95)], "blocks")
    car.shape(teal, [(1000, 20), (1250, 20), (1236, 49), (1207, 68), (1187, 95), (1085, 88), (1000, 95)])
    car.shape(papaya, [(796, 199), (981, 208), (917, 270), (796, 244)])
    car.shape(papaya, [(1527, 104), (1495, 148), (1382, 254), (1303, 313), (1480, 302), (1625, 296), (1625, 104)])
    car.shape(navy, [(545, 233), (577, 205), (768, 205), (762, 235), (700, 236)])
    car.shape(papaya, [(1640, 30), (1900, 30), (1893, 110), (1885, 143), (1790, 147), (1715, 160), (1640, 150)], "side")
    car.shape(papaya, [(20, 344), (50, 300), (100, 278), (150, 262), (226, 262), (246, 366), (215, 361), (120, 357), (33, 344)], "side")
    car.shape("#b4b5b3", [(18, 344), (33, 344), (120, 357), (215, 361), (215, 380), (18, 380)], "side")
    halo(car, BLACK, papaya)
    hoop_words(car, ("okta", "arialbd.ttf", WHITE, 0.46, 0.08), ("IRON MOUNTAIN", "arialbd.ttf", WHITE, 0.305, 0.14), ("ECOLAB", "arialbd.ttf", WHITE, 0.13, 0.07))

    car.logo("allwyn", (1052, 44, 1188, 92), WHITE, lean=2)
    car.logo("gemini-star", (1194, 88, 1258, 142), level=(110, 180), place=False)
    car.logo("gemini", (1192, 86, 1454, 170), lean=6.5, level=(125, 190))
    car.logo("cisco", (928, 128, 1042, 190), "#101012", lean=2)
    car.logo("richard-mille", (570, 180, 696, 196), "#1a1310")
    car.logo("dp-world", (560, 206, 722, 235), level=(135, 200))
    car.logo("velo", (820, 208, 938, 250), "#101a24")
    car.logo("okx", (980, 220, 1138, 292), WHITE, lean=6)
    car.logo("mastercard", (1160, 250, 1246, 310), level=(110, 180))
    car.logo("dell", (1466, 164, 1516, 210), "#22120a", place=False)
    car.logo("dropbox", (1698, 96, 1882, 138), "#101012", lean=-1)
    car.logo("groq", (1728, 172, 1846, 212), WHITE)
    car.logo("workday", (124, 298, 220, 346), "#17120f")
    car.logo("speedmark", (638, 286, 722, 342), papaya, flips=True)
    car.logo("okta", (864, 106, 906, 128), WHITE, lean=6)
    car.write("dell-word", "DELL", "ariblk.ttf")
    car.side_stamp("dell-word", (1478, 190), 62, "#17120f")

    car.top_shape(BLACK, [(2.7, 0), (2.7, 0.2), (2.36, 0.2), (2.36, 0.06), (2.4, 0)])
    car.top_logo("speedmark", 2.5, 0.06)
    car.top_logo("gemini-star", 2.43, 0.075)
    for name, z, wide in (("workday", 2.27, 0.17), ("dropbox", 2.16, 0.2), ("cisco", 2.04, 0.17), ("dell-word", 1.92, 0.18)):
        car.top_logo(name, z, wide, 0, "#17120f")
    car.wing_shape(papaya, [(2.46, 0.3), (2.46, 0.95), (2.0, 0.95), (2.0, 0.7), (2.3, 0.55)])
    car.wing_logo("mastercard", 2.3, 0.42, 0.2)
    car.flap(papaya, "okx", 0.56, "#101012", squash=0.8)
    car.swatches["mirror"] = teal
    car.driver(81, ("swirl", "#1c7fc4", "#f2c21a", "#101114"), "ariblk.ttf", "#17120f", top=(1.78, 0.12))
    car.driver(1, ("squiggle", "#d0ee1c", "#12130f", "#12130f"), "ariblk.ttf", "#17120f", top=(1.78, 0.12))
    car.badge = ("allwyn", WHITE, 0.7)


def mercedes(car: Livery) -> None:
    silver, teal, slash = "#84888b", "#12c4b0", "#8c8f92"
    car.shape(silver, [(270, 95), (490, 95), (700, 160), (722, 168), (718, 215), (680, 245), (600, 250), (490, 246), (270, 262)])
    car.shape(BLACK, [(270, 228), (470, 197), (540, 186), (716, 180), (704, 190), (655, 212), (470, 211), (270, 248)])
    car.shape(teal, [(270, 232), (470, 200), (540, 190), (697, 186), (652, 206), (470, 207), (270, 243)])
    car.shape(silver, [(270, 95), (270, 262), (195, 285), (60, 322), (60, 95)], "blocks")
    car.shape(teal, [(270, 252), (270, 264), (195, 291), (60, 328), (60, 320), (195, 281)], "blocks")
    car.shape(slash, [(850, 187), (935, 187), (1002, 195), (1082, 228), (1000, 219), (905, 200)])
    car.shape(slash, [(1025, 187), (1110, 187), (1155, 212), (1197, 240), (1155, 235), (1100, 228), (1065, 214)])
    car.shape(slash, [(1134, 187), (1200, 187), (1240, 218), (1284, 250), (1247, 247), (1215, 230), (1175, 208)])
    car.shape("#c9ccce", [(1222, 187), (1270, 187), (1305, 224), (1345, 265), (1320, 260), (1292, 243), (1255, 213)])
    car.shape("#d9dbdc", [(1285, 187), (1320, 187), (1354, 232), (1396, 275), (1375, 271), (1345, 246), (1310, 210)])
    car.shape(teal, [(832, 189), (900, 190), (925, 203), (1000, 219), (1120, 237), (1300, 266), (1442, 296), (1300, 276),
                     (1120, 262), (1002, 253), (925, 246), (892, 228), (866, 204)])
    halo(car, BLACK)
    hoop_words(car, ("CROWDSTRIKE", "ariblk.ttf", WHITE, 0.25, 0.18), ("AMD", "arialbd.ttf", WHITE, 0.52, 0.075))

    car.logo("microsoft", (1040, 42, 1208, 84), lean=2, level=(110, 180))
    car.logo("solera", (1134, 94, 1256, 120), WHITE, level=(120, 190))
    car.logo("teamviewer", (976, 140, 1208, 180), WHITE, level=(130, 200))
    car.logo("stars", (1262, 86, 1460, 252), "#c4c8ca", level=(125, 185), specks=5)
    car.logo("star", (1466, 158, 1516, 204), "#c4c8ca", level=(125, 185))
    car.logo("petronas", (880, 240, 1278, 312), WHITE, lean=5, level=(110, 175))
    car.logo("amg", (532, 224, 658, 244), "#101113", level=(85, 45))
    car.logo("signify", (666, 300, 798, 340), WHITE, level=(150, 215))
    car.logo("snapdragon", (1678, 82, 1894, 134), WHITE, level=(130, 200))
    car.logo("crowdstrike", (1716, 146, 1870, 172), "#b9bcbe", lean=-1, level=(110, 170))
    car.logo("iwc", (146, 292, 218, 330), "#c9ccce", level=(120, 180))
    car.logo("microsoft-front", (52, 320, 174, 358), level=(90, 135))
    car.logo("crowdstrike-halo", (780, 98, 848, 122), WHITE, lean=6, level=(90, 150))

    for name, z, wide in (("signify", 2.36, 0.12), ("iwc", 2.24, 0.1), ("solera", 2.12, 0.17), ("crowdstrike", 2.02, 0.18)):
        car.top_logo(name, z, wide, 0, "#15171a")
    car.top_logo("star", 1.93, 0.11, 0, teal)
    car.wing_logo("petronas", 2.32, 0.5, 0.44)
    car.flap(BLACK, "petronas", 0.84, squash=1.0)
    car.satin = 0.35
    for number, helmet in ((63, ("plain", "#19b3c2", "#0c1416", "#e8f2f2")), (12, ("cap", "#2b4fc0", "#f1f1ee", "#e8642a"))):
        car.driver(number, helmet, "ariblk.ttf", BLACK, edge="#0fa598", side=(1488, 113, 43), top=(1.8, 0.12), top_ink="#15171a")
    car.badge = ("petronas", WHITE, 0.86)


def ferrari(car: Livery) -> None:
    red, white = "#d30f1b", "#eceae7"
    car.shape(red, [(270, 90), (1575, 90), (1575, 225), (1485, 237), (1450, 262), (1425, 287), (1377, 327), (1340, 331), (1110, 314),
                    (920, 303), (860, 292), (830, 272), (803, 232), (800, 204), (722, 202), (718, 214), (470, 208), (270, 236)])
    car.shape(red, [(1390, 10), (1575, 10), (1575, 95), (1390, 95)])
    car.shape(red, [(270, 90), (270, 268), (195, 306), (100, 330), (50, 340), (50, 90)], "blocks")
    car.shape(white, [(893, 168), (912, 118), (925, 105), (1005, 105), (1005, 10), (1398, 10), (1398, 109), (1346, 108), (1331, 118),
                      (1291, 171), (1259, 197), (1222, 204), (1145, 198), (920, 171)])
    car.stripe(red, [(888, 163), (920, 164), (1145, 191), (1221, 197), (1252, 190), (1284, 164), (1322, 112), (1342, 101), (1373, 101), (1374, 10)], 4.5)
    car.stripe(white, [(640, 170), (760, 167), (900, 169)], 2.5)
    halo(car, BLACK, white)
    hoop_words(car, ("DXC", "bahnschrift.ttf", WHITE, 0.31, 0.105), ("hp", "arialbi.ttf", "#2a66d8", 0.0, 0.035))
    for colour, x in (("#0c8a45", 62), (white, 106), (red, 150)):
        car.shape(colour, [(x, 352), (x + 44, 354), (x + 44, 362), (x, 360)], "side")

    car.logo("richard-mille", (550, 184, 666, 204), WHITE)
    car.logo("shield", (674, 181, 700, 210))
    car.logo("omr", (564, 216, 640, 256), "#a3a6a8", level=(80, 130))
    car.logo("puma", (814, 206, 862, 250), WHITE, flips=True)
    car.logo("shell", (884, 192, 990, 294), lean=1)
    car.logo("zyn", (940, 134, 1002, 170), "#101012")
    car.logo("zcg", (1040, 60, 1102, 92), "#1d1e20")
    car.logo("ibm", (1030, 130, 1096, 162), "#8f9296", lean=2)
    car.logo("hp", (1122, 57, 1234, 165), soft=0.3)
    car.logo("ceva", (1040, 242, 1200, 296), WHITE, lean=1.5)
    car.logo("v-power", (1706, 70, 1880, 112), level=(110, 175))
    car.logo("peroni", (1720, 124, 1848, 182), "#a3a6a8", level=(95, 150))
    car.logo("unicredit-front", (66, 312, 206, 354), level=(90, 150))
    car.side_stamp("unicredit-front", (1432, 195), 164)
    car.logo("ambipar", (634, 294, 774, 338), WHITE, level=(170, 220))
    car.logo("dxc", (812, 98, 852, 114), WHITE, lean=5, level=(120, 180))

    car.top_shape(white, [(1.0, 0), (1.0, 0.1), (0.93, 0.18), (0.7, 0.3), (0.2, 0.36), (0.2, 0)])
    car.top_shape("#e8c81e", [(2.57, 0), (2.57, 0.012), (2.53, 0.012), (2.53, 0)])
    for name, z, wide, ink in (("ceva", 2.36, 0.12, WHITE), ("unicredit-front", 2.24, 0.17, None), ("ibm", 2.13, 0.14, WHITE), ("shell", 1.98, 0.14, None),
                               ("zyn", 1.58, 0.17, WHITE)):
        car.top_logo(name, z, wide, 0, ink)
    car.wing_logo("hp", 2.32, 0.42, 0.13)
    car.flap(BLACK, "hp", 0.13, shift=0.36)
    car.swatches["mirror"] = red
    car.satin = 0.45
    for number, helmet in ((16, ("cap", "#d5141f", "#f2f2f0", "#d5141f")), (44, ("plain", "#f2cf12", "#2a2410", "#2a2410"))):
        car.driver(number, helmet, "ariblk.ttf", WHITE, slant=0.2, side=(1487, 116, 50), top=(1.78, 0.12))


BULL = {"#f6cf5a": "#ffc20e", "#d9a13a": "#ffc20e", "#d8171c": "#d50f2a", "#a80f14": "#d50f2a", "#f4f1ee": "#f4f2ee"}
BULL_AT = [(1012, 38), (1135, 42), (1262, 64), (1338, 92), (1446, 142), (1440, 162), (1395, 157), (1300, 130), (1252, 106),
           (1238, 104), (1192, 138), (1125, 146), (1060, 141), (985, 130), (985, 114), (1012, 104)]
FIN = [(1125, 10), (1545, 10), (1560, 172), (1470, 146), (1400, 118), (1330, 90), (1250, 62), (1125, 45)]


def red_bull(car: Livery) -> None:
    navy, white = "#0c1450", "#f3f2ef"
    car.shape(navy, [(270, 95), (890, 95), (890, 165), (900, 118), (1000, 118), (1190, 118), (1240, 80), (1480, 140), (1575, 165),
                     (1575, 225), (1450, 243), (1400, 262), (1310, 304), (1060, 294), (920, 284), (832, 283), (803, 262), (800, 218),
                     (725, 215), (723, 225), (470, 228), (270, 250)])
    car.shape("#d50f2a", [(1085, 5), (1135, 5), (1135, 45), (1262, 66), (1338, 94), (1250, 92), (1085, 80)])
    car.shape("#ffc20e", [(990, 5), (1090, 5), (1085, 70), (1060, 112), (1000, 128), (985, 128), (985, 114), (1000, 110)])
    car.shape(BLACK, FIN)
    car.shape(navy, [(1640, 20), (1910, 20), (1893, 128), (1760, 134), (1640, 136)], "side")
    car.shape(navy, [(20, 344), (50, 300), (100, 278), (150, 262), (226, 262), (246, 366), (215, 361), (120, 357), (33, 344)], "side")
    car.shape("#8f9193", [(18, 344), (33, 344), (120, 357), (215, 361), (215, 380), (18, 380)], "side")
    car.shape(navy, [(150, 95), (270, 95), (270, 300), (190, 320), (150, 320)], "blocks")
    car.shape("#ffc20e", [(40, 95), (196, 95), (206, 300), (140, 325), (40, 345)], "blocks")
    halo(car, BLACK, navy)
    hoop_words(car, ("DAMAC", "arialbd.ttf", WHITE, 0.17, 0.1), ("VISA", "arialbi.ttf", WHITE, 0.41, 0.06))
    car.art("bull", BULL_AT, {**BULL, "#1b2a78": None, "#0a0f3a": None, "#4a5f9a": None}, flips=True)
    car.art("bull-head", [(1056, 40), (1130, 44), (1262, 64), (1240, 100), (1190, 128), (1056, 136)],
            {**BULL, "#1b2a78": None, "#0a0f3a": None}, flips=True, place=False)
    car.side_stamp("bull-head", (218, 280), 86, on="blocks")

    car.logo("carlyle", (550, 188, 670, 214), "#dfe0e4", level=(110, 170))
    car.logo("1password", (568, 225, 668, 249), "#e6e6e6", level=(140, 200))
    car.logo("hard-rock", (672, 226, 722, 248), "#cfd0d2", level=(120, 180))
    car.logo("rokt", (944, 132, 1064, 182), white, lean=2, level=(120, 180))
    car.logo("oracle", (866, 224, 1240, 306), white, lean=5, level=(135, 190))
    car.logo("red-bull", (1106, 148, 1370, 236), lean=1.5, level=(172, 205))
    car.logo("ford", (1424, 156, 1524, 198), white, level=(135, 190), of="Racing_Bulls")
    car.write("racing", "RACING", "arialbd.ttf")
    car.side_stamp("racing", (1472, 216), 76)
    car.logo("mobil-1", (1700, 68, 1884, 118), level=(175, 215))
    car.logo("heineken", (1730, 130, 1848, 192), "#a9acae", level=(100, 150))
    car.logo("mobil", (130, 282, 218, 318), level=(175, 215))
    car.logo("hexagon", (1022, 320, 1082, 340), "#b9bbbd", level=(100, 150))
    car.logo("siemens", (1092, 316, 1186, 336), "#b9bbbd", level=(110, 160))

    car.top_logo("oracle", 1.52, 0.2)
    car.top_logo("rokt", 1.4, 0.14)
    car.wing_logo("red-bull", 2.322, 0.5, 0.38)
    car.flap(navy, "oracle", 0.78)
    car.satin = 0.75
    for number, helmet in ((3, ("lion", "#f0efec", "#25357f", "#cf1a26")), (6, ("swirl", "#2f9fd6", "#f0f0f0", "#14204e")), (30, ("shards", "#f1f0ec", "#e2572a", "#1c2c6c"))):
        car.driver(number, helmet, "ariblk.ttf", "#d50f2a", slant=0.12, edge=white, side=(1487, 114, 46), top=(1.76, 0.13))


def racing_bulls(car: Livery) -> None:
    white, blue = "#eef0f1", "#1740b5"
    car.shape(white, [(270, 90), (1500, 90), (1500, 142), (1440, 140), (1350, 175), (1260, 215), (1160, 220), (1260, 232), (1332, 268),
                      (1360, 310), (1368, 352), (1150, 354), (1000, 322), (905, 297), (870, 262), (850, 225), (825, 200), (800, 197),
                      (725, 200), (723, 226), (470, 229), (270, 250)])
    car.shape(blue, [(725, 198), (800, 196), (826, 201), (850, 225), (870, 262), (905, 297), (1000, 322), (1090, 345), (1150, 356),
                     (1000, 360), (930, 368), (830, 345), (800, 300), (775, 275), (800, 250), (800, 216), (725, 208)])
    car.shape(blue, [(1160, 219), (1260, 215), (1350, 175), (1440, 139), (1545, 165), (1575, 165), (1575, 300), (1480, 340), (1380, 356),
                     (1368, 350), (1360, 310), (1332, 268), (1262, 233)])
    car.shape(blue, [(470, 197), (516, 192), (537, 228), (470, 229)])
    car.shape("#d50f2a", [(1085, 5), (1135, 5), (1135, 45), (1262, 66), (1338, 94), (1250, 92), (1085, 80)])
    car.shape("#ffc20e", [(990, 5), (1090, 5), (1085, 70), (1060, 112), (1000, 128), (985, 128), (985, 114), (1000, 110)])
    car.shape(BLACK, FIN)
    car.shape(white, [(20, 344), (50, 300), (100, 278), (150, 262), (226, 262), (246, 366), (215, 361), (120, 357), (33, 344)], "side")
    car.shape(blue, [(100, 288), (150, 266), (226, 262), (228, 285)], "side")
    car.shape(blue, [(44, 312), (62, 304), (67, 330), (86, 346), (180, 358), (120, 357), (40, 346)], "side")
    car.shape("#a2a4a6", [(18, 344), (33, 344), (120, 357), (215, 361), (215, 380), (18, 380)], "side")
    car.shape(white, [(190, 95), (270, 95), (270, 270), (190, 296)], "blocks")
    car.shape(blue, [(270, 262), (270, 300), (190, 322), (190, 290)], "blocks")
    car.shape("#ffc20e", [(40, 95), (196, 95), (206, 300), (140, 325), (40, 345)], "blocks")
    halo(car, BLACK, white)
    hoop_words(car, ("XM TRADING", "arialbi.ttf", WHITE, 0.24, 0.17), ("Red Bull", "ariblk.ttf", WHITE, 0.0, 0.13))
    car.art("bull", BULL_AT, {**BULL, "#0a0b0d": BLACK}, flips=True)
    car.art("bull-head", [(1056, 40), (1130, 44), (1262, 64), (1240, 100), (1190, 128), (1056, 136)], BULL, flips=True, place=False)
    car.side_stamp("bull-head", (212, 276), 84, on="blocks")

    car.logo("hugo", (570, 180, 666, 210), "#b5121b", level=(140, 80))
    car.logo("octave", (630, 298, 724, 320), "#f1f1ee", level=(150, 210))
    car.logo("yugo", (732, 280, 786, 332), level=(140, 200))
    car.logo("cash-app", (932, 134, 1062, 176), lean=2)
    car.logo("cash-app-front", (92, 318, 218, 352), "#101214", level=(140, 80))
    car.logo("red-bull", (1163, 131, 1348, 181), "#d3132b", lean=0.5, level=(150, 100))
    car.logo("visa", (922, 204, 1214, 338), "#1a43b0", lean=8, level=(135, 85))
    car.logo("ford", (1424, 156, 1524, 198), "#f1f1ee", level=(135, 190))
    car.write("racing", "RACING", "arialbd.ttf")
    car.side_stamp("racing", (1472, 201), 84)
    car.logo("rb", (1744, 64, 1844, 178), "#f1f1ee", level=(120, 185))
    car.logo("hugo-rear", (1750, 184, 1822, 206), "#f1f1ee", level=(120, 185))

    car.top_logo("hugo", 1.9, 0.18)
    car.top_logo("cash-app-front", 1.62, 0.22)
    car.wing_shape(white, [(2.56, 0.14), (2.52, 0.95), (2.2, 0.95), (2.28, 0.14)])
    car.wing_logo("red-bull", 2.33, 0.46, 0.34)
    car.write("tudor", "TUDOR", "timesbd.ttf", "#17130f")
    car.flap(white, "tudor", 0.72, squash=0.8)
    car.satin = 0.3
    for number, helmet in ((41, ("swirl", "#f0f0f0", "#e31b23", "#1c2c6c")), (30, ("shards", "#f1f0ec", "#e2572a", "#1c2c6c"))):
        car.driver(number, helmet, "ariblk.ttf", "#c4141f", slant=0.12, edge="#f3f2ef", side=(1487, 116, 48), top=(1.76, 0.12))
    car.write("hahnair", "hahnair", "arialbd.ttf")
    car.badge = ("hahnair", None, 0.7)


def williams(car: Livery) -> None:
    blue, sky, navy, white = "#1a66bd", "#36a0dc", "#10186e", "#f0f1f2"
    car.shape(blue, [(270, 90), (900, 90), (1240, 20), (1545, 20), (1575, 165), (1575, 225), (1480, 250), (1440, 284), (1265, 254),
                     (1000, 212), (905, 201), (798, 199), (722, 210), (470, 206), (270, 240)])
    car.shape(BLACK, [(1055, 20), (1262, 20), (1250, 50), (1159, 118), (1078, 118), (1055, 95)])
    car.shape("#c47a28", [(1000, 20), (1058, 20), (1058, 98), (1000, 104)])
    for x in range(1020, 1058, 6):
        car.stripe("#8f5216", [(x, 20), (x, 100)], 1.6)
    car.shape(sky, [(798, 200), (905, 202), (1000, 212), (1150, 236), (1264, 255), (1200, 272), (1090, 293), (1000, 300), (920, 300),
                    (870, 290), (835, 264), (803, 232)])
    car.stripe(BLACK, [(798, 200), (905, 202), (1000, 212), (1150, 236), (1270, 255)], 3.5)
    car.shape(white, [(1285, 256), (1440, 286), (1375, 330), (1240, 325), (1000, 305), (920, 301), (1000, 302), (1095, 296), (1200, 275)])
    car.stripe(BLACK, [(1000, 301), (1095, 294), (1200, 272), (1285, 254)], 3)
    car.shape(navy, [(1640, 20), (1910, 20), (1894, 109), (1685, 139), (1640, 146)], "side")
    car.shape(white, [(1685, 139), (1894, 109), (1891, 140), (1860, 210), (1836, 259), (1690, 259), (1640, 200), (1640, 146)], "side")
    car.shape(blue, [(270, 90), (270, 256), (195, 292), (60, 326), (60, 90)], "blocks")
    halo(car, BLACK, blue)
    hoop_words(car, ("KEEPER", "arialbd.ttf", WHITE, 0.31, 0.105), ("airia", "arialbd.ttf", WHITE, 0.13, 0.05))

    car.logo("brillio", (616, 174, 688, 210), WHITE, level=(140, 200))
    car.logo("stephens", (574, 214, 690, 248), WHITE, level=(120, 190))
    car.logo("claude-star", (904, 157, 929, 186), "#d97757")
    car.logo("claude", (929, 156, 1010, 186), WHITE, level=(130, 190))
    car.logo("kraken", (1014, 158, 1120, 184), WHITE, level=(140, 200))
    car.logo("barclays", (838, 238, 1100, 288), WHITE, level=(105, 170))
    car.logo("atlassian-mark", (1282, 86, 1362, 158), WHITE, level=(150, 205))
    car.logo("atlassian", (1184, 154, 1460, 206), WHITE, level=(150, 205))
    car.logo("wilkinson", (1444, 94, 1524, 136), WHITE, level=(130, 190))
    car.logo("duracell", (1066, 52, 1202, 88), WHITE, lean=2, level=(120, 190))
    car.logo("komatsu-rear", (1684, 58, 1884, 106), WHITE, lean=-1, level=(140, 195))
    car.side_stamp("komatsu-rear", (1300, 300), 178, navy)
    car.logo("betway", (122, 300, 220, 334), WHITE, level=(120, 185))
    car.logo("jackpot", (70, 330, 208, 354), "#c9ccce", level=(100, 160))
    car.logo("keeper", (632, 300, 780, 334), level=(110, 170))
    car.logo("keeper-halo", (802, 96, 852, 118), lean=4, level=(100, 160))

    for name, z, wide in (("atlassian-mark", 2.44, 0.07), ("komatsu-rear", 2.33, 0.13), ("barclays", 2.22, 0.18), ("kraken", 2.11, 0.17), ("duracell", 2.01, 0.18)):
        car.top_logo(name, z, wide, 0, WHITE)
    car.wing_logo("komatsu-rear", 2.32, 0.44, 0.28)
    car.flap(BLACK, "atlassian", 0.84, WHITE)
    car.swatches["mirror"] = blue
    car.satin = 0.35
    for number, helmet in ((55, ("swirl", "#2347b8", "#d8322a", "#f5c518")), (23, ("cap", "#1b3fae", "#f3f3f3", "#d8322a"))):
        car.driver(number, helmet, "ariblk.ttf", WHITE, top=(1.78, 0.13))


def aston_martin(car: Livery) -> None:
    green, lime = "#02695a", "#cbdc12"
    car.shape(green, [(270, 90), (890, 90), (1160, 20), (1545, 20), (1575, 165), (1575, 225), (1480, 252), (1440, 280), (1400, 270), (1270, 248),
                      (1180, 232), (1060, 212), (950, 209), (925, 218), (895, 244), (830, 243), (806, 216), (800, 262), (720, 262),
                      (625, 248), (500, 223), (470, 220), (270, 250)])
    car.shape(lime, [(270, 246), (470, 219), (500, 222), (625, 246), (625, 257), (500, 238), (470, 234), (270, 256)])
    car.shape(BLACK, [(725, 200), (800, 200), (806, 262), (770, 262), (725, 226)])
    car.shape(lime, [(826, 304), (870, 312), (1010, 348), (1010, 357), (920, 338), (826, 315)])
    car.shape(BLACK, [(1000, 20), (1200, 20), (1186, 48), (1150, 76), (1090, 86), (1082, 100), (1000, 100)])
    car.shape(lime, [(1000, 20), (1026, 20), (1026, 98), (1000, 104)])
    car.shape(green, [(1668, 52), (1895, 45), (1893, 110), (1862, 193), (1712, 193), (1676, 128)], "side")
    car.shape(green, [(96, 288), (150, 266), (226, 264), (240, 342), (180, 350), (130, 340), (90, 330)], "side")
    car.shape("#8f9193", [(18, 344), (33, 344), (120, 350), (60, 372), (18, 372)], "side")
    car.shape(green, [(270, 90), (270, 252), (195, 282), (60, 316), (60, 90)], "blocks")
    car.shape(lime, [(270, 250), (270, 258), (195, 288), (195, 280)], "blocks")
    halo(car, green)
    car.hoop_paint(BLACK, 0.375, 0.54)
    hoop_words(car, ("BREITLING", "arialbd.ttf", WHITE, 0.27, 0.12), ("Cognition", "arialbd.ttf", WHITE, 0.457, 0.115), ("aramco", "arialbd.ttf", WHITE, 0.1, 0.07))
    car.shape(BLACK, [(858, 100), (908, 112), (908, 126), (850, 118)])

    car.logo("pepperstone", (606, 178, 704, 204), WHITE, level=(140, 200))
    car.logo("wings", (606, 208, 708, 240), "#dfe6e3", level=(110, 165))
    car.logo("boss", (828, 206, 912, 240), WHITE, level=(140, 200))
    car.logo("coreweave", (1032, 44, 1156, 76), WHITE, level=(120, 185))
    car.logo("maaden", (1136, 64, 1290, 116), WHITE, level=(150, 205))
    car.logo("valvoline", (1138, 196, 1292, 222), level=(150, 200))
    car.logo("honda", (1302, 184, 1454, 234), WHITE, level=(150, 205))
    car.logo("aramco", (942, 206, 1176, 282), WHITE, lean=6, level=(130, 195))
    car.logo("proforce", (1188, 246, 1332, 300), WHITE, lean=7, level=(110, 170))
    car.logo("coinbase", (1690, 70, 1882, 116), WHITE, lean=-1.5, level=(140, 200))
    car.logo("servicenow", (1720, 164, 1870, 190), WHITE, lean=-1, level=(110, 165))
    car.logo("breitling", (798, 98, 850, 118), WHITE, lean=5, level=(120, 180))
    car.write("cohere", "cohere")
    car.side_stamp("cohere", (985, 158), 78)
    car.write("cognizant", "cognizant")
    car.side_stamp("cognizant", (1472, 116), 84)
    car.side_stamp("cognizant", (716, 318), 106)
    car.write("glenfiddich", "GLENFIDDICH", "arialbd.ttf")
    car.side_stamp("glenfiddich", (146, 358), 118)

    for name, z, wide in (("wings", 2.44, 0.12), ("cognizant", 2.33, 0.16), ("coinbase", 2.22, 0.18), ("servicenow", 2.11, 0.19), ("aramco", 1.98, 0.2)):
        car.top_logo(name, z, wide, 0, WHITE)
    car.wing_logo("cognizant", 2.32, 0.46, 0.3)
    car.flap(BLACK, "aramco", 0.7, WHITE, squash=0.8)
    car.swatches["mirror"] = green
    car.satin = 0.45
    car.driver(14, ("swirl", "#2c74c9", "#f2c81c", "#0d6b52"), "ariblk.ttf", lime, top=(1.76, 0.13))
    car.badge = ("boss", WHITE, 0.6)


def alpine(car: Livery) -> None:
    blue, pink = "#1059b8", "#f277b8"
    car.shape(blue, [(270, 90), (890, 90), (1000, 20), (1125, 20), (1125, 45), (1250, 62), (1400, 114), (1226, 222), (1340, 253), (1374, 268),
                     (1386, 290), (1386, 316), (1370, 330), (1200, 328), (1000, 322), (905, 305), (850, 285), (822, 255), (803, 226),
                     (800, 262), (690, 246), (470, 240), (270, 264)])
    car.shape(BLACK, [(1125, 10), (1545, 10), (1560, 172), (1505, 156), (1395, 113), (1330, 90), (1250, 62), (1125, 45)])
    car.stripe(BLACK, [(880, 194), (1000, 199), (1100, 211), (1226, 223)], 4)
    car.shape(BLACK, [(725, 200), (800, 198), (806, 250), (770, 262), (725, 228)])
    car.shape(pink, [(37, 340), (50, 303), (100, 280), (148, 270), (222, 270), (241, 361), (205, 358), (110, 352)], "side")
    car.shape("#8f9193", [(18, 344), (33, 344), (120, 356), (215, 361), (215, 380), (18, 380)], "side")
    car.shape(pink, [(1674, 62), (1690, 54), (1888, 50), (1893, 110), (1884, 134), (1868, 143), (1790, 150), (1700, 159), (1682, 130)], "side")
    car.shape(blue, [(270, 90), (270, 262), (195, 288), (60, 322), (60, 90)], "blocks")
    halo(car, pink, blue)
    car.hoop_paint(BLACK, 0.535, JOIN)
    hoop_words(car, ("businessolver", "arialbd.ttf", "#17120f", 0.385, 0.155))
    car.shape(blue, [(894, 80), (935, 80), (935, 128), (912, 122), (905, 134)])
    car.shape(BLACK, [(882, 106), (895, 110), (908, 130), (900, 130)])
    car.art("arrow", [(1396, 116), (1425, 124), (1504, 158), (1452, 188), (1404, 222), (1382, 240), (1290, 235), (1218, 224), (1300, 174)],
            {"#f3a0cc": pink, "#ee4fa5": pink, "#d63a8e": pink, "#f7f0f4": "#f7f4f6"}, flips=True)

    car.logo("moser", (498, 192, 676, 220), WHITE, level=(140, 200))
    car.logo("modo", (908, 146, 978, 174), WHITE, level=(140, 200))
    car.logo("castore", (912, 122, 962, 146), WHITE, level=(140, 200))
    car.logo("msc", (834, 212, 976, 262), WHITE, level=(130, 195))
    car.logo("a", (1022, 50, 1076, 82), WHITE, level=(140, 200))
    car.logo("eni", (1094, 64, 1286, 134), WHITE, level=(125, 185))
    car.write("avature", "avature")
    car.side_stamp("avature", (1040, 172), 88)
    car.art("bwt", [(986, 242), (1214, 236), (1214, 262), (1204, 322), (990, 320)],
            {"#f7a3cc": pink, "#f06cb4": pink, "#d63a8e": pink, "#1d1238": "#171040", "#0d0a1c": "#171040", "#1c66c8": None, "#0f3f8c": None, "#3c8ae0": None})
    car.logo("change", (1228, 250, 1294, 302), WHITE, level=(140, 200))
    car.write("ada", "ADA", "times.ttf")
    car.side_stamp("ada", (1330, 304), 46)
    car.logo("delphi", (1004, 324, 1190, 350), "#dcdee0", level=(110, 170))
    car.logo("eni-rear", (1712, 62, 1868, 128), "#101114", lean=-1, level=(110, 60))
    car.logo("indramind", (1742, 160, 1834, 200), WHITE, level=(110, 170))
    car.logo("businessolver", (820, 98, 886, 122), "#1c0a16", lean=6, level=(80, 40))

    car.top_shape(pink, [(2.43, 0), (2.42, 0.06), (2.36, 0.115), (2.2, 0.14), (1.7, 0.165), (1.2, 0.19), (0.86, 0.2), (0.86, 0)])
    car.top_logo("a", 2.51, 0.085, 0, WHITE)
    car.write("bwt-word", "BWT", "ariblk.ttf")
    for name, z, wide in (("eni", 2.31, 0.13), ("msc", 2.2, 0.13), ("bwt-word", 2.03, 0.17), ("moser", 1.62, 0.17)):
        car.top_logo(name, z, wide, 0, "#171040")
    car.wing_shape(pink, [(2.5, 0.42), (2.5, 0.95), (2.05, 0.95), (2.05, 0.8), (2.3, 0.6)])
    car.wing_shape(pink, [(2.44, 0.14), (2.44, 0.95), (2.2, 0.95), (2.2, 0.14)])
    car.wing_logo("bwt-word", 2.32, 0.5, 0.36, "#1f2f96")
    car.flap(blue, "bwt", 0.5, squash=0.8)
    car.satin = 0.25
    for number, helmet in ((10, ("cap", "#2148b8", "#f1f1f1", "#f277b8")), (43, ("shards", "#a7d6ee", "#dd3a44", "#f4f4f4"))):
        car.driver(number, helmet, "arialbd.ttf", WHITE, side=(1488, 116, 52), top=(1.81, 0.12), top_ink="#171040")
    car.ring = pink


def haas(car: Livery) -> None:
    white, red = "#eeeeec", "#d9141e"
    car.shape(white, [(270, 90), (890, 90), (1000, 20), (1545, 20), (1575, 165), (1575, 192), (1365, 195), (1312, 256), (1350, 281), (1282, 348),
                      (1150, 349), (1050, 337), (960, 317), (880, 290), (830, 266), (790, 250), (740, 247), (600, 247), (590, 222),
                      (612, 197), (470, 190), (270, 222)])
    car.shape(BLACK, [(270, 218), (470, 176), (560, 168), (735, 163), (722, 172), (470, 184), (270, 226)])
    car.shape(red, [(270, 226), (470, 183), (600, 172), (724, 169), (698, 192), (612, 197), (566, 199), (574, 186), (470, 196), (270, 240)])
    car.shape(BLACK, [(470, 197), (574, 187), (566, 200), (612, 198), (590, 224), (590, 260), (270, 270), (270, 240)])
    car.shape(BLACK, [(728, 180), (740, 172), (768, 172), (775, 200), (766, 228), (736, 234), (728, 222)])
    car.shape(BLACK, [(926, 165), (1240, 167), (1250, 176), (1300, 176), (1575, 186), (1575, 192), (1250, 183), (1080, 174), (930, 170)])
    car.shape(red, [(940, 170), (1100, 174), (1250, 183), (1575, 191), (1575, 198), (1372, 194), (1338, 222), (1250, 212), (1180, 198), (1050, 180)])
    car.shape(BLACK, [(1026, 20), (1206, 20), (1200, 47), (1142, 104), (1122, 104), (1106, 131), (1044, 134), (1026, 100)])
    car.shape(red, [(1000, 20), (1196, 20), (1190, 46), (1158, 76), (1132, 97), (1000, 97)])
    car.art("gr", [(1212, 53), (1236, 52), (1400, 77), (1522, 88), (1532, 108), (1536, 160), (1512, 176), (1500, 174), (1330, 134), (1150, 128), (1157, 104)],
            {"#e4e4e4": None, "#b4b4b6": None, "#26272a": "#101113", "#08090a": "#101113", "#c8171f": red, "#e8262c": red}, lean=5)
    car.shape(white, [(1640, 20), (1910, 20), (1893, 115), (1868, 145), (1826, 262), (1770, 275), (1690, 262), (1640, 200)], "side")
    car.shape(white, [(18, 338), (40, 300), (100, 272), (130, 259), (226, 258), (246, 356), (215, 362), (60, 366), (22, 360)], "side")
    car.shape(red, [(196, 258), (226, 258), (246, 356), (232, 357), (214, 300)], "side")
    car.shape(white, [(270, 90), (270, 248), (195, 280), (50, 318), (50, 90)], "blocks")
    car.shape(red, [(270, 246), (270, 254), (195, 287), (50, 326), (50, 317), (195, 279)], "blocks")
    halo(car, white)
    hoop_words(car, ("ORION180", "bahnschrift.ttf", "#2a2b2e", 0.25, 0.125), ("PLAY'n GO", "arialbi.ttf", red, 0.48, 0.12))

    light = {"#e4e4e4": None, "#b0b0b2": None, "#8a8a8c": None}
    car.art("orion", [(616, 198), (725, 195), (725, 213), (614, 213)], {**light, "#101113": "#101113", "#c01520": red, "#e05058": red})
    car.art("fix", [(786, 180), (834, 180), (834, 226), (786, 226)], {**light, "#101113": "#101113"})
    car.art("haas", [(846, 228), (905, 232), (965, 190), (1010, 192), (1100, 212), (1175, 226), (1232, 240), (1264, 262), (1262, 282),
                     (1222, 334), (1130, 328), (1060, 318), (900, 290), (898, 276), (846, 240)],
            {**light, "#08090a": "#101113", "#2c2e31": "#101113", "#4a4c50": "#101113"}, lean=9)
    car.logo("alpinestars", (1330, 252, 1430, 280), WHITE, level=(120, 180))
    car.logo("orion-halo", (792, 91, 838, 108), lean=4, level=(150, 100))
    car.logo("playngo", (864, 100, 916, 122), lean=5)
    car.write("ruckus", "RUCKUS", "ariblk.ttf")
    car.side_stamp("ruckus", (1080, 58), 78)
    car.write("zoomex", "ZOOMEX", "arialbi.ttf")
    car.side_stamp("zoomex", (706, 322), 116)
    car.shape("#2a78c0", [(1712, 76), (1880, 72), (1880, 102), (1712, 106)], "side")
    car.write("playn", "PLAY'n GO", "arialbi.ttf")
    car.side_stamp("playn", (1796, 89), 144)
    car.write("singha", "SINGHA", "timesbd.ttf", "#17130f")
    car.side_stamp("singha", (1772, 190), 110)
    car.write("gazoo", "GAZOO Racing", "arialbi.ttf", red)
    car.side_stamp("gazoo", (112, 326), 128)

    car.top_shape("#141517", [(1.15, 0), (1.12, 0.1), (0.9, 0.22), (0.2, 0.36), (0.2, 0)])
    car.top_logo("haas", 2.4, 0.13, 0, red)
    for name, z, wide in (("zoomex", 2.27, 0.15), ("orion", 2.16, 0.17), ("ruckus", 2.06, 0.17), ("singha", 1.95, 0.16)):
        car.top_logo(name, z, wide, 0, "#15171a")
    car.wing_shape(white, [(2.56, 0.14), (2.52, 0.95), (2.2, 0.95), (2.28, 0.14)])
    car.wing_logo("gazoo", 2.33, 0.46, 0.34, red)
    car.flap(white, "haas", 0.6, "#101113", squash=0.75)
    car.satin = 0.2
    car.driver(87, ("swirl", "#1c2f86", "#cfe81c", "#f0f0f0"), "ariblk.ttf", "#101113", top=(1.76, 0.13))


def audi(car: Livery) -> None:
    silver, red = "#98948e", "#f0230f"
    car.shape(silver, [(270, 90), (890, 90), (1000, 20), (1110, 20), (1108, 130), (1104, 195), (1098, 328), (600, 330), (590, 297), (470, 297), (270, 312)])
    car.shape(BLACK, [(575, 251), (724, 251), (836, 311), (836, 385), (575, 385)], "side")
    car.shape(red, [(1106, 136), (1250, 176), (1400, 217), (1412, 228), (1418, 243), (1418, 318), (1098, 328), (1100, 205), (1105, 195)])
    car.shape(BLACK, [(730, 207), (790, 204), (798, 235), (788, 258), (768, 272), (735, 232)])
    car.stripe(red, [(728, 207), (760, 203), (788, 206), (799, 235), (789, 260), (768, 277)], 3)
    car.shape(silver, [(270, 90), (270, 296), (195, 316), (50, 342), (50, 90)], "blocks")
    car.shape(red, [(56, 90), (72, 90), (72, 345), (56, 345)], "blocks")
    halo(car, silver)
    hoop_words(car, ("WORLD OF HYATT", "arial.ttf", "#17171a", 0.478, 0.245), ("Gillette", "arialbi.ttf", "#17171a", 0.19, 0.075))

    light = {"#cfc7bc": None, "#a49c92": None, "#7d766e": None}
    car.art("nexo", [(590, 194), (720, 196), (720, 220), (590, 224)], {**light, "#1c1b1b": "#141416"})
    car.logo("revolut", (872, 204, 1074, 258), "#0f0f10", level=(120, 75))
    car.logo("castrol", (940, 140, 1046, 174), "#121213", level=(120, 75))
    car.logo("rings", (1135, 76, 1239, 115), "#f52a1c", level=(170, 225), specks=20)
    car.logo("bp", (1445, 92, 1527, 137), level=(120, 180), specks=12)
    car.art("qatar", [(1017, 57), (1086, 56), (1086, 92), (1017, 92)], {**light, "#1c1b1b": "#1a1918"})
    car.logo("qatar-front", (90, 281, 221, 354), WHITE, level=(100, 150), specks=12)
    car.logo("ninja", (634, 272, 756, 306), WHITE, level=(140, 200))
    car.art("hyatt", [(842, 106), (938, 123), (938, 135), (842, 118)], {**light, "#1c1b1b": "#1a1918"}, lean=9)

    for name, z, wide in (("revolut", 2.3, 0.17), ("castrol", 2.17, 0.17), ("nexo", 2.05, 0.18)):
        car.top_logo(name, z, wide, 0, "#17171a")
    car.wing_logo("ninja", 2.32, 0.46, 0.24)
    car.flap(BLACK, "rings", 0.5, "#f52a1c")
    car.swatches["mirror"] = silver
    car.satin = 0.55
    for number, helmet in ((5, ("swirl", "#f2d21c", "#1c8a3c", "#1b3fae")), (27, ("cap", "#d23a30", "#dfe3e2", "#2a2c30"))):
        car.driver(number, helmet, "ariblk.ttf", red, top=(1.77, 0.13))
    car.badge = ("revolut", None, 0.7)
    car.swatches["nut"] = "#a81c16"


TEAMS = {
    "McLaren": mclaren,
    "Mercedes": mercedes,
    "Ferrari": ferrari,
    "Red_Bull": red_bull,
    "Racing_Bulls": racing_bulls,
    "Williams": williams,
    "Aston_Martin": aston_martin,
    "Alpine": alpine,
    "Haas": haas,
    "Audi": audi,
}
