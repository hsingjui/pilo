import {
	type ChatScrollElementLike,
	getChatScrollMaxOffset,
} from "@shared/chat/chat-scroll-to-latest";

const SPACER_EPSILON_PX = 0.5;
const ANCHOR_TOP_MARGIN_PX = 16;

/** Matches `--dur-collapsible-out` in `web/src/index.css`. */
export const COLLAPSE_SCROLL_DURATION_MS = 185;

/**
 * Evaluates `cubic-bezier(0.2, 0, 0, 1)` (`--ease` in `theme/lody-theme.css`)
 * so synchronized scroll-back tracks `.pilo-collapsible`'s close curve.
 */
export function easeCollapseScroll(progress: number): number {
	if (progress <= 0) return 0;
	if (progress >= 1) return 1;

	// For P1=(0.2, 0), P2=(0, 1):
	// x(u) = 3*(1-u)^2*u*0.2 + u^3 = 0.6*u*(1-u)^2 + u^3
	// y(u) = 3*(1-u)*u^2 + u^3 = u^2*(3 - 2*u)
	let lo = 0;
	let hi = 1;
	let u = progress;
	for (let i = 0; i < 6; i += 1) {
		const oneMinusU = 1 - u;
		const x = 0.6 * oneMinusU * oneMinusU * u + u * u * u;
		const err = x - progress;
		if (Math.abs(err) < 1e-6) break;
		if (err < 0) {
			lo = u;
		} else {
			hi = u;
		}
		const dx = 0.6 * oneMinusU * (1 - 3 * u) + 3 * u * u;
		const next = Math.abs(dx) > 1e-6 ? u - err / dx : (lo + hi) * 0.5;
		u = next > lo && next < hi ? next : (lo + hi) * 0.5;
	}
	return u * u * (3 - 2 * u);
}

export interface CollapseAnchorInput {
	metrics: ChatScrollElementLike;
	currentSpacer: number;
	/** Total remaining height (px) across all active collapsing panels. */
	collapseHeight: number;
	/** Anchor element top relative to the scroll viewport top. */
	anchorTopInViewport?: number | null;
	/**
	 * True when the collapsing content sits above the trigger button
	 * (e.g. long `UserMessageRow` where the hide button is below the text).
	 */
	collapseAboveTrigger?: boolean;
}

export interface CollapseAnchorPlan {
	/** Starting scrollTop when the collapse begins. */
	startScrollTop: number;
	/** Target scrollTop once the collapse finishes with zero bottom whitespace. */
	targetScrollTop: number;
	/** Projected real scrollHeight (excluding transient spacer) after collapse. */
	projectedRealScrollHeight: number;
	/** Initial transient spacer height (px) needed to avoid premature clamping. */
	initialSpacer: number;
	/** True when `scrollTop` needs a synchronized smooth transition to `targetScrollTop`. */
	shouldAnimateScroll: boolean;
}

export interface CollapseScrollFrame {
	scrollTop: number;
	spacer: number;
}

/**
 * Returns the minimum transient bottom spacer needed to hold `scrollTop`
 * without browser clamping even if the full `collapseHeight` commits early.
 */
export function computeCollapseSpacerForScrollTop(
	scrollTop: number,
	clientHeight: number,
	projectedRealScrollHeight: number,
): number {
	if (scrollTop <= SPACER_EPSILON_PX) return 0;
	const needed = scrollTop + clientHeight - projectedRealScrollHeight;
	return needed <= SPACER_EPSILON_PX ? 0 : needed;
}

/**
 * Plans a single-stage synchronized collapse scroll-back so the viewport
 * glides cleanly to the post-collapse real scroll bounds without leaving
 * trailing bottom whitespace or letting Virtua/browser clamping jitter.
 */
export function computeCollapseAnchorPlan({
	metrics,
	currentSpacer,
	collapseHeight,
	anchorTopInViewport = null,
	collapseAboveTrigger = false,
}: CollapseAnchorInput): CollapseAnchorPlan {
	const safeSpacer = Math.max(0, currentSpacer);
	const safeCollapseHeight = Math.max(0, collapseHeight);
	const realScrollHeight = Math.max(0, metrics.scrollHeight - safeSpacer);

	if (safeCollapseHeight <= SPACER_EPSILON_PX) {
		const realMaxOffset = Math.max(0, realScrollHeight - metrics.clientHeight);
		const targetScrollTop = Math.min(metrics.scrollTop, realMaxOffset);
		return {
			startScrollTop: metrics.scrollTop,
			targetScrollTop,
			projectedRealScrollHeight: realScrollHeight,
			initialSpacer: computeCollapseSpacerForScrollTop(
				metrics.scrollTop,
				metrics.clientHeight,
				realScrollHeight,
			),
			shouldAnimateScroll:
				Math.abs(targetScrollTop - metrics.scrollTop) > SPACER_EPSILON_PX,
		};
	}

	const projectedRealScrollHeight = Math.max(
		0,
		realScrollHeight - safeCollapseHeight,
	);
	const projectedRealMaxOffset = Math.max(
		0,
		projectedRealScrollHeight - metrics.clientHeight,
	);

	let desiredScrollTop = metrics.scrollTop;

	// If the collapsing body sits above the trigger (e.g. long user bubble) and
	// the top of that bubble has already scrolled above the viewport, smoothly
	// bring the bubble header back near the top edge while collapsing.
	if (
		collapseAboveTrigger &&
		anchorTopInViewport !== null &&
		anchorTopInViewport < ANCHOR_TOP_MARGIN_PX
	) {
		const anchorTarget = Math.max(
			0,
			metrics.scrollTop + anchorTopInViewport - ANCHOR_TOP_MARGIN_PX,
		);
		desiredScrollTop = Math.min(desiredScrollTop, anchorTarget);
	}

	const targetScrollTop = Math.min(desiredScrollTop, projectedRealMaxOffset);
	const shouldAnimateScroll =
		Math.abs(targetScrollTop - metrics.scrollTop) > SPACER_EPSILON_PX;
	const initialSpacer = shouldAnimateScroll
		? computeCollapseSpacerForScrollTop(
				metrics.scrollTop,
				metrics.clientHeight,
				projectedRealScrollHeight,
			)
		: 0;

	return {
		startScrollTop: metrics.scrollTop,
		targetScrollTop,
		projectedRealScrollHeight,
		initialSpacer,
		shouldAnimateScroll,
	};
}

/**
 * Samples the synchronized scrollTop and transient safety spacer for an
 * already-eased progress factor (`eased` in `[0, 1]`, e.g. measured directly
 * from the collapsing panel's live height transition).
 */
export function sampleCollapseScrollFrameAtEased(
	plan: CollapseAnchorPlan,
	clientHeight: number,
	eased: number,
): CollapseScrollFrame {
	if (eased >= 1) {
		return {
			scrollTop: plan.targetScrollTop,
			spacer: 0,
		};
	}
	const clamped = Math.max(0, eased);
	const scrollTop =
		plan.startScrollTop +
		(plan.targetScrollTop - plan.startScrollTop) * clamped;
	const spacer = computeCollapseSpacerForScrollTop(
		scrollTop,
		clientHeight,
		plan.projectedRealScrollHeight,
	);
	return { scrollTop, spacer };
}

/**
 * Samples the synchronized scrollTop and transient safety spacer for a frame
 * of the time-based collapse transition (`progress` in `[0, 1]`).
 */
export function sampleCollapseScrollFrame(
	plan: CollapseAnchorPlan,
	clientHeight: number,
	progress: number,
): CollapseScrollFrame {
	if (progress >= 1) {
		return {
			scrollTop: plan.targetScrollTop,
			spacer: 0,
		};
	}
	return sampleCollapseScrollFrameAtEased(
		plan,
		clientHeight,
		easeCollapseScroll(progress),
	);
}

/**
 * Tightens any residual transient bottom spacer (e.g. after a user interrupts
 * an in-flight collapse animation) without jumping. Never grows the spacer.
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
 * Returns true when the viewport is resting at (or past) the virtual bottom
 * created by a residual transient spacer, so a downward scroll intent should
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
