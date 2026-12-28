import { token, windowSize } from "nsh";

/** Default maximum height of a dropdown list (~8-9 compact rows) before scrolling. */
export const SELECT_LIST_MAX_HEIGHT = 288;

/**
 * Suitable maximum list height for dropdown pickers: caps long lists around
 * 8-9 compact rows on desktop while shrinking on short viewports (e.g. mobile
 * soft keyboard) so the popup stays usable.
 */
export function selectListMaxHeight(): number {
	return Math.min(
		SELECT_LIST_MAX_HEIGHT,
		Math.max(160, Math.round(windowSize().height * 0.45)),
	);
}

export function selectItemSpacing() {
	// The scroll view wraps a virtual list, so its gap does not reach the rows.
	return { marginBottom: Math.max(3, token("pilo-select-gap")) };
}
