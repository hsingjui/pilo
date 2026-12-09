import type { ChatMessage } from "./conversation-types.ts";

export type ChatMessageEntranceKind = "user" | "assistant";

export interface ChatMessageEntrance {
	readonly kind: ChatMessageEntranceKind;
	/** Delay slightly when an assistant placeholder follows a user bubble in the same turn. */
	readonly staggered: boolean;
}

export interface ChatMessageEntranceSnapshot {
	sessionKey: string | null;
	/** True when the transcript is settled/ready (not closed, loading, failed, or not_loaded). */
	ready: boolean;
	/** Changes when recovery publishes catch-up rows. */
	replayRevision?: number;
	/**
	 * Positional message count across `historyPrefix.length + liveMessages.length`.
	 * Placeholders occupy their real indices, so loading earlier history pages
	 * does not change this count.
	 */
	totalCount: number;
	/** Length of `historyPrefix` (including placeholders). */
	historyPrefixLength: number;
	/** Tail messages after `historyPrefix`. */
	liveMessages: readonly ChatMessage[];
	/** Changes identity when the local composer submits a message for this session. */
	lastSubmission?: object | null;
}

interface PendingTicket extends ChatMessageEntrance {
	readonly index: number;
	readonly id: string;
	readonly expiresAt: number;
}

/**
 * Maximum tail messages added in a single live step that still count as a
 * conversational turn (e.g. user + pending assistant) rather than a bulk
 * history sync or reconnect catch-up.
 */
const MAX_LIVE_ENTRANCE_BURST = 3;

/**
 * Unconsumed tickets expire quickly so rows appended while the user is scrolled
 * far up in history do not unexpectedly animate minutes later when scrolled down.
 */
export const CHAT_MESSAGE_ENTRANCE_TTL_MS = 600;

export interface ChatMessageEntranceTracker {
	sync(snapshot: ChatMessageEntranceSnapshot, nowMs?: number): void;
	/** Desktop (`List` recycled cells keyed by positional row index): consume once. */
	consumeByIndex(
		index: number,
		expectedKind?: ChatMessageEntranceKind,
		nowMs?: number,
	): ChatMessageEntrance | null;
	/** WebUI (`Virtualizer` rows keyed by `message.id`): non-destructive render peek. */
	peekById(
		id: string,
		expectedKind?: ChatMessageEntranceKind,
		nowMs?: number,
	): ChatMessageEntrance | null;
	/** WebUI: mark an entrance ticket consumed once its animation commits. */
	consumeById(id: string): void;
	reset(): void;
}

/**
 * Decides which newly appended chat messages should play an entrance animation.
 *
 * Guarantees:
 * - Opening, switching, reloading, or rereading a session never animates.
 * - Loading earlier history pages (replacing placeholders) never animates.
 * - Sending the first message in an empty draft chat DOES animate.
 * - Sending a follow-up / new message in an active chat DOES animate (with the
 *   pending assistant row gently staggered right after the user bubble).
 * - Each entrance ticket is one-shot and expires so virtualized cell recycling
 *   and scrolling up/down never replay animations.
 */
export function createChatMessageEntranceTracker(options?: {
	ttlMs?: number;
}): ChatMessageEntranceTracker {
	const ttlMs = options?.ttlMs ?? CHAT_MESSAGE_ENTRANCE_TTL_MS;
	let prevSessionKey: string | null | undefined;
	let prevReady = false;
	let prevReplayRevision: number | undefined;
	let prevTotalCount = 0;
	let lastSeenSubmission: object | null = null;
	const byIndex = new Map<number, PendingTicket>();
	const byId = new Map<string, PendingTicket>();

	const clearTickets = () => {
		byIndex.clear();
		byId.clear();
	};

	const removeTicket = (ticket: PendingTicket) => {
		if (byIndex.get(ticket.index) === ticket) {
			byIndex.delete(ticket.index);
		}
		if (byId.get(ticket.id) === ticket) {
			byId.delete(ticket.id);
		}
	};

	const pruneExpired = (nowMs: number) => {
		for (const ticket of byIndex.values()) {
			if (nowMs > ticket.expiresAt) {
				removeTicket(ticket);
			}
		}
	};

	const registerRange = (
		startIndex: number,
		endIndex: number,
		snapshot: ChatMessageEntranceSnapshot,
		nowMs: number,
	) => {
		let batchHasUser = false;
		const batch: Array<{
			index: number;
			id: string;
			kind: ChatMessageEntranceKind;
		}> = [];

		for (let index = startIndex; index < endIndex; index += 1) {
			const liveIndex = index - snapshot.historyPrefixLength;
			if (liveIndex < 0 || liveIndex >= snapshot.liveMessages.length) continue;
			const message = snapshot.liveMessages[liveIndex];
			if (!message || message.historyPlaceholder === true) continue;
			if (message.role === "user") {
				batchHasUser = true;
				batch.push({ index, id: message.id, kind: "user" });
			} else if (message.role === "assistant") {
				batch.push({ index, id: message.id, kind: "assistant" });
			}
		}

		const expiresAt = nowMs + ttlMs;
		for (const item of batch) {
			const existingByIndex = byIndex.get(item.index);
			if (existingByIndex) removeTicket(existingByIndex);
			const existingById = byId.get(item.id);
			if (existingById) removeTicket(existingById);

			const ticket: PendingTicket = {
				index: item.index,
				id: item.id,
				kind: item.kind,
				staggered: item.kind === "assistant" && batchHasUser,
				expiresAt,
			};
			byIndex.set(ticket.index, ticket);
			byId.set(ticket.id, ticket);
		}
	};

	return {
		sync(snapshot, nowMs = Date.now()) {
			pruneExpired(nowMs);

			const isNewSubmission =
				snapshot.lastSubmission != null &&
				snapshot.lastSubmission !== lastSeenSubmission;
			if (isNewSubmission) {
				lastSeenSubmission = snapshot.lastSubmission ?? null;
			}

			const sessionChanged = snapshot.sessionKey !== prevSessionKey;
			const replayed =
				snapshot.replayRevision !== undefined &&
				snapshot.replayRevision !== prevReplayRevision;
			prevReplayRevision = snapshot.replayRevision;
			if (sessionChanged || replayed) {
				clearTickets();
				prevSessionKey = snapshot.sessionKey;
				prevReady = snapshot.ready;
				prevTotalCount = snapshot.ready ? snapshot.totalCount : 0;
				if (
					!replayed &&
					isNewSubmission &&
					snapshot.ready &&
					snapshot.totalCount > 0 &&
					snapshot.totalCount <= MAX_LIVE_ENTRANCE_BURST
				) {
					registerRange(0, snapshot.totalCount, snapshot, nowMs);
				}
				return;
			}

			if (!snapshot.ready) {
				clearTickets();
				prevReady = false;
				prevTotalCount = 0;
				return;
			}

			if (!prevReady) {
				prevReady = true;
				prevTotalCount = snapshot.totalCount;
				if (
					isNewSubmission &&
					snapshot.totalCount > 0 &&
					snapshot.totalCount <= MAX_LIVE_ENTRANCE_BURST
				) {
					registerRange(0, snapshot.totalCount, snapshot, nowMs);
				}
				return;
			}

			const previousCount = prevTotalCount;
			prevTotalCount = snapshot.totalCount;

			if (snapshot.totalCount < previousCount) {
				for (const ticket of byIndex.values()) {
					if (ticket.index >= snapshot.totalCount) {
						removeTicket(ticket);
					}
				}
				return;
			}

			const delta = snapshot.totalCount - previousCount;
			if (delta === 0 || delta > MAX_LIVE_ENTRANCE_BURST) {
				return;
			}

			registerRange(previousCount, snapshot.totalCount, snapshot, nowMs);
		},

		consumeByIndex(index, expectedKind, nowMs = Date.now()) {
			const ticket = byIndex.get(index);
			if (!ticket) return null;
			if (expectedKind && ticket.kind !== expectedKind) return null;
			removeTicket(ticket);
			if (nowMs > ticket.expiresAt) return null;
			return { kind: ticket.kind, staggered: ticket.staggered };
		},

		peekById(id, expectedKind, nowMs = Date.now()) {
			const ticket = byId.get(id);
			if (!ticket) return null;
			if (nowMs > ticket.expiresAt) {
				removeTicket(ticket);
				return null;
			}
			if (expectedKind && ticket.kind !== expectedKind) return null;
			return { kind: ticket.kind, staggered: ticket.staggered };
		},

		consumeById(id) {
			const ticket = byId.get(id);
			if (ticket) removeTicket(ticket);
		},

		reset() {
			clearTickets();
			prevSessionKey = undefined;
			prevReady = false;
			prevReplayRevision = undefined;
			prevTotalCount = 0;
			lastSeenSubmission = null;
		},
	};
}
