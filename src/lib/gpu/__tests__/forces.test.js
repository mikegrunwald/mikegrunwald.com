import { describe, it, expect } from 'vitest';
import { DEG, fitCamera, projectToCss } from '../particles/camera.js';
import {
	worldPerPx,
	fluidForceWorld,
	pointerForceWorld,
	legacyFluidAccelPx,
	legacyPointerAccelPx
} from '../particles/forces.js';

const ASPECT = 1.153594844873037;
const canvas = { width: 1440, height: 900 };
const rect = { left: 388, top: 90, width: 576 * ASPECT, height: 576 };
const poses = [
	{ yaw: 0, pitch: 0 },
	{ yaw: 6 * DEG, pitch: 6 * DEG },
	{ yaw: -6 * DEG, pitch: 10 * DEG },
	{ yaw: 3 * DEG, pitch: 2 * DEG }
];
const points = [
	[0, 0, 0.03],
	[0.4, 0.3, -0.03],
	[-0.5, -0.4, 0.0]
];

// Screen-px displacement per unit of world force (small step, linear regime).
function screenResponse(cam, p, f) {
	const s = 1e-4;
	const a = projectToCss(cam.viewProj, p, canvas);
	const b = projectToCss(cam.viewProj, [p[0] + f[0] * s, p[1] + f[1] * s, p[2] + f[2] * s], canvas);
	return [(b.x - a.x) / s, (b.y - a.y) / s];
}

const viewZOf = (cam, p) =>
	(p[0] - cam.eye[0]) * cam.forward[0] +
	(p[1] - cam.eye[1]) * cam.forward[1] +
	(p[2] - cam.eye[2]) * cam.forward[2];

function expectWithin2pct(got, want) {
	const mag = Math.hypot(want[0], want[1]);
	expect(Math.hypot(got[0] - want[0], got[1] - want[1]) / mag).toBeLessThan(0.02);
}

describe('worldPerPx', () => {
	it('is 1/boxHeight at the rest-pose front face', () => {
		const cam = fitCamera({ rect, canvas, fovY: 30 * DEG, halfDepth: 0.03 });
		expect(worldPerPx(cam.distance - 0.03, cam.tanHalfFov, canvas.height)).toBeCloseTo(
			1 / rect.height,
			9
		);
	});
});

describe('fluid push parity', () => {
	for (const pose of poses) {
		for (const p of points) {
			it(`matches today's screen response (yaw ${pose.yaw.toFixed(2)}, p ${p})`, () => {
				const cam = fitCamera({ rect, canvas, fovY: 30 * DEG, halfDepth: 0.03, ...pose });
				const velPx = [180, -75];
				const f = fluidForceWorld({
					velPx,
					viewZ: viewZOf(cam, p),
					tanHalfFov: cam.tanHalfFov,
					viewportH: canvas.height,
					right: cam.right,
					up: cam.up,
					coupling: 2.0
				});
				expectWithin2pct(screenResponse(cam, p, f), legacyFluidAccelPx({ velPx, coupling: 2.0 }));
			});
		}
	}
});

describe('pointer push parity', () => {
	it('matches today inside the radius and is zero outside', () => {
		const cam = fitCamera({
			rect,
			canvas,
			fovY: 30 * DEG,
			halfDepth: 0.03,
			yaw: 4 * DEG,
			pitch: 6 * DEG
		});
		const p = [0.1, 0.05, 0.03];
		const grainPx = [
			projectToCss(cam.viewProj, p, canvas).x,
			projectToCss(cam.viewProj, p, canvas).y
		];
		const common = { grainPx, boxHeightPx: rect.height, radius: 0.01, force: 5.0, pointerVel: 2 };
		const near = { ...common, pointerPx: [grainPx[0] - 2, grainPx[1] + 1.5] };
		const f = pointerForceWorld({
			...near,
			viewZ: viewZOf(cam, p),
			tanHalfFov: cam.tanHalfFov,
			viewportH: canvas.height,
			right: cam.right,
			up: cam.up
		});
		expectWithin2pct(screenResponse(cam, p, f), legacyPointerAccelPx(near));
		const far = pointerForceWorld({
			...common,
			pointerPx: [grainPx[0] - 50, grainPx[1]],
			viewZ: viewZOf(cam, p),
			tanHalfFov: cam.tanHalfFov,
			viewportH: canvas.height,
			right: cam.right,
			up: cam.up
		});
		expect(far).toEqual([0, 0, 0]);
	});
});
