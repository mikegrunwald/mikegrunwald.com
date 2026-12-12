// Scroll-driven inertia for the carousel ring: the faster it spins, the more
// the teasers lift off the floor and swing. Pure math, no GPU imports, so it runs
// in the node vitest environment.

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

// Signed spring target. Saturates at the same velocity as the ring's outward
// push (velocityGain / maxVelocityBoost), so lift and push peak together.
export function inertiaTarget({ velocity, velocityGain, maxVelocityBoost }) {
	const t = (velocity * velocityGain) / maxVelocityBoost;
	// Covers a missing velocity and maxVelocityBoost 0 (NaN or Infinity).
	return Number.isFinite(t) ? clamp(t, -1, 1) : 0;
}

// One step of a damped spring. `damping` is the damping RATIO: below 1 it
// overshoots, which is what gives the ring weight when it stops. A non-finite
// result keeps the old state, because a NaN here could never recover.
export function stepSpring({ s, v }, { target, stiffness, damping, dt }) {
	const accel = stiffness * (target - s) - 2 * damping * Math.sqrt(stiffness) * v;
	const nextV = v + accel * dt;
	const nextS = s + nextV * dt;
	return Number.isFinite(nextS) && Number.isFinite(nextV) ? { s: nextS, v: nextV } : { s, v };
}

// Height and angles (radians, YXZ order) of a teaser for spring state `s`.
// `yaw` is the angle that faces the viewer.
//
// There is deliberately no roll: the bottom edge stays parallel to the floor,
// `floorGap + lift` above it, so one side never lifts by itself.
export function teaserPose({ s, yaw, hoverScale, halfH, floorY, floorGap, lift, turn, swing }) {
	const pitch = swing * s * s; // base swings away from the viewer
	return {
		y: floorY + floorGap + hoverScale * halfH * Math.cos(pitch) + lift * s * s,
		pitch,
		yaw: yaw - turn * s // the trailing edge drags behind, away from the viewer
	};
}

// The same teaser reflected in the floor. Mirroring vertically keeps the yaw and
// negates the pitch; the remaining vertical flip is done by the mirror shader's
// video lookup.
export function mirrorPose({ y, pitch, yaw }, floorY) {
	return { y: 2 * floorY - y, pitch: -pitch, yaw };
}
