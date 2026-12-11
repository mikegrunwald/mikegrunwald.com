// JS mirror of the hero compute shader's screen-space forces
// (shaders/particlesCompute.wgsl.js). Exists so "same on-screen strength as
// the old 2D field" is a unit test, not a feeling. Keep the formulas in
// lock-step with the WGSL.
//
// Today's 2D field worked in box-height units: fluid accel = coupling *
// vPx / boxHeightPx. In screen px that is simply coupling * vPx. The 3D
// version converts screen px to world units at the grain's own view depth
// and applies them along the camera's right/up axes, so the screen response
// is identical for any orbit pose and depth.

export function worldPerPx(viewZ, tanHalfFov, viewportH) {
	return (2 * viewZ * tanHalfFov) / viewportH;
}

const along = (k, sx, sy, right, up) => [
	k * (sx * right[0] - sy * up[0]),
	k * (sx * right[1] - sy * up[1]),
	k * (sx * right[2] - sy * up[2])
];

export function fluidForceWorld({ velPx, viewZ, tanHalfFov, viewportH, right, up, coupling }) {
	const k = coupling * worldPerPx(viewZ, tanHalfFov, viewportH);
	return along(k, velPx[0], velPx[1], right, up);
}

function pointerTerm({ grainPx, pointerPx, boxHeightPx, radius, force, pointerVel }) {
	const dx = (grainPx[0] - pointerPx[0]) / boxHeightPx;
	const dy = (grainPx[1] - pointerPx[1]) / boxHeightPx;
	const dist = Math.hypot(dx, dy);
	if (dist >= radius) return null;
	const fall = 1 - dist / radius;
	// normalize(d + 1e-5), as the shader does
	const ex = dx + 1e-5;
	const ey = dy + 1e-5;
	const l = Math.hypot(ex, ey);
	return { nx: ex / l, ny: ey / l, mag: fall * fall * force * (0.35 + pointerVel) };
}

export function pointerForceWorld(args) {
	const t = pointerTerm(args);
	if (!t) return [0, 0, 0];
	const k = t.mag * args.boxHeightPx * worldPerPx(args.viewZ, args.tanHalfFov, args.viewportH);
	return along(k, t.nx, t.ny, args.right, args.up);
}

export function legacyFluidAccelPx({ velPx, coupling }) {
	return [coupling * velPx[0], coupling * velPx[1]];
}

export function legacyPointerAccelPx(args) {
	const t = pointerTerm(args);
	if (!t) return [0, 0];
	return [t.mag * args.boxHeightPx * t.nx, t.mag * args.boxHeightPx * t.ny];
}
