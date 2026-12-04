const MAX_DRAWER_WIDTH = 320;
const BACKDROP_RESERVE = 64;

export function mobileDrawerWidth(viewportWidth: number): number {
	return Math.max(
		240,
		Math.min(MAX_DRAWER_WIDTH, viewportWidth - BACKDROP_RESERVE),
	);
}
