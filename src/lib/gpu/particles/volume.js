// Volumetric hero logo (spec addendum Phase A). From the mask-free logo bake:
// an exact distance transform -> quarter-circle bevel height field
// h(d) = H * sqrt(1 - (1 - min(d/R, 1))^2), symmetric front/back (|z| <= h),
// plus per-cell horizon AO and a soft self-shadow march toward the key light.
// Everything is baked once on a ~256-wide grid; per grain it is bilinear
// lookups. World units: x = (u - 0.5) * aspect,
// y = 0.5 - v (image rows run down, world y up), 1 = image height.

const INF = 1e20;
const AO_RADIUS = 0.06; // box heights
const AO_DIRS = 8;
const AO_STEPS = 6;
const SHADOW_STEPS = 24;
const SHADOW_DIST = 0.3;
const SHADOW_SOFT = 0.008; // depth over which a sample counts as fully inside
const SHADOW_SIGMA = 45; // extinction per box height of solid
const WALL_CAP = 2; // max area weight for steep bevel picks

// 1D squared distance transform of f (Felzenszwalb & Huttenlocher 2012).
function edt1d(f, n, d, v, z) {
	let k = 0;
	v[0] = 0;
	z[0] = -INF;
	z[1] = INF;
	for (let q = 1; q < n; q++) {
		let s;
		for (;;) {
			const r = v[k];
			s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
			if (s > z[k] || k === 0) break;
			k--;
		}
		k++;
		v[k] = q;
		z[k] = s;
		z[k + 1] = INF;
	}
	k = 0;
	for (let q = 0; q < n; q++) {
		while (z[k + 1] < q) k++;
		d[q] = (q - v[k]) * (q - v[k]) + f[v[k]];
	}
}

// Exact Euclidean distance (in cells) from each inside cell (mask = 1) to the
// nearest outside cell; 0 outside.
export function distanceTransform(mask, w, h) {
	const grid = new Float64Array(w * h);
	for (let i = 0; i < w * h; i++) grid[i] = mask[i] ? INF : 0;
	const n = Math.max(w, h);
	const f = new Float64Array(n);
	const d = new Float64Array(n);
	const v = new Int32Array(n);
	const z = new Float64Array(n + 1);
	for (let x = 0; x < w; x++) {
		for (let y = 0; y < h; y++) f[y] = grid[y * w + x];
		edt1d(f, h, d, v, z);
		for (let y = 0; y < h; y++) grid[y * w + x] = d[y];
	}
	const out = new Float32Array(w * h);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) f[x] = grid[y * w + x];
		edt1d(f, w, d, v, z);
		for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x]);
	}
	return out;
}

export function buildHeightField(
	imageData,
	{ gridWidth = 256, depth = 0.24, bevel = 0.1, alphaThreshold = 128 } = {}
) {
	const { width, height, data } = imageData;
	const aspect = width / height;
	const w = Math.min(gridWidth, width);
	const h = Math.max(1, Math.round(w / aspect));
	const cell = 1 / h;
	const cellX = aspect / w;

	// Box-filtered alpha coverage per grid cell.
	const sum = new Float32Array(w * h);
	const cnt = new Uint16Array(w * h);
	for (let py = 0; py < height; py++) {
		const row = Math.floor((py * h) / height) * w;
		for (let px = 0; px < width; px++) {
			const c = row + Math.floor((px * w) / width);
			sum[c] += data[(py * width + px) * 4 + 3];
			cnt[c]++;
		}
	}
	const mask = new Uint8Array(w * h);
	for (let i = 0; i < w * h; i++) mask[i] = cnt[i] && sum[i] / cnt[i] > alphaThreshold ? 1 : 0;

	// Cell-centre to nearest outside centre, minus half a cell = to the edge.
	const edt = distanceTransform(mask, w, h);
	const dist = new Float32Array(w * h);
	let maxInsideDist = 0;
	for (let i = 0; i < w * h; i++) {
		if (!mask[i]) continue;
		dist[i] = Math.max(edt[i] - 0.5, 0) * cell;
		if (dist[i] > maxInsideDist) maxInsideDist = dist[i];
	}
	const H = depth / 2;
	const R = Math.max(Math.min(bevel, 0.9 * maxInsideDist), 1e-6);
	const heights = new Float32Array(w * h);
	for (let i = 0; i < w * h; i++) {
		if (!mask[i]) continue;
		const a = 1 - Math.min(dist[i] / R, 1);
		heights[i] = H * Math.sqrt(1 - a * a);
	}

	// World-space gradient (y up: image row j-1 is world +y).
	const gx = new Float32Array(w * h);
	const gy = new Float32Array(w * h);
	for (let j = 0; j < h; j++) {
		for (let i = 0; i < w; i++) {
			const l = heights[j * w + Math.max(i - 1, 0)];
			const r = heights[j * w + Math.min(i + 1, w - 1)];
			const up = heights[Math.max(j - 1, 0) * w + i];
			const dn = heights[Math.min(j + 1, h - 1) * w + i];
			gx[j * w + i] = (r - l) / (2 * cellX);
			gy[j * w + i] = (up - dn) / (2 * cell);
		}
	}

	function sample(arr, x, y) {
		const fi = Math.min(Math.max((x / aspect + 0.5) * w - 0.5, 0), w - 1);
		const fj = Math.min(Math.max((0.5 - y) * h - 0.5, 0), h - 1);
		const i0 = Math.min(Math.floor(fi), w - 2 < 0 ? 0 : w - 2);
		const j0 = Math.min(Math.floor(fj), h - 2 < 0 ? 0 : h - 2);
		const i1 = Math.min(i0 + 1, w - 1);
		const j1 = Math.min(j0 + 1, h - 1);
		const tx = fi - i0;
		const ty = fj - j0;
		const a = arr[j0 * w + i0] + (arr[j0 * w + i1] - arr[j0 * w + i0]) * tx;
		const b = arr[j1 * w + i0] + (arr[j1 * w + i1] - arr[j1 * w + i0]) * tx;
		return a + (b - a) * ty;
	}
	const cx = (i) => ((i + 0.5) / w - 0.5) * aspect;
	const cy = (j) => 0.5 - (j + 0.5) / h;
	const heightAt = (x, y) => sample(heights, x, y);

	function normalAt(x, y) {
		const nx = -sample(gx, x, y);
		const ny = -sample(gy, x, y);
		const l = Math.hypot(nx, ny, 1);
		return [nx / l, ny / l, 1 / l];
	}

	// Horizon AO of the front surface (the back mirrors it).
	const ao = new Float32Array(w * h);
	for (let j = 0; j < h; j++) {
		for (let i = 0; i < w; i++) {
			const x = cx(i);
			const y = cy(j);
			const h0 = heights[j * w + i];
			let occ = 0;
			for (let k = 0; k < AO_DIRS; k++) {
				const a = (k / AO_DIRS) * Math.PI * 2;
				const dx = Math.cos(a);
				const dy = Math.sin(a);
				let maxTan = 0;
				for (let s = 1; s <= AO_STEPS; s++) {
					const t = (AO_RADIUS * s) / AO_STEPS;
					const tan = (heightAt(x + dx * t, y + dy * t) - h0) / t;
					if (tan > maxTan) maxTan = tan;
				}
				occ += maxTan / Math.sqrt(1 + maxTan * maxTan);
			}
			ao[j * w + i] = 1 - occ / AO_DIRS;
		}
	}
	// shortcut: AO is the surface value at every z; interior darkening comes
	// from depthFrac in the shader. Bake a z-dependent AO if interiors read flat.
	const aoAt = (x, y) => sample(ao, x, y);

	function march(x, y, z, L) {
		const dt = SHADOW_DIST / SHADOW_STEPS;
		let inside = 0;
		for (let s = 0; s < SHADOW_STEPS; s++) {
			const t = (s + 0.5) * dt;
			const qz = z + L[2] * t;
			if (L[2] >= 0 ? qz > H : qz < -H) break; // above/below everything
			const hq = heightAt(x + L[0] * t, y + L[1] * t);
			inside += Math.min(Math.max((hq - Math.abs(qz)) / SHADOW_SOFT, 0), 1) * dt;
		}
		return Math.exp(-SHADOW_SIGMA * inside);
	}

	// Per keyDir: transmittance tables at z = -h, 0, +h per cell.
	const shadowCache = new Map();
	let lastDir = null;
	let lastTables = null;
	function shadowTables(keyDir) {
		if (keyDir === lastDir) return lastTables; // per-grain hot path
		lastDir = keyDir;
		lastTables = shadowTablesFor(keyDir);
		return lastTables;
	}
	function shadowTablesFor(keyDir) {
		const key = keyDir.join(',');
		let t = shadowCache.get(key);
		if (t) return t;
		const l = Math.hypot(keyDir[0], keyDir[1], keyDir[2]) || 1;
		const L = [keyDir[0] / l, keyDir[1] / l, keyDir[2] / l];
		t = [-1, 0, 1].map((f) => {
			const arr = new Float32Array(w * h);
			for (let j = 0; j < h; j++) {
				for (let i = 0; i < w; i++) arr[j * w + i] = march(cx(i), cy(j), f * heights[j * w + i], L);
			}
			return arr;
		});
		shadowCache.set(key, t);
		return t;
	}

	function shadowAt(x, y, z, keyDir) {
		const [back, mid, front] = shadowTables(keyDir);
		const hh = heightAt(x, y);
		const f = hh > 1e-6 ? Math.min(Math.max(z / hh, -1), 1) : z < 0 ? -1 : 1;
		const s0 = sample(mid, x, y);
		return f >= 0 ? s0 + (sample(front, x, y) - s0) * f : s0 + (sample(back, x, y) - s0) * -f;
	}

	return {
		w,
		h,
		cell,
		H,
		R,
		maxInsideDist,
		heights,
		heightAt,
		normalAt,
		aoAt,
		shadowAt
	};
}

export function sampleVolumeSpawn(
	imageData,
	{
		count,
		depth = 0.24,
		bevel = 0.1,
		keyDir = [-0.5, 0.7, 0.6],
		split = { front: 0.7, back: 0.1, interior: 0.2 },
		gridWidth = 256,
		alphaThreshold = 128,
		rng = Math.random
	}
) {
	const { width, height, data } = imageData;
	const aspect = width / height;
	let filledCount = 0;
	for (let i = 0; i < width * height; i++) if (data[i * 4 + 3] > alphaThreshold) filledCount++;
	if (filledCount === 0) throw new Error('sampleVolumeSpawn: no pixels above alphaThreshold');
	const filled = new Int32Array(filledCount);
	for (let i = 0, k = 0; i < width * height; i++)
		if (data[i * 4 + 3] > alphaThreshold) filled[k++] = i;

	const field = buildHeightField(imageData, { gridWidth, depth, bevel, alphaThreshold });
	const H = field.H;
	const nFront = Math.round(count * split.front);
	const nBack = Math.round(count * split.back);
	const pos = new Float32Array(count * 4);
	const normal = new Float32Array(count * 4);
	const brightness = new Float32Array(count);
	const attrib = new Float32Array(count * 4);
	// Kinds (0 front, 1 back, 2 interior) in exact split counts, Fisher-Yates
	// shuffled: every per-grain array below is written at the same index, so
	// they stay aligned, and any index prefix is a uniform sample (the scene
	// draws a prefix at reduced quality).
	const kind = new Uint8Array(count);
	kind.fill(1, nFront, nFront + nBack);
	kind.fill(2, nFront + nBack);
	for (let i = count - 1; i > 0; i--) {
		const j = Math.floor(rng() * (i + 1));
		const k = kind[i];
		kind[i] = kind[j];
		kind[j] = k;
	}
	const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };

	for (let i = 0; i < count; i++) {
		const k = kind[i];
		let x;
		let y;
		let n;
		// Shells: weight steep bevel picks up (capped) so the wall isn't bald
		// when the camera orbits; interior stays uniform in xy.
		for (let tries = 0; tries < 8; tries++) {
			const pick = filled[Math.floor(rng() * filledCount)];
			x = (((pick % width) + rng()) / width - 0.5) * aspect;
			y = 0.5 - (Math.floor(pick / width) + rng()) / height;
			n = field.normalAt(x, y);
			if (k === 2 || rng() * WALL_CAP < Math.min(1 / n[2], WALL_CAP)) break;
		}
		const hh = field.heightAt(x, y);
		const z = k === 0 ? hh : k === 1 ? -hh : (rng() * 2 - 1) * 0.9 * hh;
		const back = k === 1 || (k === 2 && z < 0);
		pos[i * 4] = x;
		pos[i * 4 + 1] = y;
		pos[i * 4 + 2] = z;
		pos[i * 4 + 3] = rng() * Math.PI * 2;
		normal[i * 4] = n[0];
		normal[i * 4 + 1] = n[1];
		normal[i * 4 + 2] = back ? -n[2] : n[2];
		normal[i * 4 + 3] = 0.7 + rng() * 0.6;
		brightness[i] = 0.85 + rng() * 0.15;
		attrib[i * 4] = Math.min(Math.max(field.aoAt(x, y), 0), 1);
		attrib[i * 4 + 1] = Math.min(Math.max(field.shadowAt(x, y, z, keyDir), 0), 1);
		attrib[i * 4 + 2] = k === 2 ? Math.min(Math.max((hh - Math.abs(z)) / H, 0), 1) : 0;
		bounds.minX = Math.min(bounds.minX, x);
		bounds.maxX = Math.max(bounds.maxX, x);
		bounds.minY = Math.min(bounds.minY, y);
		bounds.maxY = Math.max(bounds.maxY, y);
	}
	return { pos, normal, brightness, attrib, kind, bounds, field };
}
