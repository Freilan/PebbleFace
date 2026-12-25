#!/usr/bin/env python3
"""Make the simple outlines that the drop shadows are drawn from.

  - petals (every frame): writes resources/data/shadow_*.pdc, one solid shape
    each. The watchface gives them the shadow color and turns them into place.
  - bee, weather icons, smiley, and Yoshi's heads and tongue: prints the text for `shapes` in
    src/embeddedjs/main.js. The watchface paints these into small bitmaps itself,
    because PebbleOS only blends bitmaps, never shapes.

Run it after changing any of that art (and after tag_pdcs.py), then paste the
printed lines into main.js.

Usage: python3 tools/make_shadows.py [resources/data]
Needs: pip install numpy opencv-python
"""
import os, struct, sys
import cv2
import numpy as np

SCALE, PAD = 8, 6            # traced at 8x size, with some room around the art

# Shadow file -> the art it's traced from. The viewbox is (slot, 131): see slotOf()
# in main.js. The 3 idle petals are nearly the same, so they share one shadow.
PETALS = [
    ("shadow_petal.pdc",  "petal_1.pdc"),        # slot 68
    ("shadow_fall_1.pdc", "petal_fall_1.pdc"),
    ("shadow_fall_2.pdc", "petal_fall_2.pdc"),
    ("shadow_fall_3.pdc", "petal_fall_3.pdc"),
    ("shadow_grow_1.pdc", "petal_grow_1.pdc"),   # slot 72
    ("shadow_grow_2.pdc", "petal_grow_2.pdc"),
    ("shadow_grow_3.pdc", "petal_grow_3.pdc"),
    ("shadow_fold.pdc",   "petal_fold.pdc"),     # slot 75
]
FIRST_SLOT = 68

# In the order of `shapes` in main.js: the bee, the ball, weather slots 22-27 and
# 62-66, then the tongue's shaft and Yoshi's heads. The left-facing heads are mirror
# images of the right-facing ones, and all four colors have the same outline. The
# smileys are nearly the same too, so the first one's outline does for all of them.
SHAPES = ["bee", "Tongue_Ball",
          "icon_cloudy", "icon_pcloudy", "icon_clear", "icon_rain", "icon_snow", "icon_storm",
          "icon_clear_night", "icon_pcloudy_night", "icon_drizzle", "icon_foggy", "icon_sleet",
          "Tongue_Shaft", "GreenYoshiHead-U", "GreenYoshiHead-UR", "GreenYoshiHead-R",
          "GreenYoshiHead-DR", "GreenYoshiHead-D", "face_12_11_1"]
# The big ones are stored at half size (x, y), and with less detail.
HALVED = {"Tongue_Shaft": (1, 2), **{name: (2, 2) for name in SHAPES if "Yoshi" in name or "face" in name}}

def commands(path):
    """The draw commands of a one-frame PDCS file: (type, stroke width, stroke, fill, open or radius, points)."""
    data = open(path, "rb").read()
    assert data[:4] == b"PDCS", f"{path}: run tag_pdcs.py first"
    count, at, out = struct.unpack_from("<H", data, 20)[0], 22, []
    for _ in range(count):
        kind, flags, stroke, width, fill, extra, n = struct.unpack_from("<BBBBBHH", data, at)
        at += 9
        points = np.array(struct.unpack_from(f"<{2 * n}h", data, at), float).reshape(-1, 2)
        at += 4 * n
        if not flags & 1:
            out.append((kind, width, stroke, fill, extra, points / 8 if kind == 3 else points + 0.5))
    return out

def outlines(path, detail, close=0):
    """Outer edges of everything drawn, as lists of points in the art's own pixels."""
    size = (170 + 2 * PAD) * SCALE
    mask = np.zeros((size, size), np.uint8)
    for kind, width, stroke, fill, extra, points in commands(path):
        spots = np.round((points + PAD) * SCALE).astype(np.int32)
        if kind == 2:
            cv2.circle(mask, tuple(int(v) for v in spots[0]), int((extra + width / 2) * SCALE), 1, -1)
            continue
        if fill >> 6:
            cv2.fillPoly(mask, [spots], 1)
        if stroke >> 6 and width:
            cv2.polylines(mask, [spots], not extra, 1, int(width * SCALE))
    if close:                                    # bridge the gaps of a sketchy outline
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close * SCALE | 1,) * 2)
        mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    found, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    result = []
    for edge in found:
        if cv2.contourArea(edge) >= 5 * SCALE * SCALE:
            points = cv2.approxPolyDP(edge, detail * SCALE, True)[:, 0, :]
            if len(points) > 2:
                result.append((points + 0.5) / SCALE - PAD)
    return result

def write_petal(path, slot, shapes):
    body = b""
    for points in shapes:
        body += struct.pack("<BBBBBHH", 3, 0, 0, 0, 0xC0, 0, len(points))      # solid black, no outline
        body += struct.pack(f"<{2 * len(points)}h", *np.round(points * 8).astype(int).flatten())
    body = struct.pack("<BBhhHHHH", 1, 0, slot, 131, 1, 1, 1000, len(shapes)) + body
    open(path, "wb").write(b"PDCS" + struct.pack("<I", len(body)) + body)

def encode(shapes):
    """Two characters a point (x then y, from "%" = 0), "!" between separate pieces."""
    text = "!".join("".join(chr(37 + int(round(v))) for v in points.flatten()) for points in shapes)
    assert not set(text) & set('" '), "a point is too far outside its art"
    return text

def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "resources/data"
    for i, (name, source) in enumerate(PETALS):
        shapes = outlines(os.path.join(root, source), 0.8, close=3)
        write_petal(os.path.join(root, name), FIRST_SLOT + i, shapes)
        print(f"{name}: {sum(map(len, shapes))} points, {os.path.getsize(os.path.join(root, name))} bytes")
    print("\nFor `shapes` in main.js:")
    for name in SHAPES:
        shapes = outlines(os.path.join(root, name + ".pdc"), 1.2 if name in HALVED else 0.7)
        text = encode([points / HALVED.get(name, 1) for points in shapes])
        print('"' + text.replace("\\", "\\\\") + f'",   // {name}')

if __name__ == "__main__":
    main()
