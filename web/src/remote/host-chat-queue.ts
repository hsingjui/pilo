import { signal } from "@pilo-reactive";

import type { HostClient } from "@shared/api/host-client";
import type {
	ChatInterruptResult,
	ChatQueueEntry,
	ChatQueueKind,
	ChatQueueSubmission,
	SessionPatch,
} from "@shared/api/host-methods";
import type { SessionStreamMessage } from "@shared/api/host-transport";
import { userErrorMessage } from "@shared/app-error";
import { retainChatFiles } from "@shared/chat/chat-file-lifecycle";
import {
	createChatSubmission,
	type ChatImageAttachment,
	type ChatSubmission,
} from "@shared/chat/chat-submission";
import { t as sharedTranslate } from "@shared/i18n/translate";
import { randomId } from "@shared/random-id";

export function formatPendingQueueHeader(
	count: number,
	translate: typeof sharedTranslate = sharedTranslate,
): string {
	return translate("chat.pendingMessageCount", { count });
}

export function formatPendingQueueError(
	error: string | null | undefined,
	translate: typeof sharedTranslate = sharedTranslate,
): string {
	const trimmed = error?.trim();
	if (!trimmed) return translate("common.unknownError");
	return userErrorMessage(trimmed);
}

export type HostQueueClient = Pick<
	HostClient,
	| "enqueueChatQueue"
	| "updateChatQueue"
	| "removeChatQueue"
	| "clearChatQueue"
	| "resendChatQueue"
	| "getChatQueue"
	| "syncSession"
	| "subscribeSession"
> &
	Partial<
		Pick<HostClient, "capabilities" | "sendChatCommand" | "interruptChat">
	>;

export type HostQueueTarget = {
	sessionKey: string;
	projectId: string;
	sessionPath?: string;
};

export interface HostQueueDraftRestorer {
	restoreQueuedDraft(
		target: HostQueueTarget,
		submissions: readonly ChatSubmission[],
	): void;
}

type QueuePreview = {
	entry: ChatQueueEntry;
	observed: boolean;
	acceptedVersion?: number;
};

type SessionQueueState = {
	version: number;
	entries: ChatQueueEntry[];
	previews: Map<string, QueuePreview>;
	inFlight: number;
};

function isQueueEntries(value: unknown): value is ChatQueueEntry[] {
	return (
		Array.isArray(value) &&
		value.every(
			(item) =>
				typeof item === "object" &&
				item !== null &&
				typeof (item as ChatQueueEntry).id === "string" &&
				typeof (item as ChatQueueEntry).kind === "string" &&
				typeof (item as ChatQueueEntry).submission === "object" &&
				(item as ChatQueueEntry).submission !== null,
		)
	);
}

function extractQueueEntries(body: unknown): ChatQueueEntry[] | null {
	if (typeof body !== "object" || body === null) return null;
	const entries = (body as { entries?: unknown }).entries;
	return isQueueEntries(entries) ? entries : null;
}

function toWireSubmission(submission: ChatSubmission): ChatQueueSubmission {
	return {
		text: submission.text,
		...(submission.images.length > 0 ? { images: submission.images } : {}),
		...(submission.message !== undefined
			? { message: submission.message }
			: {}),
	};
}

/**
 * Thin Host-backed chat queue store consuming L2-1 `chat.queue.*` RPCs and
 * per-session `session.subscribe` / `session.patch` / `session.snapshot`
 * updates. `unconfirmed` entries are surfaced to the UI for explicit manual
 * resend and are never resent automatically.
 */
export class HostChatQueueStore {
	private readonly client: HostQueueClient;
	private readonly sessions = new Map<string, SessionQueueState>();
	private readonly subscriptions = new Map<string, () => void>();
	private readonly syncing = new Set<string>();
	private readonly tick = signal(0);
	readonly revision = this.tick;
	private disposed = false;

	constructor(client: HostQueueClient) {
		this.client = client;
	}

	private bump(): void {
		this.tick.update((v) => v + 1);
	}

	private ensureSession(sessionKey: string): SessionQueueState {
		let state = this.sessions.get(sessionKey);
		if (!state) {
			state = { version: 0, entries: [], previews: new Map(), inFlight: 0 };
			this.sessions.set(sessionKey, state);
		}
		return state;
	}

	private replaceEntries(
		state: SessionQueueState,
		entries: ChatQueueEntry[],
	): void {
		state.entries = entries;
		for (const [id, preview] of state.previews) {
			if (
				preview.acceptedVersion !== undefined &&
				state.version >= preview.acceptedVersion
			) {
				state.previews.delete(id);
			} else if (
				!preview.observed &&
				entries.some((entry) => entry.submission.clientRequestId === id)
			) {
				// Remember the match even if Pi consumes the entry before HTTP returns.
				preview.observed = true;
			}
		}
	}

	/** Subscribes to live session patches for `sessionKey` and fetches current queue. */
	watchSession(sessionKey: string): () => void {
		if (this.disposed || !sessionKey) return () => undefined;
		if (this.subscriptions.has(sessionKey)) {
			return () => this.unwatchSession(sessionKey);
		}
		const state = this.ensureSession(sessionKey);
		const unsubscribe = this.client.subscribeSession(
			sessionKey,
			state.version,
			(message) => this.handleStreamMessage(message),
		);
		this.subscriptions.set(sessionKey, unsubscribe);
		void this.refreshSession(sessionKey);
		return () => this.unwatchSession(sessionKey);
	}

	unwatchSession(sessionKey: string): void {
		const unsubscribe = this.subscriptions.get(sessionKey);
		if (!unsubscribe) return;
		this.subscriptions.delete(sessionKey);
		unsubscribe();
	}

	async refreshSession(sessionKey: string): Promise<void> {
		if (this.disposed || !sessionKey) return;
		try {
			const result = await this.client.getChatQueue(sessionKey);
			if (this.disposed) return;
			const state = this.ensureSession(sessionKey);
			if (result.version >= state.version) {
				state.version = result.version;
				this.replaceEntries(state, result.entries);
				this.bump();
			}
		} catch {
			// Subscription catch-up or next user action will resync.
		}
	}

	private handleStreamMessage(message: SessionStreamMessage): void {
		if (this.disposed) return;
		if (message.type === "session.error") {
			void this.resyncSession(message.sessionKey);
			return;
		}
		const state = this.ensureSession(message.sessionKey);
		if (message.type === "session.snapshot") {
			state.version = message.version;
			this.replaceEntries(
				state,
				extractQueueEntries(message.state.queue) ?? [],
			);
			this.bump();
			return;
		}
		this.applyPatch(state, message);
	}

	private applyPatch(state: SessionQueueState, patch: SessionPatch): void {
		if (patch.version <= state.version) return;
		if (patch.truncated || patch.version > state.version + 1) {
			void this.resyncSession(patch.sessionKey);
			return;
		}
		state.version = patch.version;
		if (patch.kind === "queue") {
			const entries = extractQueueEntries(patch.body);
			if (entries) {
				this.replaceEntries(state, entries);
				this.bump();
			}
		}
	}

	async resyncSession(sessionKey: string): Promise<void> {
		if (this.disposed || this.syncing.has(sessionKey)) return;
		this.syncing.add(sessionKey);
		try {
			const state = this.ensureSession(sessionKey);
			const result = await this.client.syncSession(sessionKey, state.version);
			if (this.disposed) return;
			if (result.type === "session.snapshot") {
				state.version = result.snapshot.version;
				this.replaceEntries(
					state,
					extractQueueEntries(result.snapshot.state.queue) ?? [],
				);
				this.bump();
				return;
			}
			for (const patch of result.patches) {
				if (patch.version <= state.version) continue;
				state.version = patch.version;
				if (patch.kind === "queue") {
					const entries = extractQueueEntries(patch.body);
					if (entries) this.replaceEntries(state, entries);
				}
			}
			this.bump();
		} catch {
			// Leave last known entries intact until next reconnect or user action.
		} finally {
			this.syncing.delete(sessionKey);
		}
	}

	entries(sessionKey: string): ChatQueueEntry[] {
		this.tick();
		const state = this.sessions.get(sessionKey);
		if (!state) return [];
		if (state.previews.size === 0) return state.entries;
		const entries = [...state.entries];
		for (const { entry, observed } of state.previews.values()) {
			if (observed) continue;
			const position =
				entry.kind === "steer"
					? entries.findIndex((item) => item.kind === "follow_up")
					: -1;
			if (position === -1) entries.push(entry);
			else entries.splice(position, 0, entry);
		}
		return entries;
	}

	previewEnqueue(
		sessionKey: string,
		kind: ChatQueueKind,
		submission: ChatSubmission,
		clientRequestId: string,
	): () => void {
		if (this.client.capabilities?.chatQueueRequestIdEcho !== true) {
			return () => {};
		}
		const state = this.ensureSession(sessionKey);
		const preview: QueuePreview = {
			entry: {
				id: clientRequestId,
				kind,
				submission: { ...toWireSubmission(submission), clientRequestId },
				owner: "", // No Host ID yet; the queue panel disables row actions.
				state: { type: "pending" },
				createdAtMs: Date.now(),
			},
			observed: false,
		};
		state.previews.set(clientRequestId, preview);
		this.bump();
		return () => {
			if (
				preview.acceptedVersion === undefined &&
				state.previews.delete(clientRequestId)
			) {
				this.bump();
			}
		};
	}

	busy(sessionKey: string): boolean {
		this.tick();
		const state = this.sessions.get(sessionKey);
		return (state?.inFlight ?? 0) > 0;
	}

	async enqueue(
		target: HostQueueTarget,
		kind: ChatQueueKind,
		submission: ChatSubmission,
		canDispatch?: () => boolean,
		beforeSend?: (canContinue: () => boolean) => Promise<boolean>,
		clientRequestId = randomId(),
	): Promise<"queued" | "cancelled"> {
		if (beforeSend) {
			const ok = await beforeSend(() => canDispatch?.() ?? true);
			if (!ok) return "cancelled";
		}
		if (canDispatch && !canDispatch()) return "cancelled";

		const state = this.ensureSession(target.sessionKey);
		const preview = state.previews.get(clientRequestId);
		state.inFlight += 1;
		this.bump();
		try {
			const receipt = await this.client
				.enqueueChatQueue(
					target.sessionKey,
					kind,
					preview?.entry.submission ?? toWireSubmission(submission),
					clientRequestId,
				)
				.catch((error: unknown) => {
					if (!preview?.observed) throw error;
				});
			retainChatFiles(submission.text);
			if (receipt && receipt.version > state.version) {
				if (preview && !preview.observed)
					preview.acceptedVersion = receipt.version;
				void this.refreshSession(target.sessionKey);
			}
			return "queued";
		} finally {
			state.inFlight = Math.max(0, state.inFlight - 1);
			this.bump();
		}
	}

	async update(
		sessionKey: string,
		entryId: string,
		submission: ChatQueueSubmission,
	): Promise<void> {
		const receipt = await this.client.updateChatQueue(
			sessionKey,
			entryId,
			submission,
		);
		const state = this.ensureSession(sessionKey);
		if (receipt.version > state.version) {
			void this.refreshSession(sessionKey);
		}
	}

	async remove(sessionKey: string, entryId: string): Promise<void> {
		const receipt = await this.client.removeChatQueue(sessionKey, entryId);
		const state = this.ensureSession(sessionKey);
		if (receipt.version > state.version) {
			void this.refreshSession(sessionKey);
		}
	}

	async clear(sessionKey: string): Promise<void> {
		const receipt = await this.client.clearChatQueue(sessionKey);
		const state = this.ensureSession(sessionKey);
		if (receipt.version > state.version) {
			void this.refreshSession(sessionKey);
		}
	}

	/** Explicit user-initiated resend for an `unconfirmed` or `failed` entry. */
	async resend(sessionKey: string, entryId: string): Promise<void> {
		const receipt = await this.client.resendChatQueue(sessionKey, entryId);
		const state = this.ensureSession(sessionKey);
		if (receipt.version > state.version) {
			void this.refreshSession(sessionKey);
		}
	}

	async clearForStop(
		target: HostQueueTarget,
		restorer: HostQueueDraftRestorer,
		interrupt?: () => Promise<ChatInterruptResult>,
	): Promise<ChatQueueSubmission | undefined> {
		const result = interrupt ? await interrupt() : undefined;
		const restored = result?.restored;
		if (restored && restored.length > 0) {
			restorer.restoreQueuedDraft(
				target,
				restored.map((item) =>
					createChatSubmission(
						item.text,
						Array.isArray(item.images)
							? (item.images as ChatImageAttachment[])
							: [],
						item.message,
					),
				),
			);
		}
		void this.refreshSession(target.sessionKey);
		if (result?.error) throw new Error(result.error);
		return result?.selected;
	}

	dispose(): void {
		this.disposed = true;
		for (const unsubscribe of this.subscriptions.values()) {
			unsubscribe();
		}
		this.subscriptions.clear();
		this.sessions.clear();
	}
}
