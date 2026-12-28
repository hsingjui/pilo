import { type Accessor, batch, computed, signal } from "@pilo-reactive";

import {
	alignHistoryMessages,
	buildHistoryPrefix,
	HISTORY_PAGE_MESSAGE_COUNT,
	HISTORY_PREFETCH_MESSAGES,
	sameHistoryFingerprint,
} from "@shared/chat/chat-history-window-model";
import {
	createChatHistoryWindowStore,
	type ChatHistoryWindowStore,
} from "@shared/chat/chat-history-window-store";
import type {
	SessionHistory,
	SessionHistoryFingerprint,
	SessionHistoryResult,
} from "@shared/api/sessions-types";
import type { AssistantPendingStatus } from "@shared/chat/chat-activity-state";
import {
	chatRuntimeBusy,
	runtimeSessionPathKey,
} from "@shared/chat/chat-session-runtime-model";
import { createConversationState } from "@shared/chat/conversation-reducer";
import {
	markExternalTurnLive,
	reduceConversationActions,
	replayConversationEvents,
} from "@shared/chat/conversation-replay";
import type {
	ChatConversationImage,
	ChatMessage,
	ConversationAction,
	ConversationReducerContext,
	ConversationState,
} from "@shared/chat/conversation-types";
import type { HostClient } from "@shared/api/host-client";
import type {
	PiloClientBootstrap,
	PiloClientEvent,
} from "@shared/api/pilo-client";
import type {
	SessionPatch,
	TranscriptOperation,
	TranscriptTurn,
} from "@shared/api/host-methods";
import { isTemporarySessionKey } from "./app-state";
import {
	applyChatEvents,
	conversationFromHistory,
	applyTurnTiming,
} from "./chat-transcript";
import type { SessionHistoryMetadata } from "./chat-run-config";
import {
	type CachedLiveTranscript,
	type CachedTranscript,
	type LocalTurn,
	type SavedHistory,
	firstWindow,
	historyMetadata,
	interruptTurn,
	isMissingHistoryFile,
	noMessages,
	withoutLocalTurn,
	TRANSCRIPT_CACHE_CAPACITY,
} from "./chat-transcript-support";

export type ChatTranscriptClient = Pick<
	HostClient,
	"chatState" | "chatTranscriptSnapshot" | "loadHistory" | "syncSession"
>;

/** The chat to show: its session key, and where its saved session is. */
export type ChatTranscriptTarget = {
	sessionKey: string;
	projectId: string;
	/** The session file; absent for a chat that was never saved. */
	sessionPath?: string | null;
};

export type ChatTranscriptOpenOptions = {
	freshDraft?: boolean;
	/** Known file fingerprint from the session index for instant cache hits. */
	expectedFingerprint?: SessionHistoryFingerprint | null;
	/** Whether Pi is currently known to be running for this session. */
	knownRunning?: boolean;
	/** Whether an external Pi currently holds an open turn on this session. */
	external?: boolean;
};

export type ChatTranscriptHistoryMetadata = {
	sessionKey: string;
	sessionPath: string;
	history: SessionHistoryMetadata;
};

export type ChatTranscriptState = {
	/** The open chat, or `null` when none is. */
	sessionKey: string | null;
	/**
	 * `loading` while a read is awaited or a turn that cannot be rebuilt is
	 * waited out, `ready` when the conversation is the chat's, `not_loaded`
	 * when there is nothing to read it from (its turns cannot be rebuilt and
	 * it has no session file), `failed` when the read itself failed.
	 */
	status: "closed" | "loading" | "ready" | "not_loaded" | "failed";
	/**
	 * The chat's newest messages, and the turn in progress; kept from before
	 * while a newer read is awaited. A read loads the session's last
	 * messages, and the events of the chat add to them.
	 */
	conversation: ConversationState | null;
	/**
	 * Every saved message before the conversation's, oldest first, so that
	 * message `i` of the session is at index `i`. One that is not loaded is
	 * a placeholder: `historyPlaceholder` is set, `text` is a preview and
	 * `historyEstimatedChars` its estimated length. It has the id the
	 * message keeps once loaded, and `loadRange` loads it in its place. The
	 * array changes when messages are loaded or the chat is read again, not
	 * as a turn streams.
	 */
	historyPrefix: readonly ChatMessage[];
	/**
	 * Where the conversation came from. One from a `snapshot` is exact and
	 * follows the chat's events as they arrive. One from the session file's
	 * settled `history` shows finished turns only: a running turn appears
	 * when it has settled.
	 */
	source: "snapshot" | "history" | null;
	/** Changes when catch-up changes the message count without a history reload. */
	replayRevision?: number;
	/** Pi is working, but the restored transcript has no live reply to render. */
	waitingForReply?: boolean;
	/** Client monotonic start, restored when the live reply could not be replayed. */
	waitingClockStartedAtMs?: number;
	/** Pi has not confirmed a watchdog stop; the turn is still live. */
	abortUnconfirmed?: boolean;
	message?: string;
};

const closed: ChatTranscriptState = {
	sessionKey: null,
	status: "closed",
	conversation: null,
	historyPrefix: noMessages,
	source: null,
};

/**
 * The transcript of the one open chat. Opening a chat starts nothing.
 *
 * While Pi runs for the chat, the transcript is read as a snapshot at a
 * point of the event stream and kept current from the events after that
 * point; the owner passes in every event batch and says when the stream
 * lost events. When no snapshot can be had (no Pi is running, or the
 * runtime cannot rebuild the chat's turn), the session file's settled
 * history is shown instead. A snapshot is tried again when Pi comes up
 * and when the next turn starts.
 *
 * Either way a read loads only the session's last messages. The ones before
 * them are held in the WebUI's history window store and shown as
 * `historyPrefix`: placeholders, which `loadRange` loads a page at a time
 * as the WebUI does. Message `i` of the session is always at index `i` of
 * `messages()`: a message is loaded, or put back to its placeholder, in its
 * place.
 */
export class ChatTranscriptStore {
	private readonly current = signal(closed);
	private replayRevision = 0;
	// A temporary chat has no file to replay. Keep its reader and event cursor
	// alive until the shell commits cleanup, even while another chat is visible.
	private readonly temporary = new Map<string, ChatTranscriptStore>();
	private readonly temporaryKeys = signal<string[]>([]);
	private readonly watchedKey = signal<string | undefined>(undefined);
	private readonly visibleTemporary = signal<ChatTranscriptStore | null>(null);
	private readonly abortUnconfirmed = signal(false);
	// Temporary readers are created inside the navigation effect. Read their
	// signals from the owning store's memo, not a memo disposed on navigation.
	private displayed(): ChatTranscriptState {
		const state = this.current();
		return this.abortUnconfirmed()
			? { ...state, abortUnconfirmed: true }
			: state;
	}
	private readonly liveTurnSignal = signal(false);
	readonly state: Accessor<ChatTranscriptState> = computed(() => {
		const temporary = this.visibleTemporary();
		if (temporary) return temporary.displayed();
		const state = this.displayed();
		return state.source !== null &&
			state.conversation &&
			!state.conversation.active?.assistantMessageId &&
			this.liveTurnSignal()
			? { ...state, waitingForReply: true }
			: state;
	});
	private readonly failedPageStarts = signal<ReadonlySet<number>>(new Set());
	private readonly historyMetaSignal =
		signal<ChatTranscriptHistoryMetadata | null>(null);
	/** Metadata from the latest settled history read or cache hit, shared with run config. */
	readonly historyMetadata: Accessor<ChatTranscriptHistoryMetadata | null> =
		this.historyMetaSignal;
	/** Saved history prefix before the live window; reference only changes on page loads or rereads. */
	readonly historyPrefix: Accessor<readonly ChatMessage[]> = computed(
		() => this.state().historyPrefix,
	);
	/** Newest loaded/streaming messages after `historyPrefix`, without copying the prefix. */
	readonly liveMessages: Accessor<readonly ChatMessage[]> = computed(
		() => this.state().conversation?.messages ?? noMessages,
	);
	/** Total number of messages across `historyPrefix` and `liveMessages`, without joining arrays. */
	readonly messageCount: Accessor<number> = computed(
		() => this.historyPrefix().length + this.liveMessages().length,
	);
	/**
	 * Every message of the chat in order: the history prefix, then the
	 * conversation's. The array is built when this is read after either
	 * changed, which costs a copy of the prefix: reading it for each event
	 * of a streaming turn is what a long session pays for. It is not a
	 * `computed`, which would build it for each event whether read or not.
	 */
	readonly messages: Accessor<readonly ChatMessage[]> = () => {
		const { conversation, historyPrefix } = this.state();
		const loaded = conversation?.messages ?? noMessages;
		if (historyPrefix.length === 0) return loaded;
		if (
			this.joined?.historyPrefix !== historyPrefix ||
			this.joined.loaded !== loaded
		) {
			this.joined = {
				historyPrefix,
				loaded,
				messages: [...historyPrefix, ...loaded],
			};
		}
		return this.joined.messages;
	};
	/** What `messages` last joined. */
	private joined:
		| {
				historyPrefix: readonly ChatMessage[];
				loaded: readonly ChatMessage[];
				messages: readonly ChatMessage[];
		  }
		| undefined;

	private readonly client: ChatTranscriptClient;
	private readonly context: ConversationReducerContext;
	private target: ChatTranscriptTarget | undefined;
	/** The session's message index and which of its older messages are loaded. */
	private older: ChatHistoryWindowStore = createChatHistoryWindowStore();
	/** LRU cache of recently opened settled saved histories for instant switching. */
	private readonly historyCache = new Map<string, CachedTranscript>();
	/** LRU cache of recently viewed live snapshots so switching back avoids blanking. */
	private readonly liveCache = new Map<string, CachedLiveTranscript>();
	/** Where the placeholders of the last read can be loaded from, if anywhere. */
	private saved: SavedHistory | undefined;
	/** The range of messages last asked for, loaded again after each read. */
	private wanted: { startIndex: number; endIndex: number } | undefined;
	/**
	 * The file a page came from instead of the one the chat was read from,
	 * when the chat was read again for it; `undefined` when it was not. A
	 * later page from that same file does not read the chat again, since
	 * the last read did not get the chat onto it: that costs one read per
	 * change of the file, however often a range is asked for. A turn ending
	 * forgets it, since a read may then give another file.
	 */
	private rereadFor: SessionHistoryFingerprint | null | undefined;
	/** Counts reads, so one superseded by a newer read is dropped. */
	private reads = 0;
	private historyRead: { changed: boolean } | undefined;
	private cursor = {
		version: 0,
		needed: false,
		reading: false,
		syncing: false,
	};
	private resyncRetryTimer: ReturnType<typeof setTimeout> | undefined;
	private resyncRetryAttempts = 0;
	private liveTail:
		| { turnId: number; base: ConversationState; userCount: number }
		| undefined;
	private waiting = false;
	private waitingHistoryStale = false;
	private running = false;
	/** The unacknowledged submission for each session, regardless of navigation. */
	private readonly localTurns = new Map<string, LocalTurn>();

	private get local() {
		const key = this.target?.sessionKey;
		return key === undefined ? undefined : this.localTurns.get(key);
	}

	private set local(turn: LocalTurn | undefined) {
		const key = this.target?.sessionKey;
		if (key === undefined) return;
		if (turn) this.rememberLocal(turn);
		else this.localTurns.delete(key);
	}
	/** Whether an external Pi is writing the open session's saved history. */
	private external = false;

	constructor(
		client: ChatTranscriptClient,
		context: ConversationReducerContext,
	) {
		this.client = client;
		this.context = context;
	}

	/** Shows the chat. A fresh draft has no file or running Pi to read yet. */
	open(
		target: ChatTranscriptTarget,
		connected: boolean,
		options?: ChatTranscriptOpenOptions,
	) {
		if (!target.sessionPath && isTemporarySessionKey(target.sessionKey)) {
			let transcript = this.temporary.get(target.sessionKey);
			let opening: Promise<void> | undefined;
			batch(() => {
				if (!transcript) {
					transcript = new ChatTranscriptStore(this.client, this.context);
					this.temporary.set(target.sessionKey, transcript);
					this.temporaryKeys.set([...this.temporary.keys()]);
					opening = transcript.openTarget(target, connected, {
						freshDraft: true,
					});
				}
				this.visibleTemporary.set(transcript);
				if (this.target) this.closeTarget();
			});
			return opening ?? Promise.resolve();
		}
		return batch(() => {
			this.visibleTemporary.set(null);
			return this.openTarget(target, connected, options);
		});
	}

	private openTarget(
		target: ChatTranscriptTarget,
		connected: boolean,
		options?: ChatTranscriptOpenOptions,
	) {
		const freshDraft = options?.freshDraft;
		this.saveLiveSnapshot();
		this.reset();
		this.target = target;
		this.watchedKey.set(target.sessionKey);
		this.external = options?.external ?? false;
		if (
			!freshDraft &&
			!this.local &&
			connected &&
			options?.knownRunning === true
		) {
			const cached = this.liveCache.get(target.sessionKey);
			if (
				cached &&
				cached.projectId === target.projectId &&
				(!target.sessionPath ||
					!cached.sessionPath ||
					runtimeSessionPathKey(cached.sessionPath) ===
						runtimeSessionPathKey(target.sessionPath))
			) {
				// Refresh LRU order.
				this.liveCache.delete(target.sessionKey);
				this.liveCache.set(target.sessionKey, cached);
				this.older = cached.older;
				this.saved = cached.saved
					? { ...cached.saved, pages: new Set() }
					: undefined;
				this.historyMetaSignal.set(cached.historyMetadata);
				this.liveTail = cached.liveTail ? { ...cached.liveTail } : undefined;
				this.running = cached.running;
				this.waiting = cached.waiting;
				this.abortUnconfirmed.set(cached.abortUnconfirmed);
				this.liveTurnSignal.set(cached.liveTurn);
				this.current.set({
					sessionKey: target.sessionKey,
					status: "ready",
					conversation: cached.conversation,
					historyPrefix: cached.historyPrefix,
					source: "snapshot",
					...(cached.waitingClockStartedAtMs !== undefined && {
						waitingClockStartedAtMs: cached.waitingClockStartedAtMs,
					}),
				});
				this.cursor.version = cached.version;
				void this.resync();
				return Promise.resolve();
			}
		}
		if (
			!freshDraft &&
			!this.local &&
			connected &&
			options?.knownRunning === false &&
			target.sessionPath &&
			options.expectedFingerprint
		) {
			const cached = this.historyCache.get(target.sessionKey);
			if (
				cached &&
				cached.projectId === target.projectId &&
				cached.sessionPath === target.sessionPath &&
				sameHistoryFingerprint(cached.fingerprint, options.expectedFingerprint)
			) {
				// Refresh LRU order.
				this.historyCache.delete(target.sessionKey);
				this.historyCache.set(target.sessionKey, cached);
				this.older = cached.older;
				this.saved = cached.saved
					? { ...cached.saved, pages: new Set() }
					: undefined;
				this.historyMetaSignal.set({
					sessionKey: target.sessionKey,
					sessionPath: target.sessionPath,
					history: cached.history,
				});
				this.current.set({
					sessionKey: target.sessionKey,
					status: "ready",
					conversation: this.external
						? markExternalTurnLive(cached.conversation, performance.now())
						: cached.conversation,
					historyPrefix: cached.historyPrefix,
					source: "history",
				});
				this.cursor.version = cached.version;
				if (connected) void this.resync();
				return Promise.resolve();
			}
		}
		this.current.set({
			sessionKey: target.sessionKey,
			status: freshDraft ? "ready" : "loading",
			conversation:
				freshDraft || (!target.sessionPath && this.local)
					? this.withLocal(createConversationState())
					: null,
			historyPrefix: noMessages,
			source: null,
		});
		this.liveTurnSignal.set(this.local !== undefined);
		// A draft reads once Pi starts. If disconnected, `refresh()` reads
		// once the event stream is back.
		return connected && !freshDraft
			? this.read(
					false,
					options?.knownRunning === false,
					false,
					false,
					undefined,
					options?.knownRunning === true,
				)
			: Promise.resolve();
	}

	close() {
		this.visibleTemporary.set(null);
		this.closeTarget();
	}

	hasTemporaryMessages(sessionKey: string): boolean {
		const conversation = this.temporary.get(sessionKey)?.current().conversation;
		return Boolean(conversation?.messages.length);
	}

	discardTemporary(sessionKey: string): void {
		const transcript = this.temporary.get(sessionKey);
		if (!transcript) return;
		this.temporary.delete(sessionKey);
		this.temporaryKeys.set([...this.temporary.keys()]);
		if (this.visibleTemporary() === transcript) this.visibleTemporary.set(null);
		transcript.closeTarget();
	}

	private closeTarget() {
		this.saveLiveSnapshot();
		this.reset();
		this.watchedKey.set(undefined);
		this.current.set(closed);
	}

	/**
	 * The open new chat now has the file Pi saves it to; it is the same chat,
	 * so nothing is read again. The file is where its settled history is read
	 * from once Pi no longer runs for it.
	 */
	adoptSessionPath(sessionPath: string) {
		if (this.target) this.target = { ...this.target, sessionPath };
	}

	/**
	 * Whether an external Pi runs a turn in the open chat's session. Its
	 * settled history then shows the turn as running; once the turn is over,
	 * the history is read again.
	 */
	setExternalTurnOpen(open: boolean) {
		if (this.external === open) return;
		this.external = open;
		if (!open) {
			this.historyChanged();
			return;
		}
		const state = this.current();
		if (
			!this.running &&
			state.status === "ready" &&
			state.source === "history" &&
			state.conversation
		) {
			this.current.set({
				...state,
				conversation: markExternalTurnLive(
					state.conversation,
					performance.now(),
				),
			});
		}
	}

	/**
	 * The open chat's session file changed. Without a Pi of this app running
	 * for the chat, the writer is another one (an external Pi), and its turn
	 * reaches this app only through the file, so it is read again. When this
	 * app's own running turn is truncated and displaying persisted history,
	 * file writes also refresh the persisted progress until the turn settles.
	 */
	historyChanged() {
		if (this.historyRead) {
			this.historyRead.changed = true;
			return;
		}
		if (this.cursor.reading || (this.running && !this.waiting)) {
			this.waitingHistoryStale = true;
			return;
		}
		const { status, source } = this.current();
		if (
			(status === "ready" && (source === "history" || this.waiting)) ||
			(this.waiting && status === "not_loaded")
		) {
			void this.read(false, false, this.waiting);
		}
	}

	/** Whether the open chat has a live turn in flight (local submission or live stream). */
	hasLiveTurn(sessionKey: string): boolean {
		const temporary = this.temporary.get(sessionKey);
		if (temporary) return temporary.hasLiveTurn(sessionKey);
		return (
			(this.target?.sessionKey !== sessionKey &&
				this.localTurns.has(sessionKey)) ||
			(this.current().sessionKey === sessionKey && this.liveTurnSignal())
		);
	}

	/**
	 * Shows the next prompt and a pending reply until Pi echoes it. A saved
	 * chat may have switched away while the composer was checking the command.
	 */
	submitLocal(
		sessionKey: string,
		text: string,
		images: ChatConversationImage[],
		submittedTarget?: ChatTranscriptTarget,
	): string | null {
		const temporary = this.visibleTemporary();
		if (temporary?.target?.sessionKey === sessionKey)
			return temporary.submitLocal(sessionKey, text, images);
		const open =
			this.target?.sessionKey === sessionKey ? this.target : undefined;
		const target = open ?? submittedTarget;
		if (
			target?.sessionKey !== sessionKey ||
			this.localTurns.has(sessionKey) ||
			(!open && isTemporarySessionKey(sessionKey))
		)
			return null;
		const timestampMs = this.context.now();
		const clientMessageId = this.context.createMessageId("user");
		const { conversation, historyPrefix } = this.current();
		const recentUsers = open
			? conversation?.messages.filter((message) => message.role === "user")
			: undefined;
		const priorUser = recentUsers?.at(-1);
		const priorUserMessages = recentUsers
			? historyPrefix.filter((message) => message.role === "user").length +
				recentUsers.length
			: undefined;
		const prompt = {
			type: "local_user_submit" as const,
			clientMessageId,
			text,
			images,
			timestampMs,
			workClockStartedAtMs: performance.now(),
		};
		const local: LocalTurn = {
			target,
			prompt,
			priorUserMessages,
			priorUserMessageId: priorUser?.id,
			priorUserTimestampMs: priorUser?.timestampMs,
			actions: [
				prompt,
				{ type: "local_assistant_pending", timestampMs, pendingStatus: null },
			],
		};
		this.rememberLocal(local);
		if (open) {
			this.applyLocal(local.actions);
			this.liveTurnSignal.set(true);
		}
		return clientMessageId;
	}

	/**
	 * What a local turn's pending reply waits for: Pi to start, or Pi to take
	 * the prompt; nothing once it has.
	 */
	setLocalStatus(clientMessageId: string, status?: AssistantPendingStatus) {
		for (const transcript of this.temporary.values()) {
			transcript.setLocalStatus(clientMessageId, status);
		}
		const action: ConversationAction = {
			type: "local_assistant_status",
			clientMessageId,
			status,
		};
		const { local } = this;
		if (local?.prompt.clientMessageId === clientMessageId) {
			if (status === undefined) local.acceptedAt = performance.now();
			local.actions.push(action);
			this.applyLocal([action]);
			// Acceptance can arrive during (or after) the read for Pi's exit.
			if (
				status === undefined &&
				(!this.running || this.cursor.reading) &&
				!isTemporarySessionKey(local.target.sessionKey)
			)
				void this.read();
			return;
		}
		for (const pending of this.localTurns.values()) {
			if (pending.prompt.clientMessageId !== clientMessageId) continue;
			if (status === undefined) pending.acceptedAt = performance.now();
			pending.actions.push(action);
			break;
		}
	}

	/** Takes back a local turn whose prompt did not start a turn. */
	dropLocal(clientMessageId: string) {
		for (const transcript of this.temporary.values()) {
			transcript.dropLocal(clientMessageId);
		}
		if (this.local?.prompt.clientMessageId !== clientMessageId) {
			for (const [sessionKey, pending] of this.localTurns) {
				if (pending.prompt.clientMessageId !== clientMessageId) continue;
				this.localTurns.delete(sessionKey);
				break;
			}
			return;
		}
		this.local = undefined;
		const state = this.current();
		if (!state.conversation) {
			this.liveTurnSignal.set(false);
			return;
		}
		const conversation = withoutLocalTurn(state.conversation, clientMessageId);
		this.current.set({
			...state,
			conversation,
		});
		this.liveTurnSignal.set(
			Boolean(
				conversation.active && (this.liveTail !== undefined || this.waiting),
			),
		);
	}

	private applyLocal(actions: readonly ConversationAction[]) {
		const state = this.current();
		if (!state.conversation) return;
		this.current.set({
			...state,
			conversation: reduceConversationActions(
				state.conversation,
				actions,
				this.context,
			),
		});
	}

	/** A local prompt may already be saved in history without a streamed echo. */
	private acknowledgeSavedLocal(history: SessionHistory) {
		const local = this.local;
		if (!local) return;
		const users = history.events.filter(
			(event) => event.type === "user_message_start",
		);
		const anchor = local.priorUserMessageId
			? users.findIndex(
					(event) => event.sourceEntryId === local.priorUserMessageId,
				)
			: -1;
		const echo = users.some((event, index) => {
			if (event.text !== local.prompt.text && local.acceptedAt === undefined)
				return false;
			if (anchor >= 0) return index > anchor;
			// A branch change or truncated window can hide the previous user entry.
			// Prefer Pi's own clock to the desktop clock on a remote Host.
			if (event.timestampMs !== undefined) {
				return local.priorUserTimestampMs === undefined
					? event.timestampMs >= local.prompt.timestampMs
					: event.timestampMs > local.priorUserTimestampMs;
			}
			return (
				local.priorUserMessages !== undefined &&
				index === users.length - 1 &&
				(history.messageIndex?.filter((message) => message.role === "user")
					.length ?? users.length) > local.priorUserMessages
			);
		});
		if (echo) this.local = undefined;
	}

	/** A conversation a read gave, with the local turn still waiting for Pi. */
	private withLocal(conversation: ConversationState) {
		return this.local
			? reduceConversationActions(
					conversation,
					this.local.actions,
					this.context,
				)
			: conversation;
	}

	private rememberLocal(local: LocalTurn) {
		const key = local.target.sessionKey;
		this.localTurns.delete(key);
		this.localTurns.set(key, local);
		if (this.localTurns.size > TRANSCRIPT_CACHE_CAPACITY) {
			const oldest = this.localTurns.keys().next();
			if (!oldest.done) this.localTurns.delete(oldest.value);
		}
	}

	/** Takes back pending echoes for a deleted saved session or project. */
	forgetSavedLocal(
		projectId: string,
		sessionPath?: string,
		sessionKey?: string,
	) {
		const pathKey = sessionPath
			? runtimeSessionPathKey(sessionPath)
			: undefined;
		const matches = (target: ChatTranscriptTarget) =>
			target.projectId === projectId &&
			(!pathKey ||
				target.sessionKey === sessionKey ||
				(!!target.sessionPath &&
					runtimeSessionPathKey(target.sessionPath) === pathKey));
		if (this.local && this.target && matches(this.target))
			this.dropLocal(this.local.prompt.clientMessageId);
		for (const [key, local] of this.localTurns) {
			if (matches(local.target)) this.localTurns.delete(key);
		}
		for (const [key, cached] of this.historyCache) {
			if (
				matches({
					sessionKey: key,
					projectId: cached.projectId,
					sessionPath: cached.sessionPath,
				})
			)
				this.historyCache.delete(key);
		}
		for (const [key, cached] of this.liveCache) {
			if (
				matches({
					sessionKey: key,
					projectId: cached.projectId,
					sessionPath: cached.sessionPath,
				})
			)
				this.liveCache.delete(key);
		}
	}

	/** Forgets the open chat's view, and drops a read of it in flight. */
	private reset() {
		this.clearResyncRetry();
		this.reads += 1;
		this.historyRead = undefined;
		this.older = createChatHistoryWindowStore();
		this.saved = undefined;
		this.wanted = undefined;
		this.rereadFor = undefined;
		this.joined = undefined;
		this.target = undefined;
		this.cursor = { version: 0, needed: false, reading: false, syncing: false };
		this.liveTail = undefined;
		this.abortUnconfirmed.set(false);
		this.waiting = false;
		this.waitingHistoryStale = false;
		this.running = false;
		this.external = false;
		this.failedPageStarts.set(new Set());
		this.liveTurnSignal.set(false);
		this.historyMetaSignal.set(null);
	}

	/** Reads the visible saved chat or draft again, for a manual retry. */
	refresh(): Promise<void> {
		return this.target
			? this.read()
			: (this.visibleTemporary()?.refresh() ?? Promise.resolve());
	}

	/** Acknowledges an offscreen optimistic submission without projecting events. */
	acknowledgeBackgroundLocalTurn(event: PiloClientEvent) {
		const key = event.sessionKey;
		if (!key || key === this.target?.sessionKey || this.temporary.has(key))
			return;
		const local = this.localTurns.get(key);
		if (
			local &&
			((event.type === "user_message_start" &&
				event.text === local.prompt.text) ||
				(event.type === "assistant_message_end" &&
					local.acceptedAt !== undefined))
		)
			this.localTurns.delete(key);
	}

	/** Drops accepted background echoes proven idle by a bootstrap after an event gap. */
	reconcileBackgroundLocalTurns(
		chatSessions: PiloClientBootstrap["chatSessions"],
		requestedAt: number,
	) {
		for (const [key, local] of this.localTurns) {
			if (key === this.target?.sessionKey) continue;
			if (local.acceptedAt === undefined || local.acceptedAt > requestedAt)
				continue;
			if (
				!chatRuntimeBusy(chatSessions.find((chat) => chat.sessionKey === key))
			)
				this.localTurns.delete(key);
		}
	}

	resync(sessionKey?: string): Promise<boolean | void> {
		if (sessionKey === undefined) {
			for (const transcript of this.temporary.values())
				void transcript.resync();
		} else {
			const temporary = this.temporary.get(sessionKey);
			if (temporary) return temporary.resync();
			if (this.target?.sessionKey !== sessionKey) return Promise.resolve();
		}
		if (
			this.target &&
			!this.cursor.reading &&
			this.current().status === "loading" &&
			!this.current().conversation
		)
			return this.read();
		this.cursor.needed = true;
		return this.syncTarget();
	}

	receiveSessionPatches(patches: readonly SessionPatch[]) {
		for (const transcript of this.temporary.values())
			transcript.receiveSessionPatches(patches);
		const key = this.target?.sessionKey;
		if (!key) return;
		for (const patch of patches) {
			if (patch.sessionKey !== key || patch.version <= this.cursor.version)
				continue;
			if (this.cursor.reading || !this.applyPatch(patch)) {
				this.cursor.needed = true;
				break;
			}
		}
		if (this.cursor.needed) void this.syncTarget();
	}

	readonly watchedSessions = computed(() => {
		const key = this.watchedKey();
		return key ? [...this.temporaryKeys(), key] : this.temporaryKeys();
	});

	private clearResyncRetry() {
		if (this.resyncRetryTimer !== undefined) {
			clearTimeout(this.resyncRetryTimer);
			this.resyncRetryTimer = undefined;
		}
		this.resyncRetryAttempts = 0;
	}

	private scheduleResyncRetry(cursor: ChatTranscriptStore["cursor"]) {
		const retryDelaysMs = [1_000, 2_000, 4_000, 8_000] as const;
		if (
			this.cursor !== cursor ||
			this.resyncRetryTimer !== undefined ||
			this.resyncRetryAttempts >= retryDelaysMs.length
		) {
			return;
		}
		const delay = retryDelaysMs[this.resyncRetryAttempts]!;
		this.resyncRetryAttempts += 1;
		const timer = setTimeout(() => {
			if (this.resyncRetryTimer !== timer) return;
			this.resyncRetryTimer = undefined;
			if (this.cursor !== cursor || cursor.reading || cursor.syncing) return;
			cursor.needed = true;
			void this.syncTarget();
		}, delay);
		(timer as { unref?: () => void }).unref?.();
		this.resyncRetryTimer = timer;
	}

	private async syncTarget(): Promise<boolean> {
		const { cursor, target } = this;
		if (!target || cursor.reading || cursor.syncing) return false;
		if (this.resyncRetryTimer !== undefined) {
			clearTimeout(this.resyncRetryTimer);
			this.resyncRetryTimer = undefined;
		}
		cursor.syncing = true;
		try {
			do {
				cursor.needed = false;
				const result = await this.client.syncSession(
					target.sessionKey,
					cursor.version,
				);
				if (this.cursor !== cursor) return false;
				this.resyncRetryAttempts = 0;
				if (cursor.reading) {
					cursor.needed = true;
					return false;
				}
				if (result.type === "session.snapshot") {
					if (
						!result.snapshot.state.transcript &&
						!this.waiting &&
						(result.snapshot.version === cursor.version ||
							(result.snapshot.version > cursor.version &&
								this.current().status === "ready" &&
								!this.running &&
								!this.liveTail))
					) {
						cursor.version = result.snapshot.version;
						return true;
					}
					await this.read(false, false, true, true, result.snapshot.version);
				} else {
					let recovered = false;
					for (const patch of result.patches) {
						if (patch.version <= cursor.version) continue;
						if (cursor.reading) {
							cursor.needed = true;
							break;
						}
						if (!this.applyPatch(patch)) {
							await this.read(false, false, true, true);
							recovered = true;
							break;
						}
					}
					// A truncated turn still depends on history, even when patches advanced the cursor.
					if (
						!recovered &&
						!cursor.reading &&
						this.waiting &&
						target.sessionPath
					) {
						await this.read(false, false, true);
					}
				}
			} while (this.cursor === cursor && cursor.needed && !cursor.reading);
			return this.cursor === cursor && this.current().status !== "failed";
		} catch {
			// Keep the cursor and schedule a bounded retry in case no further patches arrive.
			if (this.cursor === cursor && !cursor.reading) {
				cursor.needed = true;
				this.scheduleResyncRetry(cursor);
			}
			return false;
		} finally {
			cursor.syncing = false;
		}
	}

	private applyPatch(patch: SessionPatch): boolean {
		if (patch.truncated || patch.version !== this.cursor.version + 1)
			return false;
		this.cursor.version = patch.version;
		if (patch.kind !== "transcript") return true;

		const { ops } = patch.body as { ops: TranscriptOperation[] };
		let settled = false;
		let stopped = false;
		const invalidated = ops.some((op) => op.op === "truncate");
		for (const op of ops) {
			switch (op.op) {
				case "append_turn":
					this.startTurn(op.turn);
					break;
				case "replace_tail": {
					const tail = this.liveTail;
					if (tail?.turnId === op.fromTurnId && !invalidated)
						this.showConversation(this.withLocal(tail.base));
					this.liveTail = undefined;
					this.waiting = false;
					this.abortUnconfirmed.set(false);
					this.liveTurnSignal.set(this.local !== undefined);
					for (const turn of op.turns) this.startTurn(turn);
					break;
				}
				case "truncate":
					this.waiting = true;
					this.liveTurnSignal.set(true);
					break;
				case "update_turn": {
					const { fields } = op;
					if (fields.abortUnconfirmed !== undefined)
						this.abortUnconfirmed.set(fields.abortUnconfirmed);
					if (this.waiting && fields.liveElapsedMs != null && !fields.settled) {
						const state = this.current();
						this.current.set({
							...state,
							waitingClockStartedAtMs: performance.now() - fields.liveElapsedMs,
						});
					}
					if (!this.waiting && this.liveTail?.turnId === op.turnId)
						this.applyLiveEvents(
							fields.events ?? [],
							fields.userImages,
							fields.timestampMs,
							fields.liveStartedAtMs,
							fields.liveElapsedMs,
						);
					if (!fields.settled) break;
					settled = true;
					if (fields.settled.type === "process_state") {
						stopped = true;
						this.running = false;
					}
					const conversation = this.current().conversation;
					if (conversation) {
						this.showConversation(
							fields.settled.type === "assistant_message_end"
								? applyChatEvents(
										conversation,
										[fields.settled],
										this.context,
										undefined,
										0,
										fields.timestampMs,
									)
								: reduceConversationActions(
										conversation,
										[interruptTurn],
										this.context,
									),
						);
					}
					if (this.local?.acceptedAt !== undefined) this.local = undefined;
					this.abortUnconfirmed.set(false);
					this.liveTail = undefined;
					this.liveTurnSignal.set(this.local !== undefined);
					break;
				}
			}
		}
		if (settled) {
			const refreshPages = this.rereadFor !== undefined && this.saved;
			this.rereadFor = undefined;
			if (this.waiting || refreshPages || (stopped && this.saved))
				void this.read(true);
			else this.fill();
		} else if (invalidated && this.waitingHistoryStale) {
			void this.read(false, false, true);
		}
		return true;
	}

	private showConversation(conversation: ConversationState) {
		const state = this.current();
		if (state.status !== "ready" || state.conversation !== conversation) {
			// Recovery can publish replayed patches without leaving the ready state.
			const replayed =
				this.cursor.syncing &&
				state.conversation?.messages.length !== conversation.messages.length;
			this.current.set({
				...state,
				status: "ready",
				conversation,
				source: "snapshot",
				...(replayed && { replayRevision: ++this.replayRevision }),
			});
		}
	}

	private startTurn(turn: TranscriptTurn) {
		const conversation =
			this.current().conversation ?? createConversationState();
		this.liveTail = {
			turnId: turn.turnId,
			base: this.local
				? withoutLocalTurn(conversation, this.local.prompt.clientMessageId)
				: conversation,
			userCount: 0,
		};
		this.waiting = false;
		this.waitingHistoryStale = false;
		this.running = true;
		this.liveTurnSignal.set(true);
		this.applyLiveEvents(
			turn.events,
			turn.userImages,
			undefined,
			turn.startedAtMs,
		);
	}

	private temporaryBase(active: boolean, shown: ConversationState | null) {
		const conversation = shown ?? createConversationState();
		const withoutPending = this.local
			? withoutLocalTurn(conversation, this.local.prompt.clientMessageId)
			: conversation;
		if (active) return this.liveTail?.base ?? withoutPending;
		return withoutPending.active
			? reduceConversationActions(withoutPending, [interruptTurn], this.context)
			: withoutPending;
	}

	private applyLiveEvents(
		events: TranscriptTurn["events"],
		images?: TranscriptTurn["userImages"],
		timestampMs?: number,
		startedAtMs?: number | null,
		elapsedMs?: number | null,
	) {
		const tail = this.liveTail;
		if (!tail) return;
		const conversation = this.current().conversation ?? tail.base;
		if (
			this.local &&
			events.some(
				(event) =>
					event.type === "user_message_start" &&
					event.text === this.local?.prompt.text,
			)
		)
			this.local = undefined;
		const next = applyChatEvents(
			conversation,
			events,
			this.context,
			images,
			tail.userCount,
			timestampMs,
		);
		tail.userCount += events.filter(
			(event) => event.type === "user_message_start",
		).length;
		this.showConversation(
			applyTurnTiming(next, this.context, startedAtMs, elapsedMs),
		);
	}
	loadRange(startIndex: number, endIndex: number): void {
		const temporary = this.visibleTemporary();
		if (temporary) return temporary.loadRange(startIndex, endIndex);
		this.wanted = { startIndex, endIndex };
		this.fill();
	}

	isPlaceholderFailed(messageIndex: number): boolean {
		const temporary = this.visibleTemporary();
		if (temporary) return temporary.isPlaceholderFailed(messageIndex);
		const pageStart =
			Math.floor(messageIndex / HISTORY_PAGE_MESSAGE_COUNT) *
			HISTORY_PAGE_MESSAGE_COUNT;
		return this.failedPageStarts().has(pageStart);
	}

	retryPlaceholder(messageIndex: number): void {
		const temporary = this.visibleTemporary();
		if (temporary) return temporary.retryPlaceholder(messageIndex);
		const saved = this.saved;
		if (!saved || this.current().status !== "ready") return;
		const end = this.older.getSnapshot().runtimeBaseStart - 1;
		const size = HISTORY_PAGE_MESSAGE_COUNT;
		const start = Math.floor(messageIndex / size) * size;
		if (start < 0 || start > end || saved.pages.has(start)) return;
		const pageEnd = Math.min(end, start + size - 1);
		if (this.older.isRangeHydrated(start, pageEnd)) {
			this.clearFailedPage(start);
			return;
		}
		saved.pages.add(start);
		void this.loadPage(saved, start, pageEnd - start + 1);
	}

	private markFailedPage(pageStart: number) {
		this.failedPageStarts.update((set) => {
			if (set.has(pageStart)) return set;
			const next = new Set(set);
			next.add(pageStart);
			return next;
		});
	}

	private clearFailedPage(pageStart: number) {
		this.failedPageStarts.update((set) => {
			if (!set.has(pageStart)) return set;
			const next = new Set(set);
			next.delete(pageStart);
			return next;
		});
	}

	/** Reads the pages of the wanted range that are not loaded or on their way. */
	private fill() {
		const { saved, wanted } = this;
		if (!saved || !wanted || this.current().status !== "ready") return;
		const end = this.older.getSnapshot().runtimeBaseStart - 1;
		const first = Math.max(0, wanted.startIndex - HISTORY_PREFETCH_MESSAGES);
		const last = Math.min(end, wanted.endIndex + HISTORY_PREFETCH_MESSAGES);
		// Keeps the range loaded, and may put others back to placeholders.
		this.older.setPinnedRange(first, last);
		this.showPrefix();
		const size = HISTORY_PAGE_MESSAGE_COUNT;
		for (
			let start = Math.floor(first / size) * size;
			start <= last;
			start += size
		) {
			const pageEnd = Math.min(end, start + size - 1);
			if (
				this.older.isRangeHydrated(start, pageEnd) ||
				saved.pages.has(start)
			) {
				continue;
			}
			saved.pages.add(start);
			void this.loadPage(saved, start, pageEnd - start + 1);
		}
	}

	private async loadPage(
		saved: SavedHistory,
		startMessage: number,
		messageLimit: number,
	) {
		this.clearFailedPage(startMessage);
		try {
			const { history, fingerprint } = saved.temporary
				? (
						await this.client.chatTranscriptSnapshot(saved.sessionPath, {
							startMessage,
							messageLimit,
							includeMessageIndex: false,
						})
					).history
				: await this.client.loadHistory(saved.projectId, saved.sessionPath, {
						startMessage,
						messageLimit,
						includeMessageIndex: false,
						fingerprint: saved.fingerprint,
					});
			if (this.saved !== saved) return;
			if (!sameHistoryFingerprint(saved.fingerprint, fingerprint)) {
				// The file changed since the chat was read, so the page may not
				// be of the messages the placeholders stand for.
				if (
					this.rereadFor === undefined ||
					!sameHistoryFingerprint(this.rereadFor, fingerprint)
				) {
					this.rereadFor = fingerprint;
					void this.read(false, false, this.waiting);
				}
				return;
			}
			const start = history.windowStartMessage ?? startMessage;
			const { messages } = alignHistoryMessages(
				replayConversationEvents(history.events, this.context),
				this.older.getSnapshot().directory,
				start,
			);
			this.older.hydrate(start, messages);
			this.showPrefix();
		} catch {
			if (this.saved === saved) {
				this.markFailedPage(startMessage);
			}
		} finally {
			saved.pages.delete(startMessage);
		}
	}

	/** Shows the placeholders with the loaded messages in their places. */
	private showPrefix() {
		const { saved } = this;
		const { hydrated } = this.older.getSnapshot();
		if (!saved || saved.shown === hydrated) return;
		saved.shown = hydrated;
		// Not `buildHistoryPrefix`, which would build every placeholder again.
		const historyPrefix = saved.placeholders.slice();
		for (const [index, message] of hydrated) historyPrefix[index] = message;
		this.current.set({ ...this.current(), historyPrefix });
		const sessionKey = this.target?.sessionKey;
		if (sessionKey) {
			const cached = this.historyCache.get(sessionKey);
			if (
				cached &&
				cached.projectId === saved.projectId &&
				cached.sessionPath === saved.sessionPath &&
				sameHistoryFingerprint(cached.fingerprint, saved.fingerprint)
			) {
				cached.historyPrefix = historyPrefix;
				cached.saved = { ...saved, pages: new Set() };
			}
		}
	}

	private rememberHistory(sessionKey: string, entry: CachedTranscript) {
		this.historyCache.delete(sessionKey);
		this.historyCache.set(sessionKey, entry);
		while (this.historyCache.size > TRANSCRIPT_CACHE_CAPACITY) {
			const oldest = this.historyCache.keys().next().value;
			if (oldest === undefined) break;
			this.historyCache.delete(oldest);
		}
	}

	private rememberLive(sessionKey: string, entry: CachedLiveTranscript) {
		this.liveCache.delete(sessionKey);
		this.liveCache.set(sessionKey, entry);
		while (this.liveCache.size > TRANSCRIPT_CACHE_CAPACITY) {
			const oldest = this.liveCache.keys().next().value;
			if (oldest === undefined) break;
			this.liveCache.delete(oldest);
		}
	}

	private saveLiveSnapshot() {
		const target = this.target;
		if (!target || isTemporarySessionKey(target.sessionKey) || this.local)
			return;
		const state = this.current();
		if (
			state.status !== "ready" ||
			state.source !== "snapshot" ||
			state.conversation === null ||
			this.cursor.version <= 0
		) {
			return;
		}
		this.rememberLive(target.sessionKey, {
			version: this.cursor.version,
			projectId: target.projectId,
			sessionPath: target.sessionPath,
			conversation: state.conversation,
			older: this.older,
			saved: this.saved ? { ...this.saved, pages: new Set() } : undefined,
			historyPrefix: state.historyPrefix,
			historyMetadata: this.historyMetaSignal(),
			liveTail: this.liveTail ? { ...this.liveTail } : undefined,
			running: this.running,
			waiting: this.waiting,
			waitingClockStartedAtMs: state.waitingClockStartedAtMs,
			abortUnconfirmed: this.abortUnconfirmed(),
			liveTurn: this.liveTurnSignal(),
		});
	}

	/**
	 * Takes the message index a read came with, and gives the messages
	 * before the read's window, none of them loaded yet. A read with no
	 * index, as of a chat with no session file, has none before it.
	 */
	private prefixOf(
		projectId: string,
		result?: SessionHistoryResult,
		sessionPath?: string | null,
		temporaryKey?: string,
	) {
		this.failedPageStarts.set(new Set());
		const { messageIndex = [], windowStartMessage = 0 } = result?.history ?? {};
		this.older.initialize(messageIndex, windowStartMessage);
		const snapshot = this.older.getSnapshot();
		const placeholders = buildHistoryPrefix(snapshot);
		// Without the file's fingerprint a page could not be told from one of
		// a changed file, so the placeholders stay as they are.
		this.saved =
			placeholders.length > 0 &&
			(temporaryKey || sessionPath) &&
			result?.fingerprint
				? {
						projectId,
						sessionPath: temporaryKey ?? sessionPath!,
						fingerprint: result.fingerprint,
						temporary: temporaryKey !== undefined,
						placeholders,
						shown: snapshot.hydrated,
						pages: new Set(),
					}
				: undefined;
		return placeholders.length > 0 ? placeholders : noMessages;
	}

	/**
	 * Reads the chat's runtime state, then its snapshot if Pi is running, or
	 * its settled history if not. A truncated snapshot of a running turn keeps
	 * any already-shown conversation and waits for settlement; when nothing is
	 * shown yet (or a file write triggers `reloadWaitingHistory`), it falls
	 * back to the persisted session history (or `not_loaded` when no persisted
	 * messages exist yet) so the chat never sticks on the loading skeleton.
	 *
	 * `settled` marks the read made because a turn is over. A snapshot that
	 * is truncated then, or with no turn running, will not get better by
	 * waiting, so the settled history is read instead.
	 */
	private async read(
		settled = false,
		preloadHistory = false,
		reloadWaitingHistory = false,
		forceSnapshot = false,
		recoveryVersion?: number,
		preloadSnapshot = false,
	) {
		const read = ++this.reads;
		const target = this.target;
		if (!target) return;
		const { sessionKey } = target;
		this.historyCache.delete(sessionKey);
		this.liveCache.delete(sessionKey);
		const shown = this.current();
		const cursor = this.cursor;
		this.clearResyncRetry();
		cursor.reading = true;
		this.historyRead = undefined;
		this.waiting = false;
		if (shown.status !== "loading") {
			this.current.set({
				sessionKey,
				status: "loading",
				conversation: shown.conversation,
				historyPrefix: shown.historyPrefix,
				source: shown.source,
				waitingClockStartedAtMs: shown.waitingClockStartedAtMs,
			});
		}
		let waitingClockStartedAtMs: number | undefined;
		const finish = (
			next: Pick<ChatTranscriptState, "status" | "message"> &
				Partial<
					Pick<ChatTranscriptState, "conversation" | "historyPrefix" | "source">
				>,
		) => {
			this.current.set({
				sessionKey,
				// Not `shown`'s: a local turn may have been shown during the read.
				conversation: this.current().conversation,
				// Not `shown`'s: messages may have been loaded during the read.
				historyPrefix: this.current().historyPrefix,
				source: shown.source,
				waitingClockStartedAtMs,
				...next,
			});
		};
		let waitingFallback = false;
		try {
			const requestedAt = performance.now();
			const baseline =
				!forceSnapshot && cursor.version === 0 && target.sessionPath
					? this.client.syncSession(sessionKey, 0).catch(() => undefined)
					: undefined;
			const runtimePromise = this.client.chatState(sessionKey);
			// For idle saved sessions, overlap history loading with the runtime check
			// to eliminate a sequential IPC round-trip.
			let prefetchedHistory: Promise<SessionHistoryResult> | undefined;
			if (preloadHistory && target.sessionPath) {
				this.historyRead = { changed: false };
				prefetchedHistory = this.client.loadHistory(
					target.projectId,
					target.sessionPath,
					firstWindow,
				);
				// Prevent unhandled rejection if a newer read supersedes this one or Pi is running.
				void prefetchedHistory.catch(() => {});
			}
			// For sessions already known to be running, overlap the transcript snapshot
			// with the runtime check to eliminate a sequential IPC round-trip.
			let prefetchedSnapshot:
				| ReturnType<ChatTranscriptClient["chatTranscriptSnapshot"]>
				| undefined;
			if (preloadSnapshot) {
				prefetchedSnapshot = this.client.chatTranscriptSnapshot(
					sessionKey,
					firstWindow,
				);
				// Prevent unhandled rejection if Pi stopped meanwhile or a newer read supersedes this one.
				void prefetchedSnapshot.catch(() => {});
			}
			const runtime = await runtimePromise;
			if (this.reads !== read) return;
			const clearAcceptedIfIdle = () => {
				const acceptedAt = this.local?.acceptedAt;
				if (
					acceptedAt !== undefined &&
					acceptedAt <= requestedAt &&
					!chatRuntimeBusy(runtime)
				)
					this.local = undefined;
			};
			this.running = runtime?.snapshot.state === "running";
			if (runtime && (this.running || forceSnapshot)) {
				prefetchedHistory = undefined;
				this.historyRead = undefined;
				const snapshot = await (prefetchedSnapshot ??
					this.client.chatTranscriptSnapshot(sessionKey, firstWindow));
				if (this.reads !== read) return;
				cursor.version = snapshot.version;
				this.abortUnconfirmed.set(snapshot.abortUnconfirmed === true);
				const temporary = isTemporarySessionKey(sessionKey);
				if (
					snapshot.live.type !== "truncated" ||
					(temporary && shown.conversation === null)
				) {
					this.acknowledgeSavedLocal(snapshot.history.history);
					if (snapshot.live.type === "idle") clearAcceptedIfIdle();
					const base = conversationFromHistory(
						snapshot.history.history,
						this.context,
					);
					const snapshotPath = runtime.sessionPath ?? target.sessionPath;
					if (snapshotPath) {
						this.historyMetaSignal.set({
							sessionKey,
							sessionPath: snapshotPath,
							history: historyMetadata(snapshot.history.history),
						});
					}
					this.liveTail = undefined;
					this.waitingHistoryStale = false;
					batch(() => {
						finish({
							status: "ready",
							conversation: this.withLocal(base),
							historyPrefix: this.prefixOf(
								target.projectId,
								snapshot.history,
								snapshotPath,
								temporary ? sessionKey : undefined,
							),
							source: "snapshot",
						});
						this.waiting = snapshot.live.type === "truncated";
						this.liveTurnSignal.set(this.waiting || this.local !== undefined);
						if (
							snapshot.live.type === "active" &&
							snapshot.turnId !== undefined
						) {
							this.startTurn({
								turnId: snapshot.turnId,
								generation: snapshot.generation,
								events: snapshot.live.events,
								userImages: snapshot.liveUserImages,
								startedAtMs: snapshot.liveStartedAtMs,
							});
							const conversation = this.current().conversation!;
							this.showConversation(
								applyTurnTiming(
									conversation,
									this.context,
									snapshot.liveStartedAtMs,
									snapshot.liveElapsedMs,
								),
							);
						}
					});
					this.fill();
					return;
				}
				if (!settled && chatRuntimeBusy(runtime)) {
					if (runtime.activeTurn && snapshot.liveElapsedMs !== undefined)
						waitingClockStartedAtMs =
							performance.now() - snapshot.liveElapsedMs;
					this.waiting = true;
					this.liveTurnSignal.set(true);
					if (
						shown.conversation !== null &&
						shown.source === "snapshot" &&
						!reloadWaitingHistory &&
						!this.waitingHistoryStale
					) {
						finish({ status: shown.status === "ready" ? "ready" : "loading" });
						return;
					}
					this.waitingHistoryStale = false;
					waitingFallback = true;
				}
			} else {
				const synced = await baseline;
				if (this.reads !== read) return;
				cursor.version =
					recoveryVersion ??
					(synced?.type === "session.snapshot"
						? synced.snapshot.version
						: (synced?.patches.at(-1)?.version ?? cursor.version));
				this.abortUnconfirmed.set(false);
			}
			this.liveTail = undefined;
			// No snapshot can be had now: the settled history is what there is.
			const sessionPath = runtime?.sessionPath ?? target.sessionPath;
			let result: Pick<ChatTranscriptState, "status"> &
				Partial<
					Pick<ChatTranscriptState, "conversation" | "historyPrefix" | "source">
				>;
			if (sessionPath) {
				this.waitingHistoryStale = false;
				let settledHistory: SessionHistoryResult;
				if (prefetchedHistory && sessionPath === target.sessionPath) {
					settledHistory = await prefetchedHistory;
				} else {
					this.historyRead = { changed: false };
					settledHistory = await this.client.loadHistory(
						target.projectId,
						sessionPath,
						firstWindow,
					);
				}
				if (this.reads !== read) return;
				this.acknowledgeSavedLocal(settledHistory.history);
				clearAcceptedIfIdle();
				const saved = conversationFromHistory(
					settledHistory.history,
					this.context,
				);
				const historyPrefix = this.prefixOf(
					target.projectId,
					settledHistory,
					sessionPath,
				);
				const metadata = historyMetadata(settledHistory.history);
				this.historyMetaSignal.set({
					sessionKey,
					sessionPath,
					history: metadata,
				});
				if (
					settledHistory.fingerprint &&
					!this.running &&
					!this.historyRead?.changed
				) {
					this.rememberHistory(sessionKey, {
						version: cursor.version,
						projectId: target.projectId,
						sessionPath,
						fingerprint: settledHistory.fingerprint,
						conversation: saved,
						older: this.older,
						saved: this.saved ? { ...this.saved, pages: new Set() } : undefined,
						historyPrefix,
						history: metadata,
					});
				}
				const conversation = this.withLocal(
					this.external || waitingFallback
						? markExternalTurnLive(
								saved,
								performance.now(),
								shown.conversation?.active,
							)
						: saved,
				);
				if (
					waitingFallback &&
					conversation.messages.length === 0 &&
					historyPrefix.length === 0
				) {
					result = { status: "not_loaded" };
				} else {
					result = {
						status: "ready",
						conversation,
						historyPrefix,
						source: "history",
					};
				}
			} else if (isTemporarySessionKey(sessionKey) && shown.conversation) {
				result = {
					status: "ready",
					conversation: this.withLocal(
						this.temporaryBase(false, shown.conversation),
					),
				};
			} else if (this.running) {
				// A chat that was never saved, with turns that cannot be rebuilt.
				result = { status: "not_loaded" };
			} else {
				clearAcceptedIfIdle();
				result = {
					status: "ready",
					conversation: this.withLocal(
						replayConversationEvents([], this.context),
					),
					historyPrefix: this.prefixOf(target.projectId),
					source: "history",
				};
			}
			// Pi may have come up, or a turn started or ended, meanwhile.
			batch(() => {
				this.liveTurnSignal.set(
					Boolean(this.local || (waitingFallback && runtime?.activeTurn)),
				);
				finish(result);
			});
			this.fill();
		} catch (error) {
			if (this.reads !== read) return;
			if (waitingFallback) {
				const missingFile = isMissingHistoryFile(error);
				// The runtime path may be assigned before Pi writes it; an adopted
				// or opened saved path must already exist, even during a live turn.
				const unwrittenDraft = missingFile && !this.target?.sessionPath;
				if (unwrittenDraft || (!missingFile && shown.conversation !== null)) {
					finish({
						status: shown.conversation !== null ? "ready" : "not_loaded",
					});
					return;
				}
			}
			finish({
				status: "failed",
				message: error instanceof Error ? error.message : String(error),
			});
		} finally {
			if (this.reads === read) {
				cursor.reading = false;
				if (cursor.needed) void this.syncTarget();
			}
			if (this.reads === read && this.historyRead) {
				const { changed } = this.historyRead;
				this.historyRead = undefined;
				if (changed && (!this.running || this.waiting)) {
					void this.read(false, false, this.waiting);
				}
			}
		}
	}
}
