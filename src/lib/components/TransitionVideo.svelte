<script>
	import { onMount } from 'svelte';
	import { fade } from 'svelte/transition';
	import { coverRect } from '$lib/gpu/carousel/coverFit.js';
	import { quadMatrix } from '$lib/gpu/carousel/homography.js';

	// `sourceVideo` is the clicked teaser's OWN <video>, already decoded and playing.
	// It is painted into a canvas because it has to end up in the next page's
	// header, and moving a <video> around the DOM pauses it.
	//
	// The element is laid out fullscreen once and starts squeezed onto the
	// clicked teaser's four screen corners, so a tilted teaser takes off without
	// a jump. It keeps painting until unmounted, so waiting on a slow page still
	// shows moving video.
	let { sourceVideo, corners, look, durationMs = 450, onArrived } = $props();

	// ProjectHeader's :after gradient, so the final frame IS the header's framing.
	const HEADER = { edge: 0.95, mid: 0.666 };

	let el;
	let canvas;

	const lerp = (a, b, t) => a + (b - a) * t;

	onMount(() => {
		// Captured: the parent's payload is already null while this fades out.
		const video = sourceVideo;
		const from = corners;
		const start = look;

		const ctx = canvas.getContext('2d');
		const startedAt = performance.now();
		let arrived = false;
		let rafId;

		// Dev-only. The overlay is only as visible as its source video's frames,
		// and an undecoded or paused one is otherwise hard to tell from a bug here.
		const trace = import.meta.env.DEV ? (window.__transitionTrace = []) : null;

		const paint = () => {
			const t = Math.min(1, (performance.now() - startedAt) / durationMs);
			const p = 1 - (1 - t) * (1 - t);
			const w = el.offsetWidth;
			const h = el.offsetHeight;

			const to = [
				[0, 0],
				[w, 0],
				[w, h],
				[0, h]
			];
			const m = quadMatrix({
				width: w,
				height: h,
				corners: from.map(([x, y], i) => [lerp(x, to[i][0], p), lerp(y, to[i][1], p)])
			});
			el.style.transform = m ? `matrix3d(${m.join(',')})` : 'none';
			el.style.borderRadius = `${start.radiusX * w * (1 - p)}px / ${start.radiusY * h * (1 - p)}px`;
			el.style.boxShadow = `0 0 ${start.glow * w}px rgba(51, 197, 243, ${start.glowAlpha * (1 - p)})`;

			// Device pixels, capped: at dpr 2+ on a large screen the buffer would
			// be far bigger than the source video for no gain.
			const dpr = Math.min(window.devicePixelRatio || 1, 2);
			const bw = Math.max(1, Math.round(w * dpr));
			const bh = Math.max(1, Math.round(h * dpr));
			if (canvas.width !== bw || canvas.height !== bh) {
				canvas.width = bw;
				canvas.height = bh;
			}

			const srcW = video.videoWidth;
			const srcH = video.videoHeight;
			// readyState dips as the video loops, and drawImage then draws nothing:
			// keep the last frame rather than shading it again.
			if (video.readyState >= 2 && srcW > 0 && srcH > 0) {
				// The ring shows the whole frame; the header cover-crops it. A card
				// cover-crops too, so its crop follows the box and never squashes.
				const c = coverRect({
					srcW,
					srcH,
					dstW: start.cover ? lerp(from[1][0] - from[0][0], w, p) : w,
					dstH: start.cover ? lerp(from[3][1] - from[0][1], h, p) : h
				});
				const s = start.cover ? c : { sx: 0, sy: 0, sw: srcW, sh: srcH };
				ctx.drawImage(
					video,
					lerp(s.sx, c.sx, p),
					lerp(s.sy, c.sy, p),
					lerp(s.sw, c.sw, p),
					lerp(s.sh, c.sh, p),
					0,
					0,
					bw,
					bh
				);
				const edge = `rgba(0, 0, 0, ${lerp(start.edge, HEADER.edge, p)})`;
				const shade = ctx.createLinearGradient(0, 0, 0, bh);
				shade.addColorStop(0, edge);
				shade.addColorStop(0.5, `rgba(0, 0, 0, ${lerp(start.mid, HEADER.mid, p)})`);
				shade.addColorStop(1, edge);
				ctx.fillStyle = shade;
				ctx.fillRect(0, 0, bw, bh);
			}

			if (trace && trace.length < 2000) {
				trace.push({
					ms: Math.round(performance.now() - startedAt),
					p: +p.toFixed(3),
					ready: video.readyState,
					paused: video.paused,
					time: +video.currentTime.toFixed(3)
				});
			}
			rafId = requestAnimationFrame(paint);
			if (t === 1 && !arrived) {
				arrived = true;
				onArrived?.();
			}
		};
		paint();

		return () => cancelAnimationFrame(rafId);
	});
</script>

<!-- |global: the {#if} that removes this lives in the layout. -->
<div class="transition-video" bind:this={el} out:fade|global={{ duration: 120 }} aria-hidden="true">
	<canvas bind:this={canvas}></canvas>
</div>

<style>
	.transition-video {
		position: fixed;
		top: 0;
		left: 0;
		/* Same box as ProjectHeader's. */
		width: 100dvw;
		height: 100dvh;
		z-index: 400; /* above the cursor dot's 300 */
		overflow: hidden;
		pointer-events: none;
		transform-origin: 0 0;
		will-change: transform;
	}

	canvas {
		width: 100%;
		height: 100%;
		display: block;
	}
</style>
