# config-images

Thumbnails for the **Yoshi Color** picker on the Clay settings page.

These are **not** watch resources: they are not in `package.json` and take no room on
the watch. Smaller copies (32 colors) are built into the settings page, in
`src/pkjs/yoshiPictures.js`, so changing a PNG here means updating that file too.

**Don't move or delete these files.** Versions of the face from before December 25, 2026
load them straight from this folder on `main`.

Drop four PNGs here, with these **exact** names:

| File               | Tile        |
|--------------------|-------------|
| `yoshi_green.png`  | Green       |
| `yoshi_lblue.png`  | Light Blue  |
| `yoshi_red.png`    | Red         |
| `yoshi_yellow.png` | Yellow      |

Square-ish, ~120×120 px is plenty (a head shot of each color works well).
