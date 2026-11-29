#!/usr/bin/env python3
"""Draw the app icon: a flat satchel outline on dark green. usage: python3 tools/icons.py"""
import os
from PIL import Image, ImageDraw

GREEN = (15, 81, 50)
WHITE = (255, 255, 255)
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'icons')


def icon(size):
    s = size / 512
    im = Image.new('RGB', (size, size), GREEN)
    d = ImageDraw.Draw(im)
    w = max(2, round(26 * s))
    t = max(2, round(16 * s))
    # long shoulder strap
    d.arc([120 * s, 64 * s, 392 * s, 380 * s], 180, 360, fill=WHITE, width=t)
    # bag body
    d.rectangle([92 * s, 214 * s, 420 * s, 432 * s], outline=WHITE, width=w)
    # flap, solid, over the top half
    d.rectangle([92 * s, 214 * s, 420 * s, 322 * s], fill=WHITE)
    # buckle cut into the flap
    d.rectangle([232 * s, 286 * s, 280 * s, 352 * s], fill=GREEN)
    d.rectangle([244 * s, 298 * s, 268 * s, 340 * s], fill=WHITE)
    return im


os.makedirs(OUT, exist_ok=True)
for n in (180, 192, 512):
    icon(n).save(os.path.join(OUT, f'icon-{n}.png'), optimize=True)
print('ok')
