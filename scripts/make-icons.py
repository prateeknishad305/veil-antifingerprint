#!/usr/bin/env python3
"""Generate the Veil extension icons (no external assets required)."""
import os
from PIL import Image, ImageDraw

OUT = os.path.join(os.path.dirname(__file__), "..", "icons")
SIZES = [16, 32, 48, 128]


def gradient(size, c1=(76, 154, 255), c2=(122, 92, 255)):
    img = Image.new("RGB", (size, size))
    px = img.load()
    for y in range(size):
        for x in range(size):
            t = (x + y) / (2 * (size - 1))
            px[x, y] = (
                int(c1[0] + (c2[0] - c1[0]) * t),
                int(c1[1] + (c2[1] - c1[1]) * t),
                int(c1[2] + (c2[2] - c1[2]) * t),
            )
    return img


def shield(draw, size, color):
    """A 'veil' shield: flat shoulders, straight sides, pointed bottom."""
    s = size
    # (x, y) as a fraction of the icon size
    poly = [
        (0.20, 0.15),
        (0.80, 0.15),
        (0.80, 0.50),
        (0.50, 0.86),
        (0.20, 0.50),
    ]
    pts = [(x * s, y * s) for x, y in poly]
    draw.polygon(pts, fill=color)
    # punch a small "V" out of the shield so it reads as a veil
    v = [
        (0.38 * s, 0.38 * s),
        (0.50 * s, 0.56 * s),
        (0.62 * s, 0.38 * s),
        (0.55 * s, 0.34 * s),
        (0.50 * s, 0.44 * s),
        (0.45 * s, 0.34 * s),
    ]
    draw.polygon(v, fill=(0, 0, 0, 0))


def main():
    os.makedirs(OUT, exist_ok=True)
    for size in SIZES:
        img = gradient(size).convert("RGBA")
        draw = ImageDraw.Draw(img)
        shield(draw, size, (255, 255, 255, 235))
        img.save(os.path.join(OUT, f"icon{size}.png"))
    print("icons written to", os.path.abspath(OUT))


if __name__ == "__main__":
    main()
