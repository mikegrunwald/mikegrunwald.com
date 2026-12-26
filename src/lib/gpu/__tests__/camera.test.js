import { describe, it, expect } from 'vitest';
import {
	DEG,
	multiply,
	perspective,
	mirrorY,
	isUsableRect,
	isRectOnScreen,
	fitCamera,
	projectToCss,
	scatterPoint
} from '../particles/camera.js';

const ASPECT = 1.153594844873037;
const canvas = { width: 1440, height: 900 };
const rect = { left: 388, top: 90, width: 0.64 * 900 * ASPECT, height: 0.64 * 900 };
const halfDepth = 0.03;

function apply(m, p) {
	const [x, y, z] = p;
	return [
		m[0] * x + m[4] * y + m[8] * z + m[12],
		m[1] * x + m[5] * y + m[9] * z + m[13],
		m[2] * x + m[6] * y + m[10] * z + m[14]
	];
}

describe('fitCamera at rest pose', () => {
	it('maps the front-face corners onto the rect corners', () => {
		const cam = fitCamera({ rect, canvas, fovY: 30 * DEG, halfDepth });
		const corners = [
			[
				[-ASPECT / 2, 0.5, halfDepth],
				[rect.left, rect.top]
			],
			[
				[ASPECT / 2, 0.5, halfDepth],
				[rect.left + rect.width, rect.top]
			],
			[
				[-ASPECT / 2, -0.5, halfDepth],
				[rect.left, rect.top + rect.height]
			],
			[
				[ASPECT / 2, -0.5, halfDepth],
				[rect.left + rect.width, rect.top + rect.height]
			]
		];
		for (const [world, [ex, ey]] of corners) {
			const s = projectToCss(cam.viewProj, world, canvas);
			expect(Math.abs(s.x - ex)).toBeLessThan(0.5);
			expect(Math.abs(s.y - ey)).toBeLessThan(0.5);
		}
	});

	it('lens shift follows the rect when it scrolls', () => {
		const moved = { ...rect, top: rect.top - 300 };
		const cam = fitCamera({ rect: moved, canvas, fovY: 30 * DEG, halfDepth });
		const s = projectToCss(cam.viewProj, [0, 0, halfDepth], canvas);
		expect(Math.abs(s.x - (moved.left + moved.width / 2))).toBeLessThan(0.5);
		expect(Math.abs(s.y - (moved.top + moved.height / 2))).toBeLessThan(0.5);
	});

	it('keeps depth inside 0..1 for the logo', () => {
		const cam = fitCamera({ rect, canvas, fovY: 30 * DEG, halfDepth });
		for (const z of [-halfDepth, halfDepth]) {
			const c = projectToCss(cam.viewProj, [0, 0, z], canvas);
			expect(c.w).toBeGreaterThan(0);
		}
	});
});

describe('fitCamera orbit', () => {
	it('positive pitch raises the eye and keeps the box centre on the rect centre', () => {
		const cam = fitCamera({
			rect,
			canvas,
			fovY: 30 * DEG,
			halfDepth,
			pitch: 6 * DEG,
			yaw: 4 * DEG
		});
		expect(cam.eye[1]).toBeGreaterThan(0);
		const s = projectToCss(cam.viewProj, [0, 0, 0], canvas);
		expect(Math.abs(s.x - (rect.left + rect.width / 2))).toBeLessThan(0.5);
		expect(Math.abs(s.y - (rect.top + rect.height / 2))).toBeLessThan(0.5);
	});

	it('returns orthonormal right/up/forward', () => {
		const { right, up, forward } = fitCamera({
			rect,
			canvas,
			fovY: 30 * DEG,
			halfDepth,
			yaw: 0.2,
			pitch: 0.1
		});
		const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
		expect(Math.abs(dot(right, up))).toBeLessThan(1e-6);
		expect(Math.abs(dot(right, forward))).toBeLessThan(1e-6);
		expect(Math.abs(dot(up, forward))).toBeLessThan(1e-6);
		expect(Math.abs(dot(right, right) - 1)).toBeLessThan(1e-6);
	});
});

describe('rect guard', () => {
	it('rejects degenerate and non-finite input', () => {
		expect(isUsableRect(rect, canvas)).toBe(true);
		expect(isUsableRect({ ...rect, height: 0 }, canvas)).toBe(false);
		expect(isUsableRect({ ...rect, left: NaN }, canvas)).toBe(false);
		expect(isUsableRect(rect, { width: 0, height: 900 })).toBe(false);
		expect(fitCamera({ rect: { ...rect, width: -1 }, canvas, fovY: 30 * DEG, halfDepth })).toBe(
			null
		);
	});
});

describe('isRectOnScreen', () => {
	const vh = 900;
	const at = (top, height = 576) => ({ left: 388, top, width: 664, height });
	// Padded by 1.3 box heights (576 → 748.8 px) for the reflection and thrown grains.
	it('is false once the padded box is entirely above or below the viewport', () => {
		expect(isRectOnScreen(at(-576 - 749), vh)).toBe(false);
		expect(isRectOnScreen(at(-3000), vh)).toBe(false);
		expect(isRectOnScreen(at(900 + 749), vh)).toBe(false);
		expect(isRectOnScreen(at(3000), vh)).toBe(false);
	});
	it('stays true while the reflection below the box can still be in view', () => {
		expect(isRectOnScreen(at(162), vh)).toBe(true);
		expect(isRectOnScreen(at(-576), vh)).toBe(true); // box just gone, reflection visible
		expect(isRectOnScreen(at(-576 - 748), vh)).toBe(true);
		expect(isRectOnScreen(at(900 + 748), vh)).toBe(true);
	});
	it('is false for zero-size or non-finite rects', () => {
		expect(isRectOnScreen(at(162, 0), vh)).toBe(false);
		expect(isRectOnScreen({ ...at(162), width: 0 }, vh)).toBe(false);
		expect(isRectOnScreen(at(NaN), vh)).toBe(false);
		expect(isRectOnScreen(at(162), NaN)).toBe(false);
	});
});

describe('mirrorY', () => {
	it('reflects across y = h and is an involution', () => {
		const m = mirrorY(-0.4);
		expect(apply(m, [0.3, 0.1, 0.2])).toEqual([0.3, -0.9, 0.2].map((v) => expect.closeTo(v, 6)));
		const mm = multiply(m, m);
		const p = apply(mm, [0.3, 0.1, 0.2]);
		expect(p[1]).toBeCloseTo(0.1, 6);
	});
});

describe('perspective', () => {
	it('maps near to depth 0 and far to depth 1', () => {
		const P = perspective(30 * DEG, 1.6, 0.1, 50);
		const depth = (z) => (P[10] * z + P[14]) / -z;
		expect(depth(-0.1)).toBeCloseTo(0, 6);
		expect(depth(-50)).toBeCloseTo(1, 6);
	});
});

describe('scatterPoint', () => {
	it.each([
		['phone', 412, 770, 343],
		['tablet', 820, 1100, 682],
		['desktop', 1440, 820, 722],
		['ultrawide', 3440, 1000, 880]
	])('fills every part of a %s screen, above the floor', (_name, width, height, boxH) => {
		const view = { width, height };
		const boxW = boxH * ASPECT;
		const box = { left: (width - boxW) / 2, top: (height - boxH) / 2, width: boxW, height: boxH };
		const cam = fitCamera({
			rect: box,
			canvas: view,
			fovY: 30 * DEG,
			halfDepth: 0.12,
			pitch: 6 * DEG
		});
		const yMin = -0.4;
		const cells = new Array(64).fill(0); // 8x8 screen grid
		let seed = 1;
		const rng = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
		for (let i = 0; i < 20000; i++) {
			const p = scatterPoint(cam, width / height, yMin, 1.3, rng);
			expect(p[1]).toBeGreaterThanOrEqual(yMin - 1e-6);
			const { x, y, w } = projectToCss(cam.viewProj, p, view);
			expect(w).toBeGreaterThan(0.3); // the grain shader hides anything nearer
			const cx = Math.floor((x / width) * 8);
			const cy = Math.floor((y / height) * 8);
			if (cx >= 0 && cx < 8 && cy >= 0 && cy < 8) cells[cy * 8 + cx]++;
		}
		const mean = 20000 / (1.3 * 1.3 * 64);
		expect(Math.min(...cells)).toBeGreaterThan(mean * 0.7);
		expect(Math.max(...cells)).toBeLessThan(mean * 1.3);
	});
});
