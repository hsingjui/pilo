import {
	CHAT_FOLLOW_BOTTOM_THRESHOLD_PX,
	type ChatScrollElementLike,
	getChatScrollMaxOffset,
	shouldShowChatScrollToLatest,
} from "@shared/chat/chat-scroll-to-latest";

const SCROLL_DIRECTION_EPSILON_PX = 0.5;
const PIN_TO_END_EPSILON_PX = 1;

export interface ChatScrollSnapshot {
	following: boolean;
	showScrollToLatest: boolean;
}

export interface ChatScrollResizeResult extends ChatScrollSnapshot {
	shouldPinToEnd: boolean;
}

export interface ChatScrollDisclosureCollapseResult extends ChatScrollSnapshot {
	shouldCatchUpSmooth: boolean;
}

export interface ChatScrollState {
	snapshot(): ChatScrollSnapshot;
	canAutoFollow(): boolean;
	isSmoothScrollingToEnd(): boolean;
	resetForSession(initiallyFollowing?: boolean): ChatScrollSnapshot;
	startProgrammaticScrollToEnd(smooth?: boolean): ChatScrollSnapshot;
	syncScrollTop(scrollTop: number): void;
	pauseForDisclosure(metrics: ChatScrollElementLike): ChatScrollSnapshot;
	resumeAfterDisclosureCollapse(
		metrics: ChatScrollElementLike,
		smooth?: boolean,
	): ChatScrollDisclosureCollapseResult;
	pinForKeyboard(durationMs?: number): void;
	onVisibilityChange(
		hidden: boolean,
		metrics: ChatScrollElementLike | null,
	): ChatScrollResizeResult;
	onTouchStart(scrollTop?: number): void;
	onTouchEnd(metrics: ChatScrollElementLike): ChatScrollSnapshot;
	onWheel(deltaY: number, metrics: ChatScrollElementLike): ChatScrollSnapshot;
	onScroll(metrics: ChatScrollElementLike): ChatScrollSnapshot;
	onScrollEnd(metrics: ChatScrollElementLike): ChatScrollResizeResult;
	onResize(metrics: ChatScrollElementLike): ChatScrollResizeResult;
}

/**
 * Returns true if the event target lies inside a nested scrollable descendant
 * (such as an expanded tool output `<pre>` or compact activity container) that
 * can still scroll vertically in the requested direction, so outer chat scroll
 * following is not interrupted by inner scrolling.
 */
export function hasNestedVerticalScroll(
	target: EventTarget | null,
	stopAt: Element | null,
	deltaY?: number,
): boolean {
	if (!(target instanceof Element)) return false;
	let current: Element | null = target;
	while (current && current !== stopAt) {
		const style = window.getComputedStyle(current);
		const overflowY = style.overflowY;
		if (
			(overflowY === "auto" || overflowY === "scroll") &&
			current.scrollHeight > current.clientHeight + 1
		) {
			if (deltaY === undefined || deltaY === 0) return true;
			if (deltaY < 0 && current.scrollTop > 0) return true;
			if (
				deltaY > 0 &&
				current.scrollTop + current.clientHeight < current.scrollHeight - 1
			) {
				return true;
			}
		}
		current = current.parentElement;
	}
	return false;
}

function isWithinHideThreshold(metrics: ChatScrollElementLike): boolean {
	return !shouldShowChatScrollToLatest(metrics, true);
}

/**
 * Scroll-following and scroll-to-latest button state machine for the React
 * virtualized chat list.
 *
 * Key invariants:
 * - Scrolling back to the bottom updates follow intent without forcing a
 *   programmatic scroll jump mid-gesture.
 * - Uses hysteresis (`shared/chat/chat-scroll-to-latest.ts`) and suppresses
 *   transient button re-appearances while scrolling downward or during a
 *   programmatic jump to the end (e.g. while virtualized items finish measuring).
 */
export function createChatScrollState(
	initiallyFollowing = true,
): ChatScrollState {
	let following = initiallyFollowing;
	let showScrollToLatest = false;
	let touchActive = false;
	let programmaticScrollToEnd = false;
	let smoothProgrammaticScroll = false;
	let lastScrollTop: number | null = null;
	let lastClientHeight: number | null = null;
	// A passive scroll end can still see the old bottom before a disclosure grows.
	let disclosurePaused = false;
	let disclosurePausedNearBottom = false;
	let disclosurePausedAtMaxOffset = 0;
	let wasFollowingBeforeDisclosure = false;
	let hiddenSuspended = false;
	let wasFollowingBeforeHide = initiallyFollowing;
	let keyboardPinUntilMs = 0;

	const snapshot = (): ChatScrollSnapshot => ({
		following,
		showScrollToLatest,
	});

	return {
		snapshot,

		canAutoFollow() {
			if (hiddenSuspended || touchActive) return false;
			if (Date.now() < keyboardPinUntilMs) return true;
			return following;
		},

		isSmoothScrollingToEnd() {
			return smoothProgrammaticScroll;
		},

		resetForSession(nextFollowing = true) {
			following = nextFollowing;
			showScrollToLatest = !nextFollowing;
			touchActive = false;
			programmaticScrollToEnd = nextFollowing;
			smoothProgrammaticScroll = false;
			lastScrollTop = null;
			lastClientHeight = null;
			disclosurePaused = false;
			disclosurePausedNearBottom = false;
			disclosurePausedAtMaxOffset = 0;
			wasFollowingBeforeDisclosure = false;
			hiddenSuspended = false;
			keyboardPinUntilMs = 0;
			return snapshot();
		},

		startProgrammaticScrollToEnd(smooth = false) {
			following = true;
			showScrollToLatest = false;
			programmaticScrollToEnd = true;
			smoothProgrammaticScroll = smooth;
			disclosurePaused = false;
			disclosurePausedNearBottom = false;
			disclosurePausedAtMaxOffset = 0;
			wasFollowingBeforeDisclosure = false;
			return snapshot();
		},

		syncScrollTop(scrollTop: number) {
			lastScrollTop = scrollTop;
		},

		pauseForDisclosure(metrics) {
			disclosurePaused = true;
			disclosurePausedNearBottom = isWithinHideThreshold(metrics);
			disclosurePausedAtMaxOffset = getChatScrollMaxOffset(metrics);
			if (following) {
				wasFollowingBeforeDisclosure = true;
			}
			programmaticScrollToEnd = false;
			smoothProgrammaticScroll = false;
			keyboardPinUntilMs = 0;
			following = false;
			lastScrollTop = metrics.scrollTop;
			lastClientHeight = metrics.clientHeight;
			showScrollToLatest = shouldShowChatScrollToLatest(
				metrics,
				showScrollToLatest,
			);
			return snapshot();
		},

		resumeAfterDisclosureCollapse(metrics, smooth = true) {
			disclosurePaused = false;
			disclosurePausedNearBottom = false;
			disclosurePausedAtMaxOffset = 0;
			lastScrollTop = metrics.scrollTop;
			lastClientHeight = metrics.clientHeight;
			if (wasFollowingBeforeDisclosure) {
				wasFollowingBeforeDisclosure = false;
				following = true;
				showScrollToLatest = false;
				const maxOffset = getChatScrollMaxOffset(metrics);
				const needsCatchUp =
					maxOffset - metrics.scrollTop > PIN_TO_END_EPSILON_PX;
				programmaticScrollToEnd = needsCatchUp;
				smoothProgrammaticScroll = needsCatchUp && smooth;
				return { ...snapshot(), shouldCatchUpSmooth: needsCatchUp };
			}
			showScrollToLatest = shouldShowChatScrollToLatest(
				metrics,
				showScrollToLatest,
			);
			if (!showScrollToLatest && isWithinHideThreshold(metrics)) {
				following = true;
			}
			return { ...snapshot(), shouldCatchUpSmooth: false };
		},

		pinForKeyboard(durationMs = 800) {
			if (following) {
				keyboardPinUntilMs = Date.now() + durationMs;
			}
		},

		onVisibilityChange(hidden, metrics) {
			if (hidden) {
				hiddenSuspended = true;
				wasFollowingBeforeHide = following;
				return { ...snapshot(), shouldPinToEnd: false };
			}
			hiddenSuspended = false;
			following = wasFollowingBeforeHide;
			let shouldPinToEnd = false;
			if (metrics) {
				lastScrollTop = metrics.scrollTop;
				lastClientHeight = metrics.clientHeight;
				showScrollToLatest = following
					? false
					: shouldShowChatScrollToLatest(metrics, showScrollToLatest);
				if (
					following &&
					!touchActive &&
					getChatScrollMaxOffset(metrics) - metrics.scrollTop >
						PIN_TO_END_EPSILON_PX
				) {
					programmaticScrollToEnd = true;
					smoothProgrammaticScroll = false;
					shouldPinToEnd = true;
				}
			} else if (following && !touchActive) {
				programmaticScrollToEnd = true;
				smoothProgrammaticScroll = false;
				shouldPinToEnd = true;
			}
			return { ...snapshot(), shouldPinToEnd };
		},

		onTouchStart(scrollTop) {
			touchActive = true;
			programmaticScrollToEnd = false;
			smoothProgrammaticScroll = false;
			keyboardPinUntilMs = 0;
			if (scrollTop !== undefined) {
				lastScrollTop = scrollTop;
			}
		},

		onTouchEnd(metrics) {
			touchActive = false;
			lastScrollTop = metrics.scrollTop;
			lastClientHeight = metrics.clientHeight;
			if (!disclosurePaused && isWithinHideThreshold(metrics)) {
				following = true;
				showScrollToLatest = false;
			}
			return snapshot();
		},

		onWheel(deltaY, metrics) {
			lastClientHeight = metrics.clientHeight;
			if (deltaY < 0 && metrics.scrollTop > 0) {
				programmaticScrollToEnd = false;
				smoothProgrammaticScroll = false;
				keyboardPinUntilMs = 0;
				wasFollowingBeforeDisclosure = false;
				following = false;
				showScrollToLatest = shouldShowChatScrollToLatest(
					metrics,
					showScrollToLatest,
				);
			}
			return snapshot();
		},

		onScroll(metrics) {
			const maxOffset = getChatScrollMaxOffset(metrics);
			const distanceFromBottom = Math.max(0, maxOffset - metrics.scrollTop);
			const prevScrollTop = lastScrollTop;
			const scrolledUp =
				prevScrollTop !== null &&
				metrics.scrollTop < prevScrollTop - SCROLL_DIRECTION_EPSILON_PX;
			const scrolledDown =
				prevScrollTop !== null &&
				metrics.scrollTop > prevScrollTop + SCROLL_DIRECTION_EPSILON_PX;
			lastScrollTop = metrics.scrollTop;
			lastClientHeight = metrics.clientHeight;

			if (maxOffset <= 0) {
				following = !disclosurePaused;
				showScrollToLatest = false;
				programmaticScrollToEnd = false;
				smoothProgrammaticScroll = false;
				return snapshot();
			}

			if (programmaticScrollToEnd && !touchActive && !scrolledUp) {
				// Let scroll end reconcile a target that grew during the smooth scroll.
				if (!smoothProgrammaticScroll && isWithinHideThreshold(metrics)) {
					programmaticScrollToEnd = false;
				}
				following = true;
				showScrollToLatest = false;
				return snapshot();
			}

			if (scrolledUp) {
				programmaticScrollToEnd = false;
				smoothProgrammaticScroll = false;
				if (!isWithinHideThreshold(metrics)) {
					disclosurePausedNearBottom = false;
				}
				if (
					touchActive ||
					distanceFromBottom >= CHAT_FOLLOW_BOTTOM_THRESHOLD_PX
				) {
					keyboardPinUntilMs = 0;
					wasFollowingBeforeDisclosure = false;
					following = false;
				}
				showScrollToLatest = shouldShowChatScrollToLatest(
					metrics,
					showScrollToLatest,
				);
				return snapshot();
			}

			if (scrolledDown) {
				const reachedNewBottom =
					!disclosurePausedNearBottom ||
					metrics.scrollTop >
						disclosurePausedAtMaxOffset + SCROLL_DIRECTION_EPSILON_PX;
				if (reachedNewBottom && isWithinHideThreshold(metrics)) {
					disclosurePaused = false;
					disclosurePausedNearBottom = false;
					wasFollowingBeforeDisclosure = false;
					following = true;
					showScrollToLatest = false;
				}
				// While scrolling down toward the bottom, keep a hidden button hidden
				// even if virtualized item measurement briefly increases `scrollHeight`.
				return snapshot();
			}

			// First observed scroll without a prior baseline (e.g. scrollbar drag).
			if (prevScrollTop === null) {
				const nextShow = shouldShowChatScrollToLatest(
					metrics,
					showScrollToLatest,
				);
				showScrollToLatest = nextShow;
				if (nextShow) {
					following = false;
				} else if (isWithinHideThreshold(metrics)) {
					following = true;
				}
				return snapshot();
			}

			// Scroll offset unchanged (e.g. browser emitted scroll during layout/resize).
			if (following && !touchActive) {
				showScrollToLatest = false;
				return snapshot();
			}

			showScrollToLatest = shouldShowChatScrollToLatest(
				metrics,
				showScrollToLatest,
			);
			return snapshot();
		},

		onScrollEnd(metrics) {
			const wasProgrammatic = programmaticScrollToEnd;
			programmaticScrollToEnd = false;
			smoothProgrammaticScroll = false;
			lastScrollTop = metrics.scrollTop;
			lastClientHeight = metrics.clientHeight;
			if (touchActive) return { ...snapshot(), shouldPinToEnd: false };

			const maxOffset = getChatScrollMaxOffset(metrics);
			if (maxOffset <= 0) {
				following = !disclosurePaused;
				showScrollToLatest = false;
				return { ...snapshot(), shouldPinToEnd: false };
			}

			if (wasProgrammatic && following) {
				showScrollToLatest = false;
				const shouldPinToEnd =
					maxOffset - metrics.scrollTop > PIN_TO_END_EPSILON_PX;
				return { ...snapshot(), shouldPinToEnd };
			}

			const nextShow = shouldShowChatScrollToLatest(
				metrics,
				showScrollToLatest,
			);
			showScrollToLatest = nextShow;
			if (nextShow) {
				keyboardPinUntilMs = 0;
				following = false;
			} else if (!disclosurePaused && isWithinHideThreshold(metrics)) {
				following = true;
			}
			return { ...snapshot(), shouldPinToEnd: false };
		},

		onResize(metrics) {
			const viewportShrank =
				lastClientHeight !== null &&
				metrics.clientHeight < lastClientHeight - SCROLL_DIRECTION_EPSILON_PX;
			lastClientHeight = metrics.clientHeight;

			const maxOffset = getChatScrollMaxOffset(metrics);
			if (maxOffset <= 0) {
				following = !disclosurePaused;
				showScrollToLatest = false;
				programmaticScrollToEnd = false;
				smoothProgrammaticScroll = false;
				lastScrollTop = 0;
				return { ...snapshot(), shouldPinToEnd: false };
			}

			if (following && !touchActive) {
				showScrollToLatest = false;
				const allowPin = !smoothProgrammaticScroll || viewportShrank;
				const shouldPinToEnd =
					allowPin && maxOffset - metrics.scrollTop > PIN_TO_END_EPSILON_PX;
				if (shouldPinToEnd) {
					smoothProgrammaticScroll = false;
				}
				return { ...snapshot(), shouldPinToEnd };
			}

			if (!touchActive) {
				showScrollToLatest = shouldShowChatScrollToLatest(
					metrics,
					showScrollToLatest,
				);
			}
			return { ...snapshot(), shouldPinToEnd: false };
		},
	};
}
