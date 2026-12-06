import {
	type ChatScrollElementLike,
	getChatScrollMaxOffset,
} from "@shared/chat/chat-scroll-to-latest";

const SPACER_EPSILON_PX = 0.5;
const ANCHOR_TOP_MARGIN_PX = 16;

export interface CollapseAnchorInput {
	metrics: ChatScrollElementLike;
	currentSpacer: number;
	collapseHeight: number;
	/** Anchor element top relative to the scroll viewport top. */
	anchorTopInViewport?: number | null;
	/**
	 * True when the collapsing content sits above the trigger button
	 * (e.g. long `UserMessageRow` where the hide button is below the text).
	 */
	collapseAboveTrigger?: boolean;
	/**
	 * True when another collapse transition is still animating, so concurrent
	 * collapses stack conservatively until settlement trims any excess.
	 */
	hasInFlightCollapse?: boolean;
}

export interface CollapseAnchorPlan {
	/** Adjusted scrollTop when bringing an off-screen upper anchor back into view. */
	nextScrollTop: number | null;
	/** Required bottom transient spacer height (px) to prevent scroll clamping. */
	nextSpacer: number;
}

/**
 * Computes the transient bottom spacer (and optional scroll adjustment) needed
 * to keep a disclosure anchor visually stationary while collapsing.
 */
export function computeCollapseAnchorPlan({
	metrics,
	currentSpacer,
	collapseHeight,
	anchorTopInViewport = null,
	collapseAboveTrigger = false,
	hasInFlightCollapse = false,
}: CollapseAnchorInput): CollapseAnchorPlan {
	const safeSpacer = Math.max(0, currentSpacer);
	const safeCollapseHeight = Math.max(0, collapseHeight);
	if (safeCollapseHeight <= SPACER_EPSILON_PX) {
		return { nextScrollTop: null, nextSpacer: safeSpacer };
	}

	const realScrollHeight = Math.max(0, metrics.scrollHeight - safeSpacer);
	const realMaxOffset = Math.max(0, realScrollHeight - metrics.clientHeight);

	let targetScrollTop = metrics.scrollTop;
	let nextScrollTop: number | null = null;

	// If the collapsing body sits above the trigger (e.g. long user bubble) and
	// the top of that bubble has already scrolled above the viewport, bring the
	// bubble header back near the top edge so collapsing doesn't strand it off-screen.
	if (
		collapseAboveTrigger &&
		anchorTopInViewport !== null &&
		anchorTopInViewport < ANCHOR_TOP_MARGIN_PX
	) {
		const desired = Math.max(
			0,
			metrics.scrollTop + anchorTopInViewport - ANCHOR_TOP_MARGIN_PX,
		);
		if (Math.abs(desired - metrics.scrollTop) > SPACER_EPSILON_PX) {
			targetScrollTop = desired;
			nextScrollTop = desired;
		}
	}

	const projectedRealMaxOffset = Math.max(
		0,
		realMaxOffset - safeCollapseHeight,
	);
	const singleRequiredSpacer = Math.max(
		0,
		targetScrollTop - projectedRealMaxOffset,
	);
	const nextSpacer =
		hasInFlightCollapse && safeSpacer > SPACER_EPSILON_PX
			? safeSpacer + safeCollapseHeight
			: Math.max(safeSpacer, singleRequiredSpacer);

	return {
		nextScrollTop,
		nextSpacer: nextSpacer <= SPACER_EPSILON_PX ? 0 : nextSpacer,
	};
}

/**
 * Tightens the transient bottom spacer to the minimum height still needed to
 * hold the current `scrollTop` without jumping. Never grows the spacer.
 */
export function reconcileCollapseSpacer(
	metrics: ChatScrollElementLike,
	currentSpacer: number,
): number {
	const safeSpacer = Math.max(0, currentSpacer);
	if (safeSpacer <= SPACER_EPSILON_PX) return 0;

	const realScrollHeight = Math.max(0, metrics.scrollHeight - safeSpacer);
	const realMaxOffset = Math.max(0, realScrollHeight - metrics.clientHeight);
	const needed = Math.max(0, metrics.scrollTop - realMaxOffset);
	const next = Math.min(safeSpacer, needed);
	return next <= SPACER_EPSILON_PX ? 0 : next;
}

/**
 * Returns true when the viewport is already resting at (or past) the virtual
 * bottom created by the transient spacer, so a downward scroll intent should
 * release the spacer and settle cleanly onto real content.
 */
export function isRestingOnCollapseSpacer(
	metrics: ChatScrollElementLike,
	currentSpacer: number,
): boolean {
	if (currentSpacer <= SPACER_EPSILON_PX) return false;
	const maxOffset = getChatScrollMaxOffset(metrics);
	return maxOffset - metrics.scrollTop <= 2;
}
