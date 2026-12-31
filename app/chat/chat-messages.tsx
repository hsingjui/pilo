import {
	batch,
	cleanup,
	computed,
	createAnimatedValue,
	createMotion,
	effect,
	lifecycle,
	List,
	type ListRef,
	type ListSlot,
	platform,
	type ReadonlyListSource,
	reduceMotion,
	type ScrollEvent,
	signal,
	Text,
	untracked,
	View,
	type ViewRef,
	type ViewToken,
} from "nsh";

import { createChatDisclosureFollow } from "@shared/chat/chat-disclosure-follow";
import {
	CHAT_FOLLOW_BOTTOM_THRESHOLD_PX,
	CHAT_TOP_FADE_DISTANCE_PX,
	shouldShowChatScrollToLatest,
} from "@shared/chat/chat-scroll-to-latest";
import {
	createConversationOutline,
	createSegmentedConversationOutline,
	getOutlineIndexForVisibleRange,
} from "@shared/chat/conversation-outline";
import type { ChatMessage } from "@shared/chat/conversation-types";
import { t } from "../state/i18n";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { MOTION } from "../ui/motion";
import { scrollbarLook, scrollbarTheme } from "../ui/scrollbar";
import { Tooltip } from "../ui/tooltip";
import {
	ChatDisclosureAction,
	type ChatDisclosureActionOptions,
	type ChatDisclosureScrollTarget,
	type ChatExpansion,
} from "./chat-expansion";
import type { ConsumeChatMessageEntrance } from "./chat-message-motion";
import { ChatMessageRow } from "./chat-message-row";
import {
	ChatPinnedWorkBar,
	ChatStickyWork,
	type ChatStickyWorkContextValue,
	type ChatStickyWorkEntry,
} from "./chat-sticky-work";
import { ConversationOutlineRail } from "./conversation-outline-rail";
import type {
	AssistantChatMessage,
	ChatMessageBody,
	ChatTextBody,
	ChatWorkPreferences,
	UserChatMessage,
} from "./chat-message-types";
import { ConversationColumn } from "./conversation-column";

// How close to its end the list still counts as at the end, in points.
const followThreshold = CHAT_FOLLOW_BOTTOM_THRESHOLD_PX;
const followEnd = { autoscrollToBottomThreshold: followThreshold };

/**
 * A row is its message's place in the chat. The reducer names a reply anew
 * each time the chat is read again, so a message's id does not last; its
 * place does, and a row kept by it stays measured and in place across reads.
 */
const rowKey = (_: ChatMessage | number, index: number) => String(index);

function createRowIndexSource(length: number): ReadonlyListSource<number> {
	return {
		length,
		at(index) {
			return index;
		},
		spliceFrom(previous) {
			const previousLength = previous.length;
			if (length === previousLength) return [0, 0, 0];
			if (length > previousLength) {
				return [previousLength, 0, length - previousLength];
			}
			return [length, previousLength - length, 0];
		},
	};
}

/** Where a chat was read to: the row at the viewport's start and how far
 * past its start, as the list's `measureScrollPosition` gives them. */
export interface ChatScrollPosition {
	index: number;
	offset: number;
}

export interface ChatMessagesProps {
	/** Optional full message list when `liveMessages` is not provided. */
	messages?: () => readonly ChatMessage[];
	/** The immutable history prefix at the start of the conversation. */
	historyPrefix: () => readonly ChatMessage[];
	/**
	 * The live messages after `historyPrefix()`. When provided, list rows and the
	 * outline read directly from `(historyPrefix, liveMessages)` without joining
	 * both arrays on every streaming delta.
	 */
	liveMessages?: () => readonly ChatMessage[];
	/** Changes identity when the user submits a message in this chat. */
	lastSubmission?: () => object | undefined;
	userBody?: ChatMessageBody<UserChatMessage>;
	assistantBody?: ChatMessageBody<AssistantChatMessage>;
	assistantText?: ChatTextBody;
	/** Consumes a one-shot entrance motion ticket for newly appended rows. */
	consumeEntrance?: ConsumeChatMessageEntrance;
	/** What the user opened and closed in this chat. */
	expansion?: ChatExpansion;
	preferences?: () => ChatWorkPreferences | undefined;
	footer?: ListSlot;
	/** Forks the session at an assistant message; absent where forking is off. */
	onForkAssistant?: (messageId: string) => void;
	/** Whether the current chat allows forking at assistant replies. */
	canForkAssistant?: () => boolean;
	/** The assistant message a fork is running for. */
	forkingMessageId?: () => string | null;
	/** A turn in flight or a pending read disables forking. */
	forkDisabled?: () => boolean;
	/** The first and last rows on screen, as their places in the chat. */
	onVisibleRangeChange?: (startIndex: number, endIndex: number) => void;
	/** Where the chat was read to when it was open before; at its end without it. */
	restorePosition?: ChatScrollPosition | null;
	/** Let the native list settle its initial position before showing history. */
	settleInitialScroll?: boolean;
	/** Fade the list in once ready (used when transitioning out of a loading skeleton). */
	fadeIn?: boolean;
	/** Where the chat is read to, or null to reopen at the latest end. */
	onScrollPositionChange?: (position: ChatScrollPosition | null) => void;
	isPlaceholderFailed?: (index: number) => boolean;
	onRetryPlaceholder?: (index: number) => void;
}

/**
 * A chat's messages as rows of a native list, opened on the last one. At its
 * end the list follows a reply as it grows; scrolled up it keeps the rows on
 * screen where they are and offers the way back to the latest message.
 */
export function ChatMessages(props: ChatMessagesProps) {
	let list: ListRef | undefined;
	let listContainer: ViewRef | undefined;
	const viewportHeight = signal(0);
	const stickyEntries = new Set<ChatStickyWorkEntry>();
	const pinnedEntry = signal<ChatStickyWorkEntry | null>(null);
	const pinnedOffsetY = signal(0);
	let pinnedBarHeight = 36;
	let pinnedMeasuring = false;
	let pinnedMeasureAgain = false;
	const away = signal(false);
	// A chat opened before comes back where it was read to: the row, from
	// `initialScrollIndex`, and its offset, from the first viewable report.
	const restore = props.restorePosition ?? null;
	let restoring = restore !== null;
	let visible: { start: number; end: number } | undefined;
	const initialScrollPending = signal(props.settleInitialScroll === true);
	const revealMotion =
		props.fadeIn === true && !reduceMotion()
			? createMotion(
					props.settleInitialScroll === true
						? { initial: { opacity: 0 } }
						: {
								initial: { opacity: 0 },
								enter: {
									keyframes: { opacity: [0, 1] },
									duration: MOTION.duration.view,
									easing: MOTION.easing.standardTuple,
								},
							},
				)
			: null;
	let initialRevealFrame: number | undefined;
	const cancelInitialReveal = () => {
		if (initialRevealFrame === undefined) return;
		cancelAnimationFrame(initialRevealFrame);
		initialRevealFrame = undefined;
	};
	const finishInitialReveal = () => {
		cancelInitialReveal();
		if (!untracked(initialScrollPending)) return;
		initialScrollPending.set(false);
		if (revealMotion) {
			void revealMotion.play({
				keyframes: { opacity: [0, 1] },
				duration: MOTION.duration.view,
				easing: MOTION.easing.standardTuple,
			});
		}
	};
	const scheduleInitialReveal = () => {
		if (!untracked(initialScrollPending) || !visible || restoring) return;
		cancelInitialReveal();
		// Row measurements can correct the offset on the next native commit.
		// Wait for a quiet frame after the last layout or scroll change.
		initialRevealFrame = requestAnimationFrame(() => {
			initialRevealFrame = requestAnimationFrame(() => {
				initialRevealFrame = undefined;
				finishInitialReveal();
			});
		});
	};
	const scrollOffset = createAnimatedValue(
		restore !== null
			? restore.index > 0
				? CHAT_TOP_FADE_DISTANCE_PX
				: Math.max(0, restore.offset)
			: 0,
	);
	const topFadeOpacity = scrollOffset.interpolate({
		inputRange: [0, CHAT_TOP_FADE_DISTANCE_PX],
		outputRange: [0, 1],
		extrapolate: "clamp",
	});
	const updateOutline = createConversationOutline();
	const updateSegmentedOutline = createSegmentedConversationOutline();
	const liveMessages = props.liveMessages;
	const fallbackMessages = () => props.messages?.() ?? [];
	const outline = computed(() =>
		liveMessages
			? updateSegmentedOutline(
					props.historyPrefix(),
					liveMessages(),
					t("chat.untitledMessage"),
				)
			: updateOutline(
					fallbackMessages(),
					props.historyPrefix(),
					t("chat.untitledMessage"),
				),
	);
	const showOutline = computed(() => outline().length >= 2);
	const firstVisibleIndex = signal(restore?.index ?? 0);
	const atEnd = signal(restore === null);
	const followPaused = signal(false);
	const disclosureFollow = createChatDisclosureFollow();
	let resumeFollowFrame: number | undefined;
	let pendingScrollTarget: ChatDisclosureScrollTarget | undefined;
	const cancelDisclosureScroll = () => {
		pendingScrollTarget = undefined;
		if (resumeFollowFrame === undefined) return;
		cancelAnimationFrame(resumeFollowFrame);
		resumeFollowFrame = undefined;
	};
	let lastContentHeight = 0;
	let lastMaxOffset = 0;
	let lastScrollMaxOffset: number | null = null;
	let lastOffsetY: number | null = null;
	let dragging = false;
	let settlingInitialEnd = restore === null;
	let initialEndSettleFrame: number | undefined;
	const cancelInitialEndSettle = () => {
		settlingInitialEnd = false;
		if (initialEndSettleFrame === undefined) return;
		cancelAnimationFrame(initialEndSettleFrame);
		initialEndSettleFrame = undefined;
	};
	const scheduleInitialEndSettle = () => {
		if (!settlingInitialEnd || initialEndSettleFrame !== undefined) return;
		// Reopen at the true measured end if initial row sizing or a queued live
		// patch shifts the bottom right after mount.
		initialEndSettleFrame = requestAnimationFrame(() => {
			initialEndSettleFrame = requestAnimationFrame(() => {
				initialEndSettleFrame = undefined;
				if (!settlingInitialEnd) return;
				settlingInitialEnd = false;
				if (
					stopped ||
					suspendedFollowing !== undefined ||
					dragging ||
					!untracked(followsEnd)
				) {
					return;
				}
				scrollToLatestEnd(false);
			});
		});
	};
	let catchingUpToEnd = false;
	let catchUpStartMaxOffset = 0;
	let reachedEndDuringScroll = false;
	let contentGrewSinceEndIntent = false;
	const cancelEndReconcile = () => {
		catchingUpToEnd = false;
		reachedEndDuringScroll = false;
		contentGrewSinceEndIntent = false;
	};
	// Following the end invalidates measurements of earlier reading positions.
	let readingEpoch = 0;
	let stopped = false;
	const savePosition = props.onScrollPositionChange;
	const clearSavedPosition = () => {
		if (stopped || !savePosition) return;
		readingEpoch++;
		savePosition(null);
	};
	const scrollToLatestEnd = (animated: boolean) => {
		if (!list) return;
		clearSavedPosition();
		if (animated) {
			catchingUpToEnd = true;
			reachedEndDuringScroll = false;
			catchUpStartMaxOffset = lastMaxOffset;
			contentGrewSinceEndIntent = false;
		} else {
			cancelEndReconcile();
		}
		list.scrollToEnd({ animated });
	};
	const followsEnd = () => !restoring && atEnd() && !followPaused();
	let suspendedFollowing: boolean | undefined;
	// Stable positional indices keep `List.each` identical while a reply streams
	// (avoiding both full-prefix array copies and per-delta list diffs).
	const rowCount = computed(() =>
		liveMessages
			? props.historyPrefix().length + liveMessages().length
			: fallbackMessages().length,
	);
	const rows = computed(() => createRowIndexSource(rowCount()));
	const disclose = (
		update: () => void,
		options?: ChatDisclosureActionOptions,
	) => {
		const expanding = options?.expanding ?? true;
		if (expanding) {
			// Let details grow below the trigger instead of following the new end.
			cancelInitialEndSettle();
			cancelDisclosureScroll();
			cancelEndReconcile();
			disclosureFollow.onExpand(
				untracked(followsEnd),
				untracked(atEnd),
				options?.key,
			);
			batch(() => {
				followPaused.set(disclosureFollow.isPaused());
				update();
			});
			keepPosition();
			return;
		}
		batch(() => {
			update();
		});
		const expansion = props.expansion;
		const result = disclosureFollow.onCollapse(
			options?.key,
			expansion ? (key) => expansion.isChosenOpen(key) : undefined,
		);
		batch(() => {
			followPaused.set(result.followPaused);
			if (result.shouldCatchUpToEnd) {
				atEnd.set(true);
				away.set(false);
			}
		});
		keepPosition();
		if (result.shouldCatchUpToEnd) {
			cancelDisclosureScroll();
			resumeFollowFrame = requestAnimationFrame(() => {
				resumeFollowFrame = undefined;
				if (stopped || untracked(followPaused)) return;
				scrollToLatestEnd(!reduceMotion());
			});
		} else if (options?.scrollTarget) {
			const target = options.scrollTarget;
			cancelInitialEndSettle();
			cancelDisclosureScroll();
			cancelEndReconcile();
			pendingScrollTarget = target;
			// The two views move together with the list, so their difference is row-relative.
			void Promise.all([target.row.ref.measure(), target.anchor.measure()])
				.catch(() => null)
				.then((boxes) => {
					if (pendingScrollTarget !== target) return;
					pendingScrollTarget = undefined;
					const [row, anchor] = boxes ?? [];
					if (!row || !anchor) return;
					list?.scrollToIndex({
						index: target.row.index,
						viewOffset: row.pagePosition.y - anchor.pagePosition.y,
						animated: !reduceMotion(),
					});
				});
		}
	};
	const activeOutline = computed(() =>
		getOutlineIndexForVisibleRange(outline(), firstVisibleIndex(), atEnd()),
	);
	const clearPinnedWork = () => {
		if (untracked(pinnedEntry) === null && untracked(pinnedOffsetY) === 0) {
			return;
		}
		batch(() => {
			pinnedEntry.set(null);
			pinnedOffsetY.set(0);
		});
	};
	const schedulePinnedCheck = () => {
		if (stopped) return;
		if (stickyEntries.size === 0) {
			clearPinnedWork();
			return;
		}
		if (pinnedMeasuring) {
			pinnedMeasureAgain = true;
			return;
		}
		const listBoxPromise = listContainer?.measure();
		if (!listBoxPromise) return;
		pinnedMeasuring = true;
		pinnedMeasureAgain = false;
		const snapshot = [...stickyEntries];
		void Promise.all([
			listBoxPromise,
			...snapshot.map((entry) => entry.containerRef()?.measure() ?? null),
		])
			.then(
				([listBox, ...boxes]) => {
					if (stopped) return;
					if (!listBox) {
						clearPinnedWork();
						return;
					}
					const listTop = listBox.pagePosition.y;
					const listHeight = listBox.bounds.size.height;
					let winner: ChatStickyWorkEntry | null = null;
					let winnerTop = Number.NEGATIVE_INFINITY;
					let winnerBottom = 0;
					for (let i = 0; i < snapshot.length; i += 1) {
						const entry = snapshot[i];
						const box = boxes[i];
						if (!entry || !box || !stickyEntries.has(entry)) continue;
						const top = box.pagePosition.y - listTop;
						const height = box.bounds.size.height;
						const bottom = top + height;
						if (height <= listHeight) continue;
						if (top >= 0 || bottom <= 0) continue;
						if (top > winnerTop) {
							winner = entry;
							winnerTop = top;
							winnerBottom = bottom;
						}
					}
					const nextOffsetY = winner
						? Math.min(0, winnerBottom - pinnedBarHeight)
						: 0;
					batch(() => {
						if (untracked(pinnedEntry) !== winner) {
							pinnedEntry.set(winner);
						}
						if (Math.abs(untracked(pinnedOffsetY) - nextOffsetY) >= 0.5) {
							pinnedOffsetY.set(nextOffsetY);
						}
					});
				},
				() => {},
			)
			.finally(() => {
				pinnedMeasuring = false;
				if (pinnedMeasureAgain && !stopped) {
					pinnedMeasureAgain = false;
					schedulePinnedCheck();
				}
			});
	};
	const stickyWork: ChatStickyWorkContextValue = {
		viewportHeight,
		register(entry) {
			stickyEntries.add(entry);
			schedulePinnedCheck();
			return () => {
				stickyEntries.delete(entry);
				if (stickyEntries.size === 0) {
					clearPinnedWork();
				} else {
					if (untracked(pinnedEntry) === entry) clearPinnedWork();
					schedulePinnedCheck();
				}
			};
		},
		notifyLayout: schedulePinnedCheck,
	};
	const updateViewportHeight = (height: number) => {
		if (height <= 0) return;
		if (Math.abs(untracked(viewportHeight) - height) >= 1) {
			viewportHeight.set(height);
			scheduleInitialReveal();
		}
		if (lastContentHeight > 0) {
			lastMaxOffset = Math.max(0, lastContentHeight - height);
			if (lastOffsetY !== null && lastOffsetY > lastMaxOffset) {
				lastOffsetY = lastMaxOffset;
			}
		}
	};
	const noteContentHeight = (height: number) => {
		if (
			lastContentHeight > 0 &&
			height > lastContentHeight + 0.5 &&
			(catchingUpToEnd || reachedEndDuringScroll)
		) {
			contentGrewSinceEndIntent = true;
		}
		lastContentHeight = height;
		const viewport = untracked(viewportHeight);
		if (viewport > 0) {
			lastMaxOffset = Math.max(0, height - viewport);
			if (lastOffsetY !== null && lastOffsetY > lastMaxOffset) {
				lastOffsetY = lastMaxOffset;
			}
		}
	};
	const syncAwayForContentSize = (prevMaxOffset: number) => {
		if (
			stopped ||
			suspendedFollowing !== undefined ||
			restoring ||
			settlingInitialEnd ||
			catchingUpToEnd
		) {
			return;
		}
		const viewport = untracked(viewportHeight);
		if (viewport <= 0) return;
		const isPaused = untracked(followPaused);
		// While actively following, maintainVisibleContentPosition moves the list
		// to the new end; avoid flashing the button before that scroll commits.
		if (!isPaused && untracked(atEnd)) return;
		if (!isPaused && lastMaxOffset <= 0) {
			if (!untracked(atEnd) || untracked(away)) {
				batch(() => {
					atEnd.set(true);
					away.set(false);
				});
			}
			return;
		}
		if (!isPaused) return;
		const offsetY =
			lastOffsetY ??
			(prevMaxOffset === 0 ? 0 : restore === null ? prevMaxOffset : null);
		if (offsetY === null) return;
		const clampedOffsetY = Math.min(offsetY, lastMaxOffset);
		const isAtEnd = lastMaxOffset - clampedOffsetY <= followThreshold;
		const nextAway = shouldShowChatScrollToLatest(
			{
				clientHeight: viewport,
				scrollHeight: lastContentHeight,
				scrollTop: clampedOffsetY,
			},
			untracked(away),
		);
		if (untracked(atEnd) !== isAtEnd || untracked(away) !== nextAway) {
			batch(() => {
				atEnd.set(isAtEnd);
				away.set(nextAway);
			});
		}
	};
	const handleContentSizeChange = ({ size }: { size: { height: number } }) => {
		const prevMaxOffset = lastMaxOffset;
		noteContentHeight(size.height);
		syncAwayForContentSize(prevMaxOffset);
		schedulePinnedCheck();
		scheduleInitialReveal();
	};
	const follow = ({ offset, contentSize, size }: ScrollEvent) => {
		if (suspendedFollowing !== undefined) return;
		const prevScrollMaxOffset = lastScrollMaxOffset;
		const wasFollowing = untracked(followsEnd);
		updateViewportHeight(size.height);
		noteContentHeight(contentSize.height);
		schedulePinnedCheck();
		scheduleInitialReveal();
		const maxOffset = Math.max(0, contentSize.height - size.height);
		lastMaxOffset = maxOffset;
		lastScrollMaxOffset = maxOffset;
		lastOffsetY = offset.y;
		const isAtEnd = maxOffset - offset.y <= followThreshold;
		const scrollResult = disclosureFollow.onScroll({
			offsetY: offset.y,
			maxOffset,
			isAtEnd,
		});
		if (scrollResult.cancelPendingResume) cancelDisclosureScroll();
		const contentGrew =
			prevScrollMaxOffset !== null && maxOffset > prevScrollMaxOffset + 0.5;
		const initialLayoutLag =
			settlingInitialEnd &&
			visible === undefined &&
			!isAtEnd &&
			!dragging &&
			!scrollResult.scrolledUp &&
			!scrollResult.followPaused &&
			maxOffset > 0 &&
			(prevScrollMaxOffset === null || contentGrew);
		const contentOutpacedFollow =
			wasFollowing &&
			!isAtEnd &&
			!dragging &&
			!catchingUpToEnd &&
			!scrollResult.scrolledUp &&
			!scrollResult.followPaused &&
			contentGrew;
		if (initialLayoutLag || contentOutpacedFollow) {
			batch(() => {
				atEnd.set(true);
				away.set(false);
				followPaused.set(false);
			});
			scrollToLatestEnd(false);
			return;
		}
		if (scrollResult.scrolledUp) {
			cancelInitialEndSettle();
			cancelEndReconcile();
		} else if (!isAtEnd && !catchingUpToEnd && visible !== undefined) {
			cancelInitialEndSettle();
		} else if (isAtEnd && !scrollResult.followPaused && !catchingUpToEnd) {
			if (!reachedEndDuringScroll) {
				reachedEndDuringScroll = true;
				contentGrewSinceEndIntent = false;
			}
		}
		atEnd.set(isAtEnd);
		followPaused.set(scrollResult.followPaused);
		away.set(
			shouldShowChatScrollToLatest(
				{
					clientHeight: size.height,
					scrollHeight: contentSize.height,
					scrollTop: offset.y,
				},
				untracked(away),
			),
		);
		keepPosition();
	};
	let measuring = false;
	let measureAgain = false;
	// Measure while the list is still mounted; a session switch can remove it at any time.
	const keepPosition = () => {
		if (stopped || !savePosition || !list) return;
		if (suspendedFollowing !== undefined || restoring) return;
		if (followsEnd() || catchingUpToEnd) {
			clearSavedPosition();
			return;
		}
		if (measuring) {
			measureAgain = true;
			return;
		}
		measuring = true;
		measureAgain = false;
		const epoch = readingEpoch;
		void list
			.measureScrollPosition()
			.then(
				(position) => {
					if (
						position &&
						epoch === readingEpoch &&
						!followsEnd() &&
						!catchingUpToEnd
					) {
						savePosition(position);
					}
				},
				() => {},
			)
			.finally(() => {
				measuring = false;
				if (measureAgain) keepPosition();
			});
	};
	const handleScrollEnd = ({ offset }: { offset: { y: number } }) => {
		dragging = false;
		lastOffsetY = offset.y;
		const wasCatchingUp = catchingUpToEnd;
		const wasReachedEnd = reachedEndDuringScroll;
		const contentGrew = contentGrewSinceEndIntent;
		cancelEndReconcile();
		if (
			!stopped &&
			suspendedFollowing === undefined &&
			!untracked(followPaused) &&
			lastMaxOffset > 0
		) {
			const remaining = lastMaxOffset - offset.y;
			const shouldSnapCatchUp =
				wasCatchingUp &&
				remaining > 1 &&
				(contentGrew || offset.y >= catchUpStartMaxOffset - followThreshold);
			const shouldSnapManualEnd = wasReachedEnd && contentGrew && remaining > 1;
			if (shouldSnapCatchUp || shouldSnapManualEnd) {
				// Reconcile a moving bottom after smooth scrollToEnd or wheel glide ends.
				batch(() => {
					atEnd.set(true);
					away.set(false);
				});
				scrollToLatestEnd(false);
				return;
			}
		}
		keepPosition();
	};
	cleanup(() => {
		stopped = true;
		dragging = false;
		cancelDisclosureScroll();
		cancelEndReconcile();
		cancelInitialEndSettle();
		cancelInitialReveal();
		revealMotion?.stop();
	});
	const reportVisible = (info: {
		viewableItems: ViewToken<ChatMessage | number>[];
	}) => {
		let start = Number.POSITIVE_INFINITY;
		let end = 0;
		for (const token of info.viewableItems) {
			if (!token.isViewable) continue;
			if (token.index < start) start = token.index;
			if (token.index > end) end = token.index;
		}
		if (start === Number.POSITIVE_INFINITY) return;
		if (restoring && restore !== null) {
			restoring = false;
			list?.scrollToIndex({
				index: restore.index,
				viewOffset: -restore.offset,
				animated: false,
			});
		}
		if (visible?.start === start && visible?.end === end) return;
		const firstReport = visible === undefined;
		visible = { start, end };
		firstVisibleIndex.set(start);
		props.onVisibleRangeChange?.(start, end);
		if (firstReport) scheduleInitialEndSettle();
		scheduleInitialReveal();
	};
	// Jump to the prompt, even if its row is still a placeholder. The visible
	// range report then asks the transcript store for that page.
	const jumpToOutline = (index: number) => {
		const entry = untracked(outline)[index];
		if (!entry) return;
		cancelInitialEndSettle();
		cancelDisclosureScroll();
		cancelEndReconcile();
		disclosureFollow.onJumpAway();
		atEnd.set(false);
		list?.scrollToIndex({
			index: entry.messageIndex,
			viewPosition: 0,
			animated: !reduceMotion(),
		});
	};
	const jumpToLatest = (animated: boolean) => {
		restoring = false;
		cancelInitialEndSettle();
		cancelDisclosureScroll();
		disclosureFollow.onJumpToLatest();
		followPaused.set(false);
		scrollToLatestEnd(animated);
	};
	let hasBeenActive = false;
	effect(() => {
		if (lifecycle() !== "active") {
			if (hasBeenActive) suspendedFollowing ??= untracked(followsEnd);
			return;
		}
		hasBeenActive = true;
		if (suspendedFollowing === undefined) return;
		// Keep background layout events from replacing the saved intent.
		const frame = requestAnimationFrame(() => {
			const followOnResume = suspendedFollowing;
			suspendedFollowing = undefined;
			if (followOnResume) {
				jumpToLatest(false);
			} else {
				syncAwayForContentSize(lastMaxOffset);
			}
		});
		return () => cancelAnimationFrame(frame);
	});
	// Only react to new submissions, not the last one when reopening the chat.
	let lastSubmission = untracked(() => props.lastSubmission?.());
	effect(() => {
		const submission = props.lastSubmission?.();
		if (submission === lastSubmission) return;
		lastSubmission = submission;
		if (!submission) return;
		// Let the newly submitted rows reach the list before scrolling to them.
		const frame = requestAnimationFrame(() => {
			finishInitialReveal();
			jumpToLatest(!reduceMotion());
		});
		return () => cancelAnimationFrame(frame);
	});
	return (
		<ChatDisclosureAction.Provider value={disclose}>
			<ChatStickyWork.Provider value={stickyWork}>
				<View
					ref={(node) => {
						listContainer = node;
					}}
					class="min-h-0 flex-1"
					style={
						revealMotion
							? [
									revealMotion.style,
									{ pointerEvents: initialScrollPending() ? "none" : "auto" },
								]
							: {
									opacity: initialScrollPending() ? 0 : 1,
									pointerEvents: initialScrollPending() ? "none" : "auto",
								}
					}
					onLayout={({ bounds }) => {
						const prevMaxOffset = lastMaxOffset;
						updateViewportHeight(bounds.size.height);
						if (lastContentHeight > 0) {
							syncAwayForContentSize(prevMaxOffset);
						}
						schedulePinnedCheck();
					}}
				>
					<List
						testID="chat-messages"
						ref={(node) => {
							list = node;
						}}
						class="min-h-0 flex-1"
						contentClass="pt-6 pb-10"
						each={rows()}
						keyExtractor={rowKey}
						estimatedItemSize={96}
						initialScrollIndex={restore?.index}
						initialScrollAtEnd={restore === null}
						maintainVisibleContentPosition={
							followPaused() ? undefined : followEnd
						}
						bounces={false}
						smoothWheel
						wheelLineHeight={platform.os === "windows" ? 20 : undefined}
						scrollbar={scrollbarTheme({ vertical: scrollbarLook() })}
						scrollValue={scrollOffset}
						footer={props.footer}
						onScroll={follow}
						onScrollDragStart={() => {
							dragging = true;
							cancelInitialEndSettle();
							cancelEndReconcile();
						}}
						onScrollDragEnd={() => {
							dragging = false;
						}}
						onScrollEnd={handleScrollEnd}
						onContentSizeChange={handleContentSizeChange}
						onViewableItemsChange={reportVisible}
					>
						{(item, index) => {
							const message = computed((previous: ChatMessage | undefined) => {
								const row = item();
								// Keep showing the last message until a removed cell is recycled.
								if (typeof row !== "number") return row;
								if (liveMessages) {
									const prefix = props.historyPrefix();
									if (row < prefix.length) return prefix[row] ?? previous!;
									return liveMessages()[row - prefix.length] ?? previous!;
								}
								return fallbackMessages()[row] ?? previous!;
							});
							return (
								<ChatMessageRow
									message={message}
									index={index}
									isPlaceholderFailed={props.isPlaceholderFailed}
									onRetryPlaceholder={props.onRetryPlaceholder}
									userBody={props.userBody}
									assistantBody={props.assistantBody}
									assistantText={props.assistantText}
									consumeEntrance={props.consumeEntrance}
									expansion={props.expansion}
									preferences={props.preferences}
									onForkAssistant={props.onForkAssistant}
									canForkAssistant={props.canForkAssistant}
									forkingMessageId={props.forkingMessageId}
									forkDisabled={props.forkDisabled}
								/>
							);
						}}
					</List>
					<View
						testID="chat-top-fade"
						class="pointer-events-none absolute inset-x-0 top-0 h-12 bg-linear-to-b from-background to-transparent"
						style={{ opacity: topFadeOpacity }}
					/>
					{() => {
						const active = pinnedEntry();
						if (!active) return null;
						return (
							<ChatPinnedWorkBar
								entry={() => active}
								offsetY={pinnedOffsetY}
								onBarHeight={(height) => {
									if (Math.abs(pinnedBarHeight - height) < 0.5) return;
									pinnedBarHeight = height;
									schedulePinnedCheck();
								}}
							/>
						);
					}}
					{() =>
						showOutline() ? (
							<ConversationOutlineRail
								entries={outline}
								activeIndex={activeOutline}
								onJump={jumpToOutline}
							/>
						) : null
					}
					{() => {
						if (!away()) return null;
						const latestMotion = createMotion({
							enter: reduceMotion()
								? {
										keyframes: { opacity: [0, 1] },
										duration: 80,
										easing: MOTION.easing.standardTuple,
									}
								: {
										keyframes: {
											opacity: [0, 1],
											translateY: [8, 0],
											scale: [0.94, 1],
										},
										duration: MOTION.duration.surfaceIn,
										easing: MOTION.easing.standardTuple,
									},
						});
						cleanup(() => latestMotion.stop());
						return (
							<View
								class="pointer-events-none absolute inset-x-0 bottom-6"
								style={latestMotion.style}
							>
								<ConversationColumn class="items-end">
									<Button
										testID="chat-scroll-latest"
										variant="secondary"
										size="icon"
										class="pointer-events-auto size-8 rounded-full border border-border/70 shadow-md"
										accessibilityLabel={t("chat.scrollLatest")}
										tooltip={
											<Tooltip>
												<Text class="font-sans">
													{() => t("chat.scrollLatest")}
												</Text>
											</Tooltip>
										}
										onPress={() => jumpToLatest(!reduceMotion())}
									>
										<Icon name="ArrowDown" />
									</Button>
								</ConversationColumn>
							</View>
						);
					}}
				</View>
			</ChatStickyWork.Provider>
		</ChatDisclosureAction.Provider>
	);
}
