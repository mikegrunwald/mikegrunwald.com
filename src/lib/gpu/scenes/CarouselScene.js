// gpu-curtains 0.16.3 API resolution notes (Phase 3 Task 3, [VERIFY-API]
// markers from p3-task-3-brief.md). Verified against
// node_modules/gpu-curtains/dist/types/**/*.d.ts (shapes) and the
// corresponding dist/esm/**/*.mjs runtime source (defaults/behavior — types
// alone don't show it), same discipline as LogoParticlesScene.js.
//
// 1. Plain (non-DOM-synced) `Mesh` + `PlaneGeometry`.
//    - `geometry` is the correct top-level `MeshParams` field name —
//      `MeshBaseMixin.d.ts:44` (`MeshBaseParameters.geometry?: AllowedGeometries`)
//      and `:73` (`MeshBaseOptions.geometry`). `Mesh extends
//      Omit<ProjectedMeshParameters, 'useProjection'>` (Mesh.d.ts:6), which
//      itself `extends MeshBaseParams` (ProjectedMeshBaseMixin.d.ts:29) — no
//      renaming/nesting along that chain.
//    - Omitting `element` is not just "valid", it's the ONLY option: `Mesh`'s
//      constructor unconditionally calls `super(renderer, null, parameters)`
//      (dist/esm/core/meshes/Mesh.mjs:89) — a plain `Mesh` can NEVER be
//      DOM-synced, regardless of what's passed in `parameters`, unlike
//      `DOMMesh`/`Plane` which take `element` as their own second constructor
//      arg. Both still flow through the identical `Geometry`/
//      `RenderPipelineEntry` machinery Phase 2 Task 4 already proved
//      auto-injects `Attributes` and `getOutputPosition()` — no divergence for
//      plain `Mesh`.
//    - `PlaneGeometry()`'s default vertex range is **-1..1 on both axes (a 2x2
//      quad)**, NOT 0..1 — confirmed at
//      dist/esm/core/geometries/PlaneGeometry.mjs:102-103:
//      `position.array[...] = 1 - x*2/width` (x: 0..width) and
//      `y*2/height - 1` (y: 0..height), i.e. corners at (±1, ±1) for the
//      default single-segment plane. World-space plane size = geometry size
//      (2 units) * `mesh.scale` — so `mesh.scale.set(planeWidth/2,
//      planeHeight/2, 1)` is required to get an on-screen size of exactly
//      `planeWidth x planeHeight` world units (the brief's draft
//      `scale.set(planeWidth, planeHeight, 1)` would be 2x too large in both
//      axes — corrected below).
//
// 2. `MediaTexture.loadVideo(url)` readiness signal for `.play()`.
//    `useVideo()` (dist/esm/core/textures/MediaTexture.mjs:485-513) calls
//    `onVideoLoaded` immediately if `video.readyState >= HAVE_ENOUGH_DATA`,
//    else registers a ONE-SHOT `canplaythrough` listener (line 513) that
//    calls the same `onVideoLoaded`. `onVideoLoaded` (lines 418-431) sets
//    `sources[i].sourceLoaded = true` and calls the private
//    `#setSourceLoaded(video)` (line 432), which invokes
//    `_onSourceLoadedCallback(source)` with `source` being the actual
//    `<video>` element (line 564-565: `#setSourceLoaded(source) {
//    this._onSourceLoadedCallback(source); ... }`, called as
//    `#setSourceLoaded(video)`). The **public** hook for that callback is
//    `mediaTexture.onSourceLoaded(cb)` (line 582); its d.ts doc (MediaTexture
//    .d.ts:255-259) confirms it fires per-source. Since this scene's
//    `MediaTexture` only ever has ONE source (no cube-map depth), `
//    onSourceLoaded` and `onAllSourcesLoaded` are equivalent here —
//    `onSourceLoaded` is used since its callback conveniently hands back the
//    exact `<video>` element to call `.play()` on directly, with no extra
//    `sources[0]?.source` lookup needed at that call site. Registered BEFORE
//    `loadVideo()` so the already-ready synchronous path (line 512, `if
//    (video.readyState >= video.HAVE_ENOUGH_DATA)`) still reaches this
//    callback.
//
// 3. `mesh.position.set(x, y, z)` / `mesh.lookAt(target)`.
//    (layout() now sets the rotation directly instead, so teasers can tilt: see
//    inertia.js. The facing convention below still holds at yaw 0.)
//    - `position` is a real `Vec3` with a `.set(x, y=x, z=x)` method
//      (dist/esm/math/Vec3.mjs:85), wired to mark the model matrix dirty via
//      `this.position.onChange(() => this.applyPosition())`
//      (dist/esm/core/objects3D/Object3D.mjs:94) — same proven pattern as
//      `plane.rotation` in Phase 2 Task 8. `scale` is wired identically
//      (Object3D.mjs:95, `this.scale.onChange(() => this.applyScale())`), so
//      `mesh.scale.set(...)` above is equally safe.
//    - `lookAt(target)` (Object3D.mjs:252-258) calls `this.applyLookAt(target,
//      this.actualPosition)` (line 257), which calls `tempMatrix.lookAt(target,
//      position, this.up)` (line 264-265) — i.e. Object3D's `applyLookAt(target,
//      position)` passes `(target, position)` as `(eye, target)` into
//      `Mat4.lookAt(eye, target, up)` (dist/esm/math/Mat4.mjs:610-641). Inside
//      `Mat4.lookAt`, `zAxis = normalize(eye - target)` (line 612-614) becomes
//      the resulting matrix's local +Z column (lines 632-634) — i.e. the
//      MESH's local +Z axis, in world space, ends up pointing from the mesh
//      TOWARD whatever was passed as Object3D's own `target` arg (the camera
//      position, here). `PlaneGeometry`'s vertex normal is `(0,0,1)`
//      (PlaneGeometry.mjs:105-107) and the default `cullMode` is `"back"`
//      (MeshBaseMixin.mjs:15) — so after `mesh.lookAt(camera.position)`, the
//      plane's front (+Z-normal, video-visible) face points at the camera:
//      the ring renders as visible video, not a backface-culled dark ring.
//      No 180°-flip correction needed.
//
// 4. `visible` setter skips the DRAW when `false`, though not onBeforeRender(), which
//    still re-imports video textures (see createTeaserSource) — confirmed at
//    dist/esm/core/meshes/mixins/MeshBaseMixin.mjs:497
//    (`if (!this.renderer.ready || !this.ready || !this.visible) return;`,
//    guarding `onRenderPass`) and :545 (same guard, `onBeforeRenderPass`).
//    Not used to hide anything in THIS task (see interface note below) but
//    load-bearing for the NaN defensive-skip in `layout()` and for Task 4's
//    upcoming pin-window visibility gating.
//
// 5. Opaque vs transparent bucket — omitting `transparent: true` (this
//    scene's default) is correct: `MeshBaseMixin.mjs:20` sets `transparent:
//    false` as the RenderMaterial default, unlike `FullscreenPlane`/`Plane`
//    call sites elsewhere in this codebase (FluidScene, LogoParticlesScene)
//    which explicitly opt INTO `transparent: true` for premultiplied
//    compositing. A plain `Mesh` with no override stays in Scene.mjs's opaque
//    PROJECTED bucket (renderOrder-only sort, no per-frame Z-sort needed for
//    N=3-8 equidistant planes).
//
// Camera note (context for the ring-placement reasoning in the brief, not a
// call this scene makes): `PerspectiveCamera`'s constructor defaults are
// `fov=50`, position `(0,0,10)` (dist/esm/core/cameras/PerspectiveCamera.mjs:
// 22-33), and `GPUCameraRenderer`'s own default camera params are `fov: 50,
// near: .1, far: 1e3` (dist/esm/core/renderers/GPUCameraRenderer.mjs:54-56) —
// so the ACTUAL runtime near plane is 0.1, not the 0.01 the brief's prose
// mentions (likely referencing gpu-curtains' own doc-comment typo at
// PerspectiveCamera.mjs's JSDoc, which says 0.01 while the constructor
// default is `near = .1`). Doesn't change any param here — `ringRadius: 4` is
// still comfortably clear of either near value — noted only so a future
// reader doesn't go looking for a 0.01 that isn't there. This scene never
// touches `renderer.camera` itself, only reads `.position` for `lookAt`.
//
// 6. Task 6 raycast + screen projection.
//    - `Raycaster` and `Vec3` are both exported from the 'gpu-curtains' main
//      entry (extras/raycaster/Raycaster.d.ts, math/Vec3.d.ts). `setFromMouse(e)`
//      sets the pointer from renderer.boundingRect (CSS px); `intersectObjects
//      (objects, recursive)` returns Intersection[] pre-sorted nearest-first by
//      ray.origin.distance(point) (Raycaster.mjs) — so hits[0] is the closest
//      plane, no manual sort needed. Each Intersection carries `.object`
//      (the ProjectedMesh) and `.distance`.

import { Mesh, PlaneGeometry, MediaTexture, Sampler, Raycaster, Vec3 } from 'gpu-curtains';
import {
	CAROUSEL_VERTEX,
	CAROUSEL_FRAGMENT,
	CAROUSEL_MIRROR_VERTEX,
	CAROUSEL_MIRROR_FRAGMENT
} from '../carousel/shaders/carousel.wgsl.js';
import { wholeTurns, stepSpring, teaserPose, mirrorPose } from '../carousel/inertia.js';
import { computeQuadGeometry } from '../carousel/quadGeometry.js';
import { videoCorners } from '../carousel/planeProjection.js';
import { composeRotation } from '../carousel/scrollModel.js';
import {
	computeRingRadius,
	computeRequiredPlanes,
	computeRingPlan,
	selectPlayingTeasers
} from '../carousel/ringGeometry.js';

// Hover growth factor, applied on top of the params-derived base scale in
// layout(). Kept here rather than inline so the hover and base scale can never
// drift apart.
const HOVER_SCALE = 1.08;

// Per-second exponential rate for the hover ease, driving BOTH the scale and
// the glow off one weight so they can't drift apart. 8 is a ~250ms settle —
// slower than the 12 the glow alone used, because a scale change reads as
// jumpy at a rate the glow got away with.
const HOVER_EASE_RATE = 8;

const DEG = Math.PI / 180;

// easeOutCubic — the settle curve for the staggered slide-in. Decelerating so
// each plane arrives softly at its ring position rather than sliding in at a
// constant speed and stopping dead. Time-normalized (t in 0..1), not
// per-second, because the entrance is a fixed-duration clip, not a lerp-to-rest.
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

// Elements whose clicks must never fall through to a ring navigation — see
// handleClick. Deliberately broad: anything focusable/actionable, plus
// Tweakpane's wrapper (`.tp-dfwv`), whose sliders are plain divs and so match
// none of the standard interactive selectors.
const INTERACTIVE_SELECTOR = 'a, button, input, select, textarea, label, [role="button"], .tp-dfwv';

export class CarouselScene {
	constructor({ engine, element, teasers, onHover, onNavigate }) {
		this.engine = engine;
		// The `[data-gpu-carousel]` section. Used only as the target for the
		// hover class — see setHoverClass for why it is not <html>.
		this.element = element ?? null;
		this.destroyed = false;
		this.active = false;
		this.progress = 0; // Task 4 turns this into rotation
		this.preRoll = 0;
		this.rotation = 0; // Task 4
		this.velocitySmoothed = 0; // Task 5
		// The ring as drawn: angle `s` (radians) and speed `v`, sprung toward
		// `rotation`, which is where the scroll wants it. See inertia.js.
		this.ring = { s: 0, v: 0 };
		// Seconds elapsed since the section last activated, advanced by update()
		// while active. Drives each plane's staggered slide-in past its own delay;
		// reset to 0 in setActive so re-entering the section replays the cascade.
		this._entranceClock = 0;

		// Task 6 — raycast hover/click. `onHover(index|null)` drives WorkTeasers'
		// DOM label (via +layout.svelte context); `onNavigate(href)` is supplied
		// goto from +layout.svelte so this scene stays free of any SvelteKit dep.
		this.onHover = onHover;
		this.onNavigate = onNavigate;
		this.hoveredIndex = null;
		// [VERIFY-API] gpu-curtains ships Raycaster in the main entry (confirmed:
		// exported from 'gpu-curtains', extras/raycaster/Raycaster.d.ts).
		// setFromMouse(e) reads renderer.boundingRect (CSS px), intersectObjects
		// returns nearest-first (sorted by ray.origin.distance(point) in
		// Raycaster.mjs) so hits[0] is the closest plane.
		this.raycaster = new Raycaster(engine.curtains);
		// Reusable scratch for corner projection, so the transition's rect
		// measurement does not allocate per click.
		this._projScratch = new Vec3();
		// Teaser indices whose planes are hidden because the page transition has
		// taken over their appearance.
		this._suppressed = new Set();

		this.params = {
			// When true (the default), the radius is DERIVED from the number of
			// teasers so the planes always tile the ring exactly — see
			// ringGeometry.js. `ringRadius` below is then ignored, and only used
			// as a manual override when this is switched off in the debug panel.
			// Without this, changing which entries are featured silently breaks
			// the layout: at a fixed radius 4, five entries left a 23.6deg gap and
			// eight overlapped by 3.4deg.
			autoRadius: true,
			// Fraction of each angular slot left EMPTY between planes. Kept as a
			// fraction of the slot rather than a fixed angle or world distance so
			// the gap stays proportional: the gap-to-teaser ratio is identical at
			// any featured-entry count, where a fixed angle would look generous at
			// 5 entries and cramped at 12.
			ringGap: 0.1,
			// Most of the visible frustum a single teaser may fill, once the
			// frustum is the binding constraint (portrait/narrow viewports). On a
			// wide desktop viewport ring tiling binds instead and this does
			// nothing — which makes it effectively the MOBILE size control.
			frustumFit: 0.9,
			// Manual radius, used only when autoRadius is false.
			ringRadius: 4,
			// World Z of the ring CENTER, defaulting to the camera's own Z so the
			// viewer sits at the ring's centre and only an arc is ever visible.
			// Camera itself is untouched at (0,0,10) — see header note above and
			// the brief's "Ring placement" section. Do not move/re-fov the camera;
			// move the ring instead by changing this value.
			ringDepth: 10,
			// Sized to fill the view rather than float in it. With the camera AT
			// the ring's centre, a plane's on-screen size is its angular width,
			// 2*atan((planeWidth/2) / ringRadius) — so these are tuned against the
			// frustum, not picked by eye. At ringRadius 4 with the default fov 50
			// on a 16:9 viewport the visible world box is ~6.63 x 3.73 units, so
			// 3.6 x 2.03 covers ~54% of the width and ~54% of the height (the
			// previous 1.6 x 0.9 covered only ~24%, which is why teasers read as
			// small islands with a large dead gap between them).
			// planeHeight was tuned UP to 2.2 in the debug panel (from the 16:9
			// value 2.025 = 3.6 / 1.7778), so the plane is now slightly taller than
			// the 16:9 source videos — cover-fit crops a little off top/bottom.
			// No longer branched on a mobile tier. Once frustum fitting binds
			// (any narrow viewport) the radius scales with these, so only their
			// ASPECT reaches the screen — the absolute values cancel out. The old
			// mobile pair differed from these by 0.5% in aspect, so dropping the
			// branch is behaviour-neutral and removes a knob that looked like a
			// mobile size control but was not one. frustumFit is that control.
			planeWidth: 3.6,
			planeHeight: 2.2,
			// World-unit padding added around the video on every side, so the
			// fragment shader has somewhere to draw the outer glow. Default is
			// ~2x the 16px glow blur converted to world units (16/782 * 3.6 =
			// 0.074), giving the falloff room to reach zero before the quad edge.
			// 782px is the plane's on-screen width at a 1440px viewport, from
			// its NDC half-width tan(24.2deg)/tan(39.65deg) = 0.543.
			glowPad: 0.15,
			// World units. Started from --border-radius: 0.2rem (3.2px → 0.0147 at
			// the 1440px reference viewport), then tuned to 0.02 in the debug panel
			// for slightly rounder corners. Fixed world value — cannot track rem at
			// every viewport size (see the spec's non-goals).
			cornerRadius: 0.02,
			// World units. ~0.5px at the 1440px reference viewport (1/782 * 3.6 is
			// ~1px); tuned down to a thinner border in the debug panel.
			borderWidth: 0.002,
			// World units. Started from a 16px outer blur at the 1440px reference
			// viewport (16/782 * 3.6 = 0.074, matching .media's `box-shadow: 0 0
			// 16px`); tuned up to 0.142 (~31px) in the debug panel for a broader
			// glow.
			glowRadius: 0.142,
			// World units. Started from 12px inner blur (`inset 0 0 12px` ≈ 0.055),
			// tuned down to 0.032 in the debug panel for a tighter inset glow.
			glowInset: 0.032,
			// Base glow opacity at rest. The glow is ALWAYS on (matching the
			// detail page's .media), not hover-only. Tuned down from 0.6 to 0.26.
			glowStrength: 0.26,
			// Multiplier applied to glowStrength for the hovered item. Tuned from 1.8.
			hoverGlowBoost: 1.5,
			// Vertical darkening overlay, originally mirroring ProjectHeader's
			// :after gradient (rgba(0,0,0,0.95) edges → 0.666 midpoint); softened to
			// 0.85 / 0.5 in the debug panel so the teaser video reads brighter.
			gradientEdge: 0.85,
			gradientMid: 0.5,
			rotationsPerScroll: 1,
			// Turns contributed by the approach (see the approach trigger in
			// +layout.svelte). Chosen so the ANGULAR RATE matches the pinned
			// section's exactly, making the handover velocity-continuous rather
			// than just position-continuous: the pin turns 1 rotation over ~200vh
			// (1.8deg/vh), and the approach spans 20vh, so 20 * 1.8 = 36deg =
			// 0.1 turns. Raising this makes the ring visibly accelerate into the
			// pin; lowering it makes it stall.
			preRollTurns: 0.1,
			// How far the ring pushes outward at full speed, and how quickly. Both
			// tuned in the debug panel.
			velocitySmoothing: 3, // per-second lerp rate, Task 5
			maxVelocityBoost: 2.28,

			// --- Spin inertia and floor reflection ---
			// The floor sits this far below a resting teaser. World units.
			floorGap: 0.06,
			// Lift (world units) and angles (degrees) at full speed: turn drags the
			// trailing edge behind the spin, swing throws the base outward.
			inertiaLift: 0.35,
			inertiaTurn: 14,
			inertiaSwing: 5,
			// Spring pulling the ring toward the scroll. Lower stiffness is a heavier
			// ring. Damping is a ratio: 1 or more slides to a stop, longer the higher it
			// is; below 1 the ring swings past and reverses.
			inertiaStiffness: 8,
			inertiaDamping: 1.3,
			// Ring speed (radians per second) that counts as fast.
			inertiaFullSpeed: 2.5,
			// Reflection opacity at the floor, fade per teaser height, and blur radius
			// per world unit of height above the floor.
			reflectionStrength: 0.8,
			reflectionFalloff: 1.5,
			reflectionBlur: 0.04,

			// --- Staggered slide-in entrance ---
			// When the section activates, the planes no longer pop in all at once;
			// each slides in from the left and fades up, one after the next, ordered
			// left→right by on-screen position. Only the front arc is visible at a
			// time, so what reads is a single item arriving, then the next.
			//
			// Seconds between consecutive planes starting their slide. The total
			// intro time is count * this, but back-of-ring planes reveal off-screen,
			// so only the visible sweep is perceived.
			entranceStagger: 0.15,
			// Seconds each plane takes to slide+fade from its offset to home.
			entranceDuration: 0.6,
			// World units a plane starts to the LEFT of its ring position, easing to
			// 0. Tuned down to 0.2 in the debug panel — a small, subtle drift-in
			// rather than the original ~half-plane-width (2.0) slide.
			entranceSlide: 0.2
		};

		this.ringCenter = { x: 0, y: 0, z: this.params.ringDepth };

		// Every featured entry with a resolvable video gets a source. There is no
		// longer a mobile cap.
		//
		// The old `withVideo.slice(0, 4)` on mobile was framed as a decode budget,
		// but slicing does not thin the ring — it DROPS entries 5+ outright, so
		// mobile visitors never saw half the featured work (the .sr-only links in
		// WorkTeasers still listed them, so only the visual ring was affected).
		// Decode cost is now bounded by playback gating in updatePlayback()
		// instead, which tracks the visible arc rather than the entry count — a
		// strictly better budget, and one that does not hide content.
		//
		// Entries with `teaserUrl: null` have no video to show in 3D and are
		// skipped here; their DOM link still exists via WorkTeasers.svelte.
		this.teasers = teasers
			.filter((t) => !!t.teaserUrl)
			.map((teaser, index) => this.createTeaserSource(teaser, index));

		// Planes are built separately from sources, because how MANY planes the
		// ring needs is a property of the VIEWPORT, not of the content — see
		// syncPlanes and ringGeometry.computeRequiredPlanes.
		this.items = [];
		// Parallel array of just the meshes, for the raycaster. Initialized here
		// rather than only in syncPlanes, which early-returns when there are no
		// teasers at all and would otherwise leave this undefined.
		this.meshes = [];
		this.planeCount = 0;
		this.syncPlanes();

		this.unsubFrame = engine.onFrame(() => this.update());
		this.unsubBusy = engine.busyWhile(() => this.active);

		// The carousel is several screens down the page (3 on a phone, 4 on desktop):
		// download its videos once it is 1.5 screens away, not on page load.
		this._nearby = new IntersectionObserver(
			(entries) => {
				if (!entries.some((entry) => entry.isIntersecting)) return;
				this._nearby.disconnect();
				this.loadVideos();
			},
			{ rootMargin: '150% 0px' }
		);
		if (element) this._nearby.observe(element);

		// A viewport change alters how many planes the ring needs (a portrait
		// phone needs ~14 where a desktop needs ~5), so the ring is rebuilt on
		// resize. syncPlanes no-ops unless the required count actually changed.
		this.unsubResize = engine.onResize(() => this.syncPlanes());

		// Bound so removeEventListener works in destroy(). Attached to window (not
		// the canvas) — the canvas is `position: fixed` fullscreen behind all
		// content, and setFromMouse reads renderer.boundingRect, so window coords
		// map directly. `click` fires after `touchend` on mobile, giving tap-to-
		// navigate for free (flagged for real-device confirmation in Task 7 QA).
		this._onPointerMove = (e) => this.handlePointerMove(e);
		this._onClick = (e) => this.handleClick(e);
		window.addEventListener('pointermove', this._onPointerMove);
		window.addEventListener('click', this._onClick);
	}

	// One video source per unique teaser. Shared by every plane showing that
	// teaser, so repeating a teaser around the ring costs meshes, not decoders.
	createTeaserSource(teaser, index) {
		const sampler = new Sampler(this.engine.curtains, {
			label: `carousel-sampler-${index}`,
			name: 'videoSampler',
			magFilter: 'linear',
			minFilter: 'linear'
		});

		const texture = new MediaTexture(this.engine.curtains, {
			label: `carousel-video-${index}`,
			name: 'videoTexture'
		});

		const source = {
			teaser,
			index,
			texture,
			sampler,
			loaded: false,
			playing: false,
			inView: true
		};

		// [VERIFY-API #2] Registered before loadVideo() so the synchronous
		// already-ready path still fires it. Callback receives the real
		// <video> element (see header note #2) — safe to .play() directly.
		texture.onSourceLoaded(() => {
			if (this.destroyed) return;
			source.loaded = true;
			if (this._loadFirst?.every((s) => s.loaded)) {
				this._loadFirst = null;
				// Scrolling down brings teasers into view last to first.
				this.startLoading([...this.teasers].reverse());
			}
			// Playback is decided by updatePlayback() off the ring's rotation, so
			// a video that finishes loading is NOT started here — doing so would
			// start off-screen teasers decoding and defeat the gating. The next
			// frame's updatePlayback picks it up if it belongs on screen.
		});
		// loadVideo() would download right away. The texture still needs its video
		// now (it decides the shader's binding type), so hand it one with the same
		// attributes that waits for loadVideos() or play().
		const video = document.createElement('video');
		video.preload = 'none';
		video.muted = true;
		video.loop = true;
		video.crossOrigin = 'anonymous';
		video.setAttribute('playsinline', '');
		video.src = teaser.teaserUrl;
		texture.useVideo(video);
		// gpu-curtains re-imports the video frame every frame, even for planes with
		// visible = false. Skip it while no plane of this teaser can be seen.
		const update = texture.update.bind(texture);
		texture.update = () => {
			if (source.inView || !texture.sourcesUploaded) update();
		};
		return source;
	}

	// The teasers in view on arrival first, so the others don't slow them down.
	// updatePlayback's play() fetches any teaser that comes into view sooner.
	loadVideos() {
		const inView = this.teasersInView();
		this._loadFirst = this.teasers.filter((source) => inView.has(source.index));
		this.startLoading(this._loadFirst);
	}

	startLoading(sources) {
		for (const { texture } of sources) {
			const video = texture.sources[0].source;
			video.preload = 'auto';
			// load() would restart a video that play() already started.
			if (video.networkState === HTMLMediaElement.NETWORK_IDLE && video.readyState === 0)
				video.load();
		}
	}

	// Uniforms shared by a teaser and its reflection. A fresh object per call,
	// because each mesh owns its values.
	surfaceUniforms(geo) {
		return {
			// Half-extents in world units, measured from the plane
			// centre. quadHalf converts uv into plane-local world
			// coordinates; videoHalf is where the video actually sits
			// inside that quad.
			quadHalf: { type: 'vec2f', value: [geo.quadHalfX, geo.quadHalfY] },
			videoHalf: { type: 'vec2f', value: [geo.videoHalfX, geo.videoHalfY] },
			cornerRadius: { type: 'f32', value: this.params.cornerRadius },
			borderWidth: { type: 'f32', value: this.params.borderWidth },
			glowRadius: { type: 'f32', value: this.params.glowRadius },
			glowInset: { type: 'f32', value: this.params.glowInset },
			glowStrength: { type: 'f32', value: this.params.glowStrength },
			hover: { type: 'f32', value: 0 },
			gradientEdge: { type: 'f32', value: this.params.gradientEdge },
			gradientMid: { type: 'f32', value: this.params.gradientMid },
			// Staggered slide-in weight (0..1), multiplied into the shader's
			// output alpha. Born fully revealed when the ring is already
			// active (a resize rebuilds planes mid-view — see below — and it
			// must NOT replay the intro), otherwise 0 so setActive can play
			// the cascade from a clean transparent start.
			reveal: { type: 'f32', value: this.active ? 1 : 0 }
		};
	}

	createPlane(planeIndex, teaserIndex) {
		const source = this.teasers[teaserIndex];
		const geo = computeQuadGeometry(this.params);
		const mesh = new Mesh(this.engine.curtains, {
			label: `carousel-plane-${planeIndex}`,
			geometry: new PlaneGeometry(),
			// The quad now extends past the video (glowPad) and the shader writes
			// alpha < 1 there, so this can no longer live in the opaque bucket.
			// Moves the mesh from Scene.mjs's opaque PROJECTED category to the
			// transparent PROJECTED one, which adds a per-frame Z sort. Safe for
			// this ring: at 72deg spacing with 48.4deg-wide planes no two items
			// ever overlap on screen, so blend order cannot produce artifacts.
			transparent: true,
			shaders: {
				vertex: { code: CAROUSEL_VERTEX },
				fragment: { code: CAROUSEL_FRAGMENT }
			},
			uniforms: {
				params: {
					struct: this.surfaceUniforms(geo)
				}
			},
			// The SAME MediaTexture and Sampler instances every other plane
			// showing this teaser uses. This is what keeps decode cost tied to
			// the number of unique teasers rather than the number of planes.
			textures: [source.texture],
			samplers: [source.sampler]
		});
		// [VERIFY-API #1] PlaneGeometry's native vertex range is -1..1 (2x2
		// quad), so scale is HALF the world size — computeQuadGeometry already
		// returns it halved. See header note and quadGeometry.js.
		mesh.scale.set(geo.meshScaleX, geo.meshScaleY, 1);
		// Match the ring's current state at birth. A Mesh defaults to visible, so
		// a plane built while the section is inactive — which is exactly what a
		// resize away from the carousel does — would otherwise render over
		// whatever the user is actually looking at until the next layout() pass
		// corrects it. That window is one frame normally, but unbounded while the
		// engine is hidden, since update() (and therefore layout) does not run.
		mesh.visible = this.active;

		// Yaw first, then tilt. Setting `rotation` uses this order from now on.
		mesh.quaternion.setAxisOrder('YXZ');

		// The floor reflection: same video, posed each frame in layout(). Kept out of
		// `this.meshes`, so it is never hovered or clicked.
		const mirror = new Mesh(this.engine.curtains, {
			label: `carousel-mirror-${planeIndex}`,
			geometry: new PlaneGeometry(),
			transparent: true,
			shaders: {
				vertex: { code: CAROUSEL_MIRROR_VERTEX },
				fragment: { code: CAROUSEL_MIRROR_FRAGMENT }
			},
			uniforms: {
				params: {
					struct: {
						...this.surfaceUniforms(geo),
						floorY: { type: 'f32', value: 0 },
						reflectionStrength: { type: 'f32', value: this.params.reflectionStrength },
						reflectionFalloff: { type: 'f32', value: this.params.reflectionFalloff },
						reflectionBlur: { type: 'f32', value: this.params.reflectionBlur }
					}
				}
			},
			textures: [source.texture],
			samplers: [source.sampler]
		});
		mirror.scale.set(geo.meshScaleX, geo.meshScaleY, 1);
		mirror.visible = this.active;
		mirror.quaternion.setAxisOrder('YXZ');

		return {
			mesh,
			mirror,
			index: planeIndex,
			teaserIndex,
			// Eased 0..1 hover weight driving the scale and glow. Stepping it
			// instantly makes both snap, which reads as a glitch.
			hoverWeight: 0,
			// Staggered slide-in entrance. `entranceDelay` (seconds) is assigned in
			// setActive by on-screen x so the ring builds up left→right; layout
			// derives `entranceWeight` (eased 0..1) from `_entranceClock` past that
			// delay. Mirrors the reveal uniform's birth state so a plane created
			// while the ring is already onscreen doesn't re-run the intro.
			entranceDelay: 0,
			entranceWeight: this.active ? 1 : 0
		};
	}

	// Rebuilds the ring's planes when the viewport changes how many it needs.
	// No-ops when the count is unchanged, so a resize that does not cross a
	// threshold costs nothing.
	syncPlanes() {
		if (this.destroyed || !this.teasers.length) return;
		const camera = this.engine.curtains.renderer.camera;
		const bounds = this.engine.curtains.renderer.boundingRect;
		const aspect = bounds?.height > 0 ? bounds.width / bounds.height : 0;
		const required = computeRequiredPlanes({
			fovDeg: camera.fov,
			aspect,
			gap: this.params.ringGap
		});
		const { planeCount } = computeRingPlan({
			teaserCount: this.teasers.length,
			requiredPlanes: required
		});
		if (planeCount === this.planeCount) return;

		const previous = this.items;
		// Build the replacements BEFORE tearing down the old planes. Ordering is
		// load-bearing: mesh.remove() destroys any texture the renderer no longer
		// references, and these textures are shared. With the new meshes already
		// holding them, removing the old ones cannot orphan a texture and force a
		// video reload.
		const next = [];
		for (let j = 0; j < planeCount; j++) {
			// j % teaserCount, which is why planeCount must be a whole multiple of
			// the teaser count — see computeRingPlan.
			next.push(this.createPlane(j, j % this.teasers.length));
		}
		this.items = next;
		this.planeCount = planeCount;
		// Cached so hitTest does not rebuild it on every pointermove. Rebuilt here
		// because this is the only place the plane set changes.
		this.meshes = next.map((item) => item.mesh);

		for (const item of previous) {
			item.mesh.remove();
			item.mirror.remove();
		}

		// Plane indices just changed meaning, so any hover state is stale.
		if (this.hoveredIndex != null) {
			this.hoveredIndex = null;
			this.setHoverClass(false);
			this.onHover?.(null);
		}
	}

	layout(dt = 0) {
		const n = this.items.length;
		if (!n) return;
		// Recomputed every frame off the live params so the panel's planeWidth and
		// ringGap sliders stay honest, and so a change in featured-entry count
		// needs no hand-tuning at all.
		// Viewport aspect from the renderer's CSS-px rect (the same rect the
		// raycaster uses). Guarded: a zero height would make the aspect
		// non-finite, and computeRingRadius then falls back to ring tiling alone
		// rather than emitting a garbage radius.
		const camera = this.engine.curtains.renderer.camera;
		const bounds = this.engine.curtains.renderer.boundingRect;
		const aspect = bounds?.height > 0 ? bounds.width / bounds.height : 0;
		const baseRadius = this.params.autoRadius
			? computeRingRadius({
					planeWidth: this.params.planeWidth,
					planeHeight: this.params.planeHeight,
					count: n,
					gap: this.params.ringGap,
					fovDeg: camera.fov,
					aspect,
					fit: this.params.frustumFit
				})
			: this.params.ringRadius;
		const radius = baseRadius + this.velocitySmoothed;
		// Hoisted out of the loop: it depends only on params, so computing it per
		// plane allocated one object per plane per frame — 16 to 24 of them now
		// that the plane count follows the viewport, for a value that is identical
		// every time.
		const geo = computeQuadGeometry(this.params);
		const p = this.params;
		const floorY = this.ringCenter.y - geo.videoHalfY - p.floorGap;
		// Widest angle a plane can reach from its centre: glow, hover and slide-in included.
		const reach = geo.quadHalfX * HOVER_SCALE + p.entranceSlide;
		const marginDeg = Math.asin(Math.min(1, reach / baseRadius)) / DEG + 2;
		const inView = this.active ? this.teasersInView(marginDeg) : null;
		for (const source of this.teasers) source.inView = !!inView?.has(source.index);
		for (const item of this.items) {
			// `n` rather than the item's own captured `count`, so the angular
			// spacing and the radius above are always derived from the same
			// number — they would silently disagree if the two ever drifted.
			const angle = this.ring.s + (item.index / n) * Math.PI * 2;
			// Staggered slide-in: eased 0..1 weight for THIS plane, advancing once
			// the shared clock passes the plane's own delay (assigned left→right in
			// setActive). At weight 0 the plane sits `entranceSlide` to the left and
			// is fully transparent (reveal uniform), so it waits invisibly until its
			// turn rather than parked at the offset; at 1 it's home at full opacity.
			const eDur = this.params.entranceDuration;
			const eT = eDur > 0 ? (this._entranceClock - item.entranceDelay) / eDur : 1;
			item.entranceWeight = easeOutCubic(Math.max(0, Math.min(1, eT)));
			const slideX = (item.entranceWeight - 1) * this.params.entranceSlide;
			// Ease the hover weight FIRST, then derive scale from it. A hard
			// `index === hoveredIndex ? HOVER_SCALE : 1` snapped the plane between
			// two sizes in a single frame and read as a glitch. The glow rides the
			// same weight, so scale and glow move together rather than one jumping
			// ahead of the other.
			const hoverTarget = item.index === this.hoveredIndex ? 1 : 0;
			const hoverRate = 1 - Math.exp(-HOVER_EASE_RATE * dt);
			item.hoverWeight += (hoverTarget - item.hoverWeight) * hoverRate;
			const hoverScale = 1 + (HOVER_SCALE - 1) * item.hoverWeight;
			const x = this.ringCenter.x + radius * Math.sin(angle) + slideX;
			const z = this.ringCenter.z - radius * Math.cos(angle);
			// Face the viewer by yaw alone. lookAt() would undo the tilt and pitch
			// lifted teasers back toward the camera.
			const yaw = Math.atan2(camera.position.x - x, camera.position.z - z);
			const pose = teaserPose({
				s: this.spin,
				yaw,
				hoverScale,
				halfH: geo.videoHalfY,
				floorY,
				floorGap: p.floorGap,
				lift: p.inertiaLift,
				turn: p.inertiaTurn * DEG,
				swing: p.inertiaSwing * DEG
			});
			// Defensive: a non-finite position must never reach the GPU
			// transform — Phase 2's repeated machine-hang incidents trace to
			// exactly this failure mode (see the clamp in the former 2D logo renderer, since deleted).
			// Live scroll and velocity both feed this now, so it is a real guard
			// rather than a precaution.
			if (![x, z, pose.y, pose.pitch, pose.yaw].every(Number.isFinite)) {
				item.mesh.visible = false;
				item.mirror.visible = false;
				continue;
			}
			// Visibility is gated by `this.active` (set by setActive, driven by
			// ScrollTrigger's onEnter/onLeave — Task 4), not hardcoded true:
			// this runs every frame via update(), so a hardcoded true here would
			// fight setActive(false)'s own `mesh.visible = false` on the very
			// next frame.
			const visible =
				this.teasers[item.teaserIndex].inView && !this._suppressed.has(item.teaserIndex);
			const poses = [
				[item.mesh, pose],
				[item.mirror, mirrorPose(pose, floorY)]
			];
			for (const [mesh, { y, pitch, yaw }] of poses) {
				mesh.visible = visible;
				mesh.position.set(x, y, z);
				mesh.rotation.set(pitch, yaw, 0);
				// Scale is re-applied every frame from params, so the debug panel's
				// planeWidth/planeHeight/glowPad sliders stay live. Hover is folded in
				// here rather than written from a second place, so the two can't fight.
				mesh.scale.set(geo.meshScaleX * hoverScale, geo.meshScaleY * hoverScale, 1);
				// The uniforms stay UNSCALED by hover: hover grows the whole plane via
				// mesh.scale, and the shader works in the plane's own local space, so
				// scaling these too would double-apply the hover and shrink the video
				// inside its own quad.
				const u = mesh.uniforms.params;
				u.quadHalf.value = [geo.quadHalfX, geo.quadHalfY];
				u.videoHalf.value = [geo.videoHalfX, geo.videoHalfY];
				u.cornerRadius.value = p.cornerRadius;
				u.borderWidth.value = p.borderWidth;
				u.glowRadius.value = p.glowRadius;
				u.glowInset.value = p.glowInset;
				u.glowStrength.value = p.glowStrength;
				u.hover.value = item.hoverWeight * p.hoverGlowBoost;
				u.gradientEdge.value = p.gradientEdge;
				u.gradientMid.value = p.gradientMid;
				u.reveal.value = item.entranceWeight;
			}
			const m = item.mirror.uniforms.params;
			m.floorY.value = floorY;
			m.reflectionStrength.value = p.reflectionStrength;
			m.reflectionFalloff.value = p.reflectionFalloff / (2 * geo.videoHalfY);
			m.reflectionBlur.value = p.reflectionBlur;
		}
	}

	setProgress(p) {
		// Defensive finite guard (Global Constraints): `p` is ScrollTrigger's
		// own `self.progress`, always finite in practice, but a NaN here would
		// otherwise flow straight into `rotation` and then into every mesh's
		// GPU transform via layout() — same discipline as LogoParticlesScene's
		// tilt accumulator guard and layout()'s own NaN clamp above. Skipping
		// the update on bad input (rather than coercing to 0) keeps the last
		// good rotation instead of snapping the ring.
		if (!Number.isFinite(p)) return;
		this.progress = p;
		// `p`'s sign/direction already encodes scroll direction via
		// ScrollTrigger's monotonic-with-scroll-direction `progress` — no extra
		// sign logic needed here (see brief's Interfaces note).
		this.updateRotation();
	}

	// 0..1 across the section's approach, from a scrubbed ScrollTrigger that
	// ends where the pin begins. Same finite guard as setProgress: a NaN would
	// flow into rotation and from there into every mesh's GPU transform.
	setPreRoll(p) {
		if (!Number.isFinite(p)) return;
		this.preRoll = p;
		this.updateRotation();
	}

	updateRotation() {
		const rotation = composeRotation({
			preRoll: this.preRoll,
			progress: this.progress,
			rotationsPerScroll: this.params.rotationsPerScroll,
			preRollTurns: this.params.preRollTurns
		});
		this.ring.s += wholeTurns(rotation - this.rotation);
		this.rotation = rotation;
	}

	// The ring's speed as a smooth -1..1, where +-1 is flat out.
	get spin() {
		return Math.tanh(this.ring.v / this.params.inertiaFullSpeed);
	}

	// Returns the item index under the pointer, or null. Early-returns off-pin so
	// hover/click are inert outside the active section (the DOM .sr-only links
	// remain the keyboard/AT path regardless — this raycast is a mouse/touch
	// enhancement, not the only way in).
	hitTest(e) {
		if (!this.active || !this.items.length) return null;
		this.raycaster.setFromMouse(e);
		const hits = this.raycaster.intersectObjects(this.meshes, false);
		if (!hits.length) return null;
		const hitMesh = hits[0].object; // nearest-first, sorted in Raycaster.mjs
		const index = this.items.findIndex((item) => item.mesh === hitMesh);
		return index === -1 ? null : index;
	}

	// Screen positions (CSS px) of a teaser's four VIDEO corners, ordered top-left,
	// top-right, bottom-right, bottom-left, for the page transition to start from.
	// Null if any corner is non-finite or behind the camera.
	//
	// Projects the video's corners, not the plane's, which include glow padding
	// (see planeProjection.js). Uses renderer.boundingRect, the same CSS-px,
	// viewport-relative rect as the hit test; getCanvasSize() is device px.
	projectVideoCorners(mesh) {
		const camera = this.engine.curtains.renderer.camera;
		const bounds = this.engine.curtains.renderer.boundingRect;
		if (!bounds?.width || !bounds?.height) return null;
		const [bl, br, tl, tr] = videoCorners(computeQuadGeometry(this.params));
		const corners = [];
		for (const [cx, cy] of [tl, tr, br, bl]) {
			const v = this._projScratch.set(cx, cy, 0);
			v.applyMat4(mesh.worldMatrix).applyMat4(camera.viewMatrix);
			// The camera looks down -Z. Past the near plane a point would project
			// mirrored through the viewer.
			if (!(v.z < -camera.near)) return null;
			v.applyMat4(camera.projectionMatrix);
			const x = bounds.left + (v.x * 0.5 + 0.5) * bounds.width;
			const y = bounds.top + (0.5 - v.y * 0.5) * bounds.height;
			if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
			corners.push([x, y]);
		}
		return corners;
	}

	// Hands a teaser's <video> to the page transition: playback gating and
	// destroy() leave it alone from here. Started if gating had it paused.
	releaseVideo(teaserIndex) {
		const source = this.teasers[teaserIndex];
		if (!source) return;
		source.released = true;
		source.texture.sources[0]?.source?.play?.().catch(() => {});
	}

	// Takes it back when the navigation did not happen.
	reclaimVideo() {
		for (const source of this.teasers) {
			if (!source.released) continue;
			source.released = false;
			source.playing = true; // releaseVideo started it; gating re-pauses if due
		}
	}

	// Hides a single teaser's planes by index, for the page transition: the
	// overlay takes over that teaser's appearance, and leaving the planes visible
	// would let them show behind a partly transparent overlay mid-zoom. Hides
	// EVERY plane for that teaser, since a teaser can occupy several around the
	// ring.
	//
	// layout() re-derives visibility from `this.active` every frame, so this
	// cannot simply set mesh.visible — it would be overwritten on the next
	// frame. The suppression set is consulted there instead.
	suppressTeaser(teaserIndex) {
		if (teaserIndex == null || teaserIndex < 0) return;
		this._suppressed.add(teaserIndex);
	}

	clearSuppressed() {
		this._suppressed.clear();
	}

	// Drives the pointer cursor (and doubles as a DOM-inspectable QA signal, since
	// the WebGPU canvas cannot be read back from a page-level probe).
	//
	// Deliberately toggled on the SECTION, not on <html>. `cursor` is inherited,
	// so a root-level toggle invalidates styles for every element on the page —
	// measured at 4.5ms per toggle against 2142 elements, 1001 of them SplitText
	// character divs. That is 27% of a 16.7ms frame burned every time the hover
	// state flipped, which is what made the rotating ring stagger. Scoped to the
	// section the same measurement is 0ms.
	setHoverClass(on) {
		this.element?.classList.toggle('is-hovering', on);
	}

	handlePointerMove(e) {
		const index = this.hitTest(e);
		if (index === this.hoveredIndex) return;
		this.hoveredIndex = index;
		this.setHoverClass(index != null);
		// `index` is a PLANE index; consumers want the TEASER, since a teaser can
		// occupy several planes around the ring.
		this.onHover?.(index == null ? null : this.items[index].teaserIndex);
	}

	handleClick(e) {
		// The listener is on `window`, not the canvas — the canvas is fixed and
		// sits BEHIND all page content, so it is never the event target for a
		// click over any DOM element. Without this check, clicking any DOM UI
		// that happens to overlap the ring's screen area would do its own thing
		// AND navigate to whichever teaser was behind it.
		//
		// Today that is latent only by accident (the .sr-only links are clipped
		// to 1px, the hover label is pointer-events: none, and the debug panel
		// sits in a corner the planes don't reach). Anything placed over the ring
		// later would trip it, so gate on the target rather than on that luck.
		if (e.target instanceof Element && e.target.closest(INTERACTIVE_SELECTOR)) return;
		const index = this.hitTest(e);
		if (index == null) return; // click on a ring gap / empty space: no-op
		const item = this.items[index];
		const source = this.teasers[item.teaserIndex];
		const video = source.texture.sources[0]?.source;
		const { params } = this;
		const geo = computeQuadGeometry(params);
		// Everything the overlay needs to look like this teaser on its first frame,
		// as fractions of the video's own size.
		this.onNavigate?.({
			href: source.teaser.href,
			slug: source.teaser.slug,
			teaserIndex: item.teaserIndex,
			video: video ?? null,
			corners: this.projectVideoCorners(item.mesh),
			look: {
				radiusX: params.cornerRadius / params.planeWidth,
				radiusY: params.cornerRadius / params.planeHeight,
				glow: params.glowRadius / params.planeWidth,
				glowAlpha: Math.min(
					1,
					params.glowStrength * (1 + item.hoverWeight * params.hoverGlowBoost)
				),
				// The shader's darkening runs across the padded quad, so the video's own
				// edge is slightly lighter than gradientEdge.
				edge:
					params.gradientMid +
					(params.gradientEdge - params.gradientMid) * (geo.videoHalfY / geo.quadHalfY),
				mid: params.gradientMid
			}
		});
	}

	setActive(isActive) {
		if (this.active === isActive) return;
		this.active = isActive;
		this.engine.wake();
		// Leaving the pinned window: proactively clear any hover state. The
		// pointer may not move again for a while, so we can't rely on the next
		// handlePointerMove to notice the section went inactive — the hovered
		// plane would otherwise stay scaled up and the cursor stranded morphed
		// around a plane that's about to be hidden.
		if (!isActive && this.hoveredIndex != null) {
			// Clearing hoveredIndex is enough to drop the hover scale — layout()
			// derives it from this field every frame.
			this.hoveredIndex = null;
			this.setHoverClass(false);
			this.onHover?.(null);
		}
		if (isActive) {
			// (Re)arm the staggered slide-in. The clock restarts at 0 and each plane
			// gets a delay by its on-screen x at THIS rotation, so the ring builds up
			// left→right — one item slides in, then the next. Ordering by sin(angle)
			// is enough: radius is common to every plane this frame, so sin alone
			// ranks them left→right without needing the (viewport-dependent) radius.
			// Only the visible front arc reads; back-of-ring planes take the later
			// delays but reveal off-screen.
			this._entranceClock = 0;
			const n = this.items.length;
			const ordered = this.items
				.map((item) => ({ item, x: Math.sin(this.rotation + (item.index / n) * Math.PI * 2) }))
				.sort((a, b) => a.x - b.x);
			ordered.forEach(({ item }, order) => {
				item.entranceDelay = order * this.params.entranceStagger;
				item.entranceWeight = 0;
			});
		}
		for (const item of this.items) {
			// `visible` skips the draw, not the video import (see createTeaserSource).
			// layout() also re-applies this every frame off
			// `this.active` so a mid-transition frame can't desync mesh
			// visibility from the active flag.
			item.mesh.visible = isActive;
			item.mirror.visible = isActive;
		}
		// Leaving the section pauses everything; entering hands playback back to
		// updatePlayback, which decides per teaser from the ring's rotation.
		if (!isActive) {
			for (const source of this.teasers) this.setSourcePlaying(source, false);
		}
	}

	setSourcePlaying(source, shouldPlay) {
		if (source.released || source.playing === shouldPlay) return;
		const video = source.texture.sources[0]?.source;
		if (!video) return; // not loaded yet — a later frame picks it up
		source.playing = shouldPlay;
		if (shouldPlay) {
			// Autoplay can still reject before a user gesture on some browsers even
			// though these videos are muted+loop (MediaTexture.mjs sets muted=true);
			// swallow the rejection rather than throwing.
			video.play?.().catch(() => {});
		} else {
			video.pause?.();
		}
	}

	// Plays only the teasers with a plane near the visible arc, pausing the rest.
	//
	// This is what lets the plane count follow the viewport without the video
	// count following it too. A portrait phone needs ~14 planes to close the gaps
	// between teasers, but still only shows one at a time — so it decodes a
	// couple of videos, fewer than the old hardcoded 4-teaser cap, while showing
	// every featured entry instead of the first four.
	updatePlayback() {
		if (!this.active || !this.items.length) return;
		const playing = this.teasersInView();
		for (const source of this.teasers) {
			this.setSourcePlaying(source, playing.has(source.index));
		}
	}

	teasersInView(marginDeg) {
		const camera = this.engine.curtains.renderer.camera;
		const bounds = this.engine.curtains.renderer.boundingRect;
		const aspect = bounds?.height > 0 ? bounds.width / bounds.height : 0;
		return selectPlayingTeasers({
			planeCount: this.items.length,
			teaserCount: this.teasers.length,
			rotation: this.ring.s,
			fovDeg: camera.fov,
			aspect,
			marginDeg
		});
	}

	update() {
		if (this.destroyed || this.engine.hidden) return;

		// Real per-frame dt (seconds), clamped to ~2 frames so a stalled tab that
		// resumes doesn't apply one giant lerp step — same performance.now()-based
		// dt pattern as FluidScene/LogoParticlesScene, not a fixed per-frame
		// constant (which would tie the ease rate to the display's refresh rate).
		const now = performance.now();
		const dt = Math.min((now - (this._lastFrameTime ?? now)) / 1000, 0.033);
		this._lastFrameTime = now;

		// Off screen, and on the first frame after activating, the ring sits exactly
		// where the scroll is. Otherwise restoring a scroll position would spin it.
		if (!this.active || this._entranceClock === 0) {
			this.ring = { s: this.rotation, v: 0 };
		}
		this.ring = stepSpring(this.ring, {
			target: this.rotation,
			stiffness: this.params.inertiaStiffness,
			damping: this.params.inertiaDamping,
			dt
		});

		// Outward radius push with speed, either direction. Frame-rate-independent
		// ease, which returns to 0 as the ring comes to rest.
		const target = Math.abs(this.spin) * this.params.maxVelocityBoost;
		const rate = 1 - Math.exp(-this.params.velocitySmoothing * dt);
		this.velocitySmoothed += (target - this.velocitySmoothed) * rate;

		// Advance the entrance clock only while active. Frozen when inactive so the
		// cascade always starts from 0 on the NEXT activation (setActive resets it
		// too — this just stops it drifting forward while the ring is offscreen).
		if (this.active) this._entranceClock += dt;

		this.layout(dt);
		this.updatePlayback();
	}

	destroy() {
		this.destroyed = true;
		this.unsubFrame();
		this.unsubBusy();
		this.unsubResize?.();
		this._nearby.disconnect();
		window.removeEventListener('pointermove', this._onPointerMove);
		window.removeEventListener('click', this._onClick);
		this.setHoverClass(false);
		// Mirror setActive(false)'s hover reset. Without this the consumer's
		// hovered-index state survives the scene: on the device-lost path
		// (+layout.svelte) the page stays mounted while the ring is destroyed, so
		// WorkTeasers' label would sit onscreen naming a teaser that no longer
		// exists. Guarded on hoveredIndex so a teardown from a non-hovered state
		// doesn't fire a redundant null.
		if (this.hoveredIndex != null) {
			this.hoveredIndex = null;
			this.onHover?.(null);
		}
		// Pause every <video> BEFORE tearing down the meshes: once the meshes are
		// gone nothing samples the elements, but an un-paused video keeps
		// decoding frames in the background. Done per SOURCE rather than per
		// plane now that several planes can share one video.
		for (const source of this.teasers) {
			if (source.released) continue; // the page transition owns this one now
			source.texture.sources[0]?.source?.pause?.();
			source.playing = false;
		}
		for (const item of this.items) {
			item.mesh.remove();
			item.mirror.remove();
		}
		// Once every plane is gone. The planes don't release textures they share, and the
		// renderer's list of them would keep this scene and its videos in memory.
		for (const source of this.teasers) source.texture.destroy();
		this.items = [];
		this.meshes = [];
		this.planeCount = 0;
	}
}
