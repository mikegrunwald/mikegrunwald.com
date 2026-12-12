<script>
	import { onMount, onDestroy } from 'svelte';
	import MediaItem from '$lib/components/MediaItem.svelte';
	import { takeHandoff } from '$lib/transitionHandoff.js';
	import { upgradeVideo } from '$lib/videoUpgrade.js';
	import { BlurScrollEffect } from '$lib/efx/blurScrollEffect.js';
	import { createEntranceGate } from '$lib/efx/entranceGate.js';
	import { isTransitionActive } from '$lib/transitionSignal.js';

	let { title, subtitle, backgroundMedia = null, slug = null } = $props();

	let figure = $state();
	let titleEl;
	let subtitleEl;
	let headingEffects = [];

	// Arriving from the carousel: its own teaser <video>, still playing, stands in
	// for the full-res one, which can be over 100 MB. Full-res takes over on the
	// same frame once it can play; if it never can, the teaser keeps looping.
	//
	// An effect on `slug`, not onMount: going from one project to the next reuses
	// this component, and the old project's teaser must not stay behind.
	$effect(() => {
		const teaser = takeHandoff(slug);
		if (!teaser || !figure) return;
		const full = figure.querySelector('video');
		teaser.classList.add('handoff-video');
		// Svelte never touches this node: it is added last, and removed below.
		// eslint-disable-next-line svelte/no-dom-manipulating
		figure.append(teaser);
		teaser.play().catch(() => {});
		const stop = full ? upgradeVideo({ teaser, full }) : undefined;
		return () => {
			stop?.();
			teaser.pause();
			teaser.remove();
		};
	});

	onMount(() => {
		// Built paused: these headings are above the fold, so a ScrollTrigger
		// would fire them at mount — which on a carousel arrival is underneath
		// the transition overlay, where nobody sees them.
		const titleEffect = new BlurScrollEffect(titleEl, {
			mode: 'enter',
			from: 'end',
			paused: true
		});
		const subtitleEffect = new BlurScrollEffect(subtitleEl, {
			mode: 'enter',
			from: 'start',
			paused: true
		});
		headingEffects = [titleEffect, subtitleEffect];

		const gate = createEntranceGate(() => {
			titleEffect.play();
			subtitleEffect.play();
		});

		// Captured at module scope in transitionSignal.js, because the start event
		// fires before this component mounts.
		const arrivedViaCarousel = isTransitionActive();

		// Path 1: arrived through the carousel zoom. Play as the overlay lifts.
		const onDismissed = () => gate.open();
		window.addEventListener('project-transition-dismissed', onDismissed);

		// Path 2: direct load or back navigation — there is no overlay, so no
		// dismissal will ever come. Fonts resolving is the equivalent moment:
		// it is when the split can measure real glyphs.
		//
		// Only wire this fallback when we did NOT arrive via the carousel.
		// fonts.ready is useless as a discriminator on its own — goto() is a
		// same-document SPA navigation, so the document's one @font-face is
		// already loaded and fonts.ready resolves in ~25ms, before the
		// overlay lifts. Leaving it wired for the carousel path
		// would always win the race and let the entrance finish unseen
		// beneath the overlay, defeating the whole point of gating it.
		if (!arrivedViaCarousel) {
			document.fonts.ready.then(() => gate.open());
		}

		// Backstop: the overlay lifts a few frames after this mounts. If that event
		// is ever missed, play anyway rather than leave the headings invisible. The
		// gate opens only once, so this is normally a no-op.
		const backstop = setTimeout(() => gate.open(), 1050);

		return () => {
			window.removeEventListener('project-transition-dismissed', onDismissed);
			clearTimeout(backstop);
		};
	});

	onDestroy(() => {
		// Not optional. These pages are reached by client-side navigation from the
		// carousel, which is exactly the away-and-back round trip that previously
		// left stale ScrollTriggers alive alongside the fresh ones.
		for (const effect of headingEffects) effect.destroy();
		headingEffects = [];
	});
</script>

<header class="project-header">
	{#if backgroundMedia}
		<figure class="background-media" bind:this={figure}>
			<MediaItem media={backgroundMedia} alt={title} />
		</figure>
	{/if}
	<h1 class="title super" bind:this={titleEl}>{title}</h1>
	<h2 class="subtitle display" bind:this={subtitleEl}>{subtitle}</h2>
</header>

<style lang="scss">
	.project-header {
		position: relative;
		width: 100dvw;
		height: 100dvh;
	}

	.background-media {
		position: relative;
		z-index: -1;
		height: 100vh;
		height: 100dvh;
		--media-height: 100%;
		--media-width: 100%;
		overflow: hidden;

		&:after {
			background: linear-gradient(
				in oklch to bottom,
				rgba(0, 0, 0, 0.95) 0%,
				rgba(0, 0, 0, 0.666) 50%,
				rgba(0, 0, 0, 0.95) 100%
			);
			content: '';
			position: absolute;
			top: 0;
			left: 0;
			width: 100%;
			height: 100%;
			z-index: 2;
		}
	}

	// Added from script, so Svelte cannot see it. Below the :after gradient.
	.background-media :global(.handoff-video) {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		z-index: 1;
	}

	// These pages are server-rendered, so .title/.subtitle would otherwise paint
	// with their real text before hydration — a JS-side hide, even a synchronous
	// one in BlurScrollEffect's constructor, necessarily runs after that first
	// paint. Starting hidden in CSS closes the gap; BlurScrollEffect's
	// initializeEffect() restores opacity: 1 (inline, so it overrides this rule)
	// once the entrance is wired up, on both the normal and reduced-motion paths.
	.title {
		position: absolute;
		top: 0.005em;
		right: 0.025em;
		z-index: 3;
		text-align: right;
		opacity: 0;
	}

	.subtitle {
		position: absolute;
		bottom: 0.02em;
		z-index: 4;
		margin-bottom: 0;
		opacity: 0;
	}

	.title,
	.subtitle {
		--line-height-heading: 0.947;
	}

	@supports (-webkit-text-stroke: 3px black) {
		.title,
		.subtitle {
			-webkit-text-fill-color: transparent;
			-webkit-text-stroke: 1px var(--color-primary);
		}
	}
</style>
