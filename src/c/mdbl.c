#include <pebble.h>

// Yoshi Flower is an Alloy (Moddable) watchface: everything happens in
// src/embeddedjs/main.js. This stub opens a window and starts the JS engine.
//
// JS memory is three fixed pools. If one runs out, the face dies. Whatever they
// don't take from the ~118KB app heap is left for the script itself (~16KB) and
// the decoded artwork (~30KB at its busiest), so bigger is NOT safer.
// How these numbers were chosen, and how to check them: MEMORY.md.
//
// Needs PebbleOS 4.21 or later. 4.17-4.20 ignored these sizes (a firmware bug,
// fixed July 2026) and the face cannot start there.
typedef struct {
  uint32_t recordSize;
  uint32_t stack;   // bytes
  uint32_t slot;    // bytes: JS objects, functions, variables
  uint32_t chunk;   // bytes: strings, arrays, buffers
  uint32_t flags;
  void *fxBuildFFI;
} MdblCreationRecord;

int main(void) {
  Window *w = window_create();
  window_stack_push(w, true);
  MdblCreationRecord cr = {
    .recordSize = sizeof(MdblCreationRecord),
    .stack = 6144,
    .slot  = 32768,
    .chunk = 16384,
    .flags = 1,   // 1 = log pool use once a second, only while app logs are being
                  // watched. Set to 0 for release.
    .fxBuildFFI = NULL,
  };
  moddable_createMachine((ModdableCreationRecord *)&cr);
  window_destroy(w);
}
