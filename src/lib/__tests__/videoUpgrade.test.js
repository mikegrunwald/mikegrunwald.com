import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { alignTarget, loopElapsed, upgradeVideo } from '../videoUpgrade.js';

describe('alignTarget', () => {
	const base = { time: 3, lead: 0.5, teaserDuration: 16, fullDuration: 90 };

	it('aims ahead of the teaser', () => {
		expect(alignTarget(base)).toBeCloseTo(3.5, 10);
	});

	it('wraps where the TEASER loops, not where full-res does', () => {
		expect(alignTarget({ ...base, time: 15.8 })).toBeCloseTo(0.3, 10);
	});

	it('stays inside a shorter full-res file', () => {
		expect(alignTarget({ ...base, time: 9.8, fullDuration: 10 })).toBeCloseTo(9.9, 10);
	});

	it('does not wrap when the teaser duration is unknown', () => {
		expect(alignTarget({ ...base, teaserDuration: NaN, fullDuration: NaN })).toBeCloseTo(3.5, 10);
	});
});

describe('loopElapsed', () => {
	it('counts forward across the loop point', () => {
		expect(loopElapsed(3, 3.5, 16)).toBeCloseTo(0.5, 10);
		expect(loopElapsed(15.8, 0.3, 16)).toBeCloseTo(0.5, 10);
	});
});

// Minimal stand-in for a <video>. Seeks finish after `seekFrames` frames.
class FakeVideo extends EventTarget {
	constructor({ time = 0, duration = 16, readyState = 4, seekFrames = 1 } = {}) {
		super();
		Object.assign(this, { time, duration, readyState, seekFrames });
		this.style = {};
		this.paused = false;
		this.removed = false;
		this.seeks = [];
	}
	get currentTime() {
		return this.time;
	}
	set currentTime(t) {
		this.time = t;
		this.seeks.push(t);
		this.pendingSeek = this.seekFrames;
	}
	tick(dt) {
		if (this.pendingSeek > 0 && --this.pendingSeek === 0) this.dispatchEvent(new Event('seeked'));
		else if (!this.paused) this.time = (this.time + dt) % this.duration;
	}
	async play() {
		if (this.blockPlay) throw new Error('NotAllowedError');
		this.paused = false;
		this.playedAt = this.time;
	}
	pause() {
		this.paused = true;
	}
	remove() {
		this.removed = true;
	}
}

describe('upgradeVideo', () => {
	let callbacks;
	const videos = (full = {}) => ({
		teaser: new FakeVideo({ time: 2 }),
		full: new FakeVideo({ duration: 90, ...full })
	});
	// Advance `n` 60Hz frames, letting promise callbacks settle after each.
	const frames = async (n, { teaser, full }) => {
		for (let i = 0; i < n; i++) {
			teaser.tick(1 / 60);
			full.tick(1 / 60);
			const due = callbacks;
			callbacks = [];
			due.forEach((cb) => cb());
			await new Promise((resolve) => setImmediate(resolve));
		}
	};

	beforeEach(() => {
		callbacks = [];
		vi.stubGlobal('requestAnimationFrame', (cb) => callbacks.push(cb));
	});
	afterEach(() => vi.unstubAllGlobals());

	it('starts full-res on the frame the teaser is showing, then removes the teaser', async () => {
		const v = videos();
		let drift;
		const play = v.full.play.bind(v.full);
		v.full.play = async () => {
			drift = Math.abs(v.full.time - v.teaser.time);
			return play();
		};
		upgradeVideo({ ...v, fadeMs: 0 });
		await frames(60, v);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(drift).toBeLessThan(0.04);
		expect(v.teaser.removed).toBe(true);
	});

	it('aims further ahead when the seek is slower than the lead', async () => {
		const v = videos({ seekFrames: 45 }); // 0.75s, past the first 0.5s lead
		upgradeVideo({ ...v, fadeMs: 0 });
		await frames(150, v);
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(v.full.seeks).toHaveLength(2);
		expect(v.teaser.removed).toBe(true);
	});

	it('keeps the teaser when full-res never loads', async () => {
		const v = videos({ readyState: 0 });
		upgradeVideo({ ...v, fadeMs: 0 });
		await frames(60, v);
		expect(v.teaser.removed).toBe(false);
		expect(v.teaser.paused).toBe(false);
	});

	it('keeps the teaser when full-res may not play', async () => {
		const v = videos();
		v.full.blockPlay = true;
		upgradeVideo({ ...v, fadeMs: 0 });
		await frames(60, v);
		expect(v.teaser.removed).toBe(false);
	});

	it('does nothing more once stopped', async () => {
		const v = videos();
		const stop = upgradeVideo({ ...v, fadeMs: 0 });
		await frames(3, v);
		stop();
		await frames(60, v);
		expect(v.teaser.removed).toBe(false);
	});
});
