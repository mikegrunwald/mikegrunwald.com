// Splitting text costs up to 40 ms an element on a phone, and a page's effects all start
// when the fonts are ready: together they froze the return to the homepage. Text on
// screen is split at once (a late split would flash); the rest takes one task each.
let queue = Promise.resolve();

export function whenFontsReady(element, init) {
	document.fonts.ready.then(() => {
		const { top, bottom } = element.getBoundingClientRect();
		if (top < window.innerHeight && bottom > 0) return init();
		queue = queue
			.then(() => new Promise((resolve) => setTimeout(resolve)))
			.then(init)
			.catch((err) => console.error('[efx] text effect failed', err));
	});
}
