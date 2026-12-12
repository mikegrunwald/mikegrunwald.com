import { describe, it, expect } from 'vitest';
import { postSize, POST_MAX_DPR } from '../particles/heroQuality.js';

describe('hero postSize', () => {
	it('caps a DPR 2 canvas at 1.5x CSS, keeping the aspect', () => {
		// 1680x907 CSS at DPR 2
		expect(postSize(3360, 1814, 2)).toEqual({ width: 2520, height: 1361 });
		expect(POST_MAX_DPR).toBe(1.5);
	});

	it('never upscales and honours a lower cap', () => {
		expect(postSize(1680, 907, 1)).toEqual({ width: 1680, height: 907 });
		expect(postSize(2520, 1361, 1.5)).toEqual({ width: 2520, height: 1361 });
		expect(postSize(3360, 1814, 2, 1)).toEqual({ width: 1680, height: 907 });
	});

	it('survives bad input with a >= 1 px, uncapped size', () => {
		expect(postSize(800, 600, NaN)).toEqual({ width: 800, height: 600 });
		expect(postSize(800, 600, 2, NaN)).toEqual({ width: 800, height: 600 });
		expect(postSize(0, 0, 2)).toEqual({ width: 1, height: 1 });
	});
});
