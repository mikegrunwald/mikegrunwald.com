<script>
	import '../app.scss';
	import 'lenis/dist/lenis.css';
	import { SvelteLenis, useLenis } from 'lenis/svelte';
	import { onMount, onDestroy, setContext, tick } from 'svelte';
	import { ScrollTrigger } from 'gsap/ScrollTrigger';
	import { SplitText } from 'gsap/dist/SplitText';
	import { gsap } from 'gsap/dist/gsap';
	import CursorDot from '$lib/components/CursorDot.svelte';
	import FloatingMenu from '$lib/components/FloatingMenu.svelte';
	import { beforeNavigate, afterNavigate, goto, preloadData } from '$app/navigation';
	import { page } from '$app/state';
	import { createEngine } from '$lib/gpu/engine.js';
	import { FluidScene } from '$lib/gpu/scenes/FluidScene.js';
	import { createGrainPass } from '$lib/gpu/passes/GrainPass.js';
	import { scrollProgress } from '$lib/gpu/fluid/grading.js';
	import { LogoParticlesScene } from '$lib/gpu/scenes/LogoParticlesScene.js';
	import { CarouselScene } from '$lib/gpu/scenes/CarouselScene.js';
	import { ArchiveRevealScene } from '$lib/gpu/scenes/ArchiveRevealScene.js';
	import { shouldLoopRunway, wrapScrollPosition } from '$lib/gpu/carousel/scrollModel.js';
	import TransitionVideo from '$lib/components/TransitionVideo.svelte';
	import { setHandoff, clearHandoff } from '$lib/transitionHandoff.js';
	import { trackClick, trackPageView } from '$lib/track';

	gsap.registerPlugin(ScrollTrigger, SplitText);

	beforeNavigate((nav) => {
		// Any navigation other than the transition's own abandons it.
		if (transition && nav.to?.url.pathname.replace(/\/$/, '') !== transition.href) endTransition();

		// Only the homepage carries a position worth restoring — it is the only
		// route with the carousel.
		if (nav.from?.url?.pathname === '/') {
			homeScrollY = window.scrollY;
		}
	});
	afterNavigate((nav) => {
		// GA4 page view for every route, including the first document load
		// (nav.type === 'enter') — app.html sets send_page_view: false precisely so
		// this one path owns all of them. Awaiting tick() lets the new page's
		// <svelte:head> flush first, so trackPageView reads the route's own
		// document.title rather than the previous page's. Not awaited by the
		// caller: analytics must not sit in front of the scroll restore below.
		tick().then(trackPageView);

		// Returning to the homepage restores where you were, so zooming into a
		// project and coming back does not throw you to the hero. Every other
		// navigation still resets to the top, which is what you want when
		// arriving somewhere new.
		const returningHome = nav.to?.url?.pathname === '/' && homeScrollY != null;
		if (lenis.current) {
			// Lenis still has the previous page's height, and would clamp to it.
			lenis.current.resize();
			lenis.current.scrollTo(returningHome ? homeScrollY : 0, { immediate: true });
		}
		// Deliberately NOT cleared here. beforeNavigate captures the position on
		// the way OUT of the homepage, and this runs on that same navigation —
		// clearing it would wipe the value that was just recorded, so back would
		// always land at the top. It is overwritten on the next departure from
		// home, which is the only time it can go stale.
		syncParticlesScene();
		syncCarouselScene();
		syncArchiveScene();
		// ScrollTrigger measured its positions against the previous document.
		// Without this the restored scroll lands at the right pixel but the pin
		// and its progress are computed from stale offsets, so the ring's
		// rotation does not match where the scroll actually is.
		if (returningHome) ScrollTrigger.refresh();
		engine?.wake(); // draw the frame that clears the last page's scenes
	});

	let { children } = $props();

	const lerp = 0.0666;
	let autoRaf = $state(true);
	let options = $derived({ lerp, autoRaf, syncTouch: true, syncTouchLerp: lerp });

	let canvas;
	let canvasLive = $state(false);
	let engine;
	let fluidScene;
	let grainPass;
	let debugPanel;
	let forcedProgress = null;
	let unsubGrainResize;
	let unsubDeviceLost;
	let logoScene;
	let creatingParticles = false;
	let carouselScene;
	let carouselTrigger;
	let carouselPreRollTrigger;
	let creatingCarousel = false;
	let archiveScene;
	// Re-entrancy guard for the runway wrap. Without it the programmatic scroll
	// triggers another ScrollTrigger.update, which can re-enter onUpdate while
	// progress is still >= 1 and wrap repeatedly in a single frame.
	let wrappingRunway = false;

	// Scroll position on the homepage when we last navigated away from it, so
	// returning lands back at the carousel rather than the top of the page.
	// Rotation needs no equivalent: it is derived from scroll through the pinned
	// trigger, so restoring position restores it, and storing it separately
	// would create a second source of truth that could disagree.
	let homeScrollY = null;

	// The in-flight zoom's payload from CarouselScene.handleClick or a case-study
	// card, or null. Raw, because it holds a live <video>.
	let transition = $state.raw(null);
	let menuHomeResetCleanup;

	// Carousel or case-study card click -> detail page, as one continuous video:
	//   1. zoom the clicked teaser's live video over the still-running page
	//   2. only once it covers the screen, swap pages underneath it
	//   3. ProjectHeader takes that same <video>, and the overlay lifts off it
	// Nothing here is on a timer. A slow route just holds on the playing video.
	setContext('project-transition', startTransition);
	function startTransition(payload) {
		if (transition) return;

		// GA click-through for the featured-work carousel. Fired before the
		// zoom/no-zoom branch so both are counted, once per navigation. The payload
		// carries only the slug, so resolve the authored title for the event label.
		const teaser = (page.data.teasers ?? []).find((t) => t.slug === payload.slug);
		if (carouselScene) {
			trackClick('featured_work_click', 'Featured Work', teaser?.title ?? payload.slug);
		}

		// Nowhere to start from, or nothing to show: navigate plainly. Not a
		// readyState check, because that also dips each time the video loops.
		if (!payload.corners || !payload.video?.videoWidth) {
			goto(payload.href);
			return;
		}

		// goto() reuses this result. A failure surfaces there.
		preloadData(payload.href).catch(() => {});
		carouselScene?.releaseVideo(payload.teaserIndex);
		// The overlay replaces this teaser, which would otherwise show around it.
		carouselScene?.suppressTeaser(payload.teaserIndex);
		transition = payload;
		window.dispatchEvent(new CustomEvent('project-transition-started'));
	}

	async function onTransitionArrived() {
		const current = transition;
		if (!current) return;
		setHandoff({ slug: current.slug, video: current.video });
		try {
			// Settles after the detail page has mounted, so ProjectHeader has the
			// video by now. Two frames let it paint.
			await goto(current.href);
			await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
		} catch {
			// Cancelled or superseded. Lift the overlay either way.
		}
		if (transition === current) endTransition();
	}

	function endTransition() {
		const { video } = transition;
		transition = null;
		clearHandoff();
		if (carouselScene) {
			// Still on the homepage: put the teaser back.
			carouselScene.reclaimVideo();
			carouselScene.clearSuppressed();
		} else if (!video.isConnected) {
			video.pause(); // no header took it, e.g. the route was an error page
		}
		// The detail page's heading entrance waits for this, so it does not play
		// out of sight under the overlay.
		window.dispatchEvent(new CustomEvent('project-transition-dismissed'));
	}

	// Teleports scroll back to the start of the pinned runway, making downward
	// scrolling loop forever. Invisible because the runway is exactly one
	// rotation, so progress 0 and progress 1 are the same ring orientation.
	function wrapRunway(self) {
		if (wrappingRunway) return;
		// `self.start`/`self.end` are document scroll positions bounding the pin.
		// wrapScrollPosition wraps modulo the runway rather than snapping to its
		// start, which is what keeps rotation continuous at speed — see its
		// comment and the tests in __tests__/scrollModel.test.js.
		const wrapped = wrapScrollPosition({
			current: self.scroll(),
			start: self.start,
			end: self.end
		});
		if (wrapped === null) return;

		wrappingRunway = true;
		// MUST go through Lenis, not window.scrollTo: Lenis owns the scroll
		// position under `root: true` and would smoothly animate straight back to
		// where it was. `immediate` skips its easing; `force` overrides any
		// in-flight scrollTo.
		//
		// Known residual: Lenis's `immediate` path calls its own reset(), which
		// zeroes velocity and stops the in-flight animation (lenis 1.3.1,
		// dist/lenis.mjs reset()). There is no supported way to shift Lenis's
		// position while keeping its animation — mutating animatedScroll/
		// targetScroll directly gets overwritten on the next frame, because the
		// running animate.fromTo still interpolates toward its captured target.
		// A wheel/trackpad flick re-establishes velocity on the next input event
		// (~1 frame), and the ring's own momentum carries it across that blip.
		lenis.current?.scrollTo(wrapped, { immediate: true, force: true });
		// Release on the next frame rather than synchronously — the scrollTo
		// above re-enters ScrollTrigger.update() before it returns.
		requestAnimationFrame(() => {
			wrappingRunway = false;
		});
	}

	// Carousel raycast hover index (Task 6). Driven by CarouselScene's onHover
	// callback, consumed by WorkTeasers.svelte's DOM label. WorkTeasers lives in
	// +page.svelte, not here, so it's exposed via context rather than a prop
	// thread — a getter keeps the read reactive across the runes boundary without
	// a store module. `null` when nothing is hovered / no carousel on the page.
	let hoveredTeaserIndex = $state(null);
	setContext('carousel-hover', {
		get index() {
			return hoveredTeaserIndex;
		}
	});

	// /dev/ routes (e.g. /dev/fluid-parity) boot their own engine + debug panel
	// directly in their +page.svelte. Booting the layout's engine there too
	// would mean two sims, two pointer listener sets, and two debug panels
	// running simultaneously — gate the whole layout engine boot off on those
	// routes and hide the layout's fixed canvas so it doesn't sit behind the
	// dev route's own panes.
	let isDevRoute = $derived(page.url.pathname.startsWith('/dev/'));

	// The floating menu is site chrome for the public site only. /dev/* routes
	// boot their own engine and debug panes, and /admin is the Decap shell —
	// neither wants a site nav floating over it.
	let showFloatingMenu = $derived(
		!page.url.pathname.startsWith('/dev/') && !page.url.pathname.startsWith('/admin')
	);

	let lenis = useLenis((lenis) => {
		if (!engine || !fluidScene) return;
		engine.setScroll({ y: lenis.scroll, velocity: lenis.velocity });
		if (forcedProgress === null) {
			fluidScene.setProgress(scrollProgress(lenis.scroll, window.innerHeight));
		}
		// SvelteLenis runs with root: true, so Lenis's wrapper IS window/
		// documentElement — window.scrollY genuinely advances as Lenis
		// animates, and ScrollTrigger's default scroller (window) already
		// agrees with it. No scrollerProxy needed; this one line is the whole
		// bridge, re-evaluating pins on Lenis's smoothed ticks rather than only
		// on native scroll events (which Lenis's own smoothing can decouple
		// from). Safe to call even before any ScrollTrigger instances exist —
		// it's a no-op walk over an empty list.
		ScrollTrigger.update();
	});

	// The canvas is `position: fixed; width: 100vw; height: 100dvh` — its box is
	// tied directly to the viewport, not to `.app`'s (content-driven) height, so
	// a plain `window` resize listener is the correct signal here (unlike the
	// fluid-parity dev route, whose canvas is sized by a CSS grid wrapper and
	// therefore needs a ResizeObserver on that wrapper instead).
	//
	// `renderer.resize()` already invokes gpu-curtains' single-slot
	// `onAfterResize` callback synchronously before returning (confirmed in
	// node_modules/gpu-curtains/dist/esm/core/renderers/GPURenderer.mjs:193-197),
	// which the engine owns exclusively and fans out via `engine.onResize()`
	// (Task 1 of Phase 2). FluidScene and the grain wiring below both subscribe
	// there instead of touching `renderer.onAfterResize` directly, so
	// `syncCanvasSize` only needs to trigger the resize itself — every consumer
	// reacts via the fan-out.
	function syncCanvasSize() {
		if (!engine) return;
		const width = window.innerWidth;
		const height = window.innerHeight;
		if (!width || !height) return;
		engine.curtains.renderer.resize({ width, height, top: 0, left: 0 });
	}

	// Keys the hero particle scene's lifecycle off the presence of
	// HeroHeader's `[data-gpu-logo]` box in the current page — present only
	// on the homepage, so this creates the scene on `/` and destroys it on
	// navigation away, recreating it on return. `creatingParticles` guards
	// against a double-create race: `LogoParticlesScene.create()` awaits an
	// async bake (bakeLogoImage), and `afterNavigate` can fire again (e.g. a
	// fast nav away and back) while that create is still in flight. The
	// `el.isConnected` recheck after the await covers the case where the
	// element that was present when the create started has since been
	// unmounted by a navigation that completed before the create resolved.
	// Safety-valve teardown hook passed into LogoParticlesScene — called from
	// inside the scene's own update() when its budget guard (budgetGuard.js)
	// decides the scene is unsafe to keep running (sustained slow frames
	// and/or unbounded heap growth). This is the single place that actually
	// destroys a killed scene and swaps the CSS logo back in, so `logoScene`
	// has one source of truth regardless of whether the teardown was
	// triggered by navigation (the `else if` branch below) or the guard.
	// The hero's CSS logo (HeroHeader's `.display::before`) is hidden by default
	// so the GPU handoff never flashes the original. That inverts the burden:
	// EVERY path where particles won't run must reveal it explicitly, or the
	// hero is simply empty. The paths are: no engine (no WebGPU / reduced
	// motion), `?noparticles`, a failed scene create, and a budget-guard kill.
	// `showCssLogo` is idempotent, so callers don't need to know the state.
	function showCssLogo() {
		document.documentElement.classList.add('gpu-logo-fallback');
	}
	function hideCssLogo() {
		document.documentElement.classList.remove('gpu-logo-fallback');
	}

	function destroyParticlesScene() {
		logoScene?.destroy();
		logoScene = undefined;
		document.documentElement.classList.remove('gpu-particles-live');
		showCssLogo();
	}

	async function syncParticlesScene() {
		if (!engine) return; // /dev/ routes (or no WebGPU) never boot the layout engine
		// Safety-valve URL override (read once here, per nav — production-safe,
		// no persistent state): `?noparticles` skips creating the scene
		// entirely, the CSS logo fallback stays up. See LogoParticlesScene.js's
		// header note for the sibling `?pcount=N` override (handled inside the
		// scene itself, since it needs to affect the buffer size at construction).
		if (new URLSearchParams(location.search).has('noparticles')) {
			showCssLogo();
			return;
		}
		const el = document.querySelector('[data-gpu-logo]');
		if (el && !logoScene && !creatingParticles) {
			creatingParticles = true;
			let leftWhileLoading = false;
			try {
				const created = await LogoParticlesScene.create({
					engine,
					element: el,
					fluidScene,
					onGuardKill: destroyParticlesScene
				});
				if (!engine || !el.isConnected) {
					created.destroy();
					leftWhileLoading = true;
					return;
				}
				logoScene = created;
				// No CSS hangs off `gpu-particles-live` any more (hiding the CSS
				// logo is now the default — see showCssLogo above). It is kept as
				// a DOM-inspectable state marker: it is the only way to tell from
				// outside the app whether the particle scene is actually live,
				// which QA and automated checks rely on, since the WebGPU canvas
				// itself cannot be read back from a page-level probe.
				document.documentElement.classList.add('gpu-particles-live');
				hideCssLogo();
			} catch (err) {
				// A create failure (e.g. the logo bake failing to load an image)
				// used to escape as an unhandled rejection from afterNavigate and
				// leave the hero blank now that the CSS logo starts hidden.
				console.error('[particles] scene creation failed — falling back to the CSS logo', err);
				showCssLogo();
			} finally {
				creatingParticles = false;
				// Already back home on a new page? Its own sync found this one still
				// running and gave up, so run it again.
				if (leftWhileLoading) syncParticlesScene();
			}
		} else if (!el && logoScene) {
			destroyParticlesScene();
			// Nothing failed: keep the CSS logo hidden for the next visit home.
			hideCssLogo();
		}
	}

	// Keys the carousel ring's lifecycle off the presence of WorkTeasers'
	// `[data-gpu-carousel]` section — present only on the homepage, same
	// pattern as syncParticlesScene above (Phase 2 Task 8). `creatingCarousel`
	// guards the same double-create race: CarouselScene's constructor kicks
	// off async video loads (loadVideo) but returns synchronously, so there's
	// no `el.isConnected` recheck needed here the way LogoParticlesScene.create
	// needs one — construction itself can't straddle a navigation the way an
	// awaited create() can. The guard is still here for symmetry and because a
	// future async CarouselScene.create() shouldn't have to rediscover this.
	function syncCarouselScene() {
		if (!engine || creatingCarousel) return;
		const el = document.querySelector('[data-gpu-carousel]');
		if (el && !carouselScene) {
			creatingCarousel = true;
			try {
				carouselScene = new CarouselScene({
					engine,
					element: el,
					teasers: page.data.teasers ?? [],
					onHover: (index) => {
						hoveredTeaserIndex = index;
					},
					onNavigate: (payload) => startTransition(payload)
				});
				// `trigger: el` pins WorkTeasers' 300vh runway; `onUpdate` feeds
				// ScrollTrigger's own monotonic-with-scroll-direction `progress`
				// straight into setProgress (which turns it into rotation — see
				// CarouselScene.js), and the active section drives play/pause +
				// visibility via onEnter/onEnterBack/onLeave/onLeaveBack so videos
				// only decode while the ring is actually on screen.
				carouselTrigger = ScrollTrigger.create({
					trigger: el,
					start: 'top top',
					end: 'bottom bottom',
					pin: true,
					onUpdate: (self) => {
						carouselScene?.setProgress(self.progress);
						// Fast path: catches the case where scrolling lands exactly on
						// progress 1 without crossing the end. onLeave below is the
						// path that actually fires most of the time.
						if (shouldLoopRunway(self)) wrapRunway(self);
					},
					// THE wrap trigger. onUpdate only fires while between start and
					// end, and under smooth scrolling its last call is typically at
					// progress < 1 — so relying on it alone meant the wrap never ran
					// and scrolling down simply fell off the end of the page. onLeave
					// is guaranteed to fire when crossing the end going forward.
					onLeave: (self) => wrapRunway(self)
					// No setActive here. The approach trigger owns activation now:
					// leaving the pin FORWARD wraps (so the ring must stay live), and
					// leaving it BACKWARD lands in the approach zone where the ring
					// is still supposed to be visible.
				});
				// Approach trigger: scrubs 0..1 over the last stretch before the pin
				// engages, so the ring is already onscreen and turning by the time
				// the pin takes over — which is what stops the first teaser popping
				// into the centre.
				//
				// Starts at `top 20%`, NOT `top bottom`. A full-viewport approach
				// made the ring fade up over AboutIntro's closing paragraph, so the
				// teasers and the text fought each other. At 20% the About copy has
				// essentially left the viewport before any teaser appears.
				carouselPreRollTrigger = ScrollTrigger.create({
					trigger: el,
					start: 'top 20%',
					end: 'top top',
					scrub: true,
					onUpdate: (self) => carouselScene?.setPreRoll(self.progress),
					// setActive moves here from the pin trigger: the meshes have to
					// be VISIBLE during the approach for the pre-roll to be seen at
					// all. Side effect: the videos start decoding earlier than they
					// used to (one viewport-height sooner), which is accepted.
					onEnter: () => carouselScene?.setActive(true),
					onEnterBack: () => carouselScene?.setActive(true),
					onLeaveBack: () => carouselScene?.setActive(false)
				});
			} finally {
				creatingCarousel = false;
			}
		} else if (!el && carouselScene) {
			carouselTrigger?.kill();
			carouselTrigger = undefined;
			carouselPreRollTrigger?.kill();
			carouselPreRollTrigger = undefined;
			carouselScene.destroy();
			carouselScene = undefined;
		}
	}

	// Keys the Project Archive's decorative image reveal off the presence of
	// ProjectArchive's `[data-gpu-archive]` canvas (present only on /work), same
	// marker pattern as syncCarouselScene. The scene is a SECOND gpu-curtains
	// renderer sharing the engine's device (see ArchiveRevealScene.js). Only ever
	// created when the engine exists — createEngine returns null under no-WebGPU
	// or reduced motion, so the table degrades to no-reveal automatically.
	function syncArchiveScene() {
		if (!engine) return;
		const el = document.querySelector('[data-gpu-archive]');
		if (el && !archiveScene) {
			archiveScene = new ArchiveRevealScene({ engine, canvas: el });
			archiveScene._onEnter = (e) => archiveScene.setImage(e.detail.image);
			archiveScene._onMove = (e) => {
				archiveScene.setPointer(e.detail.x, e.detail.y);
				archiveScene.setActive(true);
			};
			archiveScene._onLeave = () => archiveScene.setActive(false);
			window.addEventListener('archive-reveal-enter', archiveScene._onEnter);
			window.addEventListener('archive-reveal-move', archiveScene._onMove);
			window.addEventListener('archive-reveal-leave', archiveScene._onLeave);
		} else if (!el && archiveScene) {
			destroyArchiveScene();
		}
	}
	function destroyArchiveScene() {
		if (!archiveScene) return;
		window.removeEventListener('archive-reveal-enter', archiveScene._onEnter);
		window.removeEventListener('archive-reveal-move', archiveScene._onMove);
		window.removeEventListener('archive-reveal-leave', archiveScene._onLeave);
		archiveScene.destroy();
		archiveScene = undefined;
	}

	onMount(async () => {
		if (page.url.pathname.startsWith('/dev/')) return; // dev routes boot their own engine

		// The floating menu asks for a hard scroll reset when navigating Home,
		// overriding the homeScrollY restoration below (which exists so a carousel
		// zoom-out lands where you left off). Registered before the engine boot so
		// it works even when WebGPU is unavailable and the early return above the
		// engine-null case is taken. Nulling homeScrollY makes the afterNavigate
		// that follows a Home nav take its scrollTo(0) branch; the direct scroll
		// covers the same-URL case (already on '/'), where no navigation fires.
		const handleMenuHomeReset = () => {
			homeScrollY = null;
			if (page.url.pathname === '/') lenis.current?.scrollTo(0, { immediate: true });
		};
		window.addEventListener('menu-home-reset', handleMenuHomeReset);
		menuHomeResetCleanup = () => window.removeEventListener('menu-home-reset', handleMenuHomeReset);

		engine = await createEngine({ canvas });
		if (!engine) {
			showCssLogo(); // no WebGPU / reduced motion → DOM-only experience
			return;
		}

		// A lost device is terminal (the engine cannot resume its render loop after
		// one), so the canvas is left frozen on whatever it last drew — which reads
		// as "the site rendered, then everything stopped moving" rather than as a
		// failure. Degrade to the same DOM-only presentation used when WebGPU is
		// unavailable: bring the CSS logo back and tear the particle scene down so
		// it isn't holding GPU resources for a device that no longer exists.
		unsubDeviceLost = engine.onDeviceLost(() => {
			destroyParticlesScene(); // also re-shows the CSS logo
			carouselTrigger?.kill();
			carouselTrigger = undefined;
			carouselPreRollTrigger?.kill();
			carouselPreRollTrigger = undefined;
			carouselScene?.destroy();
			carouselScene = undefined;
			destroyArchiveScene();
		});

		fluidScene = new FluidScene({ engine });
		grainPass = createGrainPass({ engine });
		unsubGrainResize = engine.onResize(() => {
			const size = engine.getCanvasSize();
			grainPass.resize(size.width, size.height);
		});

		window.addEventListener('resize', syncCanvasSize);
		syncCanvasSize();
		canvasLive = true;

		const { shouldShowPanel, maybeCreatePanel } = await import('$lib/gpu/debug/panel.js');
		if (shouldShowPanel()) {
			debugPanel = await maybeCreatePanel({
				fluidScene,
				grainPass,
				engine,
				forceProgress: (p) => {
					forcedProgress = p;
					if (p !== null) fluidScene.setProgress(p);
				},
				getLogoScene: () => logoScene,
				getCarouselScene: () => carouselScene,
				getArchiveScene: () => archiveScene
			});
		}

		await syncParticlesScene();
		syncCarouselScene();
		syncArchiveScene();

		// Dev-only inspection handle. The WebGPU canvas cannot be read back from
		// a page-level probe (screenshots of it come back blank), and in a hidden
		// tab the render loop is suspended, so scene state is otherwise
		// unobservable from the console or an automated check. Exposing the live
		// scenes makes GPU state inspectable the only way that works: reading the
		// objects and driving their methods directly. Stripped from production
		// builds by the import.meta.env.DEV guard.
		if (import.meta.env.DEV) {
			window.__gpu = {
				engine,
				fluidScene,
				// GSAP keeps a global ScrollTrigger registry that nothing else
				// surfaces. Exposing it makes trigger leaks measurable: the count
				// must stay CONSTANT across repeated client-side nav away-and-back,
				// not grow. (It grew by 6 per round trip until AboutIntro started
				// destroying its scroll effects.)
				ScrollTrigger,
				get logoScene() {
					return logoScene;
				},
				get carouselScene() {
					return carouselScene;
				}
			};
			window.__transition = {
				get active() {
					return !!transition;
				},
				// The homepage scroll position held for the return trip. Exposed
				// because the pane cannot scroll (Lenis owns it under root: true
				// and the viewport is zero), so the capture/clear lifecycle is
				// otherwise unobservable there.
				get homeScrollY() {
					return homeScrollY;
				}
			};
		}
	});

	onDestroy(() => {
		// SvelteKit's SSR/prerender runs onDestroy callbacks synchronously right
		// after rendering each component (svelte/src/internal/server/index.js),
		// unlike the browser where onDestroy only fires on real unmount — so this
		// callback also executes during the build's prerender pass, where
		// `window`/`document` do not exist. `engine`/`fluidScene`/`logoScene`/etc.
		// are always undefined there too (onMount never runs server-side), so
		// their `?.` calls are already safe; only the unconditional `window`/
		// `document` references need the explicit guards.
		if (typeof window !== 'undefined') window.removeEventListener('resize', syncCanvasSize);
		unsubGrainResize?.();
		unsubDeviceLost?.();
		// Only ever set inside onMount, so undefined during the prerender pass.
		menuHomeResetCleanup?.();
		debugPanel?.destroy();
		grainPass?.destroy();
		logoScene?.destroy();
		if (typeof document !== 'undefined')
			document.documentElement.classList.remove('gpu-particles-live');
		carouselTrigger?.kill();
		carouselPreRollTrigger?.kill();
		carouselScene?.destroy();
		destroyArchiveScene();
		fluidScene?.destroy();
		engine?.destroy();
	});
</script>

<div class="app" id="app">
	{#if !isDevRoute}
		<canvas class="canvas" class:live={canvasLive} bind:this={canvas}></canvas>
	{/if}
	<CursorDot class="dot" />
	{#if showFloatingMenu}
		<FloatingMenu />
	{/if}
	{#if transition}
		<TransitionVideo
			sourceVideo={transition.video}
			corners={transition.corners}
			look={transition.look}
			onArrived={onTransitionArrived}
		/>
	{/if}
	<SvelteLenis root {options}>
		<main>
			{@render children()}
		</main>
	</SvelteLenis>
</div>

<style>
	.app {
		display: flex;
		flex-direction: column;
		min-height: 100vh;
		position: relative;
		overflow-x: hidden;
	}

	.canvas {
		position: fixed;
		top: 0;
		left: 0;
		width: 100vw;
		height: 100vh;
		height: 100dvh;
		touch-action: auto !important;
		/* The background isn't pure black, so its first frame would pop. */
		opacity: 0;
		transition: opacity 0.6s ease;
	}

	.canvas.live {
		opacity: 1;
	}

	.dot {
		position: relative;
		z-index: 300;
	}

	main {
		flex: 1;
		display: flex;
		flex-direction: column;
		width: 100%;
		margin: 0 auto;
	}
</style>
