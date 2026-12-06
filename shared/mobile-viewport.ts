/**
 * Pure geometry helpers for synchronizing the mobile WebUI root (`#app`) with
 * the browser's Visual Viewport across iOS Safari, WKWebView, and Android browsers.
 *
 * Keeping `#app` locked to the visual viewport establishes a single source of
 * truth for keyboard avoidance and prevents double-lift races between layout
 * viewport resizes, Safari focus scrolling, and nsh's `keyboardFrame()`.
 */

export const PINCH_ZOOM_SCALE_THRESHOLD = 1.01;
export const VIEWPORT_EPSILON_PX = 1;
export const KEYBOARD_MIN_SHRINK_PX = 120;
export const KEYBOARD_MIN_SHRINK_RATIO = 0.2;

export interface MobileViewportMetrics {
	/** Layout viewport height (`window.innerHeight`). */
	innerHeight: number;
	/** Layout height before it shrank to fit the keyboard. */
	keyboardBaselineHeight?: number;
	/** Visual viewport height (`visualViewport.height`). */
	viewportHeight: number;
	/** Visual viewport top offset relative to the layout viewport (`visualViewport.offsetTop`). */
	offsetTop: number;
	/** Visual viewport pinch-zoom scale (`visualViewport.scale`). */
	scale: number;
	/** Host document scroll offset (`window.scrollY`). */
	scrollY?: number;
}

export interface MobileViewportLayout {
	/** Whether `#app` needs explicit inline `top`/`height` instead of CSS `inset: 0`. */
	override: boolean;
	/** Inline `top` in CSS px when `override` is true. */
	top: number;
	/** Inline `height` in CSS px when `override` is true. */
	height: number;
	/** True when the visual viewport shrank enough to indicate a software keyboard. */
	keyboardOpen: boolean;
	/** Clamped non-negative visual viewport offsetTop in CSS px. */
	offsetTop: number;
	/** True when returning to full viewport with stale document scroll to reset. */
	shouldResetScroll: boolean;
}

export function computeMobileViewportLayout(
	metrics: MobileViewportMetrics,
): MobileViewportLayout {
	const {
		innerHeight,
		keyboardBaselineHeight = 0,
		viewportHeight,
		offsetTop,
		scale,
		scrollY = 0,
	} = metrics;
	if (
		!Number.isFinite(innerHeight) ||
		!Number.isFinite(viewportHeight) ||
		innerHeight <= 0 ||
		viewportHeight <= 0 ||
		(Number.isFinite(scale) && scale > PINCH_ZOOM_SCALE_THRESHOLD)
	) {
		return {
			override: false,
			top: 0,
			height: 0,
			keyboardOpen: false,
			offsetTop: 0,
			shouldResetScroll: false,
		};
	}

	const roundedInnerHeight = Math.max(0, Math.round(innerHeight));
	const roundedViewportHeight = Math.max(0, Math.round(viewportHeight));
	const referenceHeight = Math.max(
		roundedInnerHeight,
		Math.max(0, Math.round(keyboardBaselineHeight)),
	);
	const keyboardThreshold = Math.max(
		KEYBOARD_MIN_SHRINK_PX,
		Math.round(referenceHeight * KEYBOARD_MIN_SHRINK_RATIO),
	);
	// In Android WebView (`resizes-content`), `window.innerHeight` itself shrinks
	// to fit the keyboard. Once the layout viewport has already shrunk by a
	// keyboard height, ignore transient double-subtracted `visualViewport.height`
	// values and dismiss-time overshoots (`viewportHeight > innerHeight`).
	const layoutShrankForKeyboard =
		referenceHeight - roundedInnerHeight >= keyboardThreshold;
	// Never size `#app` taller than `innerHeight`: if `rect.bottom > innerHeight`,
	// nsh's `safeArea().bottom` (`env - (innerHeight - rect.bottom)`) spikes by
	// the overshoot and pushes the composer to the top of the screen.
	const fittedHeight = layoutShrankForKeyboard
		? roundedInnerHeight
		: Math.min(roundedInnerHeight, roundedViewportHeight);
	const rawOffsetTop = Math.max(
		0,
		Math.round(Number.isFinite(offsetTop) ? offsetTop : 0),
	);
	const maxOffsetTop = Math.max(0, roundedInnerHeight - fittedHeight);
	const clampedOffsetTop = Math.min(rawOffsetTop, maxOffsetTop);
	const heightDiff = roundedInnerHeight - fittedHeight;
	const override =
		heightDiff > VIEWPORT_EPSILON_PX || clampedOffsetTop > VIEWPORT_EPSILON_PX;
	const keyboardOpen = referenceHeight - fittedHeight >= keyboardThreshold;

	if (!override) {
		return {
			override: false,
			top: 0,
			height: roundedInnerHeight,
			keyboardOpen,
			offsetTop: 0,
			shouldResetScroll:
				!keyboardOpen && Number.isFinite(scrollY) && scrollY > 0,
		};
	}

	return {
		override: true,
		top: clampedOffsetTop,
		height: fittedHeight,
		keyboardOpen,
		offsetTop: clampedOffsetTop,
		shouldResetScroll: false,
	};
}

export function resolveKeyboardBaselineHeight(params: {
	previousBaseline: number;
	innerHeight: number;
	viewportHeight: number;
	widthChanged: boolean;
	editableFocused: boolean;
	keyboardWasOpen: boolean;
}): number {
	const roundedInner =
		Number.isFinite(params.innerHeight) && params.innerHeight > 0
			? Math.round(params.innerHeight)
			: 0;
	if (roundedInner <= 0) return 0;
	if (params.widthChanged) return roundedInner;

	const previous =
		Number.isFinite(params.previousBaseline) && params.previousBaseline > 0
			? Math.round(params.previousBaseline)
			: 0;
	if (previous <= 0 || roundedInner >= previous) return roundedInner;

	const roundedViewport =
		Number.isFinite(params.viewportHeight) && params.viewportHeight > 0
			? Math.round(params.viewportHeight)
			: roundedInner;
	if (
		!params.editableFocused &&
		!params.keyboardWasOpen &&
		Math.abs(roundedInner - roundedViewport) <= VIEWPORT_EPSILON_PX
	) {
		return roundedInner;
	}
	return previous;
}

export const TOAST_MAX_WIDTH = 384;
export const TOAST_DESKTOP_TOP = 20;
export const TOAST_DESKTOP_HORIZONTAL_MARGIN = 16;
export const TOAST_MOBILE_HORIZONTAL_MARGIN = 12;

export interface ToastOverlayLayout {
	top: number;
	left: number;
	width: number;
}

/**
 * Computes fixed-overlay geometry for top-center toasts so narrow mobile
 * viewports and safe-area insets never clip or overlap status bars.
 */
export function resolveToastOverlayLayout(params: {
	viewportWidth: number;
	safeAreaTop: number;
	safeAreaLeft: number;
	safeAreaRight: number;
	touch: boolean;
}): ToastOverlayLayout {
	const safeTop = Math.max(
		0,
		Number.isFinite(params.safeAreaTop) ? Math.round(params.safeAreaTop) : 0,
	);
	const safeLeft = Math.max(
		0,
		Number.isFinite(params.safeAreaLeft) ? Math.round(params.safeAreaLeft) : 0,
	);
	const safeRight = Math.max(
		0,
		Number.isFinite(params.safeAreaRight)
			? Math.round(params.safeAreaRight)
			: 0,
	);
	const horizontalMargin = params.touch
		? TOAST_MOBILE_HORIZONTAL_MARGIN
		: TOAST_DESKTOP_HORIZONTAL_MARGIN;
	const top = params.touch
		? Math.max(12, safeTop + 8)
		: safeTop + TOAST_DESKTOP_TOP;
	const viewportWidth =
		Number.isFinite(params.viewportWidth) && params.viewportWidth > 0
			? params.viewportWidth
			: TOAST_MAX_WIDTH + horizontalMargin * 2;
	const leftInset = safeLeft + horizontalMargin;
	const rightInset = safeRight + horizontalMargin;
	const availableWidth = Math.max(0, viewportWidth - leftInset - rightInset);
	const width = Math.min(TOAST_MAX_WIDTH, availableWidth);
	const left = Math.round(leftInset + (availableWidth - width) / 2);
	return { top, left, width: Math.round(width) };
}
