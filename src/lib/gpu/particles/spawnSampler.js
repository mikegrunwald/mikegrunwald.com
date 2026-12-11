// Turns a baked logo ImageData into particle spawn data.
// Positions are in 0..1 top-left uv (ImageData row order) — the project-wide
// particle-space convention (see plan Global Constraints).
export function sampleSpawnPoints(imageData, { count, alphaThreshold = 32, rng = Math.random }) {
	const { width, height, data } = imageData;

	// Collect candidate pixel indices above the alpha threshold.
	const candidates = [];
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const a = data[(y * width + x) * 4 + 3];
			if (a > alphaThreshold) candidates.push(y * width + x);
		}
	}
	if (candidates.length === 0) {
		throw new Error('sampleSpawnPoints: no pixels above alphaThreshold');
	}

	const positions = new Float32Array(count * 2);
	const brightness = new Float32Array(count);
	for (let i = 0; i < count; i++) {
		const pick = candidates[Math.floor(rng() * candidates.length)];
		const px = pick % width;
		const py = Math.floor(pick / width);
		// Jitter uniformly inside the pixel cell so particles don't grid-align.
		positions[i * 2] = (px + rng()) / width;
		positions[i * 2 + 1] = (py + rng()) / height;
		const o = pick * 4;
		// Rec. 709 luma, normalized by alpha-weighted white.
		brightness[i] =
			((0.2126 * data[o] + 0.7152 * data[o + 1] + 0.0722 * data[o + 2]) / 255) *
			(data[o + 3] / 255);
	}
	return { positions, brightness };
}

// 3D solid logo spawn for the hero. Image row order (y down) in, world out:
// x = (u - 0.5) * aspect, y = 0.5 - v (y up), one unit = image height.
// Faces sit at z = ±thickness/2 with ±z normals; walls are scattered through
// the slab on edge pixels with an outward normal from the alpha gradient.
export function sampleSolidSpawn(
	imageData,
	{
		count,
		thickness = 0.06,
		split = { front: 0.75, back: 0.1 },
		alphaThreshold = 128,
		rng = Math.random
	}
) {
	const { width, height, data } = imageData;
	const aspect = width / height;
	const alpha = (x, y) =>
		x < 0 || y < 0 || x >= width || y >= height ? 0 : data[(y * width + x) * 4 + 3];
	const filled = (x, y) => alpha(x, y) > alphaThreshold;

	const faces = [];
	const edges = [];
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (!filled(x, y)) continue;
			faces.push(y * width + x);
			if (!filled(x - 1, y) || !filled(x + 1, y) || !filled(x, y - 1) || !filled(x, y + 1)) {
				edges.push(y * width + x);
			}
		}
	}
	if (faces.length === 0) throw new Error('sampleSolidSpawn: no pixels above alphaThreshold');

	const nFront = Math.round(count * split.front);
	const nBack = Math.round(count * split.back);
	const pos = new Float32Array(count * 4);
	const normal = new Float32Array(count * 4);
	const brightness = new Float32Array(count);
	const kind = new Uint8Array(count);
	const bounds = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
	const half = thickness / 2;

	for (let i = 0; i < count; i++) {
		const k = i < nFront ? 0 : i < nFront + nBack ? 1 : 2;
		const pool = k === 2 && edges.length > 0 ? edges : faces;
		const pick = pool[Math.floor(rng() * pool.length)];
		const px = pick % width;
		const py = Math.floor(pick / width);
		const x = ((px + rng()) / width - 0.5) * aspect;
		const y = 0.5 - (py + rng()) / height;
		let nx = 0;
		let ny = 0;
		let nz = 0;
		let z;
		if (k === 0) {
			z = half;
			nz = 1;
		} else if (k === 1) {
			z = -half;
			nz = -1;
		} else {
			z = (rng() * 2 - 1) * half;
			// Outward = down the alpha gradient; image y is down, world y is up.
			const gx = alpha(px + 1, py) - alpha(px - 1, py);
			const gy = alpha(px, py + 1) - alpha(px, py - 1);
			nx = -gx;
			ny = gy;
			const l = Math.hypot(nx, ny);
			if (l > 0) {
				nx /= l;
				ny /= l;
			} else {
				const a = rng() * Math.PI * 2;
				nx = Math.cos(a);
				ny = Math.sin(a);
			}
		}
		pos[i * 4] = x;
		pos[i * 4 + 1] = y;
		pos[i * 4 + 2] = z;
		pos[i * 4 + 3] = rng() * Math.PI * 2;
		normal[i * 4] = nx;
		normal[i * 4 + 1] = ny;
		normal[i * 4 + 2] = nz;
		normal[i * 4 + 3] = 0.7 + rng() * 0.6;
		brightness[i] = 0.85 + rng() * 0.15;
		kind[i] = k;
		bounds.minX = Math.min(bounds.minX, x);
		bounds.maxX = Math.max(bounds.maxX, x);
		bounds.minY = Math.min(bounds.minY, y);
		bounds.maxY = Math.max(bounds.maxY, y);
	}
	return { pos, normal, brightness, kind, bounds };
}
