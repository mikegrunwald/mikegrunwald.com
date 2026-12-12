// Pure hero render-quality math (no WebGPU; unit-tested in node).

// Every hero target (main + depth, reflection, DOF, bloom, finish) renders at
// min(dpr, POST_MAX_DPR) x CSS size. One size for all: the finish output is at
// this size either way, so a full-DPR main pass would only buy supersampling
// at ~1.8x its fill and DOF read cost, plus a resample path for the depth
// loads. The scene composites the output over the full canvas by uv, so the
// on-screen size/position (DOM-box fit, lens shift) is unchanged.
export const POST_MAX_DPR = 1.5;

// Device-px canvas size -> render target size. dpr = device px per CSS px.
export function postSize(width, height, dpr, maxDpr = POST_MAX_DPR) {
	const r = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
	const cap = Number.isFinite(maxDpr) && maxDpr > 0 ? maxDpr : r;
	const s = Math.min(1, cap / r);
	return {
		width: Math.max(1, Math.round((width | 0) * s)),
		height: Math.max(1, Math.round((height | 0) * s))
	};
}

// Adaptive quality ladder (LogoParticlesScene). Each level keeps the cuts of
// the ones before it. The compute pass always simulates every grain; `grains`
// is the share drawn (an instance prefix: volume.js shuffles the spawn order).
export const QUALITY_LEVELS = [
	{ dof: true, maxDpr: POST_MAX_DPR, grains: 1 }, // 0 full
	{ dof: false, maxDpr: POST_MAX_DPR, grains: 1 }, // 1 DOF off
	{ dof: false, maxDpr: 1, grains: 1 }, // 2 render at 1x CSS
	{ dof: false, maxDpr: 1, grains: 0.6 }, // 3
	{ dof: false, maxDpr: 1, grains: 0.35 } // 4
];
export const QUALITY_MAX = QUALITY_LEVELS.length - 1;

// `?quality=N` pins the level (adaptation off) for testing; null if absent.
export function parseQualityOverride(search) {
	const raw = new URLSearchParams(search).get('quality');
	if (raw === null) return null;
	const n = Number.parseInt(raw, 10);
	return Number.isFinite(n) ? Math.min(QUALITY_MAX, Math.max(0, n)) : null;
}

// Frames slower than this are outliers to the governor (first frame back from
// a hidden tab) — it drops them, so they still go to the budget guard.
export const QUALITY_SKIP_FRAME_MS = 250;

// Frame time for the budget guard (particles/budgetGuard.js): withheld while
// the governor can still step, so quality steps come before the guard's
// degrade/kill; outliers the governor ignores still reach it (a GPU stuck at
// a few fps must not escape both). undefined = no frame sample.
export function guardFrameMs(frameMs, governorActive) {
	return !governorActive || frameMs > QUALITY_SKIP_FRAME_MS ? frameMs : undefined;
}

// Down-only frame-time governor, fed once per rendered frame. After warmupMs
// of frames, it averages frame time over windows of ~windowMs; a window
// slower than slowMs steps one level down, then settleMs passes (the resize
// hitch) before the next window. skip (intro gather, off-screen) and outliers
// over skipFrameMs (first frame back from a hidden tab) drop the open window;
// counted frames are clamped to maxFrameMs so one GC hitch can't step it.
export function createQualityGovernor({
	level = 0,
	warmupMs = 1000,
	windowMs = 2000,
	slowMs = 18,
	settleMs = 500,
	maxFrameMs = 50,
	skipFrameMs = QUALITY_SKIP_FRAME_MS
} = {}) {
	let ignore = warmupMs;
	let span = 0;
	let sum = 0;
	let n = 0;
	const reset = () => {
		span = sum = n = 0;
	};
	return {
		get level() {
			return level;
		},
		// Drop the open window and wait settleMs (resize: targets are rebuilt).
		hold() {
			reset();
			ignore = Math.max(ignore, settleMs);
		},
		// Returns true when this sample stepped the level down.
		sample(frameMs, skip = false) {
			if (level >= QUALITY_MAX || !(frameMs >= 0)) return false;
			if (ignore > 0) {
				ignore -= frameMs;
				return false;
			}
			if (skip || frameMs > skipFrameMs) {
				reset();
				return false;
			}
			span += frameMs;
			sum += Math.min(frameMs, maxFrameMs);
			n++;
			if (span < windowMs) return false;
			const slow = sum / n > slowMs;
			reset();
			if (!slow) return false;
			level++;
			ignore = settleMs;
			return true;
		}
	};
}
