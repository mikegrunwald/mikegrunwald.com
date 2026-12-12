// Pure DOF math for the hero lens stack (no WebGPU; unit-tested in node).
// shaders/dof.wgsl.js mirrors linearDepth/cocPx; packDof fills its uniform.
//
// Focus (auto, per frame): the logo box (±halfWidth, ±halfHeight,
// ±halfDepth) projected onto the camera's forward axis gives the view-depth
// slab [nearest corner = front surface, farthest corner]. The focus plane is
// the slab's middle and `band` its half-width, so with focusOffset 0 the CoC
// is exactly 0 across the whole logo at any orbit/drift angle (frontal: the
// ±0.12 depth) and rises beyond it.

const fin = (v, fallback) => (Number.isFinite(v) ? v : fallback);

// perspective() maps view depth D (near..far) to clip depth d (0..1); inverse.
export function linearDepth(d, near, far) {
	return (far * near) / Math.max(far - d * (far - near), 1e-6);
}

// Circle of confusion in device px for view depth D.
export function cocPx(D, { focus, band, cocScale, maxCoc }) {
	return Math.min(Math.max((cocScale * Math.max(Math.abs(D - focus) - band, 0)) / D, 0), maxCoc);
}

export function focusSlab({ eye, forward, halfWidth, halfHeight, halfDepth }) {
	const centre = -(eye[0] * forward[0] + eye[1] * forward[1] + eye[2] * forward[2]);
	const band =
		halfWidth * Math.abs(forward[0]) +
		halfHeight * Math.abs(forward[1]) +
		halfDepth * Math.abs(forward[2]);
	return { focus: centre, band };
}

export const DOF_UNIFORM_FLOATS = 8;

// DOF tile edge in half-res texels (dof.wgsl.js). Its 3x3 neighbourhood must
// cover the max CoC reach: 2 * DOF_TILE target px >= maxCoc (16 at DPR 2).
export const DOF_TILE = 8;

// DOF target sizes for a w x h scene target: half res (CoC + gather) and the
// tile grid over the half-res texels.
export function dofTargetSizes(w, h) {
	const hw = Math.max(1, w >> 1);
	const hh = Math.max(1, h >> 1);
	return {
		half: [hw, hh],
		tile: [Math.ceil(hw / DOF_TILE), Math.ceil(hh / DOF_TILE)]
	};
}

// Uniform layout (dof.wgsl.js): texelSize.xy, near, far, focus, band,
// cocScale, maxCoc. aperture = lens diameter in box heights; cocScale turns
// the thin-lens |D-F|/D into device px on the focus plane. maxCssPx caps the
// CoC (CSS px), scaled by pixelRatio. Every input is finite-guarded; a bad
// value collapses the CoC to 0 (sharp), never NaN.
export function packDof(
	out,
	{
		width,
		height,
		near,
		far,
		eye,
		forward,
		halfWidth,
		halfHeight = 0.5,
		halfDepth,
		focusOffset,
		aperture,
		tanHalfFov,
		pixelRatio,
		maxCssPx = 8
	}
) {
	const n = Math.max(fin(near, 0.05), 1e-4);
	const f = Math.max(fin(far, 80), n + 1e-3);
	const slab = focusSlab({ eye, forward, halfWidth, halfHeight, halfDepth });
	const focus = Math.max(fin(slab.focus + fin(focusOffset, 0), 1), n);
	const band = Math.max(fin(slab.band, 0), 0);
	const h = Math.max(fin(height, 1), 1);
	const scale =
		(Math.max(fin(aperture, 0), 0) * h) / (2 * focus * Math.max(fin(tanHalfFov, 0.27), 1e-3));
	out[0] = 1 / Math.max(fin(width, 1), 1);
	out[1] = 1 / h;
	out[2] = n;
	out[3] = f;
	out[4] = focus;
	out[5] = band;
	out[6] = fin(scale, 0);
	out[7] = maxCssPx * Math.max(fin(pixelRatio, 1), 0.5);
	return out;
}
