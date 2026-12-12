// CSS matrix3d mapping a width x height box at the origin onto four screen
// points, in order: top-left, top-right, bottom-right, bottom-left.
//
// The page-transition overlay uses it to start on a tilted 3D teaser and ease to
// fullscreen. Standard square-to-quad projection (Heckbert). Needs
// `transform-origin: 0 0`. Returns null when the four points have no area.
export function quadMatrix({ width, height, corners }) {
	const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = corners;
	const dx1 = x1 - x2;
	const dx2 = x3 - x2;
	const dy1 = y1 - y2;
	const dy2 = y3 - y2;
	const sx = x0 - x1 + x2 - x3;
	const sy = y0 - y1 + y2 - y3;
	const det = dx1 * dy2 - dx2 * dy1;
	const g = (sx * dy2 - dx2 * sy) / det;
	const h = (dx1 * sy - sx * dy1) / det;
	// prettier-ignore
	const m = [
		(x1 - x0 + g * x1) / width, (y1 - y0 + g * y1) / width, 0, g / width,
		(x3 - x0 + h * x3) / height, (y3 - y0 + h * y3) / height, 0, h / height,
		0, 0, 1, 0,
		x0, y0, 0, 1
	];
	return m.every(Number.isFinite) ? m : null;
}
