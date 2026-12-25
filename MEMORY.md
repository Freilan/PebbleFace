# Memory guide

The Round 2 (Gabbro) gives an Alloy app about 118 KB. Everything shares it:

| | June `main` | Now |
|---|---|---|
| Object pool (`.slot`) | 40.0 KB | 32.0 KB |
| String/array pool (`.chunk`) | 14.0 KB | 16.0 KB |
| The compiled script and font | ~22 KB | ~16 KB |
| Artwork and buffers, at the busiest moment | ~34 KB* | ~29 KB |
| **Left over** | **~7 KB** | **~24 KB** |

\* Before the PebbleOS 4.17 problem described below, which takes it past 125 KB.

**Measured in the CloudPebble emulator (Dec 22, normal mode, at rest):** object pool
14.7 of 32.7 KB used, string pool 5.8 of 16.4 KB, 35 KB of app heap free.

The table is estimated from running this script in Moddable's own JS engine on a computer,
calibrated against June's on-watch logs.

**Drop shadows (December 2026, estimated on a computer, not yet on a watch):** the
script grew by 10 KB (3 of it for Yoshi's head and tongue), and the shadows' own bitmaps and shapes take about 4 KB (3.6 of it
in the string pool, none while charging). To make room, charging and the petal
catch-up now run the GC more often: their busiest moments need about 10 KB less on
Emery and 8 KB less on Gabbro (charging), and 4 KB less (catch-up). So the tightest
mode, charging on Emery, should end up with about as much room as before.

## Rules

- **Object pool too small: the face dies at launch.** The script needs about 16 KB
  of it and the system 7-9 KB more.
- **Pools too big: the artwork runs out.** Drawings get skipped, then things fail.
- Every module-level `const`/`let`/function costs objects, and costs again for each
  function that uses it. Keep state on `face` and tuning numbers inline.
- **Open art with `PebbleDrawCommandSequence`, never `PebbleDrawCommandImage`.**
  PebbleOS 4.17+ never frees an Image once JS has opened it, because Image keeps a
  `WeakRef` that the engine only lets go of when a job ends, and jobs no longer
  end. Opening every image takes ~125 KB. `tools/tag_pdcs.py` repacks new art.
- **Never build a long plain array.** Each number in one takes 16 bytes, and growing it
  copies it, all inside the 16 KB string/array pool. Yoshi's shadow crashed the face this
  way (December 25, 2026: about 180 rectangles, several times the free pool). Use a typed
  array of a fixed size, and keep it.
- Art is freed only by the garbage collector, which can't see its size. Load each
  piece once, keep it, and never open many in one timer job.
- **Load art before painting, never during it.** The system copies the screen when
  it is ready, even halfway through a frame, so slow painting shows up as missing
  petals or a smiley with no outline. Leave a rest between frames too.
- **Don't use `Location` or `fetch()` on the watch.** Each sends its own messages to
  the phone, and two at once crash the face ("output_begin failed"). The phone gets
  the weather (`src/pkjs/weather.js`) and the watch sends only `WeatherRequest`.
- Never keep re-rotating one copy of an image by angles other than 90 degrees:
  rounding shrinks it. Start again from the original.

## Checking on a watch

With `.flags = 1` in `src/c/mdbl.c`, the app log prints a line of numbers each
second while logs are open; the `instruments key` line names them. Look for
**Slot used** against **Slot available**, and **App bytes free** (called **System
bytes free** on older firmware). Healthy is 4 KB or more spare in each. Set
`.flags = 0` for release.

Needs PebbleOS 4.21 or later: 4.17-4.20 ignored the pool sizes (firmware bug).

## Drop shadows

PebbleOS never blends shapes, only bitmaps. So the petals' shadows, which only land on
the background, are plain shapes (`shadow_*.pdc`), and the shadows of the bee, date and
weather are small bitmaps with 33% black pixels, made by the script when they change.
The steps are listed above `setTones()` in `main.js`.

The smiley (8px down) and Yoshi's head (10px) and tongue (8px) would take up to 9 KB as
bitmaps, so `headShadow()`
keeps only the parts that show, as up to 200 rectangles in one fixed block (1.6 KB), and
paints them from one small 33% black tile. For Yoshi it's worked out once a minute, before painting.

After changing petal, bee, weather, smiley or Yoshi art, run `tools/tag_pdcs.py`, then
`tools/make_shadows.py`, and paste the lines it prints into `shapes` in `main.js`.
