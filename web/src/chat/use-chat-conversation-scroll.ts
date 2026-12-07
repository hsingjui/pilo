import { effect } from "@pilo-reactive";
import {
	type ChatScrollElementLike,
	getChatScrollMaxOffset,
} from "@shared/chat/chat-scroll-to-latest";
import type { ChatMessage } from "@shared/chat/conversation-types";
import {
	type RefObject,
	type TouchEvent,
	type WheelEvent,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import type { VirtualizerHandle } from "virtua";

import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { availableHeightPx, keyboardOpen } from "../remote/viewport";
import {
	computeCollapseAnchorPlan,
	isRestingOnCollapseSpacer,
	reconcileCollapseSpacer,
} from "./chat-collapse-anchor";
import type { ChatDisclosureOptions } from "./chat-expansion";
import {
	createChatScrollState,
	hasNestedVerticalScroll,
} from "./chat-scroll-state";

const COLLAPSE_SETTLE_FALLBACK_MS = 450;
const SPACER_RELEASE_TRANSITION_MS = 200;
const TOUCH_SPACER_RELEASE_DELTA_PX = 18;

function useChatVirtualPadding(): { start: number; end: number } {
	const [padding, setPadding] = useState<{ start: number; end: number }>(() =>
		typeof window !== "undefined" &&
		window.matchMedia("(min-width: 640px)").matches
			? { start: 24, end: 40 }
			: { start: 16, end: 32 },
	);

	useEffect(() => {
		const media = window.matchMedia("(min-width: 640px)");
		const sync = () =>
			setPadding(
				media.matches ? { start: 24, end: 40 } : { start: 16, end: 32 },
			);
		media.addEventListener("change", sync);
		return () => media.removeEventListener("change", sync);
	}, []);

	return padding;
}

export function useChatConversationScroll({
	chat,
	sessionKey,
	activeScrollRef,
	visibleMessages,
	historyPrefix,
	hasPlaceholders,
	hasMessages,
	waitingForReply,
	totalListItems,
	lastSubmission,
}: {
	chat: ChatTranscriptStore;
	sessionKey: string | null;
	activeScrollRef: RefObject<HTMLDivElement | null>;
	visibleMessages: readonly ChatMessage[];
	historyPrefix: readonly ChatMessage[];
	hasPlaceholders: boolean;
	hasMessages: boolean;
	waitingForReply: boolean;
	totalListItems: number;
	lastSubmission?: { sessionKey: string } | null;
}) {
	const listRef = useRef<VirtualizerHandle | null>(null);
	const virtualPadding = useChatVirtualPadding();
	const scrollStateRef = useRef(createChatScrollState(true));
	const [showScrollToLatest, setShowScrollToLatest] = useState(false);
	const [showTopFade, setShowTopFade] = useState(false);
	const [loadingEarlier, setLoadingEarlier] = useState(false);
	const sessionScrollAnchorsRef = useRef<Map<string, number | null>>(new Map());
	const nestedTouchScrollRef = useRef(false);
	const loadingEarlierRef = useRef(false);
	const collapseSpacerRef = useRef<HTMLDivElement | null>(null);
	const collapseSpacerPxRef = useRef(0);
	const activeCollapseCountRef = useRef(0);
	const pendingSettleCountRef = useRef(0);
	const collapseFallbackTimerRef = useRef<number | null>(null);
	const collapseSettleFrame1Ref = useRef<number | null>(null);
	const collapseSettleFrame2Ref = useRef<number | null>(null);
	const spacerReleaseTimerRef = useRef<number | null>(null);
	const pinRetryFrame1Ref = useRef<number | null>(null);
	const pinRetryFrame2Ref = useRef<number | null>(null);
	const touchStartYRef = useRef<number | null>(null);

	const clearPinRetryFrames = useCallback(() => {
		if (pinRetryFrame1Ref.current !== null) {
			window.cancelAnimationFrame(pinRetryFrame1Ref.current);
			pinRetryFrame1Ref.current = null;
		}
		if (pinRetryFrame2Ref.current !== null) {
			window.cancelAnimationFrame(pinRetryFrame2Ref.current);
			pinRetryFrame2Ref.current = null;
		}
	}, []);

	const clearSpacerTimers = useCallback(() => {
		if (collapseFallbackTimerRef.current !== null) {
			window.clearTimeout(collapseFallbackTimerRef.current);
			collapseFallbackTimerRef.current = null;
		}
		if (collapseSettleFrame1Ref.current !== null) {
			window.cancelAnimationFrame(collapseSettleFrame1Ref.current);
			collapseSettleFrame1Ref.current = null;
		}
		if (collapseSettleFrame2Ref.current !== null) {
			window.cancelAnimationFrame(collapseSettleFrame2Ref.current);
			collapseSettleFrame2Ref.current = null;
		}
		if (spacerReleaseTimerRef.current !== null) {
			window.clearTimeout(spacerReleaseTimerRef.current);
			spacerReleaseTimerRef.current = null;
		}
	}, []);

	const applyCollapseSpacer = useCallback(
		(nextHeight: number, animate = false) => {
			const clamped = nextHeight > 0.5 ? nextHeight : 0;
			if (spacerReleaseTimerRef.current !== null) {
				window.clearTimeout(spacerReleaseTimerRef.current);
				spacerReleaseTimerRef.current = null;
			}
			collapseSpacerPxRef.current = clamped;
			const node = collapseSpacerRef.current;
			if (!node) return;

			const reduced =
				typeof window !== "undefined" &&
				typeof window.matchMedia === "function" &&
				window.matchMedia("(prefers-reduced-motion: reduce)").matches;

			if (animate && !reduced) {
				node.style.transition = `height ${SPACER_RELEASE_TRANSITION_MS}ms var(--ease)`;
				node.style.height = `${clamped}px`;
				spacerReleaseTimerRef.current = window.setTimeout(() => {
					spacerReleaseTimerRef.current = null;
					if (collapseSpacerRef.current) {
						collapseSpacerRef.current.style.transition = "none";
					}
				}, SPACER_RELEASE_TRANSITION_MS + 20);
				return;
			}

			node.style.transition = "none";
			node.style.height = `${clamped}px`;
		},
		[],
	);

	const clearCollapseSpacer = useCallback(() => {
		activeCollapseCountRef.current = 0;
		pendingSettleCountRef.current = 0;
		clearSpacerTimers();
		if (collapseSpacerPxRef.current > 0 || collapseSpacerRef.current) {
			applyCollapseSpacer(0, false);
		}
	}, [applyCollapseSpacer, clearSpacerTimers]);

	const readCurrentSpacerPx = useCallback(() => {
		const node = collapseSpacerRef.current;
		if (node && spacerReleaseTimerRef.current !== null) {
			return node.getBoundingClientRect().height;
		}
		return collapseSpacerPxRef.current;
	}, []);

	useEffect(
		() => () => {
			clearSpacerTimers();
			clearPinRetryFrames();
		},
		[clearSpacerTimers, clearPinRetryFrames],
	);

	const readScrollMetrics = useCallback((): ChatScrollElementLike | null => {
		const viewport = activeScrollRef.current;
		if (viewport) {
			return {
				clientHeight: viewport.clientHeight,
				scrollHeight: viewport.scrollHeight,
				scrollTop: viewport.scrollTop,
			};
		}
		const handle = listRef.current;
		if (!handle) return null;
		return {
			clientHeight: handle.viewportSize,
			scrollHeight: handle.scrollSize,
			scrollTop: handle.scrollOffset,
		};
	}, [activeScrollRef]);

	const pinViewportToEnd = useCallback(() => {
		const viewport = activeScrollRef.current;
		if (!viewport) return;
		const maxOffset = getChatScrollMaxOffset(viewport);
		if (Math.abs(maxOffset - viewport.scrollTop) > 1) {
			viewport.scrollTop = maxOffset;
			scrollStateRef.current.syncScrollTop(maxOffset);
		}
	}, [activeScrollRef]);

	const schedulePinRetry = useCallback(
		(frames: 1 | 2 = 1) => {
			clearPinRetryFrames();
			pinRetryFrame1Ref.current = window.requestAnimationFrame(() => {
				pinRetryFrame1Ref.current = null;
				if (!scrollStateRef.current.canAutoFollow()) return;
				pinViewportToEnd();
				if (frames === 2) {
					pinRetryFrame2Ref.current = window.requestAnimationFrame(() => {
						pinRetryFrame2Ref.current = null;
						if (!scrollStateRef.current.canAutoFollow()) return;
						pinViewportToEnd();
					});
				}
			});
		},
		[clearPinRetryFrames, pinViewportToEnd],
	);

	const jumpListToEnd = useCallback(
		(smooth = false) => {
			if (totalListItems <= 0) return;
			const handle = listRef.current;
			if (handle) {
				handle.scrollToIndex(totalListItems - 1, {
					align: "end",
					offset: virtualPadding.end,
					smooth,
				});
				return;
			}
			pinViewportToEnd();
		},
		[pinViewportToEnd, totalListItems, virtualPadding.end],
	);

	const prevSubmissionRef = useRef(lastSubmission);
	useEffect(() => {
		const prevSubmission = prevSubmissionRef.current;
		if (lastSubmission === prevSubmission) return;
		prevSubmissionRef.current = lastSubmission;
		if (!lastSubmission || lastSubmission.sessionKey !== sessionKey) return;
		clearCollapseSpacer();
		const next = scrollStateRef.current.startProgrammaticScrollToEnd();
		setShowScrollToLatest(next.showScrollToLatest);
		const frame = requestAnimationFrame(() => {
			jumpListToEnd();
		});
		return () => cancelAnimationFrame(frame);
	}, [lastSubmission, sessionKey, jumpListToEnd, clearCollapseSpacer]);

	const prevSessionKeyRef = useRef(sessionKey);
	const prevHasMessagesRef = useRef(false);
	const prevItemCountRef = useRef(0);
	useEffect(() => {
		if (prevSessionKeyRef.current !== sessionKey) {
			const previousKey = prevSessionKeyRef.current;
			if (previousKey) {
				const prevMetrics = readScrollMetrics();
				const wasFollowing = scrollStateRef.current.snapshot().following;
				sessionScrollAnchorsRef.current.set(
					previousKey,
					wasFollowing ? null : (prevMetrics?.scrollTop ?? null),
				);
			}
			prevSessionKeyRef.current = sessionKey;
			prevHasMessagesRef.current = false;
			prevItemCountRef.current = 0;
			loadingEarlierRef.current = false;
			setLoadingEarlier(false);
			clearPinRetryFrames();
			clearCollapseSpacer();
			const savedOffset = sessionKey
				? sessionScrollAnchorsRef.current.get(sessionKey)
				: null;
			const next = scrollStateRef.current.resetForSession(savedOffset == null);
			setShowScrollToLatest(next.showScrollToLatest);
		}

		if (!hasMessages) {
			prevHasMessagesRef.current = false;
			prevItemCountRef.current = 0;
			return;
		}

		const becameReady = !prevHasMessagesRef.current;
		const itemCountChanged = totalListItems !== prevItemCountRef.current;
		prevHasMessagesRef.current = true;
		prevItemCountRef.current = totalListItems;

		if (becameReady) {
			const savedOffset = sessionKey
				? sessionScrollAnchorsRef.current.get(sessionKey)
				: null;
			if (typeof savedOffset === "number" && savedOffset >= 0) {
				const next = scrollStateRef.current.resetForSession(false);
				setShowScrollToLatest(next.showScrollToLatest);
				const frame = requestAnimationFrame(() => {
					const viewport = activeScrollRef.current;
					if (viewport) {
						viewport.scrollTop = savedOffset;
						scrollStateRef.current.syncScrollTop(savedOffset);
						setShowTopFade(savedOffset > 16);
					}
				});
				return () => cancelAnimationFrame(frame);
			}
			const next = scrollStateRef.current.resetForSession(true);
			setShowScrollToLatest(next.showScrollToLatest);
			const frame = requestAnimationFrame(() => {
				jumpListToEnd();
			});
			return () => cancelAnimationFrame(frame);
		}

		if (!scrollStateRef.current.canAutoFollow()) return;

		const frame = requestAnimationFrame(() => {
			if (!scrollStateRef.current.canAutoFollow()) return;
			if (itemCountChanged) {
				scrollStateRef.current.startProgrammaticScrollToEnd();
				jumpListToEnd();
			} else {
				pinViewportToEnd();
			}
		});
		return () => cancelAnimationFrame(frame);
	}, [
		hasMessages,
		totalListItems,
		visibleMessages,
		waitingForReply,
		sessionKey,
		jumpListToEnd,
		pinViewportToEnd,
		readScrollMetrics,
		activeScrollRef,
		clearCollapseSpacer,
		clearPinRetryFrames,
	]);

	// Suspend bottom-following across tab switches and keep bottom pinned when
	// mobile soft keyboard opens via composer focus.
	useEffect(() => {
		const onVisibility = () => {
			const next = scrollStateRef.current.onVisibilityChange(
				document.hidden,
				readScrollMetrics(),
			);
			setShowScrollToLatest(next.showScrollToLatest);
		};
		const onFocusIn = (event: FocusEvent) => {
			if (
				event.target instanceof Element &&
				event.target.closest("[data-chat-composer-region]")
			) {
				scrollStateRef.current.pinForKeyboard(800);
			}
		};
		document.addEventListener("visibilitychange", onVisibility);
		document.addEventListener("focusin", onFocusIn);
		return () => {
			document.removeEventListener("visibilitychange", onVisibility);
			document.removeEventListener("focusin", onFocusIn);
		};
	}, [readScrollMetrics]);

	// Re-pin bottom-following chats when the mobile visual viewport shrinks for
	// the soft keyboard, even if Virtualizer's ResizeObserver settles a frame late.
	useEffect(() => {
		let prevHeight = availableHeightPx.peek();
		let prevKeyboardOpen = keyboardOpen.peek();
		return effect(() => {
			const nextHeight = availableHeightPx();
			const nextKeyboardOpen = keyboardOpen();
			const shrank = nextHeight < prevHeight - 1;
			const opened = nextKeyboardOpen && !prevKeyboardOpen;
			prevHeight = nextHeight;
			prevKeyboardOpen = nextKeyboardOpen;
			if ((!shrank && !opened) || !hasMessages) return;
			if (!scrollStateRef.current.canAutoFollow()) return;
			schedulePinRetry(2);
		});
	}, [hasMessages, schedulePinRetry]);

	useEffect(() => {
		loadingEarlierRef.current = false;
		setLoadingEarlier(false);
	}, [historyPrefix]);

	const handleLoadEarlier = useCallback(() => {
		if (loadingEarlierRef.current) return;
		const lastPlaceholder = historyPrefix.findLastIndex(
			(m) => m.historyPlaceholder,
		);
		if (lastPlaceholder < 0) return;
		const start = Math.max(0, lastPlaceholder - 29);
		loadingEarlierRef.current = true;
		setLoadingEarlier(true);
		chat.loadRange(start, lastPlaceholder + 1);
	}, [chat, historyPrefix]);

	const reconcileSpacer = useCallback(() => {
		if (activeCollapseCountRef.current > 0) return;
		if (collapseSpacerPxRef.current <= 0) return;
		const metrics = readScrollMetrics();
		if (!metrics) return;
		const nextSpacer = reconcileCollapseSpacer(
			metrics,
			collapseSpacerPxRef.current,
		);
		if (nextSpacer !== collapseSpacerPxRef.current) {
			applyCollapseSpacer(nextSpacer, false);
		}
	}, [readScrollMetrics, applyCollapseSpacer]);

	const handleScroll = useCallback(() => {
		reconcileSpacer();
		const metrics = readScrollMetrics();
		if (!metrics) return;
		setShowTopFade(metrics.scrollTop > 16);
		const next = scrollStateRef.current.onScroll(metrics);
		setShowScrollToLatest(next.showScrollToLatest);
		if (
			hasPlaceholders &&
			metrics.scrollTop < 240 &&
			!loadingEarlierRef.current
		) {
			handleLoadEarlier();
		}
	}, [reconcileSpacer, readScrollMetrics, hasPlaceholders, handleLoadEarlier]);

	const handleScrollEnd = useCallback(() => {
		reconcileSpacer();
		const metrics = readScrollMetrics();
		if (!metrics) return;
		const next = scrollStateRef.current.onScrollEnd(metrics);
		if (next.shouldPinToEnd) {
			pinViewportToEnd();
			schedulePinRetry(1);
		}
		setShowScrollToLatest(next.showScrollToLatest);
	}, [reconcileSpacer, pinViewportToEnd, schedulePinRetry, readScrollMetrics]);

	const handleVirtualizerResize = useCallback(() => {
		reconcileSpacer();
		const metrics = readScrollMetrics();
		if (!metrics) return;
		const next = scrollStateRef.current.onResize(metrics);
		if (next.shouldPinToEnd) {
			pinViewportToEnd();
			schedulePinRetry(1);
		}
		setShowScrollToLatest(next.showScrollToLatest);
	}, [reconcileSpacer, pinViewportToEnd, schedulePinRetry, readScrollMetrics]);

	const handleTouchStart = useCallback(
		(event: TouchEvent<HTMLDivElement>) => {
			if (hasNestedVerticalScroll(event.target, activeScrollRef.current)) {
				nestedTouchScrollRef.current = true;
				touchStartYRef.current = null;
				return;
			}
			nestedTouchScrollRef.current = false;
			clearPinRetryFrames();
			touchStartYRef.current = event.touches[0]?.clientY ?? null;
			scrollStateRef.current.onTouchStart(activeScrollRef.current?.scrollTop);
		},
		[activeScrollRef, clearPinRetryFrames],
	);

	const handleTouchMove = useCallback(
		(event: TouchEvent<HTMLDivElement>) => {
			if (nestedTouchScrollRef.current) return;
			const startY = touchStartYRef.current;
			const currentY = event.touches[0]?.clientY;
			if (startY === null || currentY === undefined) return;
			if (
				activeCollapseCountRef.current === 0 &&
				collapseSpacerPxRef.current > 0 &&
				startY - currentY > TOUCH_SPACER_RELEASE_DELTA_PX
			) {
				const metrics = readScrollMetrics();
				if (
					metrics &&
					isRestingOnCollapseSpacer(metrics, collapseSpacerPxRef.current)
				) {
					touchStartYRef.current = null;
					applyCollapseSpacer(0, true);
				}
			}
		},
		[readScrollMetrics, applyCollapseSpacer],
	);

	const handleTouchEnd = useCallback(() => {
		touchStartYRef.current = null;
		if (nestedTouchScrollRef.current) {
			nestedTouchScrollRef.current = false;
			return;
		}
		reconcileSpacer();
		const metrics = readScrollMetrics();
		if (!metrics) return;
		const next = scrollStateRef.current.onTouchEnd(metrics);
		setShowScrollToLatest(next.showScrollToLatest);
	}, [reconcileSpacer, readScrollMetrics]);

	const handleWheel = useCallback(
		(event: WheelEvent<HTMLDivElement>) => {
			if (
				hasNestedVerticalScroll(
					event.target,
					activeScrollRef.current,
					event.deltaY,
				)
			) {
				return;
			}
			const metrics = readScrollMetrics();
			if (!metrics) return;
			if (
				event.deltaY > 0 &&
				activeCollapseCountRef.current === 0 &&
				collapseSpacerPxRef.current > 0 &&
				isRestingOnCollapseSpacer(metrics, collapseSpacerPxRef.current)
			) {
				applyCollapseSpacer(0, true);
			}
			if (event.deltaY < 0) {
				clearPinRetryFrames();
			}
			const next = scrollStateRef.current.onWheel(event.deltaY, metrics);
			setShowScrollToLatest(next.showScrollToLatest);
		},
		[
			activeScrollRef,
			readScrollMetrics,
			applyCollapseSpacer,
			clearPinRetryFrames,
		],
	);

	const scrollToBottom = useCallback(() => {
		clearCollapseSpacer();
		const reduced =
			typeof window !== "undefined" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const next = scrollStateRef.current.startProgrammaticScrollToEnd(!reduced);
		setShowScrollToLatest(next.showScrollToLatest);
		jumpListToEnd(!reduced);
	}, [clearCollapseSpacer, jumpListToEnd]);

	const handleDisclosure = useCallback(
		(expanding: boolean, options?: ChatDisclosureOptions) => {
			const metrics = readScrollMetrics();
			if (expanding) {
				if (
					activeCollapseCountRef.current > 0 ||
					pendingSettleCountRef.current > 0
				) {
					activeCollapseCountRef.current = 0;
					pendingSettleCountRef.current = 0;
					clearSpacerTimers();
				}
				reconcileSpacer();
				if (!metrics) return;
				const next = scrollStateRef.current.pauseForDisclosure(metrics);
				setShowScrollToLatest(next.showScrollToLatest);
				return;
			}

			const viewport = activeScrollRef.current;
			if (!viewport || !metrics) return;

			const collapseHeight =
				options?.collapsibleEl?.getBoundingClientRect().height ?? 0;
			if (collapseHeight <= 0.5) return;

			const currentSpacer = readCurrentSpacerPx();
			const viewportTop = viewport.getBoundingClientRect().top;
			const anchorTopInViewport = options?.anchorEl
				? options.anchorEl.getBoundingClientRect().top - viewportTop
				: null;

			const plan = computeCollapseAnchorPlan({
				metrics,
				currentSpacer,
				collapseHeight,
				anchorTopInViewport,
				collapseAboveTrigger: options?.collapseAboveTrigger,
				hasInFlightCollapse: activeCollapseCountRef.current > 0,
			});

			if (plan.nextSpacer !== currentSpacer || plan.nextScrollTop !== null) {
				const pauseSnap = scrollStateRef.current.pauseForDisclosure(metrics);
				setShowScrollToLatest(pauseSnap.showScrollToLatest);
				applyCollapseSpacer(plan.nextSpacer, false);
				if (plan.nextScrollTop !== null) {
					viewport.scrollTop = plan.nextScrollTop;
					scrollStateRef.current.syncScrollTop(plan.nextScrollTop);
				}
			}

			activeCollapseCountRef.current += 1;
			if (collapseFallbackTimerRef.current !== null) {
				window.clearTimeout(collapseFallbackTimerRef.current);
			}
			collapseFallbackTimerRef.current = window.setTimeout(() => {
				collapseFallbackTimerRef.current = null;
				activeCollapseCountRef.current = 0;
				pendingSettleCountRef.current = 0;
				reconcileSpacer();
			}, COLLAPSE_SETTLE_FALLBACK_MS);
		},
		[
			activeScrollRef,
			readScrollMetrics,
			readCurrentSpacerPx,
			applyCollapseSpacer,
			clearSpacerTimers,
			reconcileSpacer,
		],
	);

	const handleDisclosureSettled = useCallback(() => {
		pendingSettleCountRef.current += 1;
		const finalize = () => {
			const settled = pendingSettleCountRef.current;
			pendingSettleCountRef.current = 0;
			if (activeCollapseCountRef.current > 0) {
				activeCollapseCountRef.current = Math.max(
					0,
					activeCollapseCountRef.current - settled,
				);
			}
			if (activeCollapseCountRef.current === 0) {
				if (collapseFallbackTimerRef.current !== null) {
					window.clearTimeout(collapseFallbackTimerRef.current);
					collapseFallbackTimerRef.current = null;
				}
				reconcileSpacer();
			}

			if (collapseSpacerPxRef.current > 0) {
				return;
			}

			const metrics = readScrollMetrics();
			if (!metrics) return;
			const next =
				scrollStateRef.current.resumeAfterDisclosureCollapse(metrics);
			setShowScrollToLatest(next.showScrollToLatest);
			if (next.shouldCatchUpSmooth) {
				const reduced =
					typeof window !== "undefined" &&
					window.matchMedia("(prefers-reduced-motion: reduce)").matches;
				requestAnimationFrame(() => jumpListToEnd(!reduced));
			}
		};

		// Wait two animation frames so React unmounts the collapsed body and Virtua's
		// ResizeObserver commits the reduced list height before tightening the spacer.
		if (collapseSettleFrame1Ref.current !== null) {
			window.cancelAnimationFrame(collapseSettleFrame1Ref.current);
		}
		if (collapseSettleFrame2Ref.current !== null) {
			window.cancelAnimationFrame(collapseSettleFrame2Ref.current);
			collapseSettleFrame2Ref.current = null;
		}
		collapseSettleFrame1Ref.current = window.requestAnimationFrame(() => {
			collapseSettleFrame1Ref.current = null;
			collapseSettleFrame2Ref.current = window.requestAnimationFrame(() => {
				collapseSettleFrame2Ref.current = null;
				finalize();
			});
		});
	}, [reconcileSpacer, readScrollMetrics, jumpListToEnd]);

	const handleJumpToOutlineIndex = useCallback(
		(index: number) => {
			const metrics = readScrollMetrics();
			if (metrics) {
				const next = scrollStateRef.current.pauseForDisclosure(metrics);
				setShowScrollToLatest(next.showScrollToLatest);
			}
			const reduced =
				typeof window !== "undefined" &&
				window.matchMedia("(prefers-reduced-motion: reduce)").matches;
			listRef.current?.scrollToIndex(index, {
				align: "start",
				smooth: !reduced,
			});
		},
		[readScrollMetrics],
	);

	return {
		listRef,
		collapseSpacerRef,
		virtualPadding,
		showScrollToLatest,
		showTopFade,
		loadingEarlier,
		handleLoadEarlier,
		handleScroll,
		handleScrollEnd,
		handleVirtualizerResize,
		handleTouchStart,
		handleTouchMove,
		handleTouchEnd,
		handleWheel,
		scrollToBottom,
		handleDisclosure,
		handleDisclosureSettled,
		handleJumpToOutlineIndex,
	};
}
