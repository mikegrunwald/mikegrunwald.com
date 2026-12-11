import { describe, it, expect } from 'vitest';
import { sampleSolidSpawn } from '../particles/spawnSampler.js';
import { mulberry32 } from '../utils/rng.js';

// 40x40 image with an opaque 20x20 square in the middle.
function squareImage() {
	const w = 40;
	const h = 40;
	const data = new Uint8ClampedArray(w * h * 4);
	for (let y = 10; y < 30; y++) {
		for (let x = 10; x < 30; x++) {
			const i = (y * w + x) * 4;
			data[i] = data[i + 1] = data[i + 2] = data[i + 3] = 255;
		}
	}
	return { width: w, height: h, data };
}

const T = 0.06;

describe('sampleSolidSpawn', () => {
	const count = 4000;
	const s = sampleSolidSpawn(squareImage(), { count, thickness: T, rng: mulberry32(3) });

	it('splits front/back/wall at the requested ratios', () => {
		const n = [0, 0, 0];
		for (const k of s.kind) n[k]++;
		expect(n[0]).toBe(Math.round(count * 0.75));
		expect(n[1]).toBe(Math.round(count * 0.1));
		expect(n[0] + n[1] + n[2]).toBe(count);
	});

	it('puts faces at ±T/2 with ±z normals and walls inside the slab', () => {
		for (let i = 0; i < count; i++) {
			const z = s.pos[i * 4 + 2];
			const nz = s.normal[i * 4 + 2];
			if (s.kind[i] === 0) {
				expect(z).toBeCloseTo(T / 2, 6);
				expect(nz).toBe(1);
			} else if (s.kind[i] === 1) {
				expect(z).toBeCloseTo(-T / 2, 6);
				expect(nz).toBe(-1);
			} else {
				expect(Math.abs(z)).toBeLessThanOrEqual(T / 2 + 1e-6);
				expect(nz).toBe(0);
			}
		}
	});

	it('wall normals point outward', () => {
		for (let i = 0; i < count; i++) {
			if (s.kind[i] !== 2) continue;
			const d = s.pos[i * 4] * s.normal[i * 4] + s.pos[i * 4 + 1] * s.normal[i * 4 + 1];
			expect(d).toBeGreaterThan(0);
		}
	});

	it('maps into centred, y-up box units', () => {
		// square spans 10..30 of 40 px -> -0.25..0.25 (aspect 1)
		expect(s.bounds.minX).toBeGreaterThanOrEqual(-0.2501);
		expect(s.bounds.maxX).toBeLessThanOrEqual(0.2501);
		expect(s.bounds.minY).toBeGreaterThanOrEqual(-0.2501);
		expect(s.bounds.maxY).toBeLessThanOrEqual(0.2501);
		expect(s.bounds.minY).toBeLessThan(-0.24);
	});

	it('stores size jitter and seed', () => {
		for (let i = 0; i < count; i++) {
			expect(s.normal[i * 4 + 3]).toBeGreaterThanOrEqual(0.7);
			expect(s.normal[i * 4 + 3]).toBeLessThanOrEqual(1.3);
			expect(s.pos[i * 4 + 3]).toBeGreaterThanOrEqual(0);
			expect(s.pos[i * 4 + 3]).toBeLessThan(Math.PI * 2);
		}
	});

	it('is deterministic under a seeded rng', () => {
		const a = sampleSolidSpawn(squareImage(), { count: 50, rng: mulberry32(9) });
		const b = sampleSolidSpawn(squareImage(), { count: 50, rng: mulberry32(9) });
		expect(Array.from(a.pos)).toEqual(Array.from(b.pos));
	});

	it('throws on an empty image', () => {
		const empty = { width: 4, height: 4, data: new Uint8ClampedArray(64) };
		expect(() => sampleSolidSpawn(empty, { count: 10 })).toThrow();
	});
});
