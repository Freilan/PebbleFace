#!/usr/bin/env python3
"""Tag every PDC in resources/data with a unique viewbox fingerprint.

The Pebble build assigns resource ids in an order that is NOT deterministic
across builds, and the FFI id table is not available on all firmware. The
watchface therefore identifies resources at runtime by their viewbox
(width, height), which must be UNIQUE per file. This script stamps that
viewbox — the draw commands (the art) are untouched; the only visual effect
is centering shifts of <= ~2px.

It also repacks each still image (PDCI) as a one-frame sequence (PDCS), which
draws identically. PebbleOS 4.17+ never frees a still image once JS has opened
it, so the first launch, which opens them all, ran out of memory. Sequences are
freed normally.

RUN THIS AFTER ADDING OR REPLACING ANY .pdc — exported art usually comes
out at the natural canvas size and will collide with its siblings.

Usage: python3 tools/tag_pdcs.py [resources/data]

KEEP THE TABLE IN SYNC with slotOf() in src/embeddedjs/main.js.
"""
import struct, sys, os

# filename -> (viewbox_w, viewbox_h)
# Stay close to the art's natural export size: the viewbox sets the draw
# anchor, so a tag far from the real canvas shifts the image on screen.
TAGS = {
    "petal_1.pdc":      (60, 130),
    "petal_2.pdc":      (61, 130),
    "petal_3.pdc":      (62, 130),
    "petal_fall_1.pdc": (63, 130),   # natural 60 — petals own 60..62
    "petal_fall_2.pdc": (64, 130),
    "petal_fall_3.pdc": (65, 130),
    "petal_grow_1.pdc": (50, 130),   # natural 50
    "petal_grow_2.pdc": (51, 130),
    "petal_grow_3.pdc": (52, 130),
    "petal_fold.pdc":   (53, 130),   # natural 50x130: the current hour, standing still
    # faces: width = 104 + set (12_11=0 .. 2_1=5), height = 106 + frame
    "face_12_11_1.pdc": (104, 106), "face_12_11_2.pdc": (104, 107),
    "face_10_9_1.pdc":  (105, 106), "face_10_9_2.pdc":  (105, 107),
    "face_8_7_1.pdc":   (106, 106), "face_8_7_2.pdc":   (106, 107),
    "face_6_5_1.pdc":   (107, 106), "face_6_5_2.pdc":   (107, 107),
    "face_4_3_1.pdc":   (108, 106), "face_4_3_2.pdc":   (108, 107),
    "face_2_1_1.pdc":   (109, 106), "face_2_1_2.pdc":   (109, 107),
    "bee.pdc":          (50, 50),
    # Weather: the watchface centers these by their natural size (45x40 for
    # partly cloudy and fog, 40x30 for cloudy, 40x40 for the rest), so a tag a
    # few px larger doesn't move them.
    "icon_cloudy.pdc":  (40, 30),
    "icon_clear.pdc":   (40, 40),
    "icon_snow.pdc":    (41, 40),
    "icon_storm.pdc":   (42, 40),
    "icon_clear_night.pdc":   (43, 40),
    "icon_sleet.pdc":   (44, 40),
    "icon_pcloudy.pdc": (45, 40),
    "icon_pcloudy_night.pdc": (46, 40),
    "icon_foggy.pdc":   (47, 40),
    "icon_rain.pdc":    (40, 41),
    "icon_drizzle.pdc": (41, 41),
    # Yoshi's tongue is two pieces: the shaft is stretched, the ball never is.
    # (Tongue.pdc is the original one-piece drawing; it isn't used.)
    "Tongue_Shaft.pdc": (25, 152),   # width 25 is unique on its own
    "Tongue_Ball.pdc":  (25, 25),
}

# Yoshi heads: 32 files, all naturally 145x145, so they MUST be tagged apart.
# Encode the identity in the viewbox so the runtime can decode it directly:
#   width  = 145 + color   (green 0, lblue 1, red 2, yellow 3)  -> 145..148
#   height = 145 + dir      (U 0, UR 1, R 2, DR 3, D 4, DL 5, L 6, UL 7) -> 145..152
# Only ever INCREASE from 145 (never clip the art); the watchface centers heads
# on a fixed 145 base, so the few extra transparent px don't shift anything.
_YOSHI_PREFIX = {0: "Green", 1: "", 2: "Red", 3: "Yellow"}
_YOSHI_DIRS   = ["U", "UR", "R", "DR", "D", "DL", "L", "UL"]
for _c in range(4):
    for _d in range(8):
        TAGS[f"{_YOSHI_PREFIX[_c]}YoshiHead-{_YOSHI_DIRS[_d]}.pdc"] = (145 + _c, 145 + _d)

def tag(path, w, h):
    old = open(path, "rb").read()
    magic, size = old[:4], struct.unpack_from("<I", old, 4)[0]
    assert magic in (b"PDCI", b"PDCS"), f"{path}: not a PDC file"
    assert 8 + size == len(old), f"{path}: bad size field"
    version, reserved, ow, oh = struct.unpack_from("<BBhh", old, 8)
    if magic == b"PDCI":
        frame = struct.pack("<H", 1000) + old[14:]       # duration (ms), draw commands
    else:
        assert struct.unpack_from("<H", old, 16)[0] == 1, f"{path}: more than one frame"
        frame = old[18:]
    # version, reserved, viewbox, play count, frame count
    body = struct.pack("<BBhhHH", version, reserved, w, h, 1, 1) + frame
    new = b"PDCS" + struct.pack("<I", len(body)) + body
    if new == old:
        return False
    open(path, "wb").write(new)
    print(f"{os.path.basename(path)}: {ow}x{oh} -> {w}x{h}" + (" (repacked)" if magic == b"PDCI" else ""))
    return True

def main():
    root = sys.argv[1] if len(sys.argv) > 1 else "resources/data"
    fps, changed = {}, 0
    for name, (w, h) in TAGS.items():
        assert (w, h) not in fps, f"fingerprint collision: {name} vs {fps[(w,h)]}"
        fps[(w, h)] = name
        path = os.path.join(root, name)
        if not os.path.exists(path):
            print(f"MISSING: {name}")
            continue
        changed += tag(path, w, h)
    print(f"{changed} file(s) updated; all fingerprints unique.")

if __name__ == "__main__":
    main()
