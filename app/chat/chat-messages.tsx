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
	type ChatExpansion,
} from "./chat-expansion";
import type { ConsumeChatMessageEntrance } from "./chat-message-motion";
import { ChatMessageRow } from "./chat-message-row";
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
	const away = signal(false);
	// A chat opened before comes back where it was read to: the row, from
	// `initialScrollIndex`, and its offset, from the first viewable report.
	const restore = props.restorePosition ?? null;
	let restoring = restore !== null;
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
	const cancelResumeFollow = () => {
		if (resumeFollowFrame === undefined) return;
		cancelAnimationFrame(resumeFollowFrame);
		resumeFollowFrame = undefined;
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
			cancelResumeFollow();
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
			cancelResumeFollow();
			resumeFollowFrame = requestAnimationFrame(() => {
				resumeFollowFrame = undefined;
				if (stopped || untracked(followPaused)) return;
				list?.scrollToEnd({ animated: !reduceMotion() });
			});
		}
	};
	const activeOutline = computed(() =>
		getOutlineIndexForVisibleRange(outline(), firstVisibleIndex(), atEnd()),
	);
	const follow = ({ offset, contentSize, size }: ScrollEvent) => {
		if (suspendedFollowing !== undefined) return;
		const maxOffset = Math.max(0, contentSize.height - size.height);
		const isAtEnd = maxOffset - offset.y <= followThreshold;
		const scrollResult = disclosureFollow.onScroll({
			offsetY: offset.y,
			maxOffset,
			isAtEnd,
		});
		if (scrollResult.cancelPendingResume) cancelResumeFollow();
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
	// Following the end invalidates measurements of earlier reading positions.
	let readingEpoch = 0;
	let stopped = false;
	const savePosition = props.onScrollPositionChange;
	// Measure while the list is still mounted; a session switch can remove it at any time.
	const keepPosition = () => {
		if (stopped || !savePosition || !list) return;
		if (suspendedFollowing !== undefined || restoring) return;
		if (followsEnd()) {
			readingEpoch++;
			savePosition(null);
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
					if (position && epoch === readingEpoch && !followsEnd()) {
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
	cleanup(() => {
		stopped = true;
		cancelResumeFollow();
	});
	let visible: { start: number; end: number } | undefined;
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
		visible = { start, end };
		firstVisibleIndex.set(start);
		props.onVisibleRangeChange?.(start, end);
	};
	// Jump to the prompt, even if its row is still a placeholder. The visible
	// range report then asks the transcript store for that page.
	const jumpToOutline = (index: number) => {
		const entry = untracked(outline)[index];
		if (!entry) return;
		cancelResumeFollow();
		disclosureFollow.onJumpAway();
		list?.scrollToIndex({
			index: entry.messageIndex,
			viewPosition: 0,
			animated: !reduceMotion(),
		});
	};
	const jumpToLatest = (animated: boolean) => {
		restoring = false;
		cancelResumeFollow();
		disclosureFollow.onJumpToLatest();
		followPaused.set(false);
		list?.scrollToEnd({ animated });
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
			if (followOnResume) jumpToLatest(false);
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
		const frame = requestAnimationFrame(() => jumpToLatest(!reduceMotion()));
		return () => cancelAnimationFrame(frame);
	});
	return (
		<ChatDisclosureAction.Provider value={disclose}>
			<View class="min-h-0 flex-1">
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
					onScrollEnd={keepPosition}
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
		</ChatDisclosureAction.Provider>
	);
}
