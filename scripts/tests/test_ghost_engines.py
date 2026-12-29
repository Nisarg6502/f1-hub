"""The engine recordings: is the note followed to a small part of a turn?"""

import sys
import unittest
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import build_ghost_engines as engines  # noqa: E402


class Turns(unittest.TestCase):
    def test_follows_an_engine_that_speeds_up_in_a_noisy_crowd(self):
        rate, seconds, firings = engines.RATE, 2.0, 5
        t = np.arange(int(rate * seconds)) / rate
        note = 300 + 150 * t + 12 * np.sin(5 * t)
        phase = np.cumsum(note) / rate
        rng = np.random.default_rng(1)
        x = sum(np.sin(2 * np.pi * h * phase + h) / h for h in range(1, 7)) + rng.normal(0, 0.7, len(t))
        at, traced = engines.trace(x, 130, 800)
        self.assertLess(np.abs(traced / np.interp(at, np.arange(len(t)), note) - 1).max(), 0.03)
        count = engines.lock(x, at, traced)
        middle = slice(int(0.3 * rate), int(1.7 * rate))
        drift = (count - phase)[middle]
        # A twentieth of a firing, over five hundred of them.
        self.assertLess(np.ptp(drift - drift.mean()), 0.1)
        cycles = np.arange(np.ceil(count[middle][0] / firings), np.floor(count[middle][-1] / firings))
        marks = engines.settle(x, np.interp(cycles * firings, count, np.arange(len(x))), firings)
        rows = engines.turns(x, marks)
        alike = [engines.lag(a, b, 0)[1] for a, b in zip(rows, rows[1:])]
        self.assertGreater(np.median(alike), 0.5)

    def test_finds_how_far_one_turn_is_from_another(self):
        u = np.arange(engines.POINTS) / engines.POINTS
        wave = np.sin(2 * np.pi * u) + 0.4 * np.sin(6 * np.pi * u + 1)
        turned, alike = engines.lag(wave, np.roll(wave, -17), 40)
        self.assertEqual(turned, 17)
        self.assertGreater(alike, 0.999)

    def test_knows_where_commons_keeps_a_file(self):
        self.assertEqual(
            engines.commons("Red_Bull-Cosworth_RB1_%282005%29.ogg").rsplit("/", 1)[1], "Red_Bull-Cosworth_RB1_%282005%29.ogg")
        for source in engines.SOURCES.values():
            self.assertRegex(source.sha1, r"^[0-9a-f]{40}$")


if __name__ == "__main__":
    unittest.main()
