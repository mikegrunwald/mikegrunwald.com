import { describe, it, expect } from 'vitest';
import { quadMatrix } from '../carousel/homography.js';

// What the browser does with matrix3d on a point in the z = 0 plane.
function apply(m, [x, y]) {
	const w = m[3] * x + m[7] * y + m[15];
	return [(m[0] * x + m[4] * y + m[12]) / w, (m[1] * x + m[5] * y + m[13]) / w];
}

describe('quadMatrix', () => {
	const width = 1440;
	const height = 900;
	const box = [
		[0, 0],
		[width, 0],
		[width, height],
		[0, height]
	];

	it('is the identity for the box itself', () => {
		const m = quadMatrix({ width, height, corners: box });
		const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
		m.forEach((v, i) => expect(v).toBeCloseTo(identity[i], 10));
	});

	it('maps each corner of the box onto a tilted quad', () => {
		const corners = [
			[400, 250],
			[980, 180],
			[1010, 640],
			[380, 560]
		];
		const m = quadMatrix({ width, height, corners });
		box.forEach((p, i) => {
			const [x, y] = apply(m, p);
			expect(x).toBeCloseTo(corners[i][0], 6);
			expect(y).toBeCloseTo(corners[i][1], 6);
		});
	});

	it('returns null for points with no area or bad numbers', () => {
		const flat = box.map(([x]) => [x, 5]);
		expect(quadMatrix({ width, height, corners: flat })).toBeNull();
		expect(quadMatrix({ width, height, corners: [[NaN, 0], ...box.slice(1)] })).toBeNull();
	});
});
