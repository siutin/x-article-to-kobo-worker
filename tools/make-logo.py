#!/usr/bin/env python3
"""Generate docs/assets/logo-120.png — x-article-to-kobo-worker app logo (PIL, supersampled).

Concept: dark X-navy rounded square, bold white "X" letterform, blue open
book beneath (article -> e-reader)."""
from PIL import Image, ImageDraw

S = 8  # supersample factor for anti-aliasing
W = H = 120 * S
img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
d = ImageDraw.Draw(img)
def sc(v): return v * S

d.rounded_rectangle([0, 0, W - 1, H - 1], radius=sc(26), fill=(21, 32, 43, 255))

w = int(sc(7.5))
d.line([sc(44), sc(24), sc(76), sc(57)], fill=(255, 255, 255, 255), width=w)
d.line([sc(76), sc(24), sc(44), sc(57)], fill=(255, 255, 255, 255), width=w)
for cx, cy in [(44, 24), (76, 57), (76, 24), (44, 57)]:
    r = w / 2
    d.ellipse([sc(cx) - r, sc(cy) - r, sc(cx) + r, sc(cy) + r], fill=(255, 255, 255, 255))

blue = (29, 155, 240, 255)
page = [
    (31, 76), (35, 73.5), (40, 72.4), (46, 72.6), (52, 74), (56, 75.8), (60, 78),
    (60, 98), (56, 96.2), (52, 94.6), (46, 93.4), (40, 93.2), (35, 93.9), (31, 95), (31, 76),
]
d.polygon([(sc(x), sc(y)) for x, y in page], fill=blue)
d.polygon([(sc(2 * 60 - x), sc(y)) for x, y in page], fill=blue)
d.line([sc(60), sc(79), sc(60), sc(98)], fill=(21, 32, 43, 255), width=int(sc(1.8)))

img = img.resize((120, 120), Image.LANCZOS)
img.save("docs/assets/logo-120.png")
print("docs/assets/logo-120.png")
