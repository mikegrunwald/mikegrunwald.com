import { describe, it, expect } from 'vitest';
import { DEG, fitCamera } from '../particles/camera.js';
import {
	linearDepth,
	cocPx,
	packDof,
	DOF_UNIFORM_FLOATS,
	DOF_TILE,
	dofTargetSizes
} from '../particles/lens.js';

const ASPECT = 1.153594844873037;
const canvas = { width: 1456, height: 835 };
const rect = { left: 360, top: 50, width: 735 * ASPECT, height: 735 };
const halfDepth = 0.12;
const near = 0.05;
const far = 80;

function clip(m, [x, y, z]) {
	const cz = m[2] * x + m[6] * y + m[10] * z + m[14];
	const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
	return { d: cz / cw, w: cw };
}

const lens = (cam, extra = {}) =>
	packDof(new Float32Array(DOF_UNIFORM_FLOATS), {
		width: canvas.width * 2,
		height: canvas.height * 2,
		near,
		far,
		eye: cam.eye,
		forward: cam.forward,
		halfWidth: ASPECT / 2,
		halfDepth,
		focusOffset: 0,
		aperture: 0.02,
		tanHalfFov: cam.tanHalfFov,
		pixelRatio: 2,
		...extra
	});

const coc = (u, D) => cocPx(D, { focus: u[4], band: u[5], cocScale: u[6], maxCoc: u[7] });

describe('hero lens (DOF) math', () => {
	const cam = fitCamera({
		rect,
		canvas,
		fovY: 30 * DEG,
		halfDepth,
		yaw: 7 * DEG,
		pitch: 11 * DEG,
		near,
		far
	});

	it('linearDepth inverts the projected clip depth to view depth (w)', () => {
		for (const p of [
			[0, 0, halfDepth],
			[0.4, -0.5, -0.1],
			[-3, -0.5, -20]
		]) {
			const { d, w } = clip(cam.viewProj, p);
			expect(linearDepth(d, near, far)).toBeCloseTo(w, 3);
		}
	});

	it('keeps every logo-box corner at CoC 0 under orbit, softens off it', () => {
		const u = lens(cam);
		for (const sx of [-1, 1])
			for (const sy of [-1, 1])
				for (const sz of [-1, 1]) {
					const { d } = clip(cam.viewProj, [(sx * ASPECT) / 2, sy * 0.5, sz * halfDepth]);
					expect(coc(u, linearDepth(d, near, far))).toBeLessThan(1e-3); // corners sit on the band edge
				}
		const thrown = clip(cam.viewProj, [0, 0, 0.7]); // bead thrown toward the camera
		expect(coc(u, linearDepth(thrown.d, near, far))).toBeGreaterThan(2);
		expect(coc(u, far)).toBe(16); // background capped at 8 CSS px at DPR 2
	});

	it('frontal: focus is the box middle and the band its ±halfDepth', () => {
		const frontal = fitCamera({ rect, canvas, fovY: 30 * DEG, halfDepth, near, far });
		const u = lens(frontal);
		expect(u[4]).toBeCloseTo(frontal.distance, 4);
		expect(u[5]).toBeCloseTo(halfDepth, 5);
		expect(lens(frontal, { focusOffset: 0.3 })[4]).toBeCloseTo(frontal.distance + 0.3, 4);
	});

	it('non-finite inputs give a finite, sharp lens', () => {
		const u = lens(cam, { aperture: NaN, focusOffset: Infinity, pixelRatio: NaN, tanHalfFov: NaN });
		expect([...u].every(Number.isFinite)).toBe(true);
		expect(u[6]).toBe(0);
		const bad = lens({ ...cam, eye: [NaN, 0, 0] });
		expect([...bad].every(Number.isFinite)).toBe(true);
	});

	it('sizes the half-res DOF targets and a tile grid covering every half texel', () => {
		const { half, tile } = dofTargetSizes(2521, 1361);
		expect(half).toEqual([1260, 680]);
		expect(tile[0] * DOF_TILE).toBeGreaterThanOrEqual(half[0]);
		expect((tile[0] - 1) * DOF_TILE).toBeLessThan(half[0]);
		expect(tile[1]).toBe(Math.ceil(680 / DOF_TILE));
		expect(dofTargetSizes(1, 1)).toEqual({ half: [1, 1], tile: [1, 1] });
		// the gather's 3x3 tile early-out must cover the max CoC reach at DPR 2
		expect(2 * DOF_TILE).toBeGreaterThanOrEqual(lens(cam)[7]);
	});
});
