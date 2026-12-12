import { describe, it, expect } from 'vitest';
import {
	postSize,
	POST_MAX_DPR,
	QUALITY_LEVELS,
	QUALITY_MAX,
	parseQualityOverride,
	createQualityGovernor,
	guardFrameMs
} from '../particles/heroQuality.js';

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

describe('hero quality ladder', () => {
	it('cuts DOF, then render scale, then grains, and never adds back', () => {
		expect(QUALITY_MAX).toBe(4);
		expect(QUALITY_LEVELS.map((l) => l.dof)).toEqual([true, false, false, false, false]);
		expect(QUALITY_LEVELS.map((l) => l.maxDpr)).toEqual([1.5, 1.5, 1, 1, 1]);
		expect(QUALITY_LEVELS.map((l) => l.grains)).toEqual([1, 1, 1, 0.6, 0.35]);
	});

	it('parses ?quality=N clamped to 0..4, null when absent or junk', () => {
		expect(parseQualityOverride('?quality=2')).toBe(2);
		expect(parseQualityOverride('?pcount=200000&quality=9')).toBe(4);
		expect(parseQualityOverride('?quality=-3')).toBe(0);
		expect(parseQualityOverride('?quality=abc')).toBe(null);
		expect(parseQualityOverride('')).toBe(null);
	});
});

describe('createQualityGovernor', () => {
	const run = (g, ms, frames, skip = false) => {
		let steps = 0;
		for (let i = 0; i < frames; i++) if (g.sample(ms, skip)) steps++;
		return steps;
	};

	it('holds at 60 fps, including one GC hitch per window', () => {
		const g = createQualityGovernor();
		for (let w = 0; w < 10; w++) {
			run(g, 16.7, 119);
			g.sample(200);
		}
		expect(g.level).toBe(0);
	});

	it('ignores the warm-up, then steps one level per slow window, down only', () => {
		const g = createQualityGovernor();
		expect(run(g, 25, 40)).toBe(0); // 1 s warm-up
		expect(g.level).toBe(0);
		expect(run(g, 25, 80)).toBe(1); // first 2 s window
		expect(g.level).toBe(1);
		expect(run(g, 25, 19)).toBe(0); // 0.5 s settle + part of a window
		expect(run(g, 16.7, 600)).toBe(0); // fast again: stays down
		expect(g.level).toBe(1);
		expect(run(g, 40, 2000)).toBe(3); // keeps stepping to the floor
		expect(g.level).toBe(4);
	});

	it('does not count skipped frames or tab-return outliers', () => {
		const g = createQualityGovernor({ warmupMs: 0 });
		run(g, 16.7, 60);
		run(g, 30, 200, true); // intro gather / off-screen
		g.sample(5000); // first frame back from a hidden tab
		run(g, 16.7, 130);
		expect(g.level).toBe(0);
	});

	it('starts from a given level and rejects non-finite frame times', () => {
		const g = createQualityGovernor({ level: 3, warmupMs: 0 });
		g.sample(NaN);
		g.sample(-1);
		expect(g.level).toBe(3);
		expect(run(g, 30, 80)).toBe(1);
		expect(g.level).toBe(4);
	});
});

describe('guardFrameMs', () => {
	it('withholds frame time from the budget guard while the governor can step', () => {
		expect(guardFrameMs(120, true)).toBe(undefined);
		expect(guardFrameMs(400, true)).toBe(400); // outlier the governor drops
		expect(guardFrameMs(120, false)).toBe(120); // pinned or at level 4
	});
});

describe('createQualityGovernor hold', () => {
	it('drops the open window and settles after a resize', () => {
		const g = createQualityGovernor({ warmupMs: 0 });
		for (let i = 0; i < 100; i++) g.sample(19); // 1.9 s of a slow window
		g.hold();
		for (let i = 0; i < 27; i++) expect(g.sample(19)).toBe(false); // settle 0.5 s
		for (let i = 0; i < 100; i++) g.sample(19);
		expect(g.level).toBe(0); // new window not yet full
		for (let i = 0; i < 6; i++) g.sample(19);
		expect(g.level).toBe(1);
	});
});
