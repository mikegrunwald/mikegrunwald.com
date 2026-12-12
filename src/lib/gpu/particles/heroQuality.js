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
