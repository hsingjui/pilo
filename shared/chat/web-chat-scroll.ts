import {
	type ChatScrollElementLike,
	getChatScrollMaxOffset,
} from "./chat-scroll-to-latest";

export const WEB_CHAT_BOTTOM_TOLERANCE_PX = 1;

// Keep following across late scroll adjustments during keyboard open or resume.
const WEB_CHAT_BOTTOM_PIN_MS = 450;

/**
 * Vertical touch delta (in CSS px) needed to infer upward vs downward scroll
 * intent from raw touch movement.
 */
const TOUCH_DIRECTION_SLOP_PX = 2;
const WEB_CHAT_ATTACH_MAX_FRAMES = 60;

export function retryWebChatScrollAttachment(
	tryAttach: () => boolean,
	requestFrame: (callback: () => void) => number,
	cancelFrame: (frame: number) => void,
): () => void {
	let frame: number | undefined;
	let remaining = WEB_CHAT_ATTACH_MAX_FRAMES;
	const attempt = () => {
		frame = undefined;
		if (!tryAttach() && --remaining > 0) {
			frame = requestFrame(attempt);
		}
	};
	frame = requestFrame(attempt);
	return () => {
		if (frame !== undefined) cancelFrame(frame);
		frame = undefined;
	};
}

export interface WebChatScrollMetrics extends ChatScrollElementLike {
	/** Rendered extent of the list's content spacer (`.nsh-spacer`). */
	contentHeight: number;
}

export interface WebChatWheelInput {
	deltaX: number;
	deltaY: number;
	ctrlKey: boolean;
	shiftKey: boolean;
}

export interface WebChatScrollCommand {
	/** Non-null when the list should move to this offset. */
	scrollTop: number | null;
	/** Catch up to the end instead of clamping to it in one frame. */
	animated?: boolean;
}

export interface WebChatScrollFollower {
	isFollowing(): boolean;
	onWheel(wheel: WebChatWheelInput, metrics: WebChatScrollMetrics): void;
	onTouchStart(clientY: number, clientX?: number): void;
	onTouchMove(
		clientY: number,
		metrics: WebChatScrollMetrics,
		clientX?: number,
	): void;
	onTouchEnd(metrics: WebChatScrollMetrics): void;
	onDragChange(dragging: boolean, metrics: WebChatScrollMetrics): void;
	onScroll(metrics: WebChatScrollMetrics, nowMs: number): WebChatScrollCommand;
	onScrollEnd(metrics: WebChatScrollMetrics): WebChatScrollCommand;
	onResize(metrics: WebChatScrollMetrics, nowMs: number): WebChatScrollCommand;
	onViewportShrinkIntent(
		metrics: WebChatScrollMetrics,
		nowMs: number,
		visualViewportShrank?: boolean,
	): WebChatScrollCommand;
	onSuspend(): void;
	onResume(metrics: WebChatScrollMetrics, nowMs: number): WebChatScrollCommand;
	syncRestoredPosition(metrics: WebChatScrollMetrics): void;
	pauseForDisclosure(metrics: WebChatScrollMetrics): void;
	startScrollToEnd(metrics: WebChatScrollMetrics): void;
	setFollowing(value: boolean, metrics: WebChatScrollMetrics): void;
}

/**
 * Pure state machine for Web chat auto-follow & soft-keyboard lift.
 *
 * Keeps reading ownership when the user scrolls up (wheel or touch), reliably
 * resumes following when the user scrolls or flicks back to the bottom (even
 * while streaming or virtualized row measurement changes `scrollHeight`), and
 * pushes the latest messages up above the composer when the viewport shrinks
 * for a mobile soft keyboard.
 */
export function createWebChatScrollFollower(
	initialMetrics: WebChatScrollMetrics,
	initiallyFollowing: boolean,
): WebChatScrollFollower {
	let following = initiallyFollowing;
	let followingBeforeSuspend: boolean | undefined;
	let pausedForDisclosure = false;
	// The next content resize answers the disclosure the user just pressed.
	let disclosureLayoutPending = false;
	let dragging = false;
	let touchActive = false;
	let touchMoved = false;
	let lastTouchX: number | null = null;
	let lastTouchY: number | null = null;
	let scrollingUp = false;
	let programmaticScrollToEnd = false;
	let bottomPinUntilMs = 0;

	let end = getChatScrollMaxOffset(initialMetrics);
	let viewportHeight = initialMetrics.clientHeight;
	let contentHeight = initialMetrics.contentHeight;
	let lastOffset = initialMetrics.scrollTop;

	const isInteracting = () => dragging || touchActive;

	const wasNearEndBeforeShrink = (metrics: WebChatScrollMetrics) =>
		metrics.clientHeight < viewportHeight - 1 &&
		metrics.contentHeight <= contentHeight &&
		end - Math.max(metrics.scrollTop, lastOffset) <=
			WEB_CHAT_BOTTOM_TOLERANCE_PX;

	const syncMetrics = (metrics: WebChatScrollMetrics) => {
		end = getChatScrollMaxOffset(metrics);
		viewportHeight = metrics.clientHeight;
		contentHeight = metrics.contentHeight;
		lastOffset = metrics.scrollTop;
	};

	const updateFollowing = (value: boolean) => {
		pausedForDisclosure = false;
		disclosureLayoutPending = false;
		following = value;
	};

	const clearUserPinOverrides = () => {
		programmaticScrollToEnd = false;
		bottomPinUntilMs = 0;
	};

	return {
		isFollowing() {
			return following;
		},

		onWheel(
			{ deltaX, deltaY, ctrlKey, shiftKey }: WebChatWheelInput,
			metrics: WebChatScrollMetrics,
		) {
			if (
				ctrlKey ||
				(shiftKey && !deltaX) ||
				Math.abs(deltaX) > Math.abs(deltaY)
			) {
				return;
			}
			if (deltaY < 0 && metrics.scrollTop > 0) {
				scrollingUp = true;
				clearUserPinOverrides();
				updateFollowing(false);
			} else if (deltaY > 0) {
				scrollingUp = false;
				if (isNearEnd(metrics)) updateFollowing(true);
			}
		},

		onTouchStart(clientY: number, clientX?: number) {
			touchActive = true;
			touchMoved = false;
			lastTouchX = clientX ?? null;
			lastTouchY = clientY;
			programmaticScrollToEnd = false;
		},

		onTouchMove(
			clientY: number,
			metrics: WebChatScrollMetrics,
			clientX?: number,
		) {
			if (!touchActive) {
				touchActive = true;
				touchMoved = false;
				lastTouchX = clientX ?? null;
				lastTouchY = clientY;
				return;
			}
			if (lastTouchY === null) {
				lastTouchX = clientX ?? null;
				lastTouchY = clientY;
				return;
			}
			const dy = clientY - lastTouchY;
			const dx =
				clientX !== undefined && lastTouchX !== null ? clientX - lastTouchX : 0;
			if (
				Math.abs(dy) < TOUCH_DIRECTION_SLOP_PX &&
				Math.abs(dx) < TOUCH_DIRECTION_SLOP_PX
			) {
				return;
			}
			// Ignore horizontal gestures (e.g. scrolling wide code blocks or tables).
			if (Math.abs(dx) > Math.abs(dy)) {
				lastTouchX = clientX ?? lastTouchX;
				lastTouchY = clientY;
				return;
			}
			touchMoved = true;
			clearUserPinOverrides();
			if (clientX !== undefined) lastTouchX = clientX;
			lastTouchY = clientY;
			// Finger moving down drags older messages into view (scrolling up).
			if (dy > 0 && metrics.scrollTop > 0) {
				scrollingUp = true;
				updateFollowing(false);
			} else if (dy < 0) {
				scrollingUp = false;
			}
		},

		onTouchEnd(metrics: WebChatScrollMetrics) {
			const didMove = touchMoved;
			const wasDragging = dragging;
			// The native release ends the gesture even if nsh never reports drag-end.
			dragging = false;
			touchActive = false;
			touchMoved = false;
			lastTouchX = null;
			lastTouchY = null;
			if (
				(!wasDragging && metrics.scrollTop === lastOffset) ||
				isNearEnd(metrics)
			) {
				scrollingUp = false;
			}
			// A plain tap fires `pointerup` (which may pause for a disclosure)
			// before `touchend`; only a real scroll gesture may resume following.
			if (
				didMove &&
				!scrollingUp &&
				!pausedForDisclosure &&
				isNearEnd(metrics)
			) {
				updateFollowing(true);
			}
			lastOffset = metrics.scrollTop;
		},

		onDragChange(value: boolean, metrics: WebChatScrollMetrics) {
			// A late host drag event cannot restart an ended or suspended touch.
			if (!touchActive) return;
			dragging = value;
			if (value) {
				clearUserPinOverrides();
				updateFollowing(false);
			}
			lastOffset = metrics.scrollTop;
		},

		onScroll(
			metrics: WebChatScrollMetrics,
			nowMs: number,
		): WebChatScrollCommand {
			const maxOffset = getChatScrollMaxOffset(metrics);
			const offset = metrics.scrollTop;
			const nearEnd = maxOffset - offset <= WEB_CHAT_BOTTOM_TOLERANCE_PX;

			if (programmaticScrollToEnd) {
				lastOffset = offset;
				if (nearEnd) {
					programmaticScrollToEnd = false;
					updateFollowing(true);
				}
				return { scrollTop: null };
			}

			// A tap does not cancel the pin; a vertical move or drag already did.
			if (nowMs < bottomPinUntilMs && following && !scrollingUp) {
				if (Math.abs(maxOffset - offset) > 1) {
					lastOffset = maxOffset;
					return { scrollTop: maxOffset };
				}
				lastOffset = offset;
				return { scrollTop: null };
			}

			const extentChanged = maxOffset !== end;
			if (offset === lastOffset) {
				return { scrollTop: null };
			}

			const scrolledDown = offset > lastOffset;
			const scrolledUp = offset < lastOffset;
			lastOffset = offset;

			// Momentum can reach the bottom after a small reverse movement at release.
			// Restore following before focus or a keyboard resize can precede scrollEnd.
			if (scrolledDown && !isInteracting() && nearEnd) {
				scrollingUp = false;
			}

			if (extentChanged) {
				// During streaming or virtualized row measurement, `scrollHeight` can
				// advance before ResizeObserver updates `end`. Still honor explicit
				// user scroll-to-bottom and upward scroll-away so following never
				// deadlocks at `false`.
				if (scrolledDown && !scrollingUp && nearEnd) {
					updateFollowing(true);
				} else if (scrolledUp && !nearEnd && (isInteracting() || scrollingUp)) {
					updateFollowing(false);
				}
				return { scrollTop: null };
			}

			if (pausedForDisclosure) {
				if (scrolledDown && !scrollingUp && nearEnd) {
					updateFollowing(true);
				}
				return { scrollTop: null };
			}

			updateFollowing(!scrollingUp && nearEnd);
			return { scrollTop: null };
		},

		onScrollEnd(metrics: WebChatScrollMetrics): WebChatScrollCommand {
			const wasProgrammaticScrollToEnd = programmaticScrollToEnd;
			scrollingUp = false;
			programmaticScrollToEnd = false;
			const maxOffset = getChatScrollMaxOffset(metrics);
			if (
				wasProgrammaticScrollToEnd &&
				following &&
				!isInteracting() &&
				!pausedForDisclosure &&
				Math.abs(maxOffset - metrics.scrollTop) > 1
			) {
				end = maxOffset;
				viewportHeight = metrics.clientHeight;
				contentHeight = metrics.contentHeight;
				lastOffset = maxOffset;
				return { scrollTop: maxOffset };
			}
			if (!isInteracting() && !pausedForDisclosure && isNearEnd(metrics)) {
				updateFollowing(true);
			}
			lastOffset = metrics.scrollTop;
			return { scrollTop: null };
		},

		onResize(
			metrics: WebChatScrollMetrics,
			nowMs: number,
		): WebChatScrollCommand {
			const prevEnd = end;
			const prevViewportHeight = viewportHeight;
			const prevOffset = lastOffset;

			const nextEnd = getChatScrollMaxOffset(metrics);
			const viewportShrank =
				prevViewportHeight > 0 && metrics.clientHeight < prevViewportHeight - 1;

			const contentShrank = metrics.contentHeight < contentHeight;
			const collapsedDisclosure =
				disclosureLayoutPending && pausedForDisclosure && contentShrank;
			if (metrics.contentHeight !== contentHeight) {
				disclosureLayoutPending = false;
			}
			// Collapsing details opened while following resumes following, even
			// when the streaming reply has grown past the old end meanwhile.
			// A finished reply can also fold its live work and clamp the list to
			// the new end without a user scroll. Restore following before the next resize.
			if (
				contentShrank &&
				!isInteracting() &&
				!scrollingUp &&
				(collapsedDisclosure || isNearEnd(metrics))
			) {
				updateFollowing(true);
			}

			// When the viewport shrinks (soft keyboard opening, composer growing,
			// banner appearing), keep the latest messages pushed up if the user was
			// already at the bottom before the shrink.
			if (
				viewportShrank &&
				!isInteracting() &&
				(!scrollingUp || wasNearEndBeforeShrink(metrics)) &&
				!pausedForDisclosure
			) {
				const wasNearPrevEnd =
					prevEnd - Math.max(metrics.scrollTop, prevOffset) <=
					WEB_CHAT_BOTTOM_TOLERANCE_PX;
				if (following || wasNearPrevEnd) {
					scrollingUp = false;
					programmaticScrollToEnd = false;
					updateFollowing(true);
					bottomPinUntilMs = Math.max(bottomPinUntilMs, nowMs + 300);
				}
			}

			end = nextEnd;
			viewportHeight = metrics.clientHeight;
			contentHeight = metrics.contentHeight;

			if (
				following &&
				!isInteracting() &&
				!programmaticScrollToEnd &&
				Math.abs(nextEnd - metrics.scrollTop) > 1
			) {
				lastOffset = nextEnd;
				return collapsedDisclosure && !viewportShrank
					? { scrollTop: nextEnd, animated: true }
					: { scrollTop: nextEnd };
			}

			lastOffset = metrics.scrollTop;
			return { scrollTop: null };
		},

		onViewportShrinkIntent(
			metrics: WebChatScrollMetrics,
			nowMs: number,
			visualViewportShrank = false,
		): WebChatScrollCommand {
			if (isInteracting()) return { scrollTop: null };
			const maxOffset = getChatScrollMaxOffset(metrics);
			// Focus or keyboard resize can arrive before the final momentum event.
			// Only a confirmed end overrides a lingering upward direction.
			const nearEnd = isNearEnd(metrics);
			const wasNearPreviousEnd = wasNearEndBeforeShrink(metrics);
			if (scrollingUp && !nearEnd && !wasNearPreviousEnd) {
				return { scrollTop: null };
			}
			// Focus alone does not override an explicit disclosure pause.
			if (pausedForDisclosure && !visualViewportShrank && !wasNearPreviousEnd) {
				return { scrollTop: null };
			}
			const wasAtEnd =
				nearEnd ||
				wasNearPreviousEnd ||
				(!pausedForDisclosure &&
					(following ||
						end - metrics.scrollTop <= WEB_CHAT_BOTTOM_TOLERANCE_PX));
			if (!wasAtEnd) return { scrollTop: null };

			scrollingUp = false;
			updateFollowing(true);
			bottomPinUntilMs = Math.max(
				bottomPinUntilMs,
				nowMs + WEB_CHAT_BOTTOM_PIN_MS,
			);
			if (Math.abs(maxOffset - metrics.scrollTop) > 1) {
				programmaticScrollToEnd = false;
				lastOffset = maxOffset;
				return { scrollTop: maxOffset };
			}
			lastOffset = metrics.scrollTop;
			return { scrollTop: null };
		},

		onSuspend() {
			followingBeforeSuspend ??= following;
		},

		onResume(
			metrics: WebChatScrollMetrics,
			nowMs: number,
		): WebChatScrollCommand {
			// A suspended page need not deliver drag-end or smooth-scroll-end.
			dragging = false;
			touchActive = false;
			touchMoved = false;
			lastTouchX = null;
			lastTouchY = null;
			clearUserPinOverrides();
			syncMetrics(metrics);
			following = followingBeforeSuspend ?? following;
			followingBeforeSuspend = undefined;
			if (!following) return { scrollTop: null };
			// The host may apply another scroll adjustment after the first frame.
			updateFollowing(true);
			scrollingUp = false;
			bottomPinUntilMs = nowMs + WEB_CHAT_BOTTOM_PIN_MS;
			if (Math.abs(end - lastOffset) <= 1) return { scrollTop: null };
			lastOffset = end;
			return { scrollTop: end };
		},

		syncRestoredPosition(metrics: WebChatScrollMetrics) {
			syncMetrics(metrics);
			if (!isInteracting() && !scrollingUp && !pausedForDisclosure) {
				updateFollowing(isNearEnd(metrics));
			}
		},

		pauseForDisclosure(metrics: WebChatScrollMetrics) {
			clearUserPinOverrides();
			pausedForDisclosure ||= following;
			disclosureLayoutPending = pausedForDisclosure;
			following = false;
			lastOffset = metrics.scrollTop;
		},

		startScrollToEnd(metrics: WebChatScrollMetrics) {
			// A submission's scheduled jump may run before the foreground sync.
			if (followingBeforeSuspend !== undefined) followingBeforeSuspend = true;
			scrollingUp = false;
			bottomPinUntilMs = 0;
			updateFollowing(true);
			programmaticScrollToEnd = !isNearEnd(metrics);
			lastOffset = metrics.scrollTop;
		},

		setFollowing(value: boolean, metrics: WebChatScrollMetrics) {
			scrollingUp = false;
			clearUserPinOverrides();
			updateFollowing(value);
			lastOffset = metrics.scrollTop;
		},
	};
}

function isNearEnd(metrics: ChatScrollElementLike): boolean {
	return (
		getChatScrollMaxOffset(metrics) - metrics.scrollTop <=
		WEB_CHAT_BOTTOM_TOLERANCE_PX
	);
}
