#!/usr/bin/env python3
"""The sounds a shelf makes as it moves on by one: a cartridge's and a CD case's.

    python3 tools/slide-sounds.py clack upstream/slot/crates/slot/assets

writes cart.pcm and case.pcm (48 kHz, mono, signed 16-bit, as slot's own two
are). Needs numpy. Kept under the ring's 133 ms, so one is laid down whole and a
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


def both(k):
    return lay(130, (0, 0.5, whoosh(85, k, 4)), (68, 1.0, knock(k, 5)))


def tick(k):
    return lay(40, (0, 1.0, ring(40, [(1500, 0.9, 4), (2700, 0.6, 3), (420, 0.4, 6)], k)))


SOUNDS = {"clack": clack, "swoop": swoop, "both": both, "tick": tick}
PEAK = {"clack": 7000, "swoop": 5000, "both": 7000, "tick": 6000}


def pcm(name, k):
    out = SOUNDS[name](k)
    fade = int(HZ * 0.004)
    out[-fade:] *= np.linspace(1, 0, fade)
    return (out / np.abs(out).max() * PEAK[name]).astype("<i2")


if __name__ == "__main__":
    name, to = sys.argv[1:]
    pcm(name, 1.0).tofile(f"{to}/cart.pcm")
    pcm(name, 1.45).tofile(f"{to}/case.pcm")
