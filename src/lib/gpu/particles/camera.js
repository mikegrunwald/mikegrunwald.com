// Pure camera math for the hero (no WebGPU, unit-tested in node).
// Column-major mat4 (WebGPU/WGSL convention), clip depth 0..1, CSS px in,
// world units = one logo-box height, y up.
export const DEG = Math.PI / 180;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0]
];
const normalize = (a) => {
	const l = Math.hypot(a[0], a[1], a[2]) || 1;
	return [a[0] / l, a[1] / l, a[2] / l];
};

export function multiply(a, b) {
	const out = new Float32Array(16);
	for (let c = 0; c < 4; c++) {
		for (let r = 0; r < 4; r++) {
			let s = 0;
			for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
			out[c * 4 + r] = s;
		}
	}
	return out;
}

// shiftX/shiftY are added to NDC (off-axis lens shift, like CSS
// perspective-origin): x_clip += shift * w_clip, and w_clip = -z_view.
export function perspective(fovY, aspect, near, far, shiftX = 0, shiftY = 0) {
	const f = 1 / Math.tan(fovY / 2);
	const nf = 1 / (near - far);
	const m = new Float32Array(16);
	m[0] = f / aspect;
	m[5] = f;
	m[8] = -shiftX;
	m[9] = -shiftY;
	m[10] = far * nf;
	m[11] = -1;
	m[14] = far * near * nf;
	return m;
}

export function lookAt(eye, target) {
	const forward = normalize(sub(target, eye));
	const right = normalize(cross(forward, [0, 1, 0]));
	const up = cross(right, forward);
	const m = new Float32Array(16);
	m[0] = right[0];
	m[4] = right[1];
	m[8] = right[2];
	m[1] = up[0];
	m[5] = up[1];
	m[9] = up[2];
	m[2] = -forward[0];
	m[6] = -forward[1];
	m[10] = -forward[2];
	m[12] = -dot(right, eye);
	m[13] = -dot(up, eye);
	m[14] = dot(forward, eye);
	m[15] = 1;
	return { view: m, right, up, forward };
}

export function mirrorY(h) {
	const m = new Float32Array(16);
	m[0] = 1;
	m[5] = -1;
	m[10] = 1;
	m[13] = 2 * h;
	m[15] = 1;
	return m;
}

export function isUsableRect(rect, canvas) {
	const vals = [rect.left, rect.top, rect.width, rect.height, canvas.width, canvas.height];
	if (!vals.every(Number.isFinite)) return false;
	return rect.width > 0 && rect.height > 0 && canvas.width > 0 && canvas.height > 0;
}

// False once everything the hero draws has scrolled out of the viewport (or
// the box is zero-size / non-finite): the scene then skips compute + render
// entirely. That is more than the box: the floor reflection hangs up to about
// a box height (plus perspective) below it, and thrown grains roam a box
// height around it, so the box is padded by REACH box heights on each side.
// Gating on the bare box made the still-visible reflection pop off on scroll.
const REACH = 1.3;
export function isRectOnScreen(rect, viewportHeight) {
	const { top, width, height } = rect;
	if (![top, width, height, viewportHeight].every(Number.isFinite)) return false;
	const pad = height * REACH;
	return width > 0 && height > 0 && top + height + pad > 0 && top - pad < viewportHeight;
}

// Rest pose (yaw = pitch = 0): the front face (z = +halfDepth) spans exactly
// the rect's height, centred on the rect via lens shift. yaw/pitch orbit the
// eye about the box centre at the same distance.
export function fitCamera({
	rect,
	canvas,
	fovY,
	halfDepth,
	yaw = 0,
	pitch = 0,
	near = 0.05,
	far = 80
}) {
	if (!isUsableRect(rect, canvas)) return null;
	const tanHalfFov = Math.tan(fovY / 2);
	const faceDistance = canvas.height / (2 * rect.height * tanHalfFov);
	const distance = faceDistance + halfDepth;
	const eye = [
		distance * Math.sin(yaw) * Math.cos(pitch),
		distance * Math.sin(pitch),
		distance * Math.cos(yaw) * Math.cos(pitch)
	];
	const shiftX = ((rect.left + rect.width / 2) / canvas.width) * 2 - 1;
	const shiftY = 1 - ((rect.top + rect.height / 2) / canvas.height) * 2;
	const proj = perspective(fovY, canvas.width / canvas.height, near, far, shiftX, shiftY);
	const { view, right, up, forward } = lookAt(eye, [0, 0, 0]);
	return { viewProj: multiply(proj, view), eye, right, up, forward, tanHalfFov, distance };
}

// Random world point that lands uniformly on the screen (NDC ±spread) for a
// camera with no lens shift. Depth is around the logo; where that would sink
// under the floor (yMin) the point slides up its view ray, toward the camera.
export function scatterPoint(cam, aspect, yMin, spread, rng) {
	const { eye, right, up, forward, tanHalfFov, distance } = cam;
	const sx = (rng() * 2 - 1) * spread * tanHalfFov * aspect;
	const sy = (rng() * 2 - 1) * spread * tanHalfFov;
	const ray = [0, 1, 2].map((i) => forward[i] + right[i] * sx + up[i] * sy);
	let depth = distance - 0.5 + rng() * 1.7;
	const jitter = 0.7 + rng() * 0.3; // off the floor, so they don't pile on it
	if (eye[1] + ray[1] * depth < yMin) depth = ((yMin - eye[1]) / ray[1]) * jitter;
	return [0, 1, 2].map((i) => eye[i] + ray[i] * depth);
}

export function projectToCss(viewProj, p, canvas) {
	const m = viewProj;
	const [x, y, z] = p;
	const cx = m[0] * x + m[4] * y + m[8] * z + m[12];
	const cy = m[1] * x + m[5] * y + m[9] * z + m[13];
	const cw = m[3] * x + m[7] * y + m[11] * z + m[15];
	return {
		x: ((cx / cw) * 0.5 + 0.5) * canvas.width,
		y: (0.5 - (cy / cw) * 0.5) * canvas.height,
		w: cw
	};
}
