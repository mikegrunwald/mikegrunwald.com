import { describe, it, expect } from 'vitest';
import { inertiaTarget, stepSpring, teaserPose, mirrorPose } from '../carousel/inertia.js';

const DEG = Math.PI / 180;

describe('inertiaTarget', () => {
	const gains = { velocityGain: 0.163, maxVelocityBoost: 2.28 };

	it('is signed and saturates at +-1', () => {
		expect(inertiaTarget({ ...gains, velocity: 1000 })).toBe(1);
		expect(inertiaTarget({ ...gains, velocity: -1000 })).toBe(-1);
		expect(inertiaTarget({ ...gains, velocity: 7 })).toBeCloseTo((7 * 0.163) / 2.28, 10);
	});

	it('is 0 without a velocity or without any boost', () => {
		expect(inertiaTarget({ ...gains, velocity: undefined })).toBe(0);
		expect(inertiaTarget({ velocity: 0, velocityGain: 0.163, maxVelocityBoost: 0 })).toBe(0);
		expect(inertiaTarget({ velocity: 5, velocityGain: 0.163, maxVelocityBoost: 0 })).toBe(0);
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
function place([x, y], { pitch, roll, yaw = 0, y: posY }) {
	const rx = x * Math.cos(roll) - y * Math.sin(roll);
	const ry = x * Math.sin(roll) + y * Math.cos(roll);
	const py = ry * Math.cos(pitch);
	const pz = ry * Math.sin(pitch);
	return [
		rx * Math.cos(yaw) + pz * Math.sin(yaw),
		posY + py,
		-rx * Math.sin(yaw) + pz * Math.cos(yaw)
	];
}

describe('teaserPose and mirrorPose', () => {
	const halfW = 1.8;
	const halfH = 1.1;
	const floorGap = 0.06;
	const floorY = -halfH - floorGap;
	const base = { halfW, halfH, floorGap, floorY, lift: 0.35, lean: 6 * DEG, swing: 8 * DEG };
	const corners = [
		[-halfW, -halfH],
		[halfW, -halfH],
		[-halfW, halfH],
		[halfW, halfH]
	];

	it('leaves a resting teaser exactly where it is today', () => {
		const pose = teaserPose({ ...base, s: 0, hoverScale: 1 });
		expect(pose.y).toBeCloseTo(0, 10);
		expect(pose.pitch).toBeCloseTo(0, 10);
		expect(pose.roll).toBeCloseTo(0, 10);
	});

	it('keeps the lowest corner floorGap + lift above the floor at any tilt and hover', () => {
		for (const s of [-1.2, -0.5, 0, 0.5, 1.2]) {
			for (const hoverScale of [1, 1.08]) {
				const pose = teaserPose({ ...base, s, hoverScale });
				const ys = corners.map(([x, y]) => place([x * hoverScale, y * hoverScale], pose)[1]);
				expect(Math.min(...ys)).toBeCloseTo(floorY + floorGap + 0.35 * s * s, 10);
			}
		}
	});

	it('leans the top toward the spin and swings the base away from the viewer', () => {
		const pose = teaserPose({ ...base, s: 1, hoverScale: 1 });
		expect(place([0, halfH], pose)[0]).toBeGreaterThan(0);
		expect(place([0, -halfH], pose)[2]).toBeLessThan(0);
	});

	it('mirrors every corner across the floor, once the plane is flipped vertically', () => {
		const pose = { ...teaserPose({ ...base, s: 0.8, hoverScale: 1.08 }), yaw: 0.7 };
		const mirror = { ...mirrorPose(pose, floorY), yaw: 0.7 };
		for (const [x, y] of corners) {
			const real = place([x, y], pose);
			const reflected = place([x, -y], mirror);
			expect(reflected[0]).toBeCloseTo(real[0], 10);
			expect(reflected[1]).toBeCloseTo(2 * floorY - real[1], 10);
			expect(reflected[2]).toBeCloseTo(real[2], 10);
		}
	});
});
