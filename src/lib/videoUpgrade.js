// Swaps the carousel's teaser video for the full-res one behind it, on the same
// frame, once full-res can play. Full-res files run past 100 MB, so this may take
// a long time or never happen; until then the teaser simply keeps looping.

// Seconds ahead of the teaser to seek, tried in order. A seek takes an unknown
// time, so aim ahead, then wait there for the teaser to catch up.
const LEADS = [0.5, 1, 2];

// Where to seek full-res so the teaser reaches it `lead` seconds from now. The
// teaser is a re-encode of the same clip from t=0 but may be cut shorter, so it
// wraps at the TEASER's duration.
export function alignTarget({ time, lead, teaserDuration, fullDuration }) {
	const loop = teaserDuration > 0 ? teaserDuration : Infinity;
	const max = fullDuration > 0 ? Math.max(0, fullDuration - 0.1) : Infinity;
	return Math.min((time + lead) % loop, max);
}

// Playback seconds from one time to another on a looping video.
export function loopElapsed(from, to, duration) {
	if (to >= from || !(duration > 0)) return to - from;
	return to - from + duration;
}

// Returns a stop function. After it is called nothing further happens to either
// element; the caller owns removing the teaser.
export function upgradeVideo({ teaser, full, fadeMs = 300 }) {
	const { signal, abort } = withAbort();
	const once = (type) =>
		new Promise((resolve) => full.addEventListener(type, resolve, { once: true, signal }));
	const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
	const canPlay = () => (full.readyState >= 3 ? undefined : once('canplay'));

	async function run() {
		await canPlay();
		for (const lead of LEADS) {
			if (signal.aborted) return;
			full.pause();
			const from = teaser.currentTime;
			const target = alignTarget({
				time: from,
				lead,
				teaserDuration: teaser.duration,
				fullDuration: full.duration
			});
			const distance = loopElapsed(from, target, teaser.duration);
			const elapsed = () => loopElapsed(from, teaser.currentTime, teaser.duration);

			const seeked = once('seeked');
			full.currentTime = target;
			await seeked;
			await canPlay();
			if (elapsed() >= distance) continue; // too slow: aim further ahead

			let last = elapsed();
			while (!signal.aborted && last < distance) {
				await frame();
				if (elapsed() < last) break; // the teaser looped past the target
				last = elapsed();
			}
			break;
		}
		if (signal.aborted) return;
		await full.play();
		await (full.requestVideoFrameCallback
			? new Promise((resolve) => full.requestVideoFrameCallback(resolve))
			: frame());
		if (signal.aborted) return;
		teaser.style.transition = `opacity ${fadeMs}ms linear`;
		teaser.style.opacity = '0';
		await new Promise((resolve) => setTimeout(resolve, fadeMs));
		if (signal.aborted) return;
		teaser.pause();
		teaser.remove();
	}

	// play() rejects when autoplay is blocked: keep the teaser.
	run().catch(() => {});
	return abort;
}

function withAbort() {
	const controller = new AbortController();
	return { signal: controller.signal, abort: () => controller.abort() };
}
