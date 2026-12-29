"""Cut recordings of real Formula 1 engines into turns, for `/ghost`.

    python scripts/build_ghost_engines.py
    python scripts/build_ghost_engines.py --only v10 --out <folder>

Writes `frontend/public/ghost/engines/<engine>.bin`. The recordings are kept in
`.cache/ghost-engines/` and fetched if they are not there. Who made them, and on
what terms, is in SOURCES below and has to stay on the page: see
`frontend/src/lib/ghost/engines.ts`.

A recording is of one car, getting faster or slower as it pleased that day. To
play it at the speed another car is doing, we have to know where the crank was
at every moment of it. So: trace the note, lock on to it until it is known to a
small part of a turn, and write down the sample each turn starts at. The page
then reads the turns at whatever rate it needs (`public/ghost/engine.js`).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import struct
import subprocess
import sys
import urllib.request
from concurrent.futures import ProcessPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from scipy.ndimage import gaussian_filter1d, median_filter
from scipy.signal import butter, fftconvolve, firwin2, sosfiltfilt

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "frontend/public/ghost/engines"
CACHE = ROOT / ".cache/ghost-engines"
COMMONS = "https://upload.wikimedia.org/wikipedia/commons/"

RATE = 44_100
#: What the page gets. Nothing in the recordings above 14 kHz is the engine.
OUT_RATE = 32_000
LOUDNESS = 0.16


@dataclass(frozen=True)
class Source:
    url: str
    sha1: str


SOURCES = {
    # Edvvc, Goodwood Festival of Speed 2009 and 2010, CC BY-SA 3.0.
    "rb1": Source("Red_Bull-Cosworth_RB1_%282005%29.ogg", "2201652e930fee7bd468dece00fe91152914da1c"),
    "str1": Source("Red-Bull-Cosworth-STR1-2006-David-Coulthard.ogg", "9c8d721f0ae6806f8444b0f8042cc9d8d55c3dc0"),
    "fw18": Source("Williams-Renault_FW18_%281996%29.ogg", "367e721b90565be2704cf60fc2ae161602afcdfc"),
    "fw32": Source("Williams-Cosworth_FW32_%282010%29.ogg", "4f7305f8079f6875da3a61c83b36180752f1ad2c"),
    "rb5": Source("Red_Bull-Renault_RB5_%282009%29.ogg", "d87248616d9f0777158a5163084dc3ef073538f6"),
    "mp44": Source("McLaren-Honda_MP4_4_%281988%29_driven_by_Bruno_Senna.ogg", "c924017c7e05d4041271c74e337d4a3b4002a409"),
    # Ears68, Sydney Motorsport Park 2013, CC0.
    "rb2012": Source("https://cdn.freesound.org/previews/181/181187_2214631-hq.mp3", "4ef99e5bf70421921b65c3886838527aa29529c4"),
}


@dataclass(frozen=True)
class Take:
    """Seconds of one recording with one car on the throttle and nobody talking."""

    source: str
    start: float
    end: float


@dataclass(frozen=True)
class Bank:
    #: How often one bank of cylinders fires in a turn of the crank. It is the
    #: loudest note in every one of these: an ear beside the road is nearer one
    #: tailpipe than the other.
    order: float
    #: Where to look for that note, Hz.
    low: float
    high: float
    #: The first is the one the others are made to match.
    takes: tuple[Take, ...]
    #: Decibels to add at 8 kHz, and half as many at 3 kHz: what the crowd and the
    #: compression took off, going by a recording of a modern car from the kerb.
    lift: float = 0.0


BANKS = {
    "v10": Bank(2.5, 130, 800, (
        Take("rb1", 17.55, 20.60), Take("rb1", 21.72, 22.85), Take("str1", 17.90, 20.40),
        Take("fw18", 2.72, 3.12), Take("fw18", 3.90, 6.30),
    )),
    "v8": Bank(2.0, 120, 700, (
        Take("rb5", 12.10, 16.33), Take("fw32", 17.30, 19.60),
        Take("rb2012", 6.95, 10.32), Take("rb2012", 10.62, 11.80),
    )),
    "v6": Bank(1.5, 80, 420, (Take("mp44", 5.15, 9.90), Take("mp44", 10.10, 10.90)), lift=9.0),
}


def recording(name: str) -> np.ndarray:
    source = SOURCES[name]
    address = source.url if source.url.startswith("http") else commons(source.url)
    path = CACHE / f"{name}{Path(address).suffix}"
    if not path.exists():
        CACHE.mkdir(parents=True, exist_ok=True)
        request = urllib.request.Request(address, headers={"User-Agent": "ghost-engines/1.0"})
        path.write_bytes(urllib.request.urlopen(request, timeout=60).read())
    if hashlib.sha1(path.read_bytes()).hexdigest() != source.sha1:
        raise SystemExit(f"{path} is not the recording this was set up for")
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", str(path), "-ac", "1", "-ar", str(RATE), "-f", "f32le", "-"],
        check=True, capture_output=True,
    ).stdout
    return np.frombuffer(raw, np.float32).astype(float)


def commons(name: str) -> str:
    """Commons files things under the start of the hash of their name."""
    plain = name.replace("%28", "(").replace("%29", ")")
    digest = hashlib.md5(plain.encode()).hexdigest()
    return f"{COMMONS}{digest[0]}/{digest[:2]}/{name}"


def trace(x: np.ndarray, low: float, high: float) -> tuple[np.ndarray, np.ndarray]:
    """The note, every few milliseconds, to within half a percent.

    Each moment scores every note by what is at its multiples, less what is half
    way between them. The best path through the scores is the one the engine took:
    it cannot leap.
    """
    size, hop, step = 4096, 256, 0.004
    window = np.hanning(size)
    starts = np.arange(0, len(x) - size, hop)
    notes = np.exp(np.arange(np.log(low), np.log(high), step))
    hertz = np.fft.rfftfreq(size * 4, 1 / RATE)
    keep = hertz < 7000
    hertz = hertz[keep]
    scores = np.zeros((len(starts), len(notes)))
    for row, start in zip(scores, starts):
        level = np.log(np.abs(np.fft.rfft(x[start:start + size] * window, size * 4))[keep] + 1e-6)
        above = np.clip(level - median_filter(level, 161), 0, 3)
        for h in range(1, 9):
            row += np.interp(notes * h, hertz, above, right=0) / h**0.35
            row -= 0.8 * np.interp(notes * (h - 0.5), hertz, above, right=0) / h**0.35
    reach = 9
    best, came = scores[0].copy(), np.zeros(scores.shape, int)
    for i in range(1, len(starts)):
        moved = np.full((2 * reach + 1, len(notes)), -1e9)
        for d in range(-reach, reach + 1):
            to = slice(max(0, d), len(notes) + min(0, d))
            of = slice(max(0, -d), len(notes) + min(0, -d))
            moved[d + reach, to] = best[of] - 0.12 * abs(d)
        pick = moved.argmax(0)
        came[i] = np.arange(len(notes)) - (pick - reach)
        best = moved.max(0) + scores[i]
    path = [int(best.argmax())]
    for i in range(len(starts) - 1, 0, -1):
        path.append(int(came[i][path[-1]]))
    return starts + size / 2, notes[path[::-1]]


def lock(x: np.ndarray, at: np.ndarray, note: np.ndarray) -> np.ndarray:
    """Firings of the bank so far, at every sample. The trace is close; this is exact."""
    when = np.arange(len(x))
    rate = gaussian_filter1d(np.interp(when, at, note), 0.012 * RATE)
    for smooth, width in ((0.012, 28), (0.006, 45), (0.004, 60)):
        phase = np.cumsum(rate) / RATE
        low = butter(2, width, fs=RATE, output="sos")
        off = weight = 0.0
        for h in range(1, 5):
            z = sosfiltfilt(low, x * np.exp(-2j * np.pi * h * phase))
            turn = np.imag(np.conj(z[:-1]) * z[1:])
            off = off + h * np.append(turn, 0)
            weight = weight + h * h * np.abs(z) ** 2
        sigma = smooth * RATE
        drift = gaussian_filter1d(off, sigma) / (gaussian_filter1d(weight, sigma) + 1e-12)
        rate = rate + np.clip(drift * RATE / (2 * np.pi), -0.03 * rate, 0.03 * rate)
    return np.cumsum(rate) / RATE


POINTS = 256


def turns(x: np.ndarray, marks: np.ndarray) -> np.ndarray:
    """Each cycle on its own row, all the same length."""
    u = np.arange(POINTS) / POINTS
    at = marks[:-1, None] + np.diff(marks)[:, None] * u
    return np.interp(at.ravel(), np.arange(len(x)), x).reshape(at.shape)


def lag(a: np.ndarray, b: np.ndarray, most: int) -> tuple[int, float]:
    """How far to turn `b` on to look like `a`, and how alike they then are."""
    like = np.fft.irfft(np.fft.rfft(a) * np.conj(np.fft.rfft(b)), POINTS)
    like /= np.linalg.norm(a) * np.linalg.norm(b) + 1e-12
    shifts = np.arange(-most, most + 1)
    k = int(shifts[np.argmax(like[shifts])])
    return k, float(like[k])


def settle(x: np.ndarray, marks: np.ndarray, firings: int) -> np.ndarray:
    """Take out what drift is left, so that any turn can be followed by any other."""
    most = POINTS // firings // 3
    for _ in range(4):
        rows = turns(x, marks)
        soft = gaussian_filter1d(rows, 5, axis=0)
        model = soft.mean(0)
        off = np.array([lag(model, row, most)[0] for row in soft], float)
        off = gaussian_filter1d(median_filter(off, 9), 6)
        length = np.diff(marks)
        moved = marks[:-1] - off / POINTS * length
        marks = np.append(moved, moved[-1] + length[-1])
    return marks


def colour(x: np.ndarray) -> np.ndarray:
    """How loud each third of an octave is, dB."""
    size = 4096
    frames = np.lib.stride_tricks.sliding_window_view(x, size)[::1024] * np.hanning(size)
    power = (np.abs(np.fft.rfft(frames, axis=1)) ** 2).mean(0)
    hertz = np.fft.rfftfreq(size, 1 / RATE)
    out = [10 * np.log10(power[(hertz > c / 2**0.25) & (hertz <= c * 2**0.25)].mean() + 1e-12) for c in CENTRES]
    return np.array(out)


CENTRES = 125 * 2.0 ** (np.arange(0, 20) / 3)


def match(x: np.ndarray, want: np.ndarray) -> np.ndarray:
    """A car further off has lost its top. Give it back, but never invent much."""
    gap = want - colour(x)
    gap = np.clip(gaussian_filter1d(gap - gap[3:10].mean(), 1.2), -7, 10)
    curve = 10 ** (np.interp(np.linspace(0, RATE / 2, 129), CENTRES, gap) / 20)
    return fftconvolve(x, firwin2(513, np.linspace(0, 1, 129), curve), "same")


def level(x: np.ndarray) -> np.ndarray:
    """The car came and went. The engine did not."""
    power = gaussian_filter1d(x * x, 0.07 * RATE)
    y = x / np.sqrt(power + 1e-9) * LOUDNESS
    return np.tanh(y / 0.95) * 0.95


def build(name: str) -> tuple[str, dict, bytes]:
    bank = BANKS[name]
    firings = int(bank.order * 2)
    pieces, marks_of, report, want, model = [], [], [], None, None
    low = butter(4, 85, "highpass", fs=RATE, output="sos")
    heard = {source: sosfiltfilt(low, recording(source)) for source in {take.source for take in bank.takes}}
    for take in bank.takes:
        pad = 0.25
        first = max(0, int((take.start - pad) * RATE))
        x = heard[take.source][first:int((take.end + pad) * RATE)]
        at, note = trace(x, bank.low, bank.high)
        count = lock(x, at, note)
        inside = (int(take.start * RATE) - first, min(len(x) - 1, int(take.end * RATE) - first))
        cycles = np.arange(np.ceil(count[inside[0]] / firings) + 1, np.floor(count[inside[1]] / firings) - 1)
        marks = settle(x, np.interp(cycles * firings, count, np.arange(len(x))), firings)
        x = level(match(x, want) if want is not None else x)
        want = colour(x) if want is None else want
        if bank.lift:
            at_hz = np.linspace(0, RATE / 2, 129)
            shelf = bank.lift * np.clip(np.log2(np.maximum(at_hz, 1) / 1150) / np.log2(8000 / 1150), 0, 1)
            x = level(fftconvolve(x, firwin2(513, np.linspace(0, 1, 129), 10 ** (shelf / 20)), "same"))
        rows = turns(x, marks)
        mean = rows.mean(0)
        if model is None:
            model = mean
        # Which firing comes first is anybody's guess: turn it round until it fits.
        k, like = lag(model, mean, POINTS // 2)
        length = np.diff(marks)
        marks = np.append(marks[:-1] - k / POINTS * length, marks[-1] - k / POINTS * length[-1])
        marks = marks[(marks > 40) & (marks < len(x) - 40)]
        start, stop = int(marks[0]) - 32, int(marks[-1]) + 32
        rows = turns(x, marks)
        same = np.array([lag(rows[i], rows[i + 1], 0)[1] for i in range(len(rows) - 1)])
        rpm = 120 * RATE / np.diff(marks)
        report.append(f"  {take.source:7s}{take.start:6.2f}-{take.end:5.2f}  {len(rpm):4d} turns  {rpm.min():6.0f}-{rpm.max():6.0f} rpm"
                      f"  fits {like:.2f}  each like the next {np.median(same):.2f}")
        # Down to the page's own rate, keeping the marks in step.
        piece = x[start:stop]
        size = int(round(len(piece) * OUT_RATE / RATE))
        spectrum = np.fft.rfft(piece)[: size // 2 + 1]
        pieces.append(np.fft.irfft(spectrum, size) * size / len(piece))
        marks_of.append((marks - start) * size / len(piece))
    print(name + "\n" + "\n".join(report), flush=True)
    head = {"rate": OUT_RATE, "takes": [{"samples": len(p), "marks": len(m)} for p, m in zip(pieces, marks_of)]}
    text = json.dumps(head, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    body = np.concatenate(marks_of).astype("<f4").tobytes()
    sound = (np.clip(np.concatenate(pieces), -1, 1) * 32767).round().astype("<i2").tobytes()
    return name, head, struct.pack("<I", len(text)) + text + body + sound


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--only", nargs="*", choices=list(BANKS))
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(3) as pool:
        for name, _, data in pool.map(build, args.only or list(BANKS)):
            (args.out / f"{name}.bin").write_bytes(data)
            print(f"{name}.bin {len(data) // 1024} KB", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
