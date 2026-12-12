// Inertia for the carousel ring. The ring is a weight on a spring, pulled toward
// the angle the scroll asks for. Its own speed then lifts and swings the teasers.
// Pure math, no GPU imports, so it runs in the node vitest environment.

const TAU = Math.PI * 2;

// Whole turns contained in a change of angle. A runway wrap moves the scroll's
// angle by one; moving the ring by the same amount looks identical, and stops
// the spring from unwinding the ring the long way round.
export function wholeTurns(delta) {
	return Math.round(delta / TAU) * TAU;
}

// One step of a damped spring. `damping` is the damping RATIO: below 1 it
// overshoots and comes back, at 1 or above it only ever slides to a stop. A
// non-finite result keeps the old state, because a NaN here could never recover.
export function stepSpring({ s, v }, { target, stiffness, damping, dt }) {
	const accel = stiffness * (target - s) - 2 * damping * Math.sqrt(stiffness) * v;
	const nextV = v + accel * dt;
	const nextS = s + nextV * dt;
	return Number.isFinite(nextS) && Number.isFinite(nextV) ? { s: nextS, v: nextV } : { s, v };
}

// Height and angles (radians, YXZ order) of a teaser at spin `s`, from -1 to 1 (full speed).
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
