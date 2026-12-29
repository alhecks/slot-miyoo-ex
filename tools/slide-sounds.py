#!/usr/bin/env python3
"""The sounds a shelf can make as it moves on by one, each for a cartridge and for
a CD case, and a heavier one for going from one shelf to the other.

    python3 tools/slide-sounds.py upstream/slot/crates/slot/assets

writes clack_cart.pcm, clack_case.pcm and so on (48 kHz, mono, signed 16-bit, as
slot's own two are). Needs numpy. Kept under the ring's 133 ms, so one is laid down whole and a
held button never cuts the last one short.
"""
import sys

import numpy as np

HZ = 48_000


def t(ms):
    return np.arange(int(HZ * ms / 1000)) / HZ


def ring(ms, parts, k):
    """A struck thing: sines that die away. (Hz, loudness, ms to die)."""
    x = t(ms)
    return sum(a * np.sin(2 * np.pi * f * k * x) * np.exp(-x * 1000 / d) for f, a, d in parts)


def noise(n, lo, hi, seed):
    """Noise between two pitches, each a number or one per sample."""
    x = np.random.default_rng(seed).standard_normal(n)
    lo, hi = np.broadcast_to(lo, n), np.broadcast_to(hi, n)
    out, a, b = np.zeros(n), 0.0, 0.0
    ka, kb = 1 - np.exp(-2 * np.pi * hi / HZ), 1 - np.exp(-2 * np.pi * lo / HZ)
    for i in range(n):
        a += ka[i] * (x[i] - a)
        b += kb[i] * (a - b)
        out[i] = a - b
    return out / np.abs(out).max()


def knock(k, seed):
    """Two pieces of plastic meeting."""
    body = ring(60, [(210, 0.55, 14), (940, 0.8, 7), (1730, 0.6, 5), (3100, 0.35, 3)], k)
    n = len(body)
    return body + 0.7 * noise(n, 900 * k, 6500, seed) * np.exp(-t(60) * 1000 / 2.2)


def whoosh(ms, k, seed):
    x = np.linspace(0, 1, len(t(ms)))
    mid = (500 + 2100 * x**1.5) * k
    return noise(len(x), mid * 0.6, mid * 1.6, seed) * np.sin(np.pi * x**1.4) ** 2


def lay(ms, *parts):
    out = np.zeros(len(t(ms)))
    for at, loud, clip in parts:
        i = int(HZ * at / 1000)
        clip = clip[: len(out) - i]
        out[i : i + len(clip)] += loud * clip
    return out


def clack(k):
    return lay(85, (0, 0.45, knock(k * 1.15, 1)), (24, 1.0, knock(k, 2)))


def swoop(k):
    return lay(125, (0, 1.0, whoosh(125, k, 3)))


def tick(k):
    return lay(40, (0, 1.0, ring(40, [(1500, 0.9, 4), (2700, 0.6, 3), (420, 0.4, 6)], k)))


def thump():
    """Weight, pitched where a speaker this small still has some."""
    x = t(100)
    hz = 170 + 330 * np.exp(-x * 1000 / 12)
    return np.sin(2 * np.pi * np.cumsum(hz) / HZ) * np.exp(-x * 1000 / 14)


def deck(name):
    """The same sound, lower, landing on a thump and driven harder."""
    lands = {"clack": 24, "swoop": 62, "tick": 0}[name]
    out = lay(125, (0, 1.0, SOUNDS[name](0.72)), (lands, 0.75, thump()))
    return np.tanh(1.2 * out / np.abs(out).max())


SOUNDS = {"clack": clack, "swoop": swoop, "tick": tick}
PEAK = {"clack": 7000, "swoop": 5000, "tick": 6000}


def pcm(out, peak):
    fade = int(HZ * 0.004)
    out[-fade:] *= np.linspace(1, 0, fade)
    return (out / np.abs(out).max() * peak).astype("<i2")


if __name__ == "__main__":
    for name in SOUNDS:
        pcm(SOUNDS[name](1.0), PEAK[name]).tofile(f"{sys.argv[1]}/{name}_cart.pcm")
        pcm(SOUNDS[name](1.45), PEAK[name]).tofile(f"{sys.argv[1]}/{name}_case.pcm")
        pcm(deck(name), 10000).tofile(f"{sys.argv[1]}/{name}_deck.pcm")
