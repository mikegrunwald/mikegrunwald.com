# Project notes

Build locally with `npm run build:local`. `npm run build` also uploads media to R2.

## Performance rules

Numbers and open items are in [PERFORMANCE.md](PERFORMANCE.md).

- The WebGPU render loop stops when nothing moves. Anything that changes what the canvas shows must
  call `engine.wake()`, or hold the loop with `engine.busyWhile(() => boolean)`. Otherwise the canvas
  stays frozen on its last frame. Release `busyWhile` in `destroy()`.
- `mesh.visible = false` skips the draw but gpu-curtains still uploads the mesh's video texture.
- Textures shared between meshes aren't released with them: call `texture.destroy()` yourself.
- Svelte actions must remove every listener in `destroy()`, `matchMedia` ones included. One left
  behind keeps the whole old page in memory.
- In pointer and scroll handlers, do every layout read before any style write, and skip the work
  while the element is off screen.
- Heavy set-up (grain sampling, AudioContext) belongs in a worker or at idle, not in a click, a page
  transition or the first frames.
- Nothing drawn may depend on a single frame's duration or on the quality level's resolution without
  smoothing: it shows as a flicker. Quality steps ramp in LogoParticlesScene.
- Text effects start through `whenFontsReady` (`efx/splitQueue.js`), not `document.fonts.ready`.
- Don't add a second quality tier: the hero's governor and budget guard are the only ones.
