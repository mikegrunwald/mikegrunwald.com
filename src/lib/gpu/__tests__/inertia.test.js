import { describe, it, expect } from 'vitest';
import { wholeTurns, stepSpring, teaserPose, mirrorPose } from '../carousel/inertia.js';

const DEG = Math.PI / 180;

const TAU = Math.PI * 2;

describe('wholeTurns', () => {
	it('is the turns a runway wrap takes off the angle, and 0 for ordinary scrolling', () => {
		expect(wholeTurns(-TAU + 0.3)).toBeCloseTo(-TAU, 10);
		expect(wholeTurns(2 * TAU - 0.3)).toBeCloseTo(2 * TAU, 10);
		expect(wholeTurns(0.5)).toBeCloseTo(0, 10);
		expect(wholeTurns(-0.5)).toBeCloseTo(0, 10);
	});
});

describe('stepSpring', () => {
	const run = (state, opts, seconds) => {
		const seen = [];
		for (let t = 0; t < seconds; t += 1 / 60) {
			state = stepSpring(state, { stiffness: 40, damping: 0.6, dt: 1 / 60, ...opts });
			seen.push(state.s);
		}
		return { state, seen };
	};

	it('overshoots past rest, then settles there', () => {
		const { state, seen } = run({ s: 1, v: 0 }, { target: 0 }, 5);
		expect(Math.min(...seen)).toBeLessThan(-0.02);
		expect(state.s).toBeCloseTo(0, 4);
	});

	it('slides to a stop without ever reversing, at the ring defaults', () => {
		for (const dt of [1 / 120, 1 / 60, 0.033]) {
			let state = { s: 0, v: 0 };
			let scroll = 0;
			let slowest = 0;
			for (let time = 0; time < 12; time += dt) {
				if (time < 0.5) scroll += 8 * dt; // a hard flick that stops dead
				state = stepSpring(state, { target: scroll, stiffness: 8, damping: 1.3, dt });
				slowest = Math.min(slowest, state.v);
			}
			expect(slowest).toBeGreaterThan(-1e-6);
			expect(state.s).toBeCloseTo(scroll, 3);
		}
	});

	it('does not overshoot when critically damped', () => {
		const { seen } = run({ s: 1, v: 0 }, { target: 0, damping: 1 }, 5);
		expect(Math.min(...seen)).toBeGreaterThan(-0.001);
	});

	it('stays bounded at the panel limits and the longest frame', () => {
		const { seen } = run({ s: 1, v: 0 }, { target: 0, stiffness: 150, damping: 1.5, dt: 0.033 }, 5);
		expect(Math.max(...seen.map(Math.abs))).toBeLessThanOrEqual(1.5);
	});

	it('keeps the last state on non-finite input', () => {
		const state = { s: 0.4, v: 0.1 };
		expect(stepSpring(state, { target: NaN, stiffness: 40, damping: 0.6, dt: 1 / 60 })).toEqual(
			state
		);
	});
});

// World position of a local (x, y, 0) point under a YXZ rotation.
function place([x, y], { pitch, yaw, y: posY }) {
	const pz = y * Math.sin(pitch);
	return [
		x * Math.cos(yaw) + pz * Math.sin(yaw),
		posY + y * Math.cos(pitch),
		-x * Math.sin(yaw) + pz * Math.cos(yaw)
	];
}

describe('teaserPose and mirrorPose', () => {
	const halfW = 1.8;
	const halfH = 1.1;
	const floorGap = 0.06;
	const floorY = -halfH - floorGap;
	const base = { yaw: 0, halfH, floorGap, floorY, lift: 0.35, turn: 12 * DEG, swing: 8 * DEG };
	const corners = [
		[-halfW, -halfH],
		[halfW, -halfH],
		[-halfW, halfH],
		[halfW, halfH]
	];

	it('leaves a resting teaser exactly where it is today', () => {
		const pose = teaserPose({ ...base, yaw: 0.7, s: 0, hoverScale: 1 });
		expect(pose.y).toBeCloseTo(0, 10);
		expect(pose.pitch).toBeCloseTo(0, 10);
		expect(pose.yaw).toBeCloseTo(0.7, 10);
	});

	it('keeps the whole bottom edge level, floorGap + lift above the floor', () => {
		for (const s of [-1.2, -0.5, 0, 0.5, 1.2]) {
			for (const hoverScale of [1, 1.08]) {
				const pose = teaserPose({ ...base, s, hoverScale });
				for (const x of [-halfW, halfW]) {
					const [, y] = place([x * hoverScale, -halfH * hoverScale], pose);
					expect(y).toBeCloseTo(floorY + floorGap + 0.35 * s * s, 10);
				}
			}
		}
	});

	it('trails its back edge and swings its base away from the viewer', () => {
		const pose = teaserPose({ ...base, s: 1, hoverScale: 1 });
		expect(place([-halfW, 0], pose)[2]).toBeLessThan(0);
		expect(place([halfW, 0], pose)[2]).toBeGreaterThan(0);
		expect(place([0, -halfH], pose)[2]).toBeLessThan(0);
	});

	it('mirrors every corner across the floor, once the plane is flipped vertically', () => {
		const pose = teaserPose({ ...base, yaw: 0.7, s: 0.8, hoverScale: 1.08 });
		const mirror = mirrorPose(pose, floorY);
		for (const [x, y] of corners) {
			const real = place([x, y], pose);
			const reflected = place([x, -y], mirror);
			expect(reflected[0]).toBeCloseTo(real[0], 10);
			expect(reflected[1]).toBeCloseTo(2 * floorY - real[1], 10);
			expect(reflected[2]).toBeCloseTo(real[2], 10);
		}
	});
});
