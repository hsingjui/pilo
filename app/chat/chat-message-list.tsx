import {
	cleanup,
	computed,
	createMotion,
	effect,
	type JSX,
	linkedSignal,
	type ListSlot,
	reduceMotion,
	Text,
	untracked,
	View,
} from "nsh";

import {
	createChatMessageEntranceTracker,
	type ChatMessageEntranceKind,
} from "@shared/chat/chat-message-entrance";
import type { ChatMessage } from "@shared/chat/conversation-types";
import { t } from "../state/i18n";
import type { ChatTranscriptState } from "../state/chat-transcript-store";
import { MOTION } from "../ui/motion";
import { ChatAgentActivityIndicator } from "./chat-agent-activity";
import { defaultChatWorkPreferences } from "./chat-assistant-message";
import { ChatCompactWorkHeader } from "./chat-compact-activity";
import { ChatExpansion } from "./chat-expansion";
import { ChatHistorySkeleton } from "./chat-history-skeleton";
import { chatListView } from "./chat-list-view";
import { ChatLoadFailure } from "./chat-load-failure";
import { ChatMessages, type ChatScrollPosition } from "./chat-messages";
import { ChatTurnWaiting } from "./chat-turn-waiting";
import type {
	AssistantChatMessage,
	ChatMessageBody,
	ChatTextBody,
	ChatWorkPreferences,
	UserChatMessage,
} from "./chat-message-types";
import { ConversationColumn } from "./conversation-column";

export interface ChatMessageListProps {
	/** The open chat's transcript, as `ChatTranscriptStore` holds it. */
	transcript: () => ChatTranscriptState;
	/** The latest message submission from the local composer. */
	lastSubmission?: () => { sessionKey: string } | null;
	/**
	 * Optional explicit full message array override (used by fixtures that supply
	 * a synthetic array separate from `transcript`). When omitted, rows and the
	 * outline read directly from `transcript().historyPrefix` and
	 * `transcript().conversation?.messages` with zero prefix copying.
	 */
	messages?: () => readonly ChatMessage[];
	/** Reads the chat again after a failed read (the store's `refresh`). */
	onRetry?: () => Promise<void> | void;
	/** What a chat without messages shows. */
	empty?: () => JSX.Element;
	/** Draws a prompt's content in its bubble; plain text without it. */
	userBody?: ChatMessageBody<UserChatMessage>;
	/** Draws a whole reply, in place of its texts and work. */
	assistantBody?: ChatMessageBody<AssistantChatMessage>;
	/** Draws each text of a reply between its work; Markdown without it. */
	assistantText?: ChatTextBody;
	/** The Host preferences that fold and time a reply's work; its defaults without them. */
	preferences?: () => ChatWorkPreferences | undefined;
	/** Forks the session at an assistant message; absent where forking is off. */
	onForkAssistant?: (messageId: string) => void;
	/** Whether the current chat allows forking at assistant replies. */
	canForkAssistant?: () => boolean;
	/** The assistant message a fork is running for. */
	forkingMessageId?: () => string | null;
	/** A turn in flight or a pending read disables forking. */
	forkDisabled?: () => boolean;
	/** Under the last message, scrolling with the messages. */
	footer?: ListSlot;
	/**
	 * The first and last messages on screen (the store's `loadRange`, which
	 * reads the pages of history holding them).
	 */
	onVisibleRangeChange?: (startIndex: number, endIndex: number) => void;
	isPlaceholderFailed?: (index: number) => boolean;
	onRetryPlaceholder?: (index: number) => void;
}

const noMessages: readonly ChatMessage[] = [];
/** Wait briefly before showing the skeleton so fast local switches do not flash. */
const SKELETON_DELAY_MS = 150;

/**
 * The messages of the open chat. Each chat gets a list of its own, so one
 * chat's rows and scroll position never show under another.
 */
export function ChatMessageList(props: ChatMessageListProps) {
	const { transcript } = props;
	const rawView = computed(() => {
		const current = transcript();
		const count =
			current.historyPrefix.length +
			(current.conversation?.messages.length ?? 0);
		return chatListView(current, count);
	});
	// Track the session as well as the view to restart the delay on a switch.
	const loadingSession = computed(() =>
		rawView() === "loading" ? transcript().sessionKey : undefined,
	);
	const showLoadingSkeleton = linkedSignal(() => {
		loadingSession();
		return false;
	});
	effect(() => {
		if (loadingSession() === undefined) return;
		const timer = setTimeout(() => {
			showLoadingSkeleton.set(true);
		}, SKELETON_DELAY_MS);
		return () => clearTimeout(timer);
	});
	// Keep showing the outgoing chat's messages during the brief skeleton delay
	// so fast cold switches do not flash a blank pane before the next chat lands.
	const displayed = computed(
		(previous: ChatTranscriptState | undefined): ChatTranscriptState => {
			const current = transcript();
			if (
				rawView() === "loading" &&
				!showLoadingSkeleton() &&
				previous &&
				previous.sessionKey !== current.sessionKey &&
				previous.conversation !== null &&
				previous.historyPrefix.length + previous.conversation.messages.length >
					0
			) {
				return previous;
			}
			return current;
		},
	);
	const holdingPrevious = computed(
		() => displayed().sessionKey !== transcript().sessionKey,
	);
	const sessionKey = computed(() => displayed().sessionKey);
	// Reading anchors only: without one, the list opens at the latest end.
	const positions = new Map<string, { position: ChatScrollPosition | null }>();
	const historyPrefix = computed(() => displayed().historyPrefix);
	const liveMessages = computed(
		() => displayed().conversation?.messages ?? noMessages,
	);
	const waitingForReply = computed(() => displayed().waitingForReply === true);
	const preferences = computed(
		() => props.preferences?.() ?? defaultChatWorkPreferences,
	);
	const compactOutput = computed(() => preferences().compactOutput === true);
	const waitingClockStartedAtMs = computed(() => {
		if (preferences().showWorkDuration === false) return undefined;
		const state = displayed();
		return (
			state.conversation?.active?.workClockStartedAtMs ??
			state.waitingClockStartedAtMs
		);
	});
	const renderWaitingReply = () => {
		if (!waitingForReply()) return null;
		const enterMotion = reduceMotion()
			? null
			: createMotion({
					initial: { opacity: 0, translateY: 6 },
					enter: {
						keyframes: { opacity: [0, 1], translateY: [6, 0] },
						duration: MOTION.duration.calm,
						easing: MOTION.easing.springOutTuple,
					},
				});
		if (enterMotion) cleanup(() => enterMotion.stop());
		const status = (
			<ChatAgentActivityIndicator
				testID="chat-reply-streaming"
				label={() => t("chat.waitingResponse")}
			/>
		);
		if (!compactOutput()) {
			return (
				<ConversationColumn
					class="flex-row flex-wrap items-center gap-2 py-3"
					style={enterMotion?.style}
				>
					{status}
				</ConversationColumn>
			);
		}
		return (
			<ConversationColumn class="py-3" style={enterMotion?.style}>
				{() =>
					waitingClockStartedAtMs() === undefined ? null : (
						<View class="mt-0.5 mb-0.5 w-full">
							<ChatCompactWorkHeader
								message={() => ({
									streaming: true,
									workClockStartedAtMs: waitingClockStartedAtMs(),
								})}
								activities={() => []}
								preferences={preferences}
							/>
							<View
								testID="chat-compact-header-divider"
								class="mt-0.5 h-px bg-border/60"
								accessible={false}
								accessibilityElementsHidden
							/>
						</View>
					)
				}
				<View class="mt-1 min-h-6 justify-center">{status}</View>
			</ConversationColumn>
		);
	};
	// What the user opened and closed in each chat, kept while the app runs.
	const expansions = new Map<string, ChatExpansion>();
	const expansionFor = () => {
		const key = untracked(sessionKey) ?? "";
		let expansion = expansions.get(key);
		if (!expansion) {
			expansion = new ChatExpansion();
			expansions.set(key, expansion);
		}
		return expansion;
	};
	const entranceTracker = createChatMessageEntranceTracker();
	const syncEntrance = () => {
		const current = displayed();
		const explicit = props.messages?.();
		const live = explicit ?? current.conversation?.messages ?? noMessages;
		const historyPrefixLength = explicit ? 0 : current.historyPrefix.length;
		const submission = props.lastSubmission?.();
		entranceTracker.sync({
			sessionKey: current.sessionKey,
			ready: current.status === "ready",
			replayRevision: current.replayRevision,
			totalCount: historyPrefixLength + live.length,
			historyPrefixLength,
			liveMessages: live,
			lastSubmission:
				submission?.sessionKey === current.sessionKey ? submission : null,
		});
	};
	const consumeEntrance = (index: number, kind: ChatMessageEntranceKind) => {
		untracked(syncEntrance);
		return entranceTracker.consumeByIndex(index, kind);
	};
	const view = computed(() => {
		syncEntrance();
		const current = displayed();
		const count =
			current.historyPrefix.length +
			(current.conversation?.messages.length ?? 0);
		return chatListView(current, count);
	});
	// Remember when the loading skeleton was actually rendered so we only fade
	// incoming content in when leaving the skeleton, keeping fast switches instant.
	let wasShowingSkeleton = false;
	return (
		<View
			testID="chat-message-list"
			class="min-h-0 min-w-0 flex-1"
			style={{ pointerEvents: holdingPrevious() ? "none" : "auto" }}
		>
			{() => {
				switch (view()) {
					case "closed":
						wasShowingSkeleton = false;
						return null;
					case "loading": {
						const showing = showLoadingSkeleton();
						wasShowingSkeleton = showing;
						return showing ? <ChatHistorySkeleton /> : null;
					}
					case "failed":
						wasShowingSkeleton = false;
						return (
							<ChatLoadFailure
								message={() => displayed().message}
								onRetry={props.onRetry}
							/>
						);
					case "waiting":
						wasShowingSkeleton = false;
						return <ChatTurnWaiting onRefresh={props.onRetry} />;
					case "empty": {
						const fadeIn = wasShowingSkeleton;
						wasShowingSkeleton = false;
						const emptyMotion =
							fadeIn && !reduceMotion()
								? createMotion({
										initial: { opacity: 0 },
										enter: {
											keyframes: { opacity: [0, 1] },
											duration: MOTION.duration.view,
											easing: MOTION.easing.standardTuple,
										},
									})
								: null;
						if (emptyMotion) cleanup(() => emptyMotion.stop());
						return (
							<View
								testID="chat-empty"
								class="min-h-0 flex-1 items-center justify-center p-6"
								style={emptyMotion?.style}
							>
								{props.empty?.()}
							</View>
						);
					}
					case "messages": {
						const fadeIn = wasShowingSkeleton;
						wasShowingSkeleton = false;
						const key = sessionKey();
						const openingHistory = untracked(
							() => !waitingForReply() && !displayed().conversation?.active,
						);
						const previous = key === null ? undefined : positions.get(key);
						// A late desktop measurement can save after a switch, but not
						// once this chat has reopened with a new reading position.
						const reading = {
							position: previous?.position ?? null,
						};
						if (key !== null) positions.set(key, reading);
						return (
							<ChatMessages
								messages={props.messages}
								historyPrefix={historyPrefix}
								liveMessages={props.messages ? undefined : liveMessages}
								lastSubmission={() => {
									const submission = props.lastSubmission?.();
									return submission?.sessionKey === key
										? submission
										: undefined;
								}}
								userBody={props.userBody}
								assistantBody={props.assistantBody}
								assistantText={props.assistantText}
								consumeEntrance={consumeEntrance}
								expansion={expansionFor()}
								preferences={props.preferences}
								onForkAssistant={props.onForkAssistant}
								canForkAssistant={props.canForkAssistant}
								forkingMessageId={props.forkingMessageId}
								forkDisabled={props.forkDisabled}
								footer={() => (
									<View>
										{renderWaitingReply}
										{props.footer}
									</View>
								)}
								onVisibleRangeChange={
									props.onVisibleRangeChange
										? (start, end) => {
												if (untracked(holdingPrevious)) return;
												props.onVisibleRangeChange?.(start, end);
											}
										: undefined
								}
								isPlaceholderFailed={props.isPlaceholderFailed}
								onRetryPlaceholder={
									props.onRetryPlaceholder
										? (index) => {
												if (untracked(holdingPrevious)) return;
												props.onRetryPlaceholder?.(index);
											}
										: undefined
								}
								restorePosition={reading.position}
								settleInitialScroll={openingHistory}
								fadeIn={fadeIn}
								onScrollPositionChange={(position) => {
									reading.position = position;
								}}
							/>
						);
					}
				}
			}}
			{() =>
				displayed().abortUnconfirmed ? (
					<ConversationColumn class="shrink-0 py-2">
						<Text class="font-sans text-sm text-destructive">
							{() => t("chat.modelStreamAbortUnconfirmed")}
						</Text>
					</ConversationColumn>
				) : null
			}
		</View>
	);
}
