// The carousel's playing <video>, on its way to the detail page's header.
//
// Module-level rather than a store or URL param: it is taken exactly once, by
// the page being navigated to. Handing over the element itself, not a timestamp,
// is what keeps the picture continuous: it is already decoded and playing.

let record = null;

export function setHandoff({ slug, video }) {
	record = slug && video ? { slug, video } : null;
}

// Always clears, so a video meant for one project can never reach another.
export function takeHandoff(slug) {
	const taken = record;
	record = null;
	return taken?.slug === slug ? taken.video : null;
}

export function clearHandoff() {
	record = null;
}
