import { signal } from "@pilo-reactive";

import type { ChatInterruptResult } from "@shared/api/host-methods";
import type { PiloClientEvent, PiloQueueUpdate } from "@shared/api/pilo-client";
import type { PiPromptResult } from "@shared/api/pi-runtime-types";
import { userErrorMessage } from "@shared/app-error";
import { retainChatFiles } from "@shared/chat/chat-file-lifecycle";
import {
	chatSubmissionMessage,
	chatSubmissionRpcFields,
	createChatSubmission,
	type ChatSubmission,
} from "@shared/chat/chat-submission";
import { randomId } from "@shared/random-id";
import {
	requestPiRpcOutcome,
	requestPiRpcReply,
	type PiCommandClient,
} from "../client/chat-rpc";
import type {
	ComposerQueue,
	ComposerQueueEnqueueResult,
	ComposerQueueKind,
	ComposerStore,
	ComposerTarget,
} from "../composer/composer-store";
import { t } from "../shell/i18n";

type LocalQueuedMessage = {
	id: number;
	kind: ComposerQueueKind;
	submission: ChatSubmission;
	/** True while the enqueue RPC is awaiting Pi's reply. */
	inFlight: boolean;
	/** True once a `queue_update` from Pi has observed this entry. */
	observedByPi: boolean;
	dispatch?: {
		sent: boolean;
		observedByPi?: boolean;
		recovered?: Promise<boolean>;
	};
	hideUntilObserved?: boolean;
};

type PiQueue = Pick<PiloQueueUpdate, "steering" | "followUp">;

export type RetainedQueueEntry = Pick<
	LocalQueuedMessage,
	"kind" | "submission"
>;

export type ChatQueuePersistence = {
	owner: string;
	read(): Iterable<[string, RetainedQueueEntry[]]>;
	write(sessionKey: string, entries: RetainedQueueEntry[]): void;
};

type SessionQueue = {
	observed: PiQueue | null;
	local: LocalQueuedMessage[];
};

export type QueuedMessageItem = {
	/** Stable rendering key for `<Each>`. */
	key: string;
	/** Local entry id (> 0) when queued by this client; `null` when observed from another client. */
	id: number | null;
	kind: ComposerQueueKind;
	submission: ChatSubmission;
	/** True while the enqueue RPC has not yet been acknowledged. */
	inFlight: boolean;
};

const queueKinds = ["steer", "follow_up"] as const;

function messagesFor(queue: PiQueue, kind: ComposerQueueKind) {
	return kind === "steer" ? queue.steering : queue.followUp;
}

/** Pi reports text only. Match from the tail because Pi takes items in FIFO order. */
function matchQueue(queue: PiQueue, local: readonly LocalQueuedMessage[]) {
	return queueKinds.flatMap((kind) => {
		const candidates = local.filter(
			(entry) => entry.kind === kind && entry.dispatch?.sent !== false,
		);
		return [...messagesFor(queue, kind)]
			.reverse()
			.map((text) => {
				const index = candidates.findLastIndex(
					(entry) => chatSubmissionMessage(entry.submission) === text,
				);
				return {
					kind,
					text,
					entry: index < 0 ? undefined : candidates.splice(index, 1)[0],
				};
			})
			.reverse();
	});
}

function sortByQueueKind<T extends { kind: ComposerQueueKind }>(
	items: T[],
): T[] {
	return [
		...items.filter((item) => item.kind === "steer"),
		...items.filter((item) => item.kind === "follow_up"),
	];
}

/**
 * Tracks queued `steer` and `follow_up` messages per session for both the
 * desktop app and the Remote WebUI, supporting retrieve-to-edit, interrupt-and-
 * send-now, and queue preservation across stop/send-now transitions.
 */
export class ChatQueueStore implements ComposerQueue {
	private sequence = 0;
	readonly queueOwner: string;
	private snapshotSequence = -1;
	private readonly sessions = new Map<string, SessionQueue>();
	private readonly sendChains = new Map<string, Promise<void>>();
	private readonly stopEpochs = new Map<string, number>();
	private readonly revision = signal(0);
	private readonly changing = signal<ReadonlyMap<string, { stopped: boolean }>>(
		new Map(),
	);

	constructor(
		private readonly client: PiCommandClient,
		private readonly persistence?: ChatQueuePersistence,
	) {
		this.queueOwner = persistence?.owner ?? randomId();
		for (const [key, entries] of persistence?.read() ?? []) {
			this.sessions.set(key, {
				observed: null,
				// Restored submissions are hidden until a Host snapshot confirms them.
				local: entries.map((entry) => ({
					...entry,
					id: ++this.sequence,
					inFlight: false,
					observedByPi: true,
				})),
			});
		}
	}

	busy(sessionKey: string) {
		return this.changing().has(sessionKey);
	}

	items(sessionKey: string | null): QueuedMessageItem[] {
		this.revision();
		const state =
			sessionKey === null ? undefined : this.sessions.get(sessionKey);
		if (!state) return [];

		const result: QueuedMessageItem[] = [];
		const matchedIds = new Set<number>();

		if (state.observed) {
			const matched = matchQueue(state.observed, state.local);
			let remoteIndex = 0;
			for (const { kind, text, entry } of matched) {
				if (entry) {
					matchedIds.add(entry.id);
					result.push({
						key: `local:${entry.id}`,
						id: entry.id,
						kind: entry.kind,
						submission: entry.submission,
						inFlight: entry.inFlight,
					});
				} else {
					result.push({
						key: `remote:${kind}:${remoteIndex++}`,
						id: null,
						kind,
						submission: createChatSubmission(text),
						inFlight: false,
					});
				}
			}
		}

		// Keep optimistic entries visible until Pi's `queue_update` confirms or consumes them.
		for (const entry of state.local) {
			if (matchedIds.has(entry.id)) continue;
			if (entry.hideUntilObserved || (!entry.inFlight && entry.observedByPi))
				continue;
			result.push({
				key: `local:${entry.id}`,
				id: entry.id,
				kind: entry.kind,
				submission: entry.submission,
				inFlight: entry.inFlight,
			});
		}

		return sortByQueueKind(result);
	}

	/**
	 * Whether every queued entry for `sessionKey` is locally owned and settled,
	 * so `clear_queue` + replay cannot drop another client's attachments.
	 */
	canMutate(sessionKey: string | null): boolean {
		if (!sessionKey || this.busy(sessionKey)) return false;
		const list = this.items(sessionKey);
		return (
			list.length > 0 &&
			list.every((item) => item.id !== null && !item.inFlight)
		);
	}

	applySnapshot(sequence: number, queues: readonly PiloQueueUpdate[]) {
		this.snapshotSequence = sequence;
		const absent = new Set(this.sessions.keys());
		for (const queue of queues) {
			if (!queue.sessionKey) continue;
			absent.delete(queue.sessionKey);
			this.observe(queue.sessionKey, queue);
		}
		for (const key of absent) this.observe(key, { steering: [], followUp: [] });
	}

	receive(event: PiloClientEvent) {
		if (!event.sessionKey || event.sequence <= this.snapshotSequence) return;
		if (event.type === "process_state" && event.state !== "running") {
			this.deleteSession(event.sessionKey);
		} else if (event.type === "queue_update") {
			this.observe(event.sessionKey, event);
		}
	}

	private observe(sessionKey: string, observed: PiQueue) {
		const state = this.sessions.get(sessionKey);
		const matched = matchQueue(observed, state?.local ?? []);
		const matchedIds = new Set<number>();
		const nextLocal: LocalQueuedMessage[] = [];
		for (const { entry } of matched) {
			if (!entry) continue;
			matchedIds.add(entry.id);
			// Keep the evidence even after Pi consumes or clears this queue entry.
			if (entry.dispatch) entry.dispatch.observedByPi = true;
			nextLocal.push(
				entry.observedByPi ? entry : { ...entry, observedByPi: true },
			);
		}
		// Preserve entries whose enqueue RPC has not returned yet and has not been seen by Pi.
		for (const entry of state?.local ?? []) {
			if (matchedIds.has(entry.id)) continue;
			if (entry.inFlight && !entry.observedByPi) nextLocal.push(entry);
		}

		if (
			observed.steering.length === 0 &&
			observed.followUp.length === 0 &&
			nextLocal.length === 0
		) {
			this.deleteSession(sessionKey);
			return;
		}

		this.set(sessionKey, {
			observed: {
				steering: [...observed.steering],
				followUp: [...observed.followUp],
			},
			local: nextLocal,
		});
	}

	reset() {
		this.snapshotSequence = -1;
		if (this.sessions.size === 0) return;
		for (const key of this.sessions.keys()) this.persistence?.write(key, []);
		this.sessions.clear();
		this.revision.update((n) => n + 1);
	}

	async enqueue(
		target: ComposerTarget,
		kind: ComposerQueueKind,
		submission: ChatSubmission,
		canDispatch?: () => boolean,
		beforeSend?: (canContinue: () => boolean) => Promise<boolean>,
	): Promise<ComposerQueueEnqueueResult> {
		const dispatch: NonNullable<LocalQueuedMessage["dispatch"]> = {
			sent: false,
		};
		const entry: LocalQueuedMessage = {
			id: ++this.sequence,
			kind,
			submission,
			dispatch,
			inFlight: true,
			observedByPi: false,
		};
		const epoch = this.stopEpochs.get(target.sessionKey) ?? 0;
		const existing = this.sessions.get(target.sessionKey);
		this.set(target.sessionKey, {
			observed: existing?.observed ?? null,
			local: [...(existing?.local ?? []), entry],
		});

		const isCancelled = () =>
			(this.stopEpochs.get(target.sessionKey) ?? 0) !== epoch ||
			(canDispatch !== undefined && !canDispatch());

		const previous =
			this.sendChains.get(target.sessionKey) ?? Promise.resolve();
		const task = previous.then(
			async (): Promise<ComposerQueueEnqueueResult> => {
				if (isCancelled()) {
					this.removeLocal(target.sessionKey, entry.id);
					return "cancelled";
				}
				let result: PiPromptResult | undefined;
				try {
					if (
						beforeSend &&
						(!(await beforeSend(() => !isCancelled())) || isCancelled())
					) {
						this.removeLocal(target.sessionKey, entry.id);
						return "cancelled";
					}
					result = await this.send(
						target,
						kind,
						submission,
						() => {
							dispatch.sent = !isCancelled();
							return dispatch.sent;
						},
						entry,
					);
				} catch (error) {
					this.removeLocal(target.sessionKey, entry.id);
					if (await dispatch.recovered) return "queued";
					if (!dispatch.sent && isCancelled()) return "cancelled";
					throw error;
				}

				if (
					result?.disposition === "handled" ||
					result?.disposition === "started"
				) {
					this.removeLocal(target.sessionKey, entry.id);
					return result.disposition;
				}

				this.finishEnqueue(target.sessionKey, entry.id);
				return "queued";
			},
		);

		const tail = task.then(
			() => undefined,
			() => undefined,
		);
		this.sendChains.set(target.sessionKey, tail);
		void tail.finally(() => {
			if (this.sendChains.get(target.sessionKey) === tail) {
				this.sendChains.delete(target.sessionKey);
			}
		});
		return task;
	}

	/** An idle-looking prompt can still queue behind a turn that has just started. */
	trackPrompt(sessionKey: string, submission: ChatSubmission) {
		const dispatch: NonNullable<LocalQueuedMessage["dispatch"]> = {
			sent: true,
		};
		const entry: LocalQueuedMessage = {
			id: ++this.sequence,
			kind: "follow_up",
			submission,
			dispatch,
			inFlight: true,
			observedByPi: false,
			hideUntilObserved: true,
		};
		const current = this.sessions.get(sessionKey);
		this.set(sessionKey, {
			observed: current?.observed ?? null,
			local: [...(current?.local ?? []), entry],
		});
		return async (outcome?: "queued" | "unconfirmed") => {
			const recovered = dispatch.recovered && (await dispatch.recovered);
			if (
				!recovered &&
				(outcome === "queued" ||
					(outcome === "unconfirmed" && dispatch.observedByPi))
			) {
				this.finishEnqueue(sessionKey, entry.id);
			} else {
				this.removeLocal(sessionKey, entry.id);
			}
			return recovered === true || dispatch.observedByPi === true;
		};
	}

	private finishEnqueue(sessionKey: string, id: number) {
		const current = this.sessions.get(sessionKey);
		const stored = current?.local.find((entry) => entry.id === id);
		if (!current || !stored) return;
		const local = current.local.map((entry) =>
			entry.id === id
				? { ...entry, inFlight: false, hideUntilObserved: false }
				: entry,
		);
		if (current.observed && stored.observedByPi) {
			this.reconcileObserved(sessionKey, current.observed, local);
		} else {
			this.set(sessionKey, { observed: current.observed, local });
		}
	}

	/**
	 * Claims a prompt that Pi queued (`disposition: "queued"`) as locally owned
	 * so it stays editable and reconciled with `queue_update`.
	 */
	adoptQueued(
		sessionKey: string,
		kind: ComposerQueueKind,
		submission: ChatSubmission,
	) {
		const entry: LocalQueuedMessage = {
			id: ++this.sequence,
			kind,
			submission,
			inFlight: false,
			observedByPi: false,
		};
		const current = this.sessions.get(sessionKey);
		const nextLocal = [...(current?.local ?? []), entry];
		if (current?.observed) {
			const matched = matchQueue(current.observed, nextLocal);
			const matchedIds = new Set(
				matched.flatMap(({ entry: item }) => (item ? [item.id] : [])),
			);
			const updatedLocal = nextLocal.map((candidate) =>
				candidate.id === entry.id && matchedIds.has(entry.id)
					? { ...candidate, observedByPi: true }
					: candidate,
			);
			this.reconcileObserved(sessionKey, current.observed, updatedLocal);
		} else {
			this.set(sessionKey, { observed: null, local: nextLocal });
		}
	}

	async change(
		composer: ComposerStore,
		id: number,
		action: "edit" | "send_now" | "remove",
	): Promise<ChatSubmission | null> {
		const target = composer.target();
		if (
			!target ||
			composer.state().sending ||
			composer.readOnly() ||
			composer.compacting() ||
			!this.canMutate(target.sessionKey)
		)
			return null;
		const known = this.localEntries(target.sessionKey);
		if (!known.some((entry) => entry.id === id)) return null;

		const change = this.startChange(target.sessionKey);
		const canDispatch = () => !change.stopped;
		const unsent: ChatSubmission[] = [];
		let removedSubmission: ChatSubmission | null = null;
		try {
			const cleared = await this.clearOwnedQueue(target.sessionKey);

			// Pi may have consumed an item since the button was pressed. Only send
			// or edit the selected message if it was actually removed by clear_queue.
			const removed = matchQueue(cleared, known);
			const selected = removed.find(({ entry }) => entry?.id === id)?.entry;
			if (removed.some(({ entry }) => entry === undefined)) {
				unsent.push(
					...removed.map(
						({ text, entry }) =>
							entry?.submission ?? createChatSubmission(text),
					),
				);
				throw new Error(t("chat.retrieveFailed"));
			}
			const remaining = removed.flatMap(({ entry }) =>
				entry && entry.id !== id ? [entry] : [],
			);
			unsent.push(...remaining.map((entry) => entry.submission));

			if (selected && action === "send_now") {
				unsent.unshift(selected.submission);
				await this.rpc(
					target.sessionKey,
					{ type: "abort" },
					undefined,
					canDispatch,
				);
				const result = await this.send(
					target,
					"prompt",
					selected.submission,
					canDispatch,
				);
				unsent.shift();
				if (result?.disposition === "handled") {
					// The extension handled the input without starting a turn.
					composer.restoreQueuedDraft(target, unsent);
					return null;
				}
			} else if (selected && action === "edit") {
				composer.restoreQueuedDraft(target, [selected.submission]);
			} else if (selected && action === "remove") {
				removedSubmission = selected.submission;
			}
			await this.replayRemaining(target, remaining, unsent, canDispatch);
			return removedSubmission;
		} catch (error) {
			composer.restoreQueuedDraft(target, unsent);
			if (!change.stopped) {
				composer.reportError(
					action === "send_now"
						? t("chat.immediateSendFailed")
						: t("chat.retrieveFailed"),
					userErrorMessage(error),
					target.sessionKey,
				);
			}
			return null;
		} finally {
			this.finishChange(target.sessionKey);
		}
	}

	/**
	 * Handles a composer `send_now` submission while a turn is running and the
	 * session has locally owned queued messages: clears the queue, aborts, sends
	 * the prompt, and replays the cleared queue. Returns `false` if there is no
	 * mutable local queue so the composer can run plain `abort` + `prompt`.
	 */
	async sendNow(
		target: ComposerTarget,
		submission: ChatSubmission,
		composer: ComposerStore,
		canDispatchPrompt: () => boolean,
	): Promise<boolean> {
		if (!this.canMutate(target.sessionKey)) return false;
		const known = this.localEntries(target.sessionKey);
		if (known.length === 0) return false;

		const change = this.startChange(target.sessionKey);
		const canDispatch = () => !change.stopped;
		const unsentRemaining: ChatSubmission[] = [];
		let promptSent = false;
		let cancelled = false;
		try {
			const cleared = await this.clearOwnedQueue(target.sessionKey);

			const removed = matchQueue(cleared, known);
			if (removed.some(({ entry }) => entry === undefined)) {
				unsentRemaining.push(
					...removed.map(
						({ text, entry }) =>
							entry?.submission ?? createChatSubmission(text),
					),
				);
				throw new Error(t("chat.retrieveFailed"));
			}
			const remaining = removed.flatMap(({ entry }) => (entry ? [entry] : []));
			unsentRemaining.push(...remaining.map((entry) => entry.submission));

			await this.rpc(
				target.sessionKey,
				{ type: "abort" },
				undefined,
				canDispatch,
			);
			const result = await this.send(target, "prompt", submission, () => {
				cancelled = change.stopped || !canDispatchPrompt();
				return !cancelled;
			});
			promptSent = true;
			if (result?.disposition === "handled") {
				composer.restoreQueuedDraft(target, unsentRemaining);
				return true;
			}
			await this.replayRemaining(
				target,
				remaining,
				unsentRemaining,
				canDispatch,
			);
			return true;
		} catch (error) {
			composer.restoreQueuedDraft(target, unsentRemaining);
			if (cancelled || change.stopped) return promptSent;
			if (!promptSent) throw error;
			composer.reportError(
				t("chat.queueFailed"),
				userErrorMessage(error),
				target.sessionKey,
			);
			return true;
		} finally {
			this.finishChange(target.sessionKey);
		}
	}

	/**
	 * Restores the queue cut returned by Stop. On legacy Hosts, use the
	 * standalone owned clear before sending the original abort RPC.
	 */
	async clearForStop(
		target: ComposerTarget,
		composer: ComposerStore,
		interrupt?: () => Promise<ChatInterruptResult>,
	): Promise<void> {
		this.stopEpochs.set(
			target.sessionKey,
			(this.stopEpochs.get(target.sessionKey) ?? 0) + 1,
		);
		const change = this.changing().get(target.sessionKey);
		if (change) change.stopped = true;
		if (interrupt) {
			const known = this.localEntries(target.sessionKey).filter(
				(entry) => !entry.inFlight || entry.dispatch?.sent,
			);
			if (!change) this.startChange(target.sessionKey);
			try {
				const recovery = interrupt().then(({ queues, error }) => ({
					removed: matchQueue(
						{
							steering: queues.flatMap((queue) => queue.steering),
							followUp: queues.flatMap((queue) => queue.followUp),
						},
						known,
					),
					error,
				}));
				for (const item of known) {
					if (!item.inFlight || !item.dispatch) continue;
					// A pending enqueue must not restore a second copy when Stop gets its queue receipt.
					item.dispatch.recovered = recovery.then(
						({ removed }) => removed.some(({ entry }) => entry?.id === item.id),
						() => false,
					);
				}
				const { removed, error } = await recovery;
				composer.restoreQueuedDraft(
					target,
					removed.map(
						({ text, entry }) =>
							entry?.submission ?? createChatSubmission(text),
					),
				);
				if (error) throw new Error(error);
			} finally {
				if (!change) this.finishChange(target.sessionKey);
			}
			return;
		}
		if (change || !this.canMutate(target.sessionKey)) return;
		const known = this.localEntries(target.sessionKey);
		if (known.length === 0) return;

		this.startChange(target.sessionKey);
		try {
			const cleared = await this.clearOwnedQueue(target.sessionKey);
			const removed = matchQueue(cleared, known);
			const restored = removed.map(
				({ text, entry }) => entry?.submission ?? createChatSubmission(text),
			);
			composer.restoreQueuedDraft(target, restored);
		} catch (error) {
			composer.reportError(
				t("chat.retrieveFailed"),
				userErrorMessage(error),
				target.sessionKey,
			);
		} finally {
			this.finishChange(target.sessionKey);
		}
	}

	private async clearOwnedQueue(sessionKey: string) {
		const cleared = await this.rpc<PiQueue>(sessionKey, {
			type: "clear_queue",
			piloQueueOwner: this.queueOwner,
		});
		if (!cleared) throw new Error("Pi did not return the cleared queue");
		return cleared;
	}

	private localEntries(sessionKey: string): LocalQueuedMessage[] {
		const state = this.sessions.get(sessionKey);
		if (!state) return [];
		return state.local;
	}

	private async replayRemaining(
		target: ComposerTarget,
		remaining: readonly LocalQueuedMessage[],
		unsent: ChatSubmission[],
		canDispatch: () => boolean,
	) {
		for (const entry of remaining) {
			// oxlint-disable-next-line no-await-in-loop -- Replayed queue entries must preserve FIFO order.
			const outcome = await this.enqueue(
				target,
				entry.kind,
				entry.submission,
				canDispatch,
			);
			if (outcome === "cancelled") {
				throw new Error(t("chat.promptUnconfirmed"));
			}
			unsent.shift();
		}
	}

	private reconcileObserved(
		sessionKey: string,
		observed: PiQueue,
		local: readonly LocalQueuedMessage[],
	) {
		const matched = matchQueue(observed, local);
		const matchedIds = new Set<number>();
		const nextLocal: LocalQueuedMessage[] = [];
		for (const { entry } of matched) {
			if (!entry) continue;
			matchedIds.add(entry.id);
			nextLocal.push(entry);
		}
		for (const entry of local) {
			if (matchedIds.has(entry.id)) continue;
			if (entry.inFlight || !entry.observedByPi) nextLocal.push(entry);
		}
		if (
			observed.steering.length === 0 &&
			observed.followUp.length === 0 &&
			nextLocal.length === 0
		) {
			this.deleteSession(sessionKey);
			return;
		}
		this.set(sessionKey, { observed, local: nextLocal });
	}

	private removeLocal(sessionKey: string, id: number) {
		const state = this.sessions.get(sessionKey);
		if (!state) return;
		const nextLocal = state.local.filter((entry) => entry.id !== id);
		if (nextLocal.length === state.local.length) return;
		const observedEmpty =
			!state.observed ||
			(state.observed.steering.length === 0 &&
				state.observed.followUp.length === 0);
		if (observedEmpty && nextLocal.length === 0) {
			this.deleteSession(sessionKey);
			return;
		}
		this.set(sessionKey, { observed: state.observed, local: nextLocal });
	}

	private startChange(sessionKey: string) {
		const change = { stopped: false };
		this.changing.update((changes) => new Map(changes).set(sessionKey, change));
		return change;
	}

	private finishChange(sessionKey: string) {
		this.changing.update((changes) => {
			const next = new Map(changes);
			next.delete(sessionKey);
			return next;
		});
	}

	private deleteSession(sessionKey: string) {
		if (!this.sessions.delete(sessionKey)) return;
		this.persistence?.write(sessionKey, []);
		this.revision.update((n) => n + 1);
	}

	private set(sessionKey: string, state: SessionQueue) {
		this.sessions.set(sessionKey, state);
		this.persistence?.write(
			sessionKey,
			state.local
				.filter((entry) => entry.observedByPi || !entry.inFlight)
				.map(({ kind, submission }) => ({ kind, submission })),
		);
		this.revision.update((n) => n + 1);
	}

	private async send(
		target: ComposerTarget,
		type: ComposerQueueKind | "prompt",
		submission: ChatSubmission,
		canDispatch?: () => boolean,
		entry?: LocalQueuedMessage,
	): Promise<PiPromptResult | undefined> {
		const outcome = await requestPiRpcOutcome<PiPromptResult>(
			this.client,
			target.sessionKey,
			{
				type,
				...(type === "follow_up" ? { piloStartIfIdle: true } : {}),
				piloQueueOwner: this.queueOwner,
				...chatSubmissionRpcFields(submission),
			},
			120_000,
			canDispatch,
			() => entry?.dispatch?.recovered !== undefined,
		);
		if (outcome.type === "reply") return outcome.reply.data;
		if (outcome.type === "unconfirmed") {
			retainChatFiles(submission.text);
			// Pi can publish queue_update before the reply is lost. Do not restore a
			// duplicate draft or discard the payload for an observed queue entry.
			if (entry?.dispatch?.observedByPi) {
				return { disposition: "queued" };
			}
			throw new Error(t("chat.promptUnconfirmed"));
		}
		throw new Error(t("chat.promptNotSent"));
	}

	private async rpc<T>(
		sessionKey: string,
		command: Record<string, unknown>,
		timeoutMs?: number,
		canDispatch?: () => boolean,
	) {
		const reply = await requestPiRpcReply<T>(
			this.client,
			sessionKey,
			command,
			timeoutMs,
			canDispatch,
		);
		if (!reply) throw new Error(t("chat.promptUnconfirmed"));
		return reply.data;
	}
}
