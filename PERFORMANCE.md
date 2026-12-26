# Performance ledger

Last pass: 2026-12-26, on top of 0ec52b8. Measured on an M1 Mac on battery, Chrome 159 headless with
real WebGPU (Metal): desktop 1512×895 at 2×, phone 390×844 at 3× with the CPU slowed 4×. Local
production build. Medians of 3 runs, except `/work` before (2 runs).

## Site

- Portfolio site. SvelteKit (prerendered, client-side navigation), Svelte 5, GSAP ScrollTrigger,
  Lenis, gpu-curtains (WebGPU). Live at https://mikegrunwald.com.
- Build with `npm run build:local`. `npm run build` also uploads to R2.
- Must feel smooth: homepage hero and carousel, carousel to project, `/work` archive hover.
- The hero's quality governor (`heroQuality.js`) and budget guard (`budgetGuard.js`) are the only
  quality tiers. Don't add a second system.
- Harness: `perf/` (kept out of git by `.git/info/exclude`, so only on the machine that ran the pass).
  `node perf/run.mjs <origin> --moment homeJ|workJ|aboutJ|resizeJ [--phone] [--rest 12500]`,
  `perf/leak.mjs`, `perf/verify.mjs` (sleep, wake, races, fallbacks), `perf/still.mjs` (fluid pause),
  `perf/flick.mjs` (one-frame flickers), `perf/back.mjs` (phone return to home).

## Done

| Moment                           | Measure                | Before          | After                            |
| -------------------------------- | ---------------------- | --------------- | -------------------------------- |
| Home load, desktop               | longest frame          | 291 ms          | 152 ms                           |
| Home load, phone                 | longest frame          | 853 ms          | 269 ms                           |
| Home load                        | downloaded             | 935 KB          | 346 KB                           |
| Carousel to project, desktop     | worst frame            | 150 ms          | 34 ms                            |
| Carousel to project, phone       | worst frame            | 150 ms          | 83 ms                            |
| Back to home, desktop            | worst frame            | 200 ms          | 33 ms                            |
| Back to home, phone              | worst frame            | 667 ms          | 100 ms                           |
| Carousel at rest, desktop        | main thread per second | 410 ms          | 127 ms                           |
| Carousel at rest, phone          | main thread per second | 320 ms          | 209 ms                           |
| Archive hover, desktop           | style work             | 357 ms          | 41 ms                            |
| Scroll to archive, phone         | style work             | 1952 ms         | 91 ms                            |
| Scroll down `/work`, phone       | style work             | 1241 ms         | 1.5 ms                           |
| Project page at rest, desktop    | GPU per frame          | 4.7 ms          | 0                                |
| `/work` at rest, desktop         | GPU per frame          | 5.0 ms          | 0                                |
| `/work` load, phone              | downloaded             | 6.8 MB          | 4.9 MB                           |
| Home and `/work`, 10 round trips | page nodes             | 2,144 to 23,393 | 2,144 to 4,305, flat from trip 2 |

What changed: grain sampling in a worker and reused; AudioContext created at idle; card glow batched
and skipped off screen; two leaks closed; smoke mask loaded only for the fallback logo; archive stills
fetched on tap on touch screens; the render loop stops when nothing moves; the fluid pauses 10 s after
the last movement; off-screen carousel videos are no longer uploaded to the GPU.

Got worse: creating the AudioContext now stalls once for 100–220 ms, about 2.5 s after a desktop load,
instead of on the first click. `/work`'s longest load frame went from 154 to 224 ms because of it.

Follow-up the same day, on top of 3aaacb2 (single runs, repeated twice):

- Phone, back to home: 267 to 100 ms. Off-screen text effects are split one per task
  (`efx/splitQueue.js`), and the particle scene is built in its own task.
- Phone load: the intro's range limit closed faster than the grains fly home and snapped them into a
  box. It now closes behind them (`introSettle`). Worst one-frame jump about 20 to 3.7 (of 255).
- Load flicker: the canvas and the grains fade in. Largest one-frame brightness step on desktop 31 to 3.
- Flicker while stirring: streak length followed each frame's own duration (now smoothed), and quality
  steps popped (now ramped, with bead size kept). Frame-to-frame brightness noise 0.91 to about 0.16.

## How it was verified

- Same journeys and conditions before and after. Rest was measured 12.5 s after input, not 4 s,
  because the fluid runs for 10.
- Fluid pause: canvas identical (0 differing values) 5 s after stirring, once paused, and after
  hiding and showing the tab.
- Mouse, scroll, resize and tab return each wake the loop. Archive reveal, leaving home mid-load,
  the fallback logo, the no-JavaScript logo and a touch tap were checked too.

## Open

- Phone, back to home: one 100 ms frame remains (page mount, carousel set-up, ScrollTrigger.refresh).
- The quality step to 1x resolution still softens the hero in a single frame.
- Phone, carousel to project: one frame of about 80 ms, spread over many small pieces.
- CursorDot runs its own animation frame loop forever on desktop, even when still.
- The 406 KB (109 KB gzipped) GPU chunk loads on every page.
- `/work` downloads 1.9 MB of archive stills on desktop at idle (96 MB decoded).

## Looked at and left alone

- Turning off antialiasing: saves 0.5–0.8 ms of GPU time per frame, and risks rough edges.
- Pausing the hero sooner off screen (`REACH` in camera.js): its floor reflection would pop.
- `/work` runs at 30 fps while videos play: Chrome matches the videos' frame rate. Not jank.

## Re-check next pass

- Anything new drawn on the canvas: does it wake the loop, and does the loop still stop?
- A gpu-curtains upgrade: `texture.update` is wrapped in CarouselScene, and the engine drives
  `deviceManager.animationFrameID` directly.

## Never measured

- Real phones, Safari, Firefox, field data.
