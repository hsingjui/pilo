import {
	type Accessor,
	batch,
	computed,
	effect,
	lifecycle,
	signal,
	untracked,
} from "nsh";
import { Storage } from "nsh";

import { LOCAL_HOST_ID } from "@shared/host-id";
import type { ChatSessionRuntimeState } from "@shared/api/chat-session-types";
import type {
	PiCompactionResult,
	PiPromptResult,
} from "@shared/api/pi-runtime-types";
import {
	discardRemovedChatFiles,
	retainChatFiles,
} from "@shared/chat/chat-file-lifecycle";
import {
	fileMentionValue,
	readChatMentionDraft,
	removeChatMention,
} from "@shared/chat/chat-mentions";
import {
	isChatInputHistoryCursorValid,
	moveChatInputHistory,
	type ChatInputHistoryDirection,
} from "@shared/chat/chat-input-history-cursor";
import {
	createChatSubmission,
	summarizeChatImages,
	chatSubmissionHasContent,
	chatSubmissionMessage,
	chatSubmissionRpcFields,
	type ChatImageAttachment,
	type ChatSubmission,
} from "@shared/chat/chat-submission";
import {
	createPiCommandSuggestions,
	createPiExtensionCommandNames,
	parseSlashCommand,
} from "@shared/chat/pi-command-suggestions";
import {
	COMPOSER_SEND_MODE_STORAGE_KEY,
	DEFAULT_COMPOSER_SEND_MODE,
	isPersistedComposerSendMode,
	type ComposerSendMode,
	type PersistedComposerSendMode,
} from "@shared/chat/send-mode";
import type { PiModel } from "@shared/api/pi-runtime-types";
import {
	sessionMentionValue,
	type SessionMention,
} from "@shared/chat/session-mentions";
import type { ComposerSuggestion } from "@shared/chat/composer-suggestions";
import {
	chatRuntimeAcceptsCommands,
	chatRuntimeBusy,
	chatRuntimeProcessLive,
	chatRuntimeHasOpenTurn,
	runtimeSessionPathKey,
} from "@shared/chat/chat-session-runtime-model";
import { ChatSubmitAttempt } from "@shared/chat/chat-submit-attempt";
import { appLocale, t } from "../shell/i18n";
import { rememberLocalChatImages } from "../chat/chat-user-image-cache";
import type { ChatExtensionUi } from "../chat/chat-extension-prompt";
import { requestPiRpcOutcome, requestPiRpcReply } from "../client/chat-rpc";
import type { HostClient } from "@shared/api/host-client";
import type { ChatInterruptResult } from "@shared/api/host-methods";
import type { DesktopShell } from "../shell/desktop-shell";
import {
	type AppState,
	chatSendIssueKey,
	isExternalTurnOpen,
	isTemporarySessionKey,
} from "../state/app-state";
import type { AppStore } from "../state/app-store";
import type { ChatTranscriptStore } from "../state/chat-transcript-store";
import type { ModelCatalogStore } from "../state/model-catalog";
import { ComposerAttachments } from "./composer-attachments";
import { ComposerCommandCatalog } from "./composer-command-catalog";
import {
	ComposerDraftRepository,
	EMPTY_DRAFT,
	type ComposerDraft,
	type ComposerDraftTextStorage,
	type ComposerTarget,
} from "./composer-drafts";
import { ComposerInputHistory } from "./composer-input-history";

export type {
	ComposerTarget,
	ComposerDraftTextStorage,
} from "./composer-drafts";

export type ComposerClient = Pick<
	HostClient,
	| "startChat"
	| "chatState"
	| "sendChatCommand"
	| "connectEvents"
	| "searchProjectFiles"
	| "uploadChatFile"
	| "removeChatFile"
> &
	Partial<Pick<HostClient, "interruptChat" | "supportsChatInterrupt">>;

export type ComposerViewState = {
	value: string;
	caret: number;
	composing: boolean;
	sending: boolean;
	dragging: boolean;
	sendMode: ComposerSendMode;
	images: ChatImageAttachment[];
	status: string | null;
};

export type ComposerQueueKind = "steer" | "follow_up";

export type ComposerQueueEnqueueResult =
	| "queued"
	| "started"
	| "handled"
	| "cancelled";

/** Tracks queued messages per session for edits, replay, and stop/send-now coordination. */
export type ComposerQueue = {
	readonly queueOwner?: string;
	busy: (sessionKey: string) => boolean;
	enqueue: (
		target: ComposerTarget,
		kind: ComposerQueueKind,
		submission: ChatSubmission,
		canDispatch?: () => boolean,
		beforeSend?: (canContinue: () => boolean) => Promise<boolean>,
	) => Promise<ComposerQueueEnqueueResult | void>;
	adoptQueued?: (
		sessionKey: string,
		kind: ComposerQueueKind,
		submission: ChatSubmission,
	) => void;
	trackPrompt?: (
		sessionKey: string,
		submission: ChatSubmission,
	) => (outcome?: "queued" | "unconfirmed") => Promise<boolean>;
	sendNow?: (
		target: ComposerTarget,
		submission: ChatSubmission,
		composer: ComposerStore,
		canDispatchPrompt: () => boolean,
	) => Promise<boolean>;
	clearForStop?: (
		target: ComposerTarget,
		composer: ComposerStore,
		interrupt?: () => Promise<ChatInterruptResult>,
	) => Promise<void>;
};

type PrepareToSend = (
	sessionKey: string,
	ensureReady?: () => Promise<boolean>,
	inBackground?: boolean,
) => Promise<boolean>;

type SendPreparation = ((
	ensureReady?: () => Promise<boolean>,
	canContinue?: () => boolean,
) => Promise<boolean>) & { cancel?: () => void };

type CaptureBeforeSend = (
	sessionKey: string,
	inBackground?: boolean,
) => SendPreparation;

/** Toast-like feedback emitted by slash commands (e.g. `/compact`). */
export type ComposerNotice = {
	variant?: "default" | "success" | "info" | "warning" | "error";
	title: string;
	description?: string;
};

/** Where a prompt that starts a turn shows before Pi echoes it. */
export type ComposerTranscript = Pick<
	ChatTranscriptStore,
	"submitLocal" | "setLocalStatus" | "dropLocal"
> &
	Partial<Pick<ChatTranscriptStore, "hasLiveTurn">>;

/** How long Pi may take to accept a prompt, as the WebUI waits. */
const PROMPT_REPLY_TIMEOUT_MS = 120_000;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * Draft text and images are isolated per session (`sessionKey`) to avoid
 * cross-talk across parallel chats. History and non-destructive send mode
 * (`steer` / `follow_up`) persist in `Storage`.
 */
export class ComposerStore {
	private readonly client: ComposerClient;
	private readonly shell?: Pick<DesktopShell, "readLocalFile">;
	private readonly hostId: string;
	private readonly app: Accessor<AppState>;
	private readonly activeModel?: Accessor<PiModel | null>;
	private readonly catalog?: Pick<ModelCatalogStore, "state" | "refresh">;
	private readonly beforeSend?: PrepareToSend;
	private readonly captureBeforeSend?: CaptureBeforeSend;
	private readonly extensionUi?: Pick<
		ChatExtensionUi,
		| "hasPending"
		| "beginStartup"
		| "cancelStartupApproval"
		| "waitForStartupApproval"
	>;
	private readonly startsInFlight = new Set<string>();
	private readonly queue?: ComposerQueue;
	private readonly transcript?: ComposerTranscript;
	private readonly onPendingDraft?: (
		target: ComposerTarget,
		text: string | null,
	) => void;
	private readonly onUnsentDraft?: (
		target: ComposerTarget,
		text: string | null,
	) => void;
	private readonly onPromptStarted?: (
		target: ComposerTarget,
		text: string,
	) => void;
	private readonly onNewChat?: () => void;
	private readonly onCompacted?: (result: PiCompactionResult) => void;
	private readonly onNotice?: (notice: ComposerNotice) => void;
	private readonly onSendIssue?: AppStore["updateSendIssue"];
	private readonly draftRepo: ComposerDraftRepository;
	private readonly history: ComposerInputHistory;
	private readonly commandCatalog: ComposerCommandCatalog;
	private readonly attachments: ComposerAttachments;
	private readonly sessionStatuses = new Map<string, string>();
	private persistedSendMode: PersistedComposerSendMode =
		DEFAULT_COMPOSER_SEND_MODE;
	private readonly pendingCompactMap = signal<ReadonlyMap<string, string>>(
		new Map(),
	);
	private readonly stateSignal = signal<ComposerViewState>({
		value: "",
		caret: 0,
		composing: false,
		sending: false,
		dragging: false,
		sendMode: DEFAULT_COMPOSER_SEND_MODE,
		images: [],
		status: null,
	});
	private readonly targetSignal = signal<ComposerTarget | null>(null);
	private readonly lastSubmissionSignal = signal<{ sessionKey: string } | null>(
		null,
	);
	private readonly fileSuggestionsSignal = signal<
		readonly ComposerSuggestion[]
	>([]);
	private draftVersion = 0;
	private targetVersion = 0;
	private readonly removedFilePaths = new Set<string>();
	private historyCursor: number | null = null;
	/**
	 * The blocking send in flight (`/compact`, `send_now`, extension commands,
	 * or sends without a queue), so Stop can end it at any stage.
	 */
	private readonly activeSubmits = signal<
		ReadonlyMap<string, ChatSubmitAttempt>
	>(new Map());
	/**
	 * A plain prompt that is starting Pi or awaiting Pi's prompt reply while
	 * allowing immediate follow-up/steer messages to queue behind it.
	 */
	private readonly startingPrompts = new Map<
		string,
		{ attempt: ChatSubmitAttempt; settled: Promise<boolean> }
	>();
	private readonly pendingDraftSubmits = new Map<string, ChatSubmitAttempt>();
	private readonly startingPromptSessions = signal<ReadonlySet<string>>(
		new Set(),
	);
	private readonly stoppingTurns = new Map<string, Promise<boolean>>();
	private fileQueryRequest = 0;

	readonly state: Accessor<ComposerViewState>;
	readonly status: Accessor<string | null>;
	readonly target: Accessor<ComposerTarget | null>;
	/** A new token for each message submitted from this composer. */
	readonly lastSubmission = () => this.lastSubmissionSignal();
	readonly commands: Accessor<readonly ComposerSuggestion[]>;
	readonly fileSuggestions: Accessor<readonly ComposerSuggestion[]>;
	private readonly sendIssues: Accessor<AppState["sendIssues"]>;
	private readonly appProjects: Accessor<AppState["projects"]>;
	private readonly appSessionIndexes: Accessor<AppState["sessionIndexes"]>;
	private readonly sessionMentionsComputed: Accessor<readonly SessionMention[]>;
	private readonly sessionsByValueComputed: Accessor<
		ReadonlyMap<string, SessionMention>
	>;
	private readonly mentionDraftComputed: Accessor<
		ReturnType<typeof readChatMentionDraft>
	>;
	private readonly readOnlyComputed: Accessor<boolean>;

	constructor(deps: {
		client: ComposerClient;
		shell?: Pick<DesktopShell, "readLocalFile">;
		hostId?: string;
		app: Accessor<AppState>;
		/** The open chat's active model, used to check image input support early. */
		activeModel?: Accessor<PiModel | null>;
		draftTextStorage?: ComposerDraftTextStorage;
		/** The active project's model and command catalog, for `/` suggestions. */
		catalog?: Pick<ModelCatalogStore, "state" | "refresh">;
		beforeSend?: PrepareToSend;
		captureBeforeSend?: CaptureBeforeSend;
		extensionUi?: ComposerStore["extensionUi"];
		queue?: ComposerQueue;
		/** Shows a prompt that starts a turn at once, before Pi takes it. */
		transcript?: ComposerTranscript;
		/** Tracks a background draft submission until the prompt settles. */
		onPendingDraft?: (target: ComposerTarget, text: string | null) => void;
		/** Keeps unsent new-chat drafts reachable after navigation. */
		onUnsentDraft?: (target: ComposerTarget, text: string | null) => void;
		/** Called once Pi started a turn for a prompt (not a steer or follow-up). */
		onPromptStarted?: (target: ComposerTarget, text: string) => void;
		/** Starts a new chat when the user submits `/new`. */
		onNewChat?: () => void;
		/** Called after `/compact` succeeds so run config / stats can refresh. */
		onCompacted?: (result: PiCompactionResult) => void;
		/** Surfaces slash-command notifications as app toasts. */
		onNotice?: (notice: ComposerNotice) => void;
		onSendIssue?: AppStore["updateSendIssue"];
	}) {
		this.client = deps.client;
		this.shell = deps.shell;
		this.hostId = deps.hostId ?? LOCAL_HOST_ID;
		this.app = deps.app;
		this.activeModel = deps.activeModel;
		this.catalog = deps.catalog;
		this.draftRepo = new ComposerDraftRepository({
			draftTextStorage: deps.draftTextStorage,
			onUnsentDraft: deps.onUnsentDraft,
		});
		this.history = new ComposerInputHistory(this.hostId);
		this.commandCatalog = new ComposerCommandCatalog({
			client: this.client,
			target: this.targetSignal,
			catalog: this.catalog,
			readOnly: () => this.readOnly(),
		});
		this.attachments = new ComposerAttachments({
			client: this.client,
			shell: this.shell,
			activeModel: this.activeModel,
			removedFilePaths: this.removedFilePaths,
			target: this.targetSignal,
			readDraft: (target) => this.draftFor(target),
			writeDraft: (target, draft) => this.writeDraft(target, draft),
			resolveTarget: (target) => this.resolveDraftTarget(target),
			setStatus: (status, sessionKey) => this.setStatus(status, sessionKey),
		});
		this.beforeSend = deps.beforeSend;
		this.captureBeforeSend = deps.captureBeforeSend;
		this.extensionUi = deps.extensionUi;
		this.queue = deps.queue;
		this.transcript = deps.transcript;
		this.onPendingDraft = deps.onPendingDraft;
		this.onUnsentDraft = deps.onUnsentDraft;
		this.onPromptStarted = deps.onPromptStarted;
		this.onNewChat = deps.onNewChat;
		this.onCompacted = deps.onCompacted;
		this.onNotice = deps.onNotice;
		this.onSendIssue = deps.onSendIssue;
		this.state = this.stateSignal;
		this.target = this.targetSignal;
		this.sendIssues = computed(() => this.app().sendIssues);
		this.status = computed(() => {
			const target = this.targetSignal();
			return (
				(target && this.sendIssue(target)?.message) ?? this.stateSignal().status
			);
		});
		this.commands = computed(() =>
			createPiCommandSuggestions(this.commandCatalog.merged()),
		);
		this.fileSuggestions = this.fileSuggestionsSignal;
		this.appProjects = computed(() => this.app().projects);
		this.appSessionIndexes = computed(() => this.app().sessionIndexes);
		this.sessionMentionsComputed = computed(() => {
			const projects = new Map(
				this.appProjects().map((project) => [project.id, project]),
			);
			return Object.values(this.appSessionIndexes())
				.flatMap((index) => index.sessions)
				.flatMap((session): SessionMention[] => {
					const project = projects.get(session.projectId);
					if (!project || !session.sessionPath) return [];
					return [
						{
							connectionId: session.connectionId,
							projectId: session.projectId,
							path: session.sessionPath,
							title:
								session.name ?? session.firstUserMessagePreview ?? "Session",
							projectName: project.name,
							updatedAt: Date.parse(session.lastMessageAt ?? session.updatedAt),
						},
					];
				})
				.sort((a, b) => b.updatedAt - a.updatedAt);
		});
		this.sessionsByValueComputed = computed(
			() =>
				new Map(
					this.sessionMentionsComputed().map((mention) => [
						sessionMentionValue(mention.path),
						mention,
					]),
				),
		);
		this.mentionDraftComputed = computed(() => {
			const value = this.stateSignal().value;
			if (!value.includes("@")) return { text: value, references: [] };
			return readChatMentionDraft(value, this.sessionsByValueComputed());
		});
		this.readOnlyComputed = computed(() => {
			const target = this.targetSignal();
			return (
				!!target &&
				isExternalTurnOpen(this.app(), target.projectId, target.sessionPath)
			);
		});
		void Storage.getItem(COMPOSER_SEND_MODE_STORAGE_KEY)
			.then((stored) => {
				if (isPersistedComposerSendMode(stored)) {
					this.persistedSendMode = stored;
					this.stateSignal.update((s) => ({ ...s, sendMode: stored }));
				}
			})
			.catch(() => {});
	}

	/** Swaps the open chat without losing its draft. */
	setTarget(target: ComposerTarget | null) {
		const previous = this.targetSignal();
		if (previous?.sessionKey === target?.sessionKey) {
			if (previous && target && previous.sessionPath !== target.sessionPath) {
				batch(() => {
					this.targetSignal.set(target);
					if (!previous.sessionPath && target.sessionPath) {
						this.draftRepo.adoptPath(previous, target);
					}
				});
			}
			return;
		}
		this.targetVersion++;
		if (previous) {
			this.sessionStatuses.delete(previous.sessionKey);
		}
		const draft = target ? this.draftFor(target) : EMPTY_DRAFT;
		batch(() => {
			this.clearFileSuggestions();
			this.commandCatalog.reset();
			if (previous?.projectId !== target?.projectId) {
				this.historyCursor = null;
			}
			this.draftVersion++;
			this.targetSignal.set(target);
			this.stateSignal.update((s) => ({
				...s,
				...draft,
				caret: draft.value.length,
				// 切会话时复位临时的一次性打断模式，回到安全记忆模式。
				sendMode: this.persistedSendMode,
				status: target
					? (this.sessionStatuses.get(target.sessionKey) ?? null)
					: null,
				composing: false,
				dragging: false,
				sending: target ? this.activeSubmits().has(target.sessionKey) : false,
			}));
		});
	}

	/** Identity of the draft, including edits that were undone and chat switches. */
	get draftRevision() {
		return this.draftVersion;
	}

	private updateDraft(change: (state: ComposerViewState) => ComposerViewState) {
		batch(() => {
			const cached = untracked(() => {
				const current = this.stateSignal();
				const next = change(current);
				const changed =
					next.value !== current.value || next.images !== current.images;
				if (changed) this.draftVersion++;
				const target = changed ? this.targetSignal() : null;
				this.stateSignal.set(next);
				return target ? { target, next } : null;
			});
			// Persist and notify external draft observers only after `stateSignal` holds `next`.
			if (cached) this.cacheDraft(cached.target, cached.next);
		});
	}

	setValue(value: string, caret?: number) {
		// Native undo can restore a reference whose uploaded file has been removed.
		if (this.removedFilePaths.size && value.includes("@")) {
			const sessions = this.sessionsByValue();
			for (const reference of readChatMentionDraft(value, sessions)
				.references) {
				if (
					reference.kind === "file" &&
					this.removedFilePaths.has(reference.path)
				) {
					value = removeChatMention(value, reference, sessions);
				}
			}
		}
		const previous = this.stateSignal().value;
		if (previous !== value) {
			this.historyCursor = null;
			discardRemovedChatFiles(previous, value);
		}
		this.updateDraft((s) => ({
			...s,
			value,
			caret: Math.min(caret ?? value.length, value.length),
			status: previous !== value ? null : s.status,
		}));
	}

	setCaret(caret: number) {
		this.stateSignal.update((s) => ({ ...s, caret }));
	}

	setComposing(composing: boolean) {
		this.stateSignal.update((s) => ({ ...s, composing }));
	}

	setDragging(dragging: boolean) {
		this.stateSignal.update((s) => ({ ...s, dragging }));
	}

	setStatus(status: string | null, sessionKey?: string) {
		if (
			sessionKey !== undefined &&
			this.targetSignal()?.sessionKey !== sessionKey
		)
			return;
		this.stateSignal.update((s) => ({ ...s, status }));
	}

	private sendIssue(target: ComposerTarget) {
		return this.sendIssues()?.get(chatSendIssueKey(target));
	}

	/** Clear the sidebar badge only once the composer can show the error. */
	followVisibleSendIssue(visible: Accessor<boolean>) {
		effect(() => {
			if (!visible() || lifecycle() !== "active") return;
			const target = this.targetSignal();
			if (!target || this.sendIssue(target)?.seen !== false) return;
			untracked(() => this.onSendIssue?.(target, "view"));
		});
	}

	dismissStatus() {
		const target = this.targetSignal();
		if (target && this.sendIssue(target)) {
			this.onSendIssue?.(target, "dismiss");
		} else this.setStatus(null);
	}

	private reportSendIssue(target: ComposerTarget, message: string) {
		target = this.resolveDraftTarget(target);
		if (this.onSendIssue) this.onSendIssue(target, { message });
		else if (this.targetSignal()?.sessionKey === target.sessionKey)
			this.setStatus(message);
		else this.sessionStatuses.set(target.sessionKey, message);
	}

	/** Surfaces an operational error via toast when wired, otherwise session status. */
	reportError(title: string, description?: string, sessionKey?: string) {
		if (this.onNotice) {
			this.notify({ variant: "error", title, description });
			return;
		}
		this.setStatus(
			description && description !== title ? `${title}: ${description}` : title,
			sessionKey,
		);
	}

	setSendMode(sendMode: ComposerSendMode) {
		this.stateSignal.update((s) => ({ ...s, sendMode }));
		// 仅持久化无损发送方式；破坏性的“打断并发送”仅作为单次显式动作，不全局记忆。
		if (isPersistedComposerSendMode(sendMode)) {
			this.persistedSendMode = sendMode;
			void Storage.setItem(COMPOSER_SEND_MODE_STORAGE_KEY, sendMode).catch(
				() => {},
			);
		}
	}

	/** 发送或退出运行态后将一次性 `send_now` 复位回已记忆的无损发送方式。 */
	resetTransientSendMode() {
		if (this.stateSignal().sendMode === "send_now") {
			this.stateSignal.update((s) => ({
				...s,
				sendMode: this.persistedSendMode,
			}));
		}
	}

	pendingCompact(
		sessionKey = this.targetSignal()?.sessionKey ?? null,
	): boolean {
		return sessionKey !== null && this.pendingCompactMap().has(sessionKey);
	}

	cancelPendingCompact(sessionKey = this.targetSignal()?.sessionKey ?? null) {
		if (!sessionKey || !this.pendingCompactMap().has(sessionKey)) return;
		this.pendingCompactMap.update((map) => {
			const next = new Map(map);
			next.delete(sessionKey);
			return next;
		});
	}

	/** 立即压缩当前会话上下文；若正在回复，则自动安排在本轮结束后执行。 */
	async compact(customInstructions = "") {
		const target = this.targetSignal();
		if (
			!target ||
			this.readOnly() ||
			this.compacting() ||
			this.activeSubmits().has(target.sessionKey) ||
			this.queue?.busy(target.sessionKey)
		) {
			return;
		}
		if (this.running()) {
			this.pendingCompactMap.update((map) =>
				new Map(map).set(target.sessionKey, customInstructions),
			);
			this.notify({
				variant: "info",
				title: t("chat.compactScheduled"),
			});
			return;
		}
		await this.executeCompact(target, customInstructions);
	}

	/** Keeps draft promotion and scheduled work independent of the visible composer. */
	followBackgroundSessions() {
		effect(() => {
			const { unsentDrafts, chatSessions, sessionIndexes } = this.app();
			if (!unsentDrafts?.size) return;
			for (const { sessionKey, projectId, sessionPath } of chatSessions) {
				if (!sessionPath || !unsentDrafts.has(sessionKey)) continue;
				if (this.isIndexedDraftPath(sessionIndexes, projectId, sessionPath)) {
					untracked(() =>
						this.draftRepo.adoptPath(
							{ sessionKey, projectId },
							{ sessionKey, projectId, sessionPath },
						),
					);
				}
			}
		});
		effect(() => {
			const pending = this.pendingCompactMap();
			if (!pending.size || this.app().status.type !== "ready") return;
			for (const sessionKey of pending.keys())
				void this.flushPendingCompact(sessionKey);
		});
	}

	async flushPendingCompact(sessionKey = this.targetSignal()?.sessionKey) {
		if (!sessionKey) return;
		const instructions = this.pendingCompactMap().get(sessionKey);
		if (instructions === undefined) return;
		if (
			this.running(sessionKey) ||
			this.activeSubmits().has(sessionKey) ||
			this.queue?.busy(sessionKey)
		)
			return;
		const chat = this.chatState(sessionKey);
		if (!chat || !chatRuntimeAcceptsCommands(chat)) {
			untracked(() => this.cancelPendingCompact(sessionKey));
			return;
		}
		if (
			isTemporarySessionKey(sessionKey) &&
			this.targetSignal()?.sessionKey !== sessionKey
		)
			return;
		const { projectId, sessionPath } = chat;
		if (isExternalTurnOpen(this.app(), projectId, sessionPath)) return;
		await untracked(() =>
			batch(() => {
				this.cancelPendingCompact(sessionKey);
				return this.executeCompact(
					{ sessionKey, projectId, sessionPath },
					instructions,
					{ scheduled: chat },
				);
			}),
		);
	}

	/** The open chat's runtime state, as the app store last reported it. */
	chatState(
		sessionKey = this.targetSignal()?.sessionKey,
	): ChatSessionRuntimeState | null {
		if (!sessionKey) return null;
		return (
			this.app().chatSessions.find(
				(session) => session.sessionKey === sessionKey,
			) ?? null
		);
	}

	private setStartingPrompt(
		sessionKey: string,
		entry: { attempt: ChatSubmitAttempt; settled: Promise<boolean> } | null,
	) {
		if (entry) {
			this.startingPrompts.set(sessionKey, entry);
			this.startingPromptSessions.update((set) => new Set(set).add(sessionKey));
		} else {
			this.startingPrompts.delete(sessionKey);
			this.startingPromptSessions.update((set) => {
				if (!set.has(sessionKey)) return set;
				const next = new Set(set);
				next.delete(sessionKey);
				return next;
			});
		}
	}

	private setActiveSubmit(
		sessionKey: string,
		submit: ChatSubmitAttempt | null,
	) {
		this.activeSubmits.update((submits) => {
			const next = new Map(submits);
			if (submit) next.set(sessionKey, submit);
			else next.delete(sessionKey);
			return next;
		});
	}

	private finishActiveSubmit(sessionKey: string) {
		batch(() => {
			this.setActiveSubmit(sessionKey, null);
			if (this.targetSignal()?.sessionKey === sessionKey) {
				this.stateSignal.update((s) => ({ ...s, sending: false }));
			}
		});
	}

	/** A turn or compaction is running (or starting) on the target chat. */
	running(sessionKey = this.targetSignal()?.sessionKey): boolean {
		if (!sessionKey) return false;
		const chat = this.chatState(sessionKey);
		return Boolean(
			chatRuntimeBusy(chat) ||
			this.extensionUi?.hasPending(sessionKey) ||
			this.startingPromptSessions().has(sessionKey) ||
			this.transcript?.hasLiveTurn?.(sessionKey),
		);
	}

	compacting(sessionKey = this.targetSignal()?.sessionKey): boolean {
		return Boolean(this.chatState(sessionKey)?.compacting);
	}

	/**
	 * An external Pi runs a turn in the open chat's session, so it is read-only
	 * here, as in the WebUI.
	 */
	readOnly(): boolean {
		return this.readOnlyComputed();
	}

	/** Sessions the `@` menu offers, newest first, as mention draft entries. */
	sessionMentions(): readonly SessionMention[] {
		return this.sessionMentionsComputed();
	}

	/** Mention tokens in the current draft, keyed by their written form. */
	sessionsByValue(): ReadonlyMap<string, SessionMention> {
		return this.sessionsByValueComputed();
	}

	mentionDraft() {
		return this.mentionDraftComputed();
	}

	private appendHistory(projectId: string, text: string) {
		return this.history.append(projectId, text);
	}

	loadHistories(): Promise<void> {
		return this.history.load();
	}

	/** 当前是否允许通过上下方向键翻阅历史（草稿为空且无图片，或正处于有效历史条目上）。 */
	canNavigateHistory(): boolean {
		const target = this.targetSignal();
		if (!target) return false;
		const { value, images } = this.stateSignal();
		if (images.length > 0) return false;
		if (value.length === 0) return true;
		if (this.historyCursor === null) return false;
		const entries = this.history.entries(target.projectId);
		return isChatInputHistoryCursorValid(entries, this.historyCursor, value);
	}

	/**
	 * Recalls an earlier submission of this project on ArrowUp/Down, the way the
	 * WebUI composer does: only from an empty draft, and back to empty past the
	 * newest entry. Returns whether the key was consumed.
	 */
	async navigateHistory(direction: ChatInputHistoryDirection): Promise<{
		handled: boolean;
	}> {
		const target = this.targetSignal();
		if (!target) return { handled: false };
		const { value, images } = this.stateSignal();
		if (images.length) return { handled: false };
		const version = this.draftVersion;
		if (this.historyCursor !== null) {
			const entries = this.history.entries(target.projectId);
			if (!isChatInputHistoryCursorValid(entries, this.historyCursor, value)) {
				this.historyCursor = null;
				return { handled: false };
			}
		} else if (value.length > 0) {
			return { handled: false };
		}
		await this.loadHistories();
		if (this.draftVersion !== version) return { handled: false };
		const entries = this.history.entries(target.projectId);
		const result = moveChatInputHistory(entries, this.historyCursor, direction);
		if (!result.handled) {
			this.historyCursor = null;
			return { handled: false };
		}
		this.historyCursor = result.cursor;
		this.updateDraft((s) => ({
			...s,
			value: result.value,
			caret: result.value.length,
		}));
		return { handled: true };
	}

	/** File paths matching the query for the `@` menu (debounced by the caller). */
	async searchFileSuggestions(query: string) {
		const target = this.targetSignal();
		if (!target) return;
		const request = ++this.fileQueryRequest;
		try {
			const paths = await this.client.searchProjectFiles(
				target.projectId,
				query,
			);
			if (this.fileQueryRequest !== request) return;
			this.fileSuggestionsSignal.set(
				paths.slice(0, 5).map((path) => {
					const slash = path.lastIndexOf("/");
					return {
						kind: "file" as const,
						value: fileMentionValue(path),
						label: slash >= 0 ? path.slice(slash + 1) : path,
						detail: slash >= 0 ? path.slice(0, slash) : undefined,
					};
				}),
			);
		} catch {
			if (this.fileQueryRequest === request) this.fileSuggestionsSignal.set([]);
		}
	}

	clearFileSuggestions() {
		this.fileQueryRequest++;
		this.fileSuggestionsSignal.set([]);
	}

	/** Inserts files into the requesting draft and returns whether any were attached. */
	addFiles(
		files: readonly File[],
		target?: ComposerTarget,
		reportFailure?: boolean,
		collectedErrors?: string[],
	) {
		return this.attachments.addFiles(
			files,
			target,
			reportFailure,
			collectedErrors,
		);
	}

	addPastedFiles(files: readonly File[], uris: readonly string[]) {
		this.attachments.addPastedFiles(files, uris);
	}

	/** Pasted or dropped `file:` URIs, read natively and attached like picked files. */
	addUris(uris: readonly string[], clipboardImage?: File) {
		return this.attachments.addUris(uris, clipboardImage);
	}

	private notify(notice: ComposerNotice) {
		this.onNotice?.(notice);
	}

	/**
	 * Refreshes cached project commands if missing, and merges live session
	 * commands (including user extension commands) only when Pi is already running.
	 */
	async loadCommands() {
		return this.commandCatalog.load();
	}
	private draftKey(target: ComposerTarget) {
		return this.draftRepo.key(target);
	}

	private draftFor(target: ComposerTarget): ComposerDraft {
		return this.draftRepo.for(target);
	}

	private cacheDraft(target: ComposerTarget, draft: ComposerDraft) {
		this.draftRepo.cache(target, draft);
	}

	private writeDraft(target: ComposerTarget, draft: ComposerDraft) {
		target = this.resolveDraftTarget(target);
		const previous = this.draftFor(target).value;
		if (previous !== draft.value)
			discardRemovedChatFiles(previous, draft.value);
		const current = this.targetSignal();
		if (!current || this.draftKey(current) !== this.draftKey(target)) {
			this.cacheDraft(target, draft);
			return;
		}
		if (previous !== draft.value) this.historyCursor = null;
		this.updateDraft((s) => ({
			...s,
			...draft,
			caret: s.value === draft.value ? s.caret : draft.value.length,
		}));
	}

	private resolveDraftTarget(target: ComposerTarget): ComposerTarget {
		const current = this.targetSignal();
		if (current?.sessionKey === target.sessionKey) return current;
		if (target.sessionPath) return target;
		const path = this.chatState(target.sessionKey)?.sessionPath;
		if (
			path &&
			this.isIndexedDraftPath(this.app().sessionIndexes, target.projectId, path)
		) {
			return { ...target, sessionPath: path };
		}
		return target;
	}

	private isIndexedDraftPath(
		indexes: AppState["sessionIndexes"],
		projectId: string,
		path: string,
	) {
		const key = runtimeSessionPathKey(path);
		return indexes[projectId]?.sessions.some(
			(entry) => runtimeSessionPathKey(entry.sessionPath) === key,
		);
	}

	removeImage(id: string) {
		this.updateDraft((s) => ({
			...s,
			images: s.images.filter((image) => image.id !== id),
			status: null,
		}));
	}

	/** 从草稿中精确移除指定引用，并保留其余内联引用的原始位置。 */
	removeReference(index: number) {
		const sessions = this.sessionsByValue();
		const draft = readChatMentionDraft(this.stateSignal().value, sessions);
		const target = draft.references[index];
		if (!target) return;
		this.setValue(
			removeChatMention(this.stateSignal().value, target, sessions),
		);
	}

	/** 按类型和路径精确移除指定内联引用。 */
	removeMention(kind: "file" | "session", path: string) {
		const sessions = this.sessionsByValue();
		this.setValue(
			removeChatMention(this.stateSignal().value, { kind, path }, sessions),
		);
	}

	private commandFor(
		mode: ComposerSendMode,
		submission: ReturnType<typeof createChatSubmission>,
	): Record<string, unknown>[] {
		const fields = chatSubmissionRpcFields(submission);
		switch (mode) {
			case "steer":
				return [{ type: "steer", ...fields }];
			case "follow_up":
				return [{ type: "follow_up", ...fields }];
			case "send_now":
				return [{ type: "abort" }, { type: "prompt", ...fields }];
		}
	}

	private captureSendPreparation(
		sessionKey: string,
		inBackground: boolean,
	): SendPreparation {
		if (this.captureBeforeSend) {
			return this.captureBeforeSend(sessionKey, inBackground);
		}
		return (ensureReady) =>
			this.beforeSend
				? this.beforeSend(sessionKey, ensureReady, inBackground)
				: ensureReady
					? ensureReady()
					: Promise.resolve(true);
	}

	private async ensureStartedForSubmit(
		target: ComposerTarget,
		submit: ChatSubmitAttempt,
		onStarting?: () => void,
		inBackground = false,
		prepare?: SendPreparation,
		canStay = () => this.targetSignal()?.sessionKey === target.sessionKey,
	): Promise<boolean> {
		const canSend = () => !submit.stopped && (inBackground || canStay());
		const ensureReady = () => this.ensureStarted(target, canSend, onStarting);
		// Let run config check defaults before startup and apply them before sending.
		const ready = prepare
			? await prepare(ensureReady, canSend)
			: this.beforeSend
				? await this.beforeSend(target.sessionKey, ensureReady, inBackground)
				: await ensureReady();
		return ready && canSend();
	}

	private async ensureStarted(
		target: ComposerTarget,
		canSend: () => boolean,
		onStarting?: () => void,
	): Promise<boolean> {
		const chat = await this.client.chatState(target.sessionKey);
		if (!canSend()) return false;
		if (!chat?.initialized) {
			onStarting?.();
			const current = this.targetSignal();
			const { projectId, sessionKey, sessionPath } =
				current?.sessionKey === target.sessionKey ? current : target;
			const input = {
				projectId,
				sessionKey,
				...(sessionPath ? { sessionPath } : {}),
				...(isTemporarySessionKey(sessionKey) ? { noSession: true } : {}),
			};
			this.extensionUi?.beginStartup(sessionKey);
			for (;;) {
				try {
					this.startsInFlight.add(sessionKey);
					try {
						await this.client.startChat(input);
					} finally {
						this.startsInFlight.delete(sessionKey);
					}
					break;
				} catch (error) {
					if (!canSend()) return false;
					const approved =
						await this.extensionUi?.waitForStartupApproval(sessionKey);
					// Retry only startup, never a prompt that may already have reached Pi.
					if (!canSend()) return false;
					if (!approved) throw error;
				}
			}
		}
		return canSend();
	}

	private async executeCompact(
		target: ComposerTarget,
		customInstructions: string,
		{
			draft,
			scheduled,
		}: { draft?: ComposerDraft; scheduled?: ChatSessionRuntimeState } = {},
	) {
		const inBackground = !isTemporarySessionKey(target.sessionKey);
		const prepare = scheduled
			? undefined
			: this.captureSendPreparation(target.sessionKey, inBackground);
		const submit = new ChatSubmitAttempt();
		let sent = false;
		let failure: string | undefined;
		try {
			this.setActiveSubmit(target.sessionKey, submit);
			if (draft) {
				this.historyCursor = null;
				this.updateDraft((s) => ({
					...s,
					value: "",
					caret: 0,
					images: [],
					sending: true,
					status: null,
				}));
			} else if (this.targetSignal()?.sessionKey === target.sessionKey) {
				this.stateSignal.update((s) => ({ ...s, sending: true, status: null }));
			}
			// Scheduled work belongs to a live Pi; never wake an old session or apply another chat's selection.
			if (
				!scheduled &&
				!(await this.ensureStartedForSubmit(
					target,
					submit,
					undefined,
					inBackground,
					prepare,
				))
			)
				return;
			const outcome = await requestPiRpcOutcome<PiCompactionResult>(
				this.client,
				target.sessionKey,
				{
					type: "compact",
					...(customInstructions ? { customInstructions } : {}),
				},
				PROMPT_REPLY_TIMEOUT_MS,
				() => {
					if (submit.stopped) return false;
					if (scheduled) {
						const chat = this.chatState(target.sessionKey);
						if (
							!chatRuntimeAcceptsCommands(chat) ||
							this.running(target.sessionKey) ||
							chat?.snapshot?.generation !== scheduled.snapshot?.generation ||
							(isTemporarySessionKey(target.sessionKey) &&
								this.targetSignal()?.sessionKey !== target.sessionKey)
						)
							return false;
					}
					return submit.dispatch();
				},
				() => submit.stopped,
			);
			if (submit.stopped && outcome.type !== "reply") return;
			if (outcome.type !== "reply" || !outcome.reply.data) {
				failure =
					outcome.type === "unconfirmed"
						? t("chat.promptUnconfirmed")
						: t("chat.compactFailedAction");
				return;
			}
			const result = outcome.reply.data;
			sent = true;
			const locale = appLocale();
			this.notify({
				variant: "success",
				title: t("chat.compactSuccess"),
				description: `${result.tokensBefore.toLocaleString(locale)} → ${result.estimatedTokensAfter.toLocaleString(locale)} tokens`,
			});
			if (this.targetSignal()?.sessionKey === target.sessionKey)
				this.onCompacted?.(result);
			if (draft?.value) await this.appendHistory(target.projectId, draft.value);
		} catch (error) {
			failure = errorMessage(error);
		} finally {
			prepare?.cancel?.();
			if (!sent) {
				if (failure) {
					this.notify({
						variant: "error",
						title: t("chat.compactFailedAction"),
						description: failure,
					});
				}
				if (draft) {
					this.restoreDraft(target, draft, this.onNotice ? undefined : failure);
				}
			}
			this.finishActiveSubmit(target.sessionKey);
		}
	}

	/** Sends the draft, optionally forcing a send mode for this send only. */
	async submit(mode?: ComposerSendMode, textWithImageReferences?: string) {
		const target = this.targetSignal();
		const { value, images, sending, composing, sendMode } = this.stateSignal();
		if (!target || sending || composing || this.queue?.busy(target.sessionKey))
			return;
		const submission = createChatSubmission(
			value,
			images,
			textWithImageReferences,
		);
		if (!chatSubmissionHasContent(submission)) return;
		const slash =
			mode === undefined ? parseSlashCommand(submission.text) : null;
		if (slash?.name === "new") {
			this.historyCursor = null;
			this.updateDraft((s) => ({
				...s,
				value: "",
				caret: 0,
				status: null,
			}));
			this.onNewChat?.();
			return;
		}
		if (this.readOnly()) return;
		const running = this.running();
		const stopping = this.stoppingTurns.get(target.sessionKey);
		if (slash?.name === "compact") {
			if (running) {
				this.historyCursor = null;
				this.updateDraft((s) => ({
					...s,
					value: "",
					caret: 0,
					status: null,
				}));
				this.pendingCompactMap.update((map) =>
					new Map(map).set(target.sessionKey, slash.args),
				);
				this.notify({
					variant: "info",
					title: t("chat.compactScheduled"),
				});
				return;
			}
			await this.executeCompact(target, slash.args, {
				draft: { value, images },
			});
			return;
		}
		if (mode === "follow_up" && !running) return;
		// A compaction takes no message; the composer blocks sending meanwhile.
		if (running && this.compacting()) return;

		const knownCommands = !running && slash ? this.commandCatalog.merged() : [];
		const knownExtensionCommand =
			!running &&
			slash !== null &&
			createPiExtensionCommandNames(knownCommands).has(slash.name);
		const needsExtensionCheck =
			!running &&
			slash !== null &&
			!knownExtensionCommand &&
			this.commandCatalog.sessionCommands() === null &&
			!knownCommands.some(
				(command) =>
					command.name === slash.name && command.source !== "extension",
			);

		if (!knownExtensionCommand && !needsExtensionCheck) {
			this.lastSubmissionSignal.set({ sessionKey: target.sessionKey });
		}
		const delivery = mode ?? sendMode;
		if (this.sendIssue(target)?.seen) this.onSendIssue?.(target, "dismiss");
		if (delivery === "send_now") {
			this.resetTransientSendMode();
		}
		const inBackground = !isTemporarySessionKey(target.sessionKey);
		const targetVersion = this.targetVersion;
		const canStay = () => inBackground || this.targetVersion === targetVersion;
		const prepare = this.captureSendPreparation(
			target.sessionKey,
			inBackground,
		);
		if (running && this.queue && delivery !== "send_now") {
			const pendingStart = this.startingPrompts.get(target.sessionKey);
			try {
				this.historyCursor = null;
				this.updateDraft((s) => ({
					...s,
					value: "",
					caret: 0,
					images: [],
					status: null,
				}));
				rememberLocalChatImages(submission.images);
				const outcome = await this.queue.enqueue(
					target,
					delivery,
					submission,
					canStay,
					async (notStopped) => {
						if (stopping) {
							if (!(await stopping)) throw new Error(t("chat.promptNotSent"));
						} else if (pendingStart && !(await pendingStart.settled)) {
							return false;
						}
						const canPrepare = () => notStopped() && canStay();
						const canFollowUp = () =>
							delivery !== "follow_up" ||
							(!this.compacting(target.sessionKey) &&
								(!chatSubmissionMessage(submission).startsWith("/") ||
									this.running(target.sessionKey)));
						return (
							canPrepare() &&
							canFollowUp() &&
							(await prepare(undefined, canPrepare)) &&
							canFollowUp()
						);
					},
				);
				if (outcome === "cancelled") {
					this.restoreQueuedDraft(target, [submission]);
					if (!canStay())
						this.reportSendIssue(target, t("chat.promptCancelledBySwitch"));
					return;
				}
				retainChatFiles(submission.text);
				await this.appendHistory(target.projectId, submission.text);
			} catch (error) {
				this.restoreQueuedDraft(target, [submission]);
				this.reportSendIssue(target, errorMessage(error));
			} finally {
				prepare.cancel?.();
			}
			return;
		}

		const nonBlockingStart =
			!running &&
			!knownExtensionCommand &&
			!needsExtensionCheck &&
			this.queue !== undefined;
		const persistentDraft =
			!target.sessionPath && !isTemporarySessionKey(target.sessionKey);
		let resolveSettled: ((ok: boolean) => void) | undefined;
		const submit = new ChatSubmitAttempt();
		const message = chatSubmissionMessage(submission);
		let local: string | null = null;
		let sent = false;
		let isExtensionCommand = knownExtensionCommand;
		let failure: string | undefined;
		const localStatus = (status?: "starting" | "sending") => {
			if (local) this.transcript?.setLocalStatus(local, status);
		};
		const showLocal = () => {
			local =
				this.transcript?.submitLocal(
					target.sessionKey,
					message,
					summarizeChatImages(submission.images),
					target,
				) ?? null;
		};
		const canContinue = () => !submit.stopped && canStay();
		let draftCleared = false;
		try {
			if (persistentDraft) {
				this.pendingDraftSubmits.set(target.sessionKey, submit);
				this.onPendingDraft?.(target, message);
			}
			if (nonBlockingStart) {
				const settled = new Promise<boolean>((resolve) => {
					resolveSettled = resolve;
				});
				this.setStartingPrompt(target.sessionKey, { attempt: submit, settled });
			} else {
				this.setActiveSubmit(target.sessionKey, submit);
			}
			// Restore the draft if it is not sent. Extension commands do not echo locally.
			this.historyCursor = null;
			draftCleared = true;
			this.updateDraft((s) => ({
				...s,
				value: "",
				caret: 0,
				images: [],
				sending: nonBlockingStart ? s.sending : true,
				status: null,
			}));
			rememberLocalChatImages(submission.images);
			if (!running && !knownExtensionCommand && !needsExtensionCheck)
				showLocal();
			if (stopping && !(await stopping)) {
				failure = t("chat.promptNotSent");
				return;
			}
			const pendingStart =
				running && !stopping
					? this.startingPrompts.get(target.sessionKey)
					: undefined;
			let pendingStartDispatched = true;
			if (pendingStart) {
				if (delivery === "send_now" && !pendingStart.attempt.dispatched) {
					pendingStart.attempt.stop();
					this.extensionUi?.cancelStartupApproval(target.sessionKey);
					pendingStartDispatched = false;
				}
				const started = await pendingStart.settled;
				if (!started) pendingStartDispatched = false;
				if (!canContinue()) {
					return;
				}
			}
			const stillRunning =
				!stopping &&
				running &&
				(pendingStartDispatched ||
					Boolean(
						chatRuntimeBusy(this.chatState(target.sessionKey)) ||
						this.transcript?.hasLiveTurn?.(target.sessionKey),
					));
			if (running && delivery === "follow_up" && !stillRunning) return;
			if (!stillRunning) {
				if (running && delivery === "send_now") showLocal();
				if (
					!(await this.ensureStartedForSubmit(
						target,
						submit,
						() => localStatus("starting"),
						inBackground,
						prepare,
						canStay,
					))
				) {
					return;
				}
			} else if (
				!canContinue() ||
				!(await prepare(undefined, canContinue)) ||
				!canContinue()
			) {
				return;
			}
			if (
				running &&
				delivery === "follow_up" &&
				(!this.running(target.sessionKey) || this.compacting(target.sessionKey))
			)
				return;

			if (needsExtensionCheck && slash) {
				const liveCommands = await this.commandCatalog.fetchLive(
					target.sessionKey,
				);
				if (!canContinue()) {
					return;
				}
				isExtensionCommand =
					liveCommands !== null &&
					createPiExtensionCommandNames(liveCommands).has(slash.name);
				if (!isExtensionCommand) {
					this.lastSubmissionSignal.set({ sessionKey: target.sessionKey });
					showLocal();
				}
			}

			let disposition: PiPromptResult["disposition"] | undefined;
			let finishPrompt:
				| ReturnType<NonNullable<ComposerQueue["trackPrompt"]>>
				| undefined;
			if (stillRunning) {
				if (this.queue && delivery !== "send_now") {
					if (!canContinue() || !submit.dispatch()) return;
					const outcome = await this.queue.enqueue(
						target,
						delivery,
						submission,
						canContinue,
					);
					if (outcome === "cancelled") return;
				} else {
					const sentWithQueue =
						delivery === "send_now" &&
						(await this.queue?.sendNow?.(target, submission, this, () => {
							return canContinue() && submit.dispatch();
						}));
					if (!sentWithQueue) {
						for (const command of this.commandFor(delivery, submission)) {
							if (!canContinue() || !submit.dispatch()) return;
							// oxlint-disable-next-line no-await-in-loop -- `abort` must precede `prompt`.
							await this.client.sendChatCommand(target.sessionKey, command);
						}
					}
				}
			} else if (isExtensionCommand && slash) {
				if (!canContinue() || !submit.dispatch()) return;
				await this.client.sendChatCommand(target.sessionKey, {
					type: "prompt",
					piloQueueOwner: this.queue?.queueOwner,
					message: slash.raw,
				});
			} else {
				localStatus("sending");
				const queueOwner = this.queue?.queueOwner;
				const outcome = await requestPiRpcOutcome<PiPromptResult>(
					this.client,
					target.sessionKey,
					{
						type: "prompt",
						...(queueOwner ? { piloQueueOwner: queueOwner } : {}),
						...chatSubmissionRpcFields(submission),
					},
					PROMPT_REPLY_TIMEOUT_MS,
					() => {
						if (!canContinue() || !submit.dispatch()) return false;
						finishPrompt = this.queue?.trackPrompt?.(
							target.sessionKey,
							submission,
						);
						return true;
					},
					() => submit.stopped,
				).catch(async (error: unknown) => {
					await finishPrompt?.();
					throw error;
				});
				if (outcome.type === "reply") {
					disposition = outcome.reply.data?.disposition;
					await finishPrompt?.(disposition === "queued" ? "queued" : undefined);
				} else if (outcome.type === "unconfirmed") {
					// Pi may already reference the files, even if the draft is restored.
					retainChatFiles(submission.text);
					if (!(await finishPrompt?.("unconfirmed"))) {
						if (!submit.stopped) failure = t("chat.promptUnconfirmed");
						return;
					}
					disposition = "queued";
				} else {
					if (!submit.stopped) failure = t("chat.promptNotSent");
					return;
				}
				// Stop may have reached Pi before a turn began; a queued prompt did not start one.
				if (
					submit.stopped &&
					disposition !== "handled" &&
					disposition !== "queued"
				) {
					await this.abortTurn(target.sessionKey);
				}
			}
			sent = true;
			retainChatFiles(submission.text);
			if (!stillRunning && !isExtensionCommand) {
				if (disposition === "queued") {
					if (local) this.transcript?.dropLocal(local);
					if (!finishPrompt)
						this.queue?.adoptQueued?.(
							target.sessionKey,
							"follow_up",
							submission,
						);
				} else if (disposition !== "handled") {
					localStatus();
					this.onPromptStarted?.(target, submission.text);
				} else if (local) {
					if (
						chatRuntimeHasOpenTurn(
							await this.client.chatState(target.sessionKey),
						)
					)
						localStatus();
					else this.transcript?.dropLocal(local);
				}
			}
			await this.appendHistory(target.projectId, submission.text);
		} catch (error) {
			failure = errorMessage(error);
			if (sent) this.setStatus(failure, target.sessionKey);
		} finally {
			prepare.cancel?.();
			try {
				if (!sent) {
					if (local) this.transcript?.dropLocal(local);
					if (submit.stopped && !submit.dispatched) failure = undefined;
					if (isExtensionCommand && failure) {
						this.notify({
							variant: "error",
							title: t("chat.executeExtensionFailed"),
							description: failure,
						});
					}
					if (draftCleared) this.restoreDraft(target, { value, images });
					if (
						!failure &&
						!submit.stopped &&
						(!submit.dispatched || !canStay())
					) {
						failure = !canStay()
							? t("chat.promptCancelledBySwitch")
							: t("chat.promptNotSent");
					}
					if (failure && !(isExtensionCommand && this.onNotice))
						this.reportSendIssue(target, failure);
				}
			} finally {
				if (nonBlockingStart) {
					resolveSettled?.(sent && !submit.stopped);
					this.setStartingPrompt(target.sessionKey, null);
				} else {
					this.finishActiveSubmit(target.sessionKey);
				}
				if (this.pendingDraftSubmits.get(target.sessionKey) === submit) {
					this.pendingDraftSubmits.delete(target.sessionKey);
					this.onPendingDraft?.(target, null);
				}
			}
		}
	}

	/** Retrieves queued messages without overwriting newer draft edits. */
	restoreQueuedDraft(
		target: ComposerTarget,
		submissions: readonly ChatSubmission[],
	) {
		if (submissions.length === 0) return;
		this.restoreDraft(target, {
			value: submissions
				.map((submission) => submission.text)
				.filter(Boolean)
				.join("\n\n"),
			images: submissions.flatMap((submission) => submission.images),
		});
	}

	/** Restores the unsent draft before newer edits in its original scope. */
	private restoreDraft(
		target: ComposerTarget,
		draft: ComposerDraft,
		status?: string,
	) {
		target = this.resolveDraftTarget(target);
		const later = this.draftFor(target);
		this.writeDraft(target, {
			value: [draft.value, later.value].filter(Boolean).join("\n\n"),
			images: [...draft.images, ...later.images],
		});
		if (status === undefined) return;
		if (this.targetSignal()?.sessionKey === target.sessionKey)
			this.setStatus(status);
		else this.sessionStatuses.set(target.sessionKey, status);
	}

	/** Stops the running turn, or the send that is about to start one. */
	async stop() {
		this.resetTransientSendMode();
		const target = this.targetSignal();
		if (!target) return;
		const stopping = this.stoppingTurns.get(target.sessionKey);
		if (stopping) {
			await stopping;
			return;
		}
		const pendingStart = this.startingPrompts.get(target.sessionKey);
		const submit =
			this.activeSubmits().get(target.sessionKey) ?? pendingStart?.attempt;
		const pendingQuestion = this.extensionUi?.hasPending(target.sessionKey);
		this.extensionUi?.cancelStartupApproval(target.sessionKey);
		const dispatched = submit?.stop();
		const startupDispatched =
			pendingStart?.attempt !== submit && pendingStart?.attempt.stop();
		const interruptChat = this.client.supportsChatInterrupt
			? this.client.interruptChat?.bind(this.client)
			: undefined;
		const stop = (async () => {
			if (!interruptChat) await this.queue?.clearForStop?.(target, this);
			if (
				submit &&
				!dispatched &&
				!startupDispatched &&
				!chatRuntimeBusy(this.chatState(target.sessionKey)) &&
				!(
					interruptChat &&
					(pendingQuestion ||
						chatRuntimeProcessLive(this.chatState(target.sessionKey)) ||
						this.startsInFlight.has(target.sessionKey))
				)
			) {
				// The send was only local and was cancelled before it reached Pi.
				return true;
			}
			const stopped = await this.abortTurn(
				target.sessionKey,
				interruptChat &&
					(async () => {
						const interrupt = () =>
							interruptChat(target.sessionKey, this.queue?.queueOwner);
						if (this.queue?.clearForStop) {
							await this.queue.clearForStop(target, this, interrupt);
						} else {
							const { error } = await interrupt();
							if (error) throw new Error(error);
						}
					}),
			);
			// A prompt still starting may need its own abort after Pi accepts it.
			if (stopped) await pendingStart?.settled;
			return stopped;
		})();
		this.stoppingTurns.set(target.sessionKey, stop);
		try {
			await stop;
		} finally {
			this.stoppingTurns.delete(target.sessionKey);
		}
	}

	private async abortTurn(
		sessionKey: string,
		interrupt?: () => Promise<void>,
	): Promise<boolean> {
		const command = { type: "abort" };
		try {
			if (interrupt) {
				await interrupt();
			} else if (this.queue) {
				// Writing `abort` is not enough: Pi can still accept input into the old queue.
				if (!(await requestPiRpcReply(this.client, sessionKey, command))) {
					this.setStatus(t("chat.stopPiFailed"), sessionKey);
					return false;
				}
			} else {
				await this.client.sendChatCommand(sessionKey, command);
			}
			return true;
		} catch (error) {
			this.setStatus(
				`${t("chat.stopPiFailed")}: ${errorMessage(error)}`,
				sessionKey,
			);
			return false;
		}
	}
}
