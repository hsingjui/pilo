import { effect } from "@pilo-reactive";
import {
	type ChatScrollElementLike,
	getChatScrollMaxOffset,
	getChatTopFadeOpacity,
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
	COLLAPSE_SCROLL_DURATION_MS,
	computeCollapseAnchorPlan,
	isRestingOnCollapseSpacer,
	reconcileCollapseSpacer,
	sampleCollapseScrollFrame,
	sampleCollapseScrollFrameAtEased,
} from "./chat-collapse-anchor";
import type { ChatDisclosureOptions } from "./chat-expansion";
import {
	createChatScrollState,
	hasNestedVerticalScroll,
} from "./chat-scroll-state";

const COLLAPSE_SETTLE_FALLBACK_MS = 450;
const COLLAPSE_CSS_START_WAIT_MS = 40;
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
	const topFadeElRef = useRef<HTMLDivElement | null>(null);
	const topFadeOpacityRef = useRef(0);
	const syncTopFade = useCallback((scrollTop: number) => {
		const next = getChatTopFadeOpacity(scrollTop);
		topFadeOpacityRef.current = next;
		if (topFadeElRef.current) {
			topFadeElRef.current.style.opacity = String(next);
		}
	}, []);
	const topFadeRef = useCallback((node: HTMLDivElement | null) => {
		topFadeElRef.current = node;
		if (node) {
			node.style.opacity = String(topFadeOpacityRef.current);
		}
	}, []);
	const [loadingEarlier, setLoadingEarlier] = useState(false);
	const sessionScrollAnchorsRef = useRef<Map<string, number | null>>(new Map());
	const nestedTouchScrollRef = useRef(false);
	const loadingEarlierRef = useRef(false);
	const collapseSpacerRef = useRef<HTMLDivElement | null>(null);
	const collapseSpacerPxRef = useRef(0);
	const collapseScrollRafRef = useRef<number | null>(null);
	const collapseScrollActiveRef = useRef(false);
	const userInterruptedCollapseRef = useRef(false);
	const pendingResumeAfterTweenRef = useRef(false);
	const activeCollapseElsRef = useRef<Set<HTMLElement>>(new Set());
	const openDisclosureAnchorsRef = useRef<Set<HTMLElement>>(new Set());
	const activeCollapseCountRef = useRef(0);
	const pendingSettleCountRef = useRef(0);
	const collapseFallbackTimerRef = useRef<number | null>(null);
	const collapseSettleFrame1Ref = useRef<number | null>(null);
	const collapseSettleFrame2Ref = useRef<number | null>(null);
	const spacerReleaseTimerRef = useRef<number | null>(null);
	const pinRetryFrame1Ref = useRef<number | null>(null);
	const pinRetryFrame2Ref = useRef<number | null>(null);
	const touchStartYRef = useRef<number | null>(null);

	const cancelCollapseScrollAnimation = useCallback(() => {
		if (collapseScrollRafRef.current !== null) {
			window.cancelAnimationFrame(collapseScrollRafRef.current);
			collapseScrollRafRef.current = null;
		}
		collapseScrollActiveRef.current = false;
		pendingResumeAfterTweenRef.current = false;
	}, []);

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
		cancelCollapseScrollAnimation();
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
	}, [cancelCollapseScrollAnimation]);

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
		userInterruptedCollapseRef.current = false;
		activeCollapseElsRef.current.clear();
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
		syncTopFade(viewport.scrollTop);
	}, [activeScrollRef, syncTopFade]);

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
				if (!smooth) {
					syncTopFade(
						activeScrollRef.current?.scrollTop ?? handle.scrollOffset,
					);
				}
				return;
			}
			pinViewportToEnd();
		},
		[
			activeScrollRef,
			pinViewportToEnd,
			syncTopFade,
			totalListItems,
			virtualPadding.end,
		],
	);

	const prevSubmissionRef = useRef(lastSubmission);
	const pendingSubmitScrollRef = useRef<"smooth" | "instant" | null>(null);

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
			pendingSubmitScrollRef.current = null;
			prevHasMessagesRef.current = false;
			prevItemCountRef.current = 0;
			loadingEarlierRef.current = false;
			setLoadingEarlier(false);
			clearPinRetryFrames();
			openDisclosureAnchorsRef.current.clear();
			clearCollapseSpacer();
			const savedOffset = sessionKey
				? sessionScrollAnchorsRef.current.get(sessionKey)
				: null;
			const next = scrollStateRef.current.resetForSession(savedOffset == null);
			setShowScrollToLatest(next.showScrollToLatest);
		}

		const submitted =
			lastSubmission &&
			lastSubmission !== prevSubmissionRef.current &&
			lastSubmission.sessionKey === sessionKey;
		prevSubmissionRef.current = lastSubmission;
		if (submitted) {
			clearPinRetryFrames();
			openDisclosureAnchorsRef.current.clear();
			clearCollapseSpacer();
			const smooth = !window.matchMedia("(prefers-reduced-motion: reduce)")
				.matches;
			pendingSubmitScrollRef.current = smooth ? "smooth" : "instant";
			const next = scrollStateRef.current.startProgrammaticScrollToEnd(smooth);
			setShowScrollToLatest(next.showScrollToLatest);
		}

		if (!hasMessages) {
			pendingSubmitScrollRef.current = null;
			prevHasMessagesRef.current = false;
			prevItemCountRef.current = 0;
			syncTopFade(0);
			return;
		}

		const becameReady = !prevHasMessagesRef.current;
		const itemCountChanged = totalListItems !== prevItemCountRef.current;
		prevHasMessagesRef.current = true;
		prevItemCountRef.current = totalListItems;

		if (becameReady && pendingSubmitScrollRef.current === null) {
			const savedOffset = sessionKey
				? sessionScrollAnchorsRef.current.get(sessionKey)
				: null;
			if (typeof savedOffset === "number" && savedOffset >= 0) {
				const next = scrollStateRef.current.resetForSession(false);
				setShowScrollToLatest(next.showScrollToLatest);
				syncTopFade(savedOffset);
				const frame = requestAnimationFrame(() => {
					const viewport = activeScrollRef.current;
					if (viewport) {
						viewport.scrollTop = savedOffset;
						scrollStateRef.current.syncScrollTop(savedOffset);
						syncTopFade(viewport.scrollTop);
					}
				});
				return () => cancelAnimationFrame(frame);
			}
			const next = scrollStateRef.current.resetForSession(true);
			setShowScrollToLatest(next.showScrollToLatest);
			syncTopFade(readScrollMetrics()?.scrollTop ?? 0);
			const frame = requestAnimationFrame(() => {
				jumpListToEnd();
			});
			return () => cancelAnimationFrame(frame);
		}

		if (!scrollStateRef.current.canAutoFollow()) return;

		const frame = requestAnimationFrame(() => {
			const submitScroll = pendingSubmitScrollRef.current;
			pendingSubmitScrollRef.current = null;
			const state = scrollStateRef.current;
			if (!state.canAutoFollow()) return;
			if (submitScroll === "smooth") {
				const viewport = activeScrollRef.current;
				if (viewport) {
					const top = getChatScrollMaxOffset(viewport);
					if (top - viewport.scrollTop > 1) {
						state.startProgrammaticScrollToEnd(true);
						viewport.scrollTo({ top, behavior: "smooth" });
						return;
					}
				}
			}
			if (submitScroll === null && state.isSmoothScrollingToEnd()) return;
			if (submitScroll !== null || itemCountChanged) {
				state.startProgrammaticScrollToEnd();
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
		lastSubmission,
		jumpListToEnd,
		pinViewportToEnd,
		readScrollMetrics,
		activeScrollRef,
		clearCollapseSpacer,
		clearPinRetryFrames,
		syncTopFade,
	]);

	// Suspend bottom-following across tab switches and keep bottom pinned when
	// mobile soft keyboard opens via composer focus.
	useEffect(() => {
		let visibilityFrame: number | null = null;
		const onVisibility = () => {
			const next = scrollStateRef.current.onVisibilityChange(
				document.hidden,
				readScrollMetrics(),
			);
			setShowScrollToLatest(next.showScrollToLatest);
			if (next.shouldPinToEnd) {
				if (visibilityFrame !== null) cancelAnimationFrame(visibilityFrame);
				visibilityFrame = requestAnimationFrame(() => {
					visibilityFrame = null;
					if (!scrollStateRef.current.canAutoFollow()) return;
					scrollStateRef.current.startProgrammaticScrollToEnd();
					jumpListToEnd();
				});
			}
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
			if (visibilityFrame !== null) cancelAnimationFrame(visibilityFrame);
			document.removeEventListener("visibilitychange", onVisibility);
			document.removeEventListener("focusin", onFocusIn);
		};
	}, [jumpListToEnd, readScrollMetrics]);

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
		if (collapseScrollActiveRef.current) return;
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

	const hasOpenUserDisclosures = useCallback(() => {
		const anchors = openDisclosureAnchorsRef.current;
		for (const el of anchors) {
			if (!el.isConnected) {
				anchors.delete(el);
			}
		}
		return anchors.size > 0;
	}, []);

	const resumeAfterCollapseSettled = useCallback(() => {
		if (
			collapseScrollActiveRef.current ||
			activeCollapseCountRef.current > 0 ||
			collapseSpacerPxRef.current > 0
		) {
			return;
		}
		const metrics = readScrollMetrics();
		if (!metrics) return;
		if (hasOpenUserDisclosures()) {
			const next = scrollStateRef.current.pauseForDisclosure(metrics);
			setShowScrollToLatest(next.showScrollToLatest);
			return;
		}
		const reduced =
			typeof window !== "undefined" &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const next = scrollStateRef.current.resumeAfterDisclosureCollapse(
			metrics,
			!reduced,
		);
		setShowScrollToLatest(next.showScrollToLatest);
		if (next.shouldCatchUpSmooth) {
			requestAnimationFrame(() => {
				if (scrollStateRef.current.canAutoFollow()) jumpListToEnd(!reduced);
			});
		}
	}, [hasOpenUserDisclosures, readScrollMetrics, jumpListToEnd]);

	const handleScroll = useCallback(() => {
		if (
			collapseScrollActiveRef.current ||
			(!userInterruptedCollapseRef.current &&
				activeCollapseCountRef.current > 0)
		) {
			return;
		}
		reconcileSpacer();
		const metrics = readScrollMetrics();
		if (!metrics) return;
		syncTopFade(metrics.scrollTop);
		const wasFollowing = scrollStateRef.current.snapshot().following;
		const next = scrollStateRef.current.onScroll(metrics);
		if (!wasFollowing && next.following) {
			openDisclosureAnchorsRef.current.clear();
		}
		setShowScrollToLatest(next.showScrollToLatest);
		if (
			hasPlaceholders &&
			metrics.scrollTop < 240 &&
			!loadingEarlierRef.current
		) {
			handleLoadEarlier();
		}
	}, [
		reconcileSpacer,
		readScrollMetrics,
		syncTopFade,
		hasPlaceholders,
		handleLoadEarlier,
	]);

	const handleScrollEnd = useCallback(() => {
		if (
			pendingSubmitScrollRef.current !== null ||
			collapseScrollActiveRef.current ||
			(!userInterruptedCollapseRef.current &&
				activeCollapseCountRef.current > 0)
		) {
			return;
		}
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
		if (
			collapseScrollActiveRef.current ||
			(!userInterruptedCollapseRef.current &&
				activeCollapseCountRef.current > 0)
		) {
			return;
		}
		reconcileSpacer();
		const metrics = readScrollMetrics();
		if (!metrics) return;
		syncTopFade(metrics.scrollTop);
		const next = scrollStateRef.current.onResize(metrics);
		if (next.shouldPinToEnd) {
			pinViewportToEnd();
			schedulePinRetry(1);
		}
		setShowScrollToLatest(next.showScrollToLatest);
	}, [
		reconcileSpacer,
		pinViewportToEnd,
		schedulePinRetry,
		readScrollMetrics,
		syncTopFade,
	]);

	const handleTouchStart = useCallback(
		(event: TouchEvent<HTMLDivElement>) => {
			if (hasNestedVerticalScroll(event.target, activeScrollRef.current)) {
				nestedTouchScrollRef.current = true;
				touchStartYRef.current = null;
				return;
			}
			nestedTouchScrollRef.current = false;
			if (
				collapseScrollActiveRef.current ||
				activeCollapseCountRef.current > 0
			) {
				userInterruptedCollapseRef.current = true;
				cancelCollapseScrollAnimation();
			}
			clearPinRetryFrames();
			pendingSubmitScrollRef.current = null;
			touchStartYRef.current = event.touches[0]?.clientY ?? null;
			scrollStateRef.current.onTouchStart(activeScrollRef.current?.scrollTop);
		},
		[activeScrollRef, cancelCollapseScrollAnimation, clearPinRetryFrames],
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
			if (
				collapseScrollActiveRef.current ||
				activeCollapseCountRef.current > 0
			) {
				userInterruptedCollapseRef.current = true;
				cancelCollapseScrollAnimation();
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
				pendingSubmitScrollRef.current = null;
			}
			const next = scrollStateRef.current.onWheel(event.deltaY, metrics);
			setShowScrollToLatest(next.showScrollToLatest);
		},
		[
			activeScrollRef,
			cancelCollapseScrollAnimation,
			readScrollMetrics,
			applyCollapseSpacer,
			clearPinRetryFrames,
		],
	);

	const scrollToBottom = useCallback(() => {
		openDisclosureAnchorsRef.current.clear();
		clearCollapseSpacer();
		const reduced =
			typeof window !== "undefined" &&
			window.matchMedia("(prefers-reduced-motion: reduce)").matches;
		const next = scrollStateRef.current.startProgrammaticScrollToEnd(!reduced);
		setShowScrollToLatest(next.showScrollToLatest);
		jumpListToEnd(!reduced);
	}, [clearCollapseSpacer, jumpListToEnd]);

	const measureRemainingCollapseHeight = useCallback(
		(nextEl?: HTMLElement | null): number => {
			const tracked = activeCollapseElsRef.current;
			for (const el of tracked) {
				if (!el.isConnected) {
					tracked.delete(el);
				}
			}
			if (nextEl && nextEl.isConnected) {
				tracked.add(nextEl);
			}
			const elements = [...tracked];
			let total = 0;
			for (const el of elements) {
				if (elements.some((other) => other !== el && other.contains(el))) {
					continue;
				}
				total += el.getBoundingClientRect().height;
			}
			return total;
		},
		[],
	);

	const handleDisclosure = useCallback(
		(expanding: boolean, options?: ChatDisclosureOptions) => {
			const metrics = readScrollMetrics();
			if (expanding) {
				if (options?.anchorEl) {
					openDisclosureAnchorsRef.current.add(options.anchorEl);
				}
				if (
					collapseScrollActiveRef.current ||
					activeCollapseCountRef.current > 0 ||
					pendingSettleCountRef.current > 0
				) {
					activeCollapseCountRef.current = 0;
					pendingSettleCountRef.current = 0;
					activeCollapseElsRef.current.clear();
					clearSpacerTimers();
				}
				reconcileSpacer();
				if (!metrics) return;
				const realMetrics = {
					...metrics,
					scrollHeight: Math.max(
						0,
						metrics.scrollHeight - collapseSpacerPxRef.current,
					),
				};
				const next = scrollStateRef.current.pauseForDisclosure(realMetrics);
				setShowScrollToLatest(next.showScrollToLatest);
				return;
			}

			if (options?.anchorEl) {
				openDisclosureAnchorsRef.current.delete(options.anchorEl);
			}
			if (options?.collapsibleEl) {
				for (const el of openDisclosureAnchorsRef.current) {
					if (options.collapsibleEl.contains(el)) {
						openDisclosureAnchorsRef.current.delete(el);
					}
				}
			}

			const viewport = activeScrollRef.current;
			if (!viewport || !metrics) return;

			const collapseHeight = measureRemainingCollapseHeight(
				options?.collapsibleEl,
			);
			if (collapseHeight > 0.5) {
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
				});

				if (plan.shouldAnimateScroll) {
					userInterruptedCollapseRef.current = false;
					const realMetrics = {
						...metrics,
						scrollHeight: Math.max(0, metrics.scrollHeight - currentSpacer),
					};
					const pauseSnap =
						scrollStateRef.current.pauseForDisclosure(realMetrics);
					setShowScrollToLatest(pauseSnap.showScrollToLatest);

					const reduced =
						typeof window !== "undefined" &&
						typeof window.matchMedia === "function" &&
						window.matchMedia("(prefers-reduced-motion: reduce)").matches;

					cancelCollapseScrollAnimation();
					if (reduced) {
						viewport.scrollTop = plan.targetScrollTop;
						applyCollapseSpacer(0, false);
						scrollStateRef.current.syncScrollTop(plan.targetScrollTop);
						syncTopFade(plan.targetScrollTop);
					} else {
						applyCollapseSpacer(plan.initialSpacer, false);
						collapseScrollActiveRef.current = true;
						let firstFrameAt: number | null = null;
						let timeFallbackStartAt: number | null = null;
						let trackingCssHeight = false;
						let lastEased = 0;

						const step = (timestamp: number) => {
							const el = activeScrollRef.current;
							if (!el || !collapseScrollActiveRef.current) {
								collapseScrollRafRef.current = null;
								collapseScrollActiveRef.current = false;
								return;
							}
							if (firstFrameAt === null) {
								firstFrameAt = timestamp;
							}

							const currentRemaining = measureRemainingCollapseHeight();
							const measuredProgress = Math.max(
								0,
								Math.min(
									1,
									(collapseHeight - currentRemaining) / collapseHeight,
								),
							);

							// Lock directly onto the CSS grid-template-rows shrink once it
							// starts ticking, so scrollTop and the collapsing card stay
							// pixel-aligned even under main-thread layout variance. If CSS
							// never animates (e.g. instant unmount or throttled tab), fall
							// back to a smooth cubic-bezier time tween.
							let frame: { scrollTop: number; spacer: number };
							let done = false;

							if (
								timeFallbackStartAt === null &&
								!trackingCssHeight &&
								measuredProgress > 0.005
							) {
								if (measuredProgress < 0.95) {
									trackingCssHeight = true;
								} else {
									timeFallbackStartAt = timestamp;
								}
							}

							if (
								timeFallbackStartAt === null &&
								!trackingCssHeight &&
								timestamp - firstFrameAt >= COLLAPSE_CSS_START_WAIT_MS
							) {
								timeFallbackStartAt = timestamp;
							}

							if (trackingCssHeight) {
								lastEased = Math.max(lastEased, measuredProgress);
								done =
									lastEased >= 0.999 ||
									timestamp - firstFrameAt >= COLLAPSE_SETTLE_FALLBACK_MS;
								frame = sampleCollapseScrollFrameAtEased(
									plan,
									el.clientHeight,
									done ? 1 : lastEased,
								);
							} else if (timeFallbackStartAt !== null) {
								const progress = Math.min(
									1,
									(timestamp - timeFallbackStartAt) /
										COLLAPSE_SCROLL_DURATION_MS,
								);
								done = progress >= 1;
								frame = sampleCollapseScrollFrame(
									plan,
									el.clientHeight,
									progress,
								);
							} else {
								frame = {
									scrollTop: plan.startScrollTop,
									spacer: plan.initialSpacer,
								};
							}

							el.scrollTop = frame.scrollTop;
							applyCollapseSpacer(frame.spacer, false);
							scrollStateRef.current.syncScrollTop(frame.scrollTop);
							syncTopFade(frame.scrollTop);

							if (done) {
								collapseScrollRafRef.current = null;
								collapseScrollActiveRef.current = false;
								if (pendingResumeAfterTweenRef.current) {
									pendingResumeAfterTweenRef.current = false;
									resumeAfterCollapseSettled();
								}
								return;
							}
							collapseScrollRafRef.current = window.requestAnimationFrame(step);
						};
						collapseScrollRafRef.current = window.requestAnimationFrame(step);
					}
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
				userInterruptedCollapseRef.current = false;
				activeCollapseElsRef.current.clear();
				if (collapseScrollActiveRef.current) {
					pendingResumeAfterTweenRef.current = true;
					return;
				}
				reconcileSpacer();
				resumeAfterCollapseSettled();
			}, COLLAPSE_SETTLE_FALLBACK_MS);
		},
		[
			activeScrollRef,
			readScrollMetrics,
			measureRemainingCollapseHeight,
			readCurrentSpacerPx,
			cancelCollapseScrollAnimation,
			applyCollapseSpacer,
			clearSpacerTimers,
			reconcileSpacer,
			resumeAfterCollapseSettled,
			syncTopFade,
		],
	);

	const handleDisclosureSettled = useCallback(() => {
		if (activeCollapseCountRef.current === 0) return;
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
				userInterruptedCollapseRef.current = false;
				activeCollapseElsRef.current.clear();
				if (collapseScrollActiveRef.current) {
					pendingResumeAfterTweenRef.current = true;
					return;
				}
				reconcileSpacer();
			}

			resumeAfterCollapseSettled();
		};

		// Wait two animation frames so React unmounts the collapsed body and Virtua's
		// ResizeObserver commits the reduced list height before resuming scroll state.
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
	}, [reconcileSpacer, resumeAfterCollapseSettled]);

	const handleJumpToOutlineIndex = useCallback(
		(index: number) => {
			clearCollapseSpacer();
			clearPinRetryFrames();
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
		[clearCollapseSpacer, clearPinRetryFrames, readScrollMetrics],
	);

	return {
		listRef,
		collapseSpacerRef,
		virtualPadding,
		showScrollToLatest,
		topFadeRef,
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
