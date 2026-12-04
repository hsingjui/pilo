import { alignHistoryMessages } from "@shared/chat/chat-history-window-model";
import type { PiloRuntimeEvent } from "@shared/api/pi-runtime-types";
import type { SessionHistory } from "@shared/api/sessions-types";
import { setActiveTurnStartedAt } from "@shared/chat/conversation-reducer";
import {
	coalesceConversationActions,
	reduceConversationActions,
	replayConversationEvents,
} from "@shared/chat/conversation-replay";
import { toConversationAction } from "@shared/chat/conversation-runtime-adapter";
import type {
	ConversationAction,
	ConversationReducerContext,
	ConversationState,
} from "@shared/chat/conversation-types";
import type {
	ChatTranscriptSnapshot,
	TranscriptTurn,
} from "@shared/api/host-methods";
import { createConversationState } from "@shared/chat/conversation-reducer";

export function applyChatEvents(
	conversation: ConversationState,
	events: readonly PiloRuntimeEvent[],
	context: ConversationReducerContext,
	images?: TranscriptTurn["userImages"],
	firstUserIndex = 0,
	timestampMs?: number,
): ConversationState {
	let userIndex = firstUserIndex;
	const actions: ConversationAction[] = [];
	for (const raw of events) {
		const event = timestampMs === undefined ? raw : { ...raw, timestampMs };
		const action = toConversationAction(event);
		if (!action) continue;
		if (action.type === "user_message_start") {
			const userImages = images?.find((item) => item.userIndex === userIndex);
			userIndex += 1;
			if (userImages)
				action.images = userImages.images.map((image) => ({
					...image,
					source: "live",
				}));
		}
		actions.push(action);
	}
	return actions.length === 0
		? conversation
		: reduceConversationActions(
				conversation,
				coalesceConversationActions(actions),
				context,
			);
}

/**
 * The conversation of a window of saved history. When the window came with
 * the session's message index, each message takes the id of its index
 * entry, which is the id its placeholder has while it is not loaded.
 */
export function conversationFromHistory(
	history: SessionHistory,
	context: ConversationReducerContext,
): ConversationState {
	const conversation = replayConversationEvents(history.events, context);
	const { messageIndex, windowStartMessage } = history;
	return messageIndex && windowStartMessage !== undefined
		? alignHistoryMessages(conversation, messageIndex, windowStartMessage)
		: conversation;
}

export function conversationFromCompletedTurns(
	turns: NonNullable<ChatTranscriptSnapshot["completedTurns"]>,
	context: ConversationReducerContext,
): ConversationState {
	let conversation = createConversationState();
	for (const turn of turns) {
		conversation = applyChatEvents(
			conversation,
			turn.events.slice(0, -1),
			context,
			turn.userImages,
		);
		conversation = applyTurnTiming(conversation, context, turn.startedAtMs);
		conversation = applyChatEvents(
			conversation,
			turn.events.slice(-1),
			context,
			undefined,
			0,
			turn.endedAtMs,
		);
	}
	return conversation;
}

export function applyTurnTiming(
	conversation: ConversationState,
	context: ConversationReducerContext,
	startedAtMs?: number | null,
	elapsedMs?: number | null,
) {
	return setActiveTurnStartedAt(
		conversation,
		context,
		startedAtMs ?? undefined,
		elapsedMs == null ? undefined : performance.now() - elapsedMs,
	);
}
