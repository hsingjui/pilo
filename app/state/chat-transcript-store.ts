import { type Accessor, computed, signal } from "@pilo-reactive";

import {
	alignHistoryMessages,
	buildHistoryPrefix,
	HISTORY_PAGE_MESSAGE_COUNT,
	HISTORY_PREFETCH_MESSAGES,
	INITIAL_HISTORY_MESSAGE_COUNT,
	sameHistoryFingerprint,
} from "@shared/chat/chat-history-window-model";
import {
	createChatHistoryWindowStore,
	type ChatHistoryWindowStore,
} from "@shared/chat/chat-history-window-store";
import type {
	PiloClientBootstrap,
	PiloClientEvent,
} from "@shared/api/pilo-client";
import type {
	SessionHistory,
	SessionHistoryFingerprint,
	SessionHistoryResult,
} from "@shared/api/sessions-types";
import type { AssistantPendingStatus } from "@shared/chat/chat-activity-state";
import { PILO_MARKERS } from "@shared/pilo-markers";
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
	ChatTranscriptSnapshot,
	ChatTranscriptWindow,
} from "@shared/api/host-methods";
import { isTemporarySessionKey } from "./app-state";
import {
	applyChatEvents,
	conversationFromHistory,
	conversationFromSnapshot,
	followsSnapshot,
	type LocalPromptEcho,
} from "./chat-transcript";
import type { SessionHistoryMetadata } from "./chat-run-config";
import {
	type CachedTranscript,
	type LocalTurn,
	type SavedHistory,
	firstWindow,
	historyMetadata,
	interruptTurn,
	isMissingHistoryFile,
	noMessages,
	piExited,
	settles,
	startsTurn,
	withoutLocalTurn,
	TRANSCRIPT_CACHE_CAPACITY,
} from "./chat-transcript-support";

export type ChatTranscriptClient = Pick<
	HostClient,
	"chatState" | "chatTranscriptSnapshot" | "loadHistory"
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
	// A temporary chat has no file to replay. Keep its reader and event cursor
	// alive until the shell commits cleanup, even while another chat is visible.
	private readonly temporary = new Map<string, ChatTranscriptStore>();
	private readonly visibleTemporary = signal<ChatTranscriptStore | null>(null);
	// Keep the original conversation for late events up to the idle proof.
	private readonly idleThrough = signal<number | null>(null);
	// This lifecycle notice follows its own cut, even when chat replay is unavailable.
	private readonly abortUnconfirmed = signal(false);
	// Temporary readers are created inside the navigation effect. Read their
	// signals from the owning store's memo, not a memo disposed on navigation.
	private displayed(): ChatTranscriptState {
		const state = this.current();
		if (this.idleThrough() === null) {
			return this.abortUnconfirmed()
				? { ...state, abortUnconfirmed: true }
				: state;
		}
		if (!state.conversation?.active) return state;
		return {
			...state,
			conversation: reduceConversationActions(
				state.conversation,
				[interruptTurn],
				this.context,
			),
		};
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
	/** Whether the file changed during the current history request. */
	private historyRead: { changed: boolean } | undefined;
	/** The chat's events since the read in flight was requested. */
	private buffer: PiloClientEvent[] | undefined;
	/** The saved snapshot's cut, or the last event consumed by a temporary chat. */
	private cut:
		| Pick<
				ChatTranscriptSnapshot,
				"sessionKey" | "generation" | "eventSequence"
		  >
		| undefined;
	private abortStatusCut:
		| Pick<ChatTranscriptSnapshot, "generation" | "eventSequence">
		| undefined;
	/** Whether a truncated snapshot's turn is being waited out. */
	private waiting = false;
	/** The newest Pi process of the chat that a read or an event has shown. */
	private seen: number | undefined;
	/** Whether the last read found Pi running for the chat. */
	private running = false;
	/** Whether a snapshot was already tried for the turn now running. */
	private tried = false;
	/**
	 * Whether the chat is a new one that nothing was read for: its first Pi
	 * starts after the chat was opened, so each of its events arrives here.
	 */
	private fresh = false;
	/** The prompt sent from this app that Pi has not echoed yet. */
	private local: LocalTurn | undefined;
	/** Unconfirmed prompts of chats switched away from before Pi could replay them. */
	private readonly parkedLocalTurns = new Map<string, LocalTurn>();
	/** Retain local images and the submit clock if a snapshot rebuilds this turn. */
	private localPromptEcho:
		| (LocalPromptEcho & { generation: number })
		| undefined;
	/**
	 * Whether an external Pi runs a turn in the open chat's session: its
	 * saved history then ends in that turn, which shows as running.
	 */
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
			if (!transcript) {
				transcript = new ChatTranscriptStore(this.client, this.context);
				this.temporary.set(target.sessionKey, transcript);
				// noSession has no replayable history or live snapshot. Read the
				// event stream from the first event we receive instead.
				opening = transcript.openTarget(target, connected, {
					freshDraft: true,
				});
			}
			this.visibleTemporary.set(transcript);
			if (this.target) this.closeTarget();
			return opening ?? Promise.resolve();
		}
		this.visibleTemporary.set(null);
		return this.openTarget(target, connected, options);
	}

	private openTarget(
		target: ChatTranscriptTarget,
		connected: boolean,
		options?: ChatTranscriptOpenOptions,
	) {
		const freshDraft = options?.freshDraft;
		this.reset();
		this.target = target;
		this.fresh = !!freshDraft;
		this.external = options?.external ?? false;
		this.local = this.parkedLocalTurns.get(target.sessionKey);
		this.parkedLocalTurns.delete(target.sessionKey);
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
						? markExternalTurnLive(cached.conversation)
						: cached.conversation,
					historyPrefix: cached.historyPrefix,
					source: "history",
				});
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
			? this.read(false, options?.knownRunning === false)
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
		if (this.visibleTemporary() === transcript) this.visibleTemporary.set(null);
		transcript.closeTarget();
	}

	private closeTarget() {
		this.reset();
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
				conversation: markExternalTurnLive(state.conversation),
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
		if (this.running && !this.waiting) return;
		if (this.historyRead) {
			this.historyRead.changed = true;
			return;
		}
		const { status, source } = this.current();
		if (
			(status === "ready" && source === "history") ||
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
			this.parkedLocalTurns.has(sessionKey) ||
			(this.current().sessionKey === sessionKey &&
				this.idleThrough() === null &&
				this.liveTurnSignal())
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
			(open
				? this.local
				: isTemporarySessionKey(sessionKey) ||
					this.parkedLocalTurns.has(sessionKey))
		)
			return null;
		if (open && this.idleThrough() !== null) this.finishTemporaryRecovery();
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
		if (open) {
			this.local = local;
			this.applyLocal(local.actions);
			this.liveTurnSignal.set(true);
		} else {
			this.parkLocal(local);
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
				(!this.running || this.buffer) &&
				!isTemporarySessionKey(local.target.sessionKey)
			)
				void this.read();
			return;
		}
		for (const parked of this.parkedLocalTurns.values()) {
			if (parked.prompt.clientMessageId !== clientMessageId) continue;
			if (status === undefined) parked.acceptedAt = performance.now();
			parked.actions.push(action);
			break;
		}
	}

	/** Takes back a local turn whose prompt did not start a turn. */
	dropLocal(clientMessageId: string) {
		for (const transcript of this.temporary.values()) {
			transcript.dropLocal(clientMessageId);
		}
		if (this.local?.prompt.clientMessageId !== clientMessageId) {
			for (const [sessionKey, parked] of this.parkedLocalTurns) {
				if (parked.prompt.clientMessageId !== clientMessageId) continue;
				this.parkedLocalTurns.delete(sessionKey);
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
			Boolean(conversation.active && (this.cut !== undefined || this.waiting)),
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

	private parkLocal(local: LocalTurn) {
		const key = local.target.sessionKey;
		this.parkedLocalTurns.delete(key);
		this.parkedLocalTurns.set(key, local);
		if (this.parkedLocalTurns.size > TRANSCRIPT_CACHE_CAPACITY) {
			const oldest = this.parkedLocalTurns.keys().next();
			if (!oldest.done) this.parkedLocalTurns.delete(oldest.value);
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
		for (const [key, local] of this.parkedLocalTurns) {
			if (matches(local.target)) this.parkedLocalTurns.delete(key);
		}
		if (this.local && this.target && matches(this.target))
			this.dropLocal(this.local.prompt.clientMessageId);
	}

	/** Forgets the open chat's view, and drops a read of it in flight. */
	private reset() {
		if (
			this.local &&
			this.target &&
			!isTemporarySessionKey(this.target.sessionKey)
		) {
			this.local.target = this.target;
			this.parkLocal(this.local);
		}
		this.reads += 1;
		this.historyRead = undefined;
		this.older = createChatHistoryWindowStore();
		this.saved = undefined;
		this.wanted = undefined;
		this.rereadFor = undefined;
		this.joined = undefined;
		this.target = undefined;
		this.buffer = undefined;
		this.cut = undefined;
		this.abortStatusCut = undefined;
		this.abortUnconfirmed.set(false);
		this.idleThrough.set(null);
		this.waiting = false;
		this.seen = undefined;
		this.running = false;
		this.tried = false;
		this.fresh = false;
		this.local = undefined;
		this.localPromptEcho = undefined;
		this.external = false;
		this.failedPageStarts.set(new Set());
		this.liveTurnSignal.set(false);
		this.historyMetaSignal.set(null);
	}

	/** Reads the visible saved chat or draft again, for a manual retry. */
	refresh() {
		return this.target ? this.read() : Promise.resolve();
	}

	/** Reloads replayable history; temporary chats keep their event cursor. */
	resync() {
		return this.refresh();
	}

	/** Drops accepted background echoes proven idle by a bootstrap after an event gap. */
	reconcileParkedLocalTurns(
		chatSessions: PiloClientBootstrap["chatSessions"],
		requestedAt: number,
	) {
		for (const [key, local] of this.parkedLocalTurns) {
			if (local.acceptedAt === undefined || local.acceptedAt > requestedAt)
				continue;
			if (
				!chatRuntimeBusy(chatSessions.find((chat) => chat.sessionKey === key))
			)
				this.parkedLocalTurns.delete(key);
		}
	}

	/** Ends orphaned replies after a confirmed event gap, without replacing messages. */
	reconcileTemporaryTurns({
		chatSessions,
		latestSequence,
	}: Pick<PiloClientBootstrap, "chatSessions" | "latestSequence">) {
		for (const [sessionKey, transcript] of this.temporary) {
			if (
				!transcript.liveTurnSignal() ||
				transcript.local ||
				!transcript.cut ||
				transcript.cut.eventSequence > latestSequence
			) {
				continue;
			}
			const runtime = chatSessions.find(
				(chat) => chat.sessionKey === sessionKey,
			);
			if (runtime?.activeTurn === false) {
				transcript.idleThrough.set(latestSequence);
			}
		}
	}

	private finishTemporaryRecovery() {
		this.liveTurnSignal.set(false);
		this.abortUnconfirmed.set(false);
		if (this.current().conversation?.active) this.applyLocal([interruptTurn]);
		this.idleThrough.set(null);
	}

	private acknowledgeLocal(
		text: string,
		generation: number,
		sequence?: number,
	) {
		const prompt = this.local?.prompt;
		if (prompt && prompt.text === text) {
			this.localPromptEcho = {
				text,
				images: prompt.images,
				clientMessageId: prompt.clientMessageId,
				workClockStartedAtMs: prompt.workClockStartedAtMs,
				generation,
				sequence,
			};
		} else if (
			this.localPromptEcho?.generation !== generation ||
			this.localPromptEcho.sequence !== sequence
		) {
			this.localPromptEcho = undefined;
		}
		this.local = undefined;
	}

	/** Takes a batch of runtime events, in order, of any chat or of none. */
	receive(events: readonly PiloClientEvent[]) {
		for (const transcript of this.temporary.values())
			transcript.receive(events);
		const sessionKey = this.target?.sessionKey;
		if (sessionKey === undefined && this.parkedLocalTurns.size === 0) return;
		const temporary =
			sessionKey !== undefined &&
			!this.target?.sessionPath &&
			isTemporarySessionKey(sessionKey);
		const later: PiloClientEvent[] = [];
		let turnOver = false;
		let idleThrough = this.idleThrough();
		for (const event of events) {
			if (sessionKey === undefined || event.sessionKey !== sessionKey) {
				if (event.sessionKey !== undefined) {
					const local = this.parkedLocalTurns.get(event.sessionKey);
					if (
						local &&
						((event.type === "user_message_start" &&
							event.text === local.prompt.text) ||
							(event.type === "assistant_message_end" &&
								local.acceptedAt !== undefined))
					)
						this.parkedLocalTurns.delete(event.sessionKey);
				}
				continue;
			}
			const activeProcessEvent =
				this.cut !== undefined
					? "generation" in event &&
						(event.generation > this.cut.generation ||
							(event.generation === this.cut.generation &&
								event.sequence > this.cut.eventSequence))
					: this.fresh ||
						this.buffer !== undefined ||
						this.running ||
						this.showsNewProcess(event);
			if (temporary && (!activeProcessEvent || !("generation" in event))) {
				continue;
			}
			const started = startsTurn(event);
			const settled = settles(event);
			const restarted =
				temporary &&
				this.cut !== undefined &&
				"generation" in event &&
				event.generation > this.cut.generation;
			// Bootstrap reads activity after taking its sequence. Let late output
			// (including the actual end) still land on the recovered reply.
			if (
				idleThrough !== null &&
				event.sequence > idleThrough &&
				(restarted || event.type === "user_message_start")
			) {
				this.flush(later);
				this.finishTemporaryRecovery();
				idleThrough = null;
			}
			turnOver ||= settled;
			if (activeProcessEvent) {
				this.observeAbortStatus(event, settled);
				if (started) this.liveTurnSignal.set(true);
				else if (
					(settled && (temporary || !this.local)) ||
					(restarted && !this.local)
				)
					this.liveTurnSignal.set(false);
			}
			// A saved chat may still be starting a new Pi when the old one exits.
			if (activeProcessEvent && event.type === "user_message_start") {
				this.acknowledgeLocal(event.text, event.generation, event.sequence);
			} else if (activeProcessEvent && settled) {
				if (temporary && this.local) {
					if (event.type !== "assistant_message_end") {
						this.flush(later);
						this.dropLocal(this.local.prompt.clientMessageId);
					}
					this.local = undefined;
				}
				// A snapshot in flight may be from before this turn finished.
				if (event.type !== "assistant_message_end")
					this.localPromptEcho = undefined;
			}
			if (temporary && "generation" in event) {
				// A snapshot cut would also skip reconnect replay that noSession
				// never writes to disk. Advance only over events we received.
				this.cut = {
					sessionKey,
					generation: event.generation,
					eventSequence: event.sequence,
				};
				if (restarted || (settled && event.type !== "assistant_message_end")) {
					this.flush(later);
					if (this.current().conversation?.active) {
						this.applyLocal([interruptTurn]);
					}
				}
				later.push(event);
				if (idleThrough !== null && event.sequence >= idleThrough && settled) {
					this.flush(later);
					this.finishTemporaryRecovery();
					idleThrough = null;
				}
			} else if (this.buffer) {
				// Looked at when the read in flight is done.
				this.buffer.push(event);
			} else if (this.cut) {
				if ("generation" in event && event.generation > this.cut.generation) {
					// Pi was restarted: the snapshot is of the old process.
					this.flush(later);
					void this.read();
				} else if (followsSnapshot(this.cut, event)) {
					if (event.type === "pi_reattached" || piExited(event)) {
						// Reattachment may have missed Pi events without a Host stream
						// gap; a Pi that exited leaves the settled history, without
						// the turn it may have been running.
						this.flush(later);
						void this.read();
					} else {
						later.push(event);
					}
				}
				this.see(event);
			} else if (this.fresh && "generation" in event) {
				// A new chat's first Pi: all of its events follow the empty
				// conversation, so they are applied as they come, without a
				// snapshot read that would replace the turn on screen.
				this.fresh = false;
				this.running = true;
				this.cut = {
					sessionKey,
					generation: event.generation,
					eventSequence: event.sequence - 1,
				};
				later.push(event);
				this.see(event);
			} else {
				this.react(event);
			}
		}
		this.flush(later);
		if (turnOver) {
			// What could not be loaded during the turn may be loadable now.
			this.rereadFor = undefined;
			this.fill();
		}
	}

	private updateAbortStatus(
		generation: number,
		eventSequence: number,
		unconfirmed: boolean,
	) {
		const cut = this.abortStatusCut;
		if (
			(this.seen !== undefined && generation < this.seen) ||
			(cut &&
				(generation < cut.generation || eventSequence <= cut.eventSequence))
		)
			return;
		this.abortStatusCut = { generation, eventSequence };
		this.abortUnconfirmed.set(unconfirmed);
	}

	private observeAbortStatus(event: PiloClientEvent, settled: boolean) {
		if (!("generation" in event)) return;
		if (
			event.type === "extension_ui_request" &&
			event.method === "setWidget" &&
			event.widgetKey === PILO_MARKERS.STREAM_GUARD
		) {
			this.updateAbortStatus(
				event.generation,
				event.sequence,
				event.widgetLines?.[0] === "abort_unconfirmed",
			);
		} else if (
			settled ||
			event.type === "user_message_start" ||
			event.type === "auto_retry_start" ||
			(this.abortStatusCut && event.generation > this.abortStatusCut.generation)
		) {
			this.updateAbortStatus(event.generation, event.sequence, false);
		}
	}

	/**
	 * Takes an event of a chat that has no snapshot to apply it to, and reads
	 * the chat when the event says a read could now give more than the last.
	 */
	private react(event: PiloClientEvent) {
		const { status } = this.current();
		const turnOver = settles(event);
		if (turnOver) this.tried = false;
		if (this.waiting) {
			// The turn a truncated snapshot could not rebuild is over.
			if (turnOver) void this.read(true);
		} else if (this.showsNewProcess(event)) {
			// Pi came up for the chat, as it does when the first prompt is sent.
			void this.read();
		} else if (this.running && status !== "failed") {
			if (turnOver) {
				// The settled history has that turn now.
				void this.read(true);
			} else if (startsTurn(event) && !this.tried) {
				// A turn the runtime can rebuild puts the chat back on a
				// snapshot; try only once per turn.
				this.tried = true;
				void this.read();
			}
		}
		this.see(event);
	}

	/**
	 * Whether the event shows a Pi process running for the chat that the last
	 * read did not find: its process reached the running state, or it is the
	 * first event of a process newer than any seen so far.
	 */
	private showsNewProcess(event: PiloClientEvent) {
		if (!("generation" in event)) return false;
		if (this.seen === undefined || event.generation > this.seen) {
			return event.type !== "process_state" || event.state === "running";
		}
		return (
			!this.running &&
			event.type === "process_state" &&
			event.state === "running"
		);
	}

	private see(event: PiloClientEvent) {
		if ("generation" in event) this.sawProcess(event.generation);
	}

	private sawProcess(generation: number) {
		if (this.seen === undefined || generation > this.seen) {
			this.seen = generation;
		}
	}

	/**
	 * Loads the placeholders among messages `startIndex` to `endIndex` of
	 * `messages()`, the range a list shows, and a few around them, in the
	 * WebUI's pages. The messages stay loaded while they are in the range
	 * last asked for; of the others, only the most recently loaded are kept.
	 * Asking for messages that are loaded reads nothing.
	 */
	loadRange(startIndex: number, endIndex: number) {
		this.wanted = { startIndex, endIndex };
		this.fill();
	}

	isPlaceholderFailed(messageIndex: number): boolean {
		const pageStart =
			Math.floor(messageIndex / HISTORY_PAGE_MESSAGE_COUNT) *
			HISTORY_PAGE_MESSAGE_COUNT;
		return this.failedPageStarts().has(pageStart);
	}

	retryPlaceholder(messageIndex: number): void {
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
			const { history, fingerprint } = await this.client.loadHistory(
				saved.projectId,
				saved.sessionPath,
				{
					startMessage,
					messageLimit,
					includeMessageIndex: false,
					fingerprint: saved.fingerprint,
				},
			);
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

	/**
	 * Takes the message index a read came with, and gives the messages
	 * before the read's window, none of them loaded yet. A read with no
	 * index, as of a chat with no session file, has none before it.
	 */
	private prefixOf(
		projectId: string,
		result?: SessionHistoryResult,
		sessionPath?: string | null,
	) {
		this.failedPageStarts.set(new Set());
		const { messageIndex = [], windowStartMessage = 0 } = result?.history ?? {};
		this.older.initialize(messageIndex, windowStartMessage);
		const snapshot = this.older.getSnapshot();
		const placeholders = buildHistoryPrefix(snapshot);
		// Without the file's fingerprint a page could not be told from one of
		// a changed file, so the placeholders stay as they are.
		this.saved =
			placeholders.length > 0 && sessionPath && result?.fingerprint
				? {
						projectId,
						sessionPath,
						fingerprint: result.fingerprint,
						placeholders,
						shown: snapshot.hydrated,
						pages: new Set(),
					}
				: undefined;
		return placeholders.length > 0 ? placeholders : noMessages;
	}

	private flush(events: PiloClientEvent[]) {
		const state = this.current();
		if (events.length === 0 || !state.conversation || !this.cut) return;
		const conversation = applyChatEvents(
			state.conversation,
			events.splice(0),
			this.context,
		);
		if (conversation !== state.conversation) {
			this.current.set({ ...state, conversation });
		}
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
	) {
		const read = ++this.reads;
		const target = this.target;
		if (!target) return;
		const { sessionKey } = target;
		this.historyCache.delete(sessionKey);
		const shown = this.current();
		const abortStatusBeforeRead = this.abortStatusCut;
		this.historyRead = undefined;
		this.buffer = [];
		this.cut = undefined;
		this.waiting = false;
		this.fresh = false;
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
		/** Ends the read; `after` is the snapshot's cut, when it took one. */
		const finish = (
			next: Pick<ChatTranscriptState, "status" | "message"> &
				Partial<
					Pick<ChatTranscriptState, "conversation" | "historyPrefix" | "source">
				>,
			after = -1,
		) => {
			const buffered = this.buffer ?? [];
			this.buffer = undefined;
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
			return buffered.filter((event) => event.sequence > after);
		};
		let after = -1;
		let waitingFallback = false;
		try {
			const requestedAt = performance.now();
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
			if (runtime) this.sawProcess(runtime.snapshot.generation);
			this.running = runtime?.snapshot.state === "running";
			if (this.running) {
				prefetchedHistory = undefined;
				this.historyRead = undefined;
				const snapshot = await this.client.chatTranscriptSnapshot(
					sessionKey,
					firstWindow,
				);
				if (this.reads !== read) return;
				this.updateAbortStatus(
					snapshot.generation,
					snapshot.eventSequence,
					snapshot.abortUnconfirmed === true,
				);
				const events = this.buffer ?? [];
				if (
					snapshot.live.type !== "truncated" &&
					events.some(
						(event) =>
							event.type === "pi_reattached" &&
							followsSnapshot(snapshot, event),
					)
				) {
					void this.read();
					return;
				}
				this.acknowledgeSavedLocal(snapshot.history.history);
				if (this.local && snapshot.live.type === "active") {
					const echo = snapshot.live.events.findLast(
						(event) => event.type === "user_message_start",
					);
					if (echo) this.acknowledgeLocal(echo.text, snapshot.generation);
				}
				const conversation = conversationFromSnapshot(
					snapshot,
					events,
					this.context,
					this.localPromptEcho?.generation === snapshot.generation
						? this.localPromptEcho
						: undefined,
				);
				if (conversation) {
					if (snapshot.live.type === "idle") clearAcceptedIfIdle();
					// An idle snapshot after the echo no longer needs local turn data.
					if (
						snapshot.live.type === "idle" &&
						(this.localPromptEcho?.sequence ?? -1) <= snapshot.eventSequence
					) {
						this.localPromptEcho = undefined;
					}
					this.cut = {
						sessionKey,
						generation: snapshot.generation,
						eventSequence: snapshot.eventSequence,
					};
					const snapshotPath = runtime?.sessionPath ?? target.sessionPath;
					if (snapshotPath) {
						this.historyMetaSignal.set({
							sessionKey,
							sessionPath: snapshotPath,
							history: historyMetadata(snapshot.history.history),
						});
					}
					const buffered = finish({
						status: "ready",
						conversation: this.withLocal(conversation),
						historyPrefix: this.prefixOf(
							target.projectId,
							snapshot.history,
							snapshotPath,
						),
						source: "snapshot",
					});
					let live =
						snapshot.live.type === "active" || this.local !== undefined;
					for (const event of events) {
						if (!followsSnapshot(snapshot, event)) continue;
						if (startsTurn(event)) live = true;
						else if (settles(event)) live = false;
					}
					this.liveTurnSignal.set(live || this.local !== undefined);
					this.fill();
					for (const event of buffered) this.see(event);
					if (this.seen !== undefined && this.seen > snapshot.generation) {
						void this.read();
					}
					return;
				}
				after = snapshot.eventSequence;
				if (!settled && chatRuntimeBusy(runtime)) {
					if (runtime?.activeTurn && snapshot.liveElapsedMs !== undefined) {
						waitingClockStartedAtMs =
							performance.now() - snapshot.liveElapsedMs;
					}
					if (shown.conversation !== null && !reloadWaitingHistory) {
						this.liveTurnSignal.set(Boolean(this.local || runtime?.activeTurn));
						const later = finish({ status: "loading" }, after);
						this.waiting = true;
						// The turn may have settled while the snapshot was on its way.
						for (const event of later) this.receive([event]);
						return;
					}
					this.waiting = true;
					waitingFallback = true;
				}
			} else if (this.abortStatusCut === abortStatusBeforeRead) {
				this.abortUnconfirmed.set(false);
			}
			// No snapshot can be had now: the settled history is what there is.
			const sessionPath = runtime?.sessionPath ?? target.sessionPath;
			let result: Pick<ChatTranscriptState, "status"> &
				Partial<
					Pick<ChatTranscriptState, "conversation" | "historyPrefix" | "source">
				>;
			if (sessionPath) {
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
						? markExternalTurnLive(saved)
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
			this.liveTurnSignal.set(
				Boolean(this.local || (waitingFallback && runtime?.activeTurn)),
			);
			for (const event of finish(result, after)) this.receive([event]);
			this.fill();
		} catch (error) {
			if (this.reads !== read) return;
			if (waitingFallback) {
				const missingFile = isMissingHistoryFile(error);
				// The runtime path may be assigned before Pi writes it; an adopted
				// or opened saved path must already exist, even during a live turn.
				const unwrittenDraft = missingFile && !this.target?.sessionPath;
				if (unwrittenDraft || (!missingFile && shown.conversation !== null)) {
					const later = finish(
						{ status: shown.conversation !== null ? "ready" : "not_loaded" },
						after,
					);
					for (const event of later) this.receive([event]);
					return;
				}
			}
			const later = finish({
				status: "failed",
				message: error instanceof Error ? error.message : String(error),
			});
			for (const event of later) this.receive([event]);
		} finally {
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
