import { describe, it, expect } from 'vitest';
import { distanceTransform, buildHeightField, sampleVolumeSpawn } from '../particles/volume.js';
import { mulberry32 } from '../utils/rng.js';

// RGBA image whose alpha is 255 where inside(x, y) holds (pixel centres).
function image(w, h, inside) {
	const data = new Uint8ClampedArray(w * h * 4);
	for (let y = 0; y < h; y++) {
		for (let x = 0; x < w; x++) {
			if (inside(x + 0.5, y + 0.5)) data[(y * w + x) * 4 + 3] = 255;
		}
	}
	return { width: w, height: h, data };
}

function bruteEdt(mask, w, h) {
	const out = new Float32Array(w * h);
	for (let i = 0; i < w * h; i++) {
		if (!mask[i]) continue;
		let best = Infinity;
		for (let j = 0; j < w * h; j++) {
			if (mask[j]) continue;
			best = Math.min(best, Math.hypot((i % w) - (j % w), Math.floor(i / w) - Math.floor(j / w)));
		}
		out[i] = best;
	}
	return out;
}

// World coords for a square image: x = u - 0.5, y = 0.5 - v (y up).
const W = 256;
const disc = image(W, W, (x, y) => Math.hypot(x - 128, y - 128) < 80); // radius 80/256 = 0.3125
const bar = image(W, W, (x, y) => x > 28 && x < 228 && y > 103 && y < 153); // 0.78 x 0.195 bar
// Block with a narrow slot cut down from the top edge: the slot walls are a
// concave notch; the block's outer left/right edges are convex.
const notched = image(
	W,
	W,
	(x, y) => x > 48 && x < 208 && y > 48 && y < 208 && !(x > 124 && x < 132 && y < 160)
);

describe('distanceTransform', () => {
	it('matches brute force on a square and a disc', () => {
		const w = 24;
		const h = 20;
		for (const inside of [
			(x, y) => x >= 5 && x < 17 && y >= 4 && y < 15,
			(x, y) => Math.hypot(x - 11.3, y - 9.7) < 7.2
		]) {
			const mask = new Uint8Array(w * h);
			for (let y = 0; y < h; y++)
				for (let x = 0; x < w; x++) mask[y * w + x] = inside(x, y) ? 1 : 0;
			const got = distanceTransform(mask, w, h);
			const want = bruteEdt(mask, w, h);
			for (let i = 0; i < w * h; i++) expect(got[i]).toBeCloseTo(want[i], 5);
		}
	});
});

describe('buildHeightField', () => {
	const depth = 0.24;
	const H = depth / 2;
	const f = buildHeightField(disc, { depth, bevel: 0.1 });

	it('has a flat plateau at H inside and falls to 0 at the edge', () => {
		expect(f.heightAt(0, 0)).toBeCloseTo(H, 4);
		expect(f.heightAt(0.1, -0.05)).toBeCloseTo(H, 4);
		expect(f.heightAt(0.3125, 0)).toBeLessThan(0.3 * H);
		expect(f.heightAt(0.4, 0)).toBe(0);
		// quarter-circle profile: mid-bevel (d = R/2) sits at H*sqrt(0.75)
		expect(f.heightAt(0.3125 - 0.05, 0)).toBeCloseTo(H * Math.sqrt(0.75), 2);
	});

	it('normal is +z on the plateau and tilts outward near the rim (y up)', () => {
		const n0 = f.normalAt(0, 0);
		expect(n0[2]).toBeGreaterThan(0.999);
		const r = 0.3125 - 0.02;
		for (const [dx, dy] of [
			[1, 0],
			[-1, 0],
			[0, 1],
			[0, -1]
		]) {
			const n = f.normalAt(dx * r, dy * r);
			expect(n[0] * dx + n[1] * dy).toBeGreaterThan(0.5); // outward
			expect(n[2]).toBeGreaterThan(0);
		}
		// top rim (world +y) must point +y: catches an image-row sign flip
		expect(f.normalAt(0, r)[1]).toBeGreaterThan(0.5);
	});

	it('clamps the bevel to 0.9 x the max inside distance for thin strokes', () => {
		const thin = buildHeightField(bar, { depth, bevel: 0.1 });
		expect(thin.R).toBeLessThanOrEqual(0.1);
		expect(thin.R).toBeCloseTo(0.9 * thin.maxInsideDist, 6);
	});

	it('self-shadows the bevel facing away from the key light', () => {
		const field = buildHeightField(bar, { depth, bevel: 0.1 });
		const key = [0, 0.8, 0.6]; // from above-front: top edge lit, bottom edge shadowed
		const yTop = 0.5 - 103 / W;
		const yBot = 0.5 - 153 / W;
		const top = field.shadowAt(0, yTop - 0.012, field.heightAt(0, yTop - 0.012), key);
		const bot = field.shadowAt(0, yBot + 0.012, field.heightAt(0, yBot + 0.012), key);
		const plateau = field.shadowAt(0, 0, field.heightAt(0, 0), key);
		expect(plateau).toBeGreaterThan(0.95);
		expect(top).toBeGreaterThan(0.9);
		expect(bot).toBeLessThan(top - 0.3);
		// the back face is behind the whole body
		expect(field.shadowAt(0, 0, -field.heightAt(0, 0), key)).toBeLessThan(0.1);
	});

	it('occludes a concave notch more than a convex edge, and not the plateau', () => {
		const field = buildHeightField(notched, { depth, bevel: 0.1 });
		// at the bevel foot: across the slot the opposite wall rises above it
		const d = 0.004;
		const notchWall = field.aoAt(132 / W - 0.5 + d, 0.5 - 100 / W);
		const outerEdge = field.aoAt(208 / W - 0.5 - d, 0.5 - 100 / W);
		const plateau = field.aoAt(80 / W - 0.5, 0.5 - 180 / W);
		expect(plateau).toBeGreaterThan(0.98);
		expect(notchWall).toBeLessThan(outerEdge - 0.03);
		expect(outerEdge).toBeLessThan(plateau);
	});
});

describe('sampleVolumeSpawn', () => {
	const count = 20000;
	const depth = 0.24;
	const s = sampleVolumeSpawn(disc, { count, depth, rng: mulberry32(7) });

	it('splits front/back/interior exactly', () => {
		const n = [0, 0, 0];
		for (const k of s.kind) n[k]++;
		expect(n[0]).toBe(Math.round(count * 0.7));
		expect(n[1]).toBe(Math.round(count * 0.1));
		expect(n[0] + n[1] + n[2]).toBe(count);
	});

	it('shuffles kinds so any index prefix keeps the split (prefix draw at low quality)', () => {
		for (const share of [0.35, 0.6]) {
			const n = Math.round(count * share);
			const c = [0, 0, 0];
			for (let i = 0; i < n; i++) c[s.kind[i]]++;
			expect(c[0] / n).toBeCloseTo(0.7, 1);
			expect(c[1] / n).toBeCloseTo(0.1, 1);
			expect(c[2] / n).toBeCloseTo(0.2, 1);
		}
	});

	it('places shells on ±h and interior within ±0.9h, with form normals', () => {
		const f = s.field;
		for (let i = 0; i < count; i++) {
			const [x, y, z] = [s.pos[i * 4], s.pos[i * 4 + 1], s.pos[i * 4 + 2]];
			const h = f.heightAt(x, y);
			const nz = s.normal[i * 4 + 2];
			if (s.kind[i] === 0) {
				expect(z).toBeCloseTo(h, 6);
				expect(nz).toBeGreaterThan(0);
			} else if (s.kind[i] === 1) {
				expect(z).toBeCloseTo(-h, 6);
				expect(nz).toBeLessThan(0);
			} else {
				expect(Math.abs(z)).toBeLessThanOrEqual(0.9 * h + 1e-6);
			}
		}
	});

	it('bakes ao, shadow, depthFrac in range and everything finite', () => {
		for (const arr of [s.pos, s.normal, s.brightness, s.attrib]) {
			for (const v of arr) expect(Number.isFinite(v)).toBe(true);
		}
		for (let i = 0; i < count; i++) {
			for (let c = 0; c < 3; c++) {
				expect(s.attrib[i * 4 + c]).toBeGreaterThanOrEqual(0);
				expect(s.attrib[i * 4 + c]).toBeLessThanOrEqual(1);
			}
			if (s.kind[i] !== 2) expect(s.attrib[i * 4 + 2]).toBe(0);
			expect(s.normal[i * 4 + 3]).toBeGreaterThanOrEqual(0.7);
			expect(s.normal[i * 4 + 3]).toBeLessThanOrEqual(1.3);
		}
	});

	it('maps into centred, y-up box units', () => {
		expect(s.bounds.minX).toBeGreaterThan(-0.32);
		expect(s.bounds.maxX).toBeLessThan(0.32);
		expect(s.bounds.minY).toBeLessThan(-0.3);
	});

	it('is deterministic under a seeded rng and throws on an empty image', () => {
		const a = sampleVolumeSpawn(disc, { count: 50, rng: mulberry32(9) });
		const b = sampleVolumeSpawn(disc, { count: 50, rng: mulberry32(9) });
		expect(Array.from(a.pos)).toEqual(Array.from(b.pos));
		const empty = { width: 4, height: 4, data: new Uint8ClampedArray(64) };
		expect(() => sampleVolumeSpawn(empty, { count: 10 })).toThrow();
	});

	it('bakes a 1024-wide logo-sized image with 200k grains in < 1500 ms', () => {
		const w = 1024;
		const h = Math.round(w / 1.153594844873037);
		// Logo-ish: a few strokes and a ring.
		const img = image(
			w,
			h,
			(x, y) =>
				Math.abs(Math.hypot(x - 350, y - 440) - 180) < 50 ||
				(x > 560 && x < 640 && y > 160 && y < 720) ||
				(x > 560 && x < 860 && y > 160 && y < 240) ||
				(x > 700 && x < 780 && y > 380 && y < 720)
		);
		const t0 = performance.now();
		const out = sampleVolumeSpawn(img, { count: 200000, rng: mulberry32(1) });
		const ms = performance.now() - t0;
		console.log(`volume bake 1024px + 200k grains: ${ms.toFixed(1)} ms`);
		expect(out.attrib.length).toBe(800000);
		expect(ms).toBeLessThan(1500);
	});
});
