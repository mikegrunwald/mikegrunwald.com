import { describe, it, expect, beforeEach } from 'vitest';
import { setHandoff, takeHandoff, clearHandoff } from '../transitionHandoff.js';

describe('transitionHandoff', () => {
	const video = { tag: 'video' };
	beforeEach(() => clearHandoff());

	it('hands the video to the matching page, once', () => {
		setHandoff({ slug: 'patreon-com', video });
		expect(takeHandoff('patreon-com')).toBe(video);
		expect(takeHandoff('patreon-com')).toBeNull();
	});

	it('gives another page nothing, and does not keep the video for later', () => {
		setHandoff({ slug: 'patreon-com', video });
		expect(takeHandoff('spotify-menu')).toBeNull();
		expect(takeHandoff('patreon-com')).toBeNull();
	});

	it('ignores an incomplete handoff', () => {
		setHandoff({ slug: '', video });
		expect(takeHandoff('')).toBeNull();
		setHandoff({ slug: 'a', video: null });
		expect(takeHandoff('a')).toBeNull();
	});

	it('can be cleared', () => {
		setHandoff({ slug: 'a', video });
		clearHandoff();
		expect(takeHandoff('a')).toBeNull();
	});
});
