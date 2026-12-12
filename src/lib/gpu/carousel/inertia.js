// Scroll-driven inertia for the carousel ring: the faster it spins, the more
// the teasers lift off the floor and tilt. Pure math, no GPU imports, so it runs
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

// Height and tilt of a teaser for spring state `s`. Angles are radians, for a
// YXZ rotation whose yaw the caller owns.
//
// `extent` is how far the tilted, hover-scaled teaser reaches below its centre,
// so its lowest corner sits exactly `floorGap + lift` above the floor.
export function teaserPose({ s, hoverScale, halfW, halfH, floorY, floorGap, lift, lean, swing }) {
	const roll = -lean * s; // top leads in the direction of spin
	const pitch = swing * s * s; // base swings away from the viewer
	const extent =
		hoverScale * Math.cos(pitch) * (halfH * Math.cos(roll) + halfW * Math.abs(Math.sin(roll)));
	return { y: floorY + floorGap + extent + lift * s * s, pitch, roll };
}

// The same teaser reflected in the floor. Mirroring a YXZ rotation vertically
// keeps its yaw and negates pitch and roll; the remaining vertical flip is done
// by the mirror shader's video lookup.
export function mirrorPose({ y, pitch, roll }, floorY) {
	return { y: 2 * floorY - y, pitch: -pitch, roll: -roll };
}
