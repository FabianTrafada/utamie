#!/usr/bin/env python3
"""Makes the two alert sounds of the GNOME extension. Needs only Python itself.

    python3 extension/make-sounds.py

asking.wav    two quick bubbles popping upwards
finished.wav  soft wooden bells coming down to rest on the home chord
"""

import math
import struct
import wave
from pathlib import Path

RATE = 44100
OUT_DIR = Path(__file__).resolve().parent / "utamie-codex@fabianperkasa.dev" / "sounds"
PEAK = 0.5
FADE_OUT = 0.08

# Overtones of a bell as (multiple of the note, loudness, how fast it fades).
BELL_TONE = [(1, 1.0, 1.0), (2, 0.18, 1.6), (4, 0.07, 5.0)]
# Seconds a sound takes to rise, so it starts without a click.
BELL_ATTACK = 0.012
BUBBLE_ATTACK = 0.006
# Seconds a bubble's pitch takes to slide up.
BUBBLE_SLIDE = 0.07


def bell(samples, start, pitch, loudness, ring):
    first = int(start * RATE)
    for multiple, level, speed in BELL_TONE:
        step = 2 * math.pi * pitch * multiple / RATE
        for i in range(len(samples) - first):
            t = i / RATE
            rise = min(1.0, t / BELL_ATTACK)
            samples[first + i] += loudness * level * rise * math.exp(-t * speed / ring) * math.sin(step * i)


def bubble(samples, start, low, high, loudness, ring):
    first = int(start * RATE)
    phase = 0.0
    for i in range(len(samples) - first):
        t = i / RATE
        phase += 2 * math.pi * low * (high / low) ** min(1.0, t / BUBBLE_SLIDE) / RATE
        level = loudness * min(1.0, t / BUBBLE_ATTACK) * math.exp(-t / ring)
        samples[first + i] += level * (math.sin(phase) + 0.12 * math.sin(2 * phase))


def echo(samples, delay, loudness, dry):
    shift = int(delay * RATE)
    for i in range(shift, len(samples)):
        samples[i] += loudness * dry[i - shift]


def asking():
    samples = silence(0.95)
    bubble(samples, 0.00, 400, 760, 0.8, 0.075)
    bubble(samples, 0.15, 560, 1180, 1.0, 0.100)
    dry = list(samples)
    echo(samples, 0.09, 0.22, dry)
    echo(samples, 0.19, 0.10, dry)
    return samples


def finished():
    samples = silence(1.7)
    # G4, E4, then home to C4 with a soft chord on top.
    bell(samples, 0.00, 392.00, 0.8, 0.30)
    bell(samples, 0.20, 329.63, 0.8, 0.30)
    bell(samples, 0.40, 261.63, 1.0, 0.45)
    bell(samples, 0.40, 392.00, 0.4, 0.45)
    bell(samples, 0.40, 523.25, 0.3, 0.45)
    return samples


def silence(seconds):
    return [0.0] * int(seconds * RATE)


def save(path, samples):
    fade = int(FADE_OUT * RATE)
    for i in range(fade):
        samples[-1 - i] *= i / fade
    volume = PEAK / max(abs(sample) for sample in samples)
    with wave.open(str(path), "wb") as file:
        file.setnchannels(1)
        file.setsampwidth(2)
        file.setframerate(RATE)
        file.writeframes(b"".join(struct.pack("<h", round(sample * volume * 32767)) for sample in samples))


if __name__ == "__main__":
    OUT_DIR.mkdir(exist_ok=True)
    for make in (asking, finished):
        path = OUT_DIR / f"{make.__name__}.wav"
        save(path, make())
        print(path)
