import {
	type Accessor,
	batch,
	computed,
	lifecycle,
	signal,
} from "@pilo-reactive";

import { errorMessage } from "@shared/app-error";
import {
	chatSessionKey,
	parseChatSessionKey,
} from "@shared/api/chat-session-key";
import {
	runtimeSessionIdFromKey,
	runtimeSessionPathKey,
} from "@shared/chat/chat-session-runtime-model";
import type {
	PiloClientEvent,
	PiloClientEventMessage,
} from "@shared/api/pilo-client";
import type { Project } from "@shared/api/projects-types";
import type { SessionDeleteResult } from "@shared/api/sessions-types";
import type { HostClient } from "@shared/api/host-client";
import type { HostBootstrap } from "@shared/api/host-methods";
import { t } from "./i18n";
import {
	type AppAction,
	type AppState,
	type SessionSelection,
	changesChatSession,
	changesSessionIndex,
	chatSendIssueKey,
	createAppState,
	draftBindingForPath,
	isDraftSessionId,
	isSessionUnread,
	isStaleEvent,
	isTemporarySessionId,
	readStateKey,
	reduceAppState,
} from "./app-state";
import type {
	ChatTranscriptStore,
	ChatTranscriptTarget,
} from "./chat-transcript-store";

export type AppStoreBootstrap = HostBootstrap;

export type AppStoreClient = Partial<
	// Optional: a client without the probe shows no external Pi turns.
	Pick<HostClient, "externalSessionActivity">
> &
	Pick<
		HostClient,
		| "chatState"
		| "createDraft"
		| "listProjects"
		| "addProject"
		| "listSessions"
		| "removeProject"
		| "loadSessionReadStates"
		| "loadThemeSettings"
		| "markSessionRead"
		| "updateSessionUiState"
		| "archiveSession"
		| "unarchiveSession"
		| "deleteSession"
		| "connectEvents"
		| "closed"
	> & {
		bootstrap(): Promise<AppStoreBootstrap>;
		/** A transient disconnect leaves subscriptions registered. */
		readonly reconnectsEvents?: boolean;
	};

/**
 * The app state as one signal, kept current from the Pilo client: a bootstrap
 * fills it, runtime events move it, and a gap in the event stream or a
 * reconnect bootstraps again. Events that arrive while a bootstrap is in
 * flight wait for it, so they are applied to the snapshot they follow.
 */
export class AppStore {
	private selectionRequest = 0;
	private allocatingDraft: number | undefined;
	private readonly current = signal(createAppState());
	readonly state: Accessor<AppState> = this.current;
	/** The active navigation session slice, isolated from unrelated AppState changes. */
	readonly openSession = computed(() => this.current().navigation.session);
	private readonly pendingSidebarSession = signal<{
		navigation: AppState["navigation"];
		session: SessionSelection;
	} | null>(null);
	private readonly sidebarPreview = computed(() => {
		const pending = this.pendingSidebarSession();
		if (!pending) return null;
		const { navigation, projects } = this.current();
		const previous = pending.navigation.session;
		const open = navigation.session;
		// Project refreshes can replace navigation, and a draft can gain a path
		// without changing which chat is open.
		if (
			navigation.projectId !== pending.navigation.projectId ||
			open?.projectId !== previous?.projectId ||
			open?.sessionId !== previous?.sessionId ||
			(open?.sessionId === undefined &&
				runtimeSessionPathKey(open?.sessionPath ?? "") !==
					runtimeSessionPathKey(previous?.sessionPath ?? "")) ||
			!projects.some(({ id }) => id === pending.session.projectId)
		) {
			return null;
		}
		return pending.session;
	});
	/** The desktop sidebar can highlight a clicked session before opening its chat. */
	readonly sidebarSession = computed(
		() => this.sidebarPreview() ?? this.openSession(),
	);
	/** The saved session whose chat is visible in the foreground. */
	readonly viewedSessionKey = computed(() => {
		const open = this.openSession();
		return open?.sessionPath &&
			lifecycle() === "active" &&
			this.showsChat(open.projectId)
			? readStateKey(open.projectId, open.sessionPath)
			: null;
	});

	isViewingSession(projectId: string, sessionPath: string) {
		return this.viewedSessionKey() === readStateKey(projectId, sessionPath);
	}

	private readonly pendingNewChatFocus = signal<SessionSelection | null>(null);
	/** A one-shot focus request for the draft the user just opened. */
	readonly newChatFocus = computed(() => {
		const open = this.current().navigation.session;
		return open?.sessionId && open === this.pendingNewChatFocus()
			? chatSessionKey(open.projectId, open.sessionId)
			: null;
	});

	/** Whether the window shows this Host; only a shown Host's open chat is marked read. */
	isShown: () => boolean = () => true;
	private readonly liveListeners = new Set<
		(event: PiloClientEvent | null) => void
	>();
	private readonly messageListeners = new Set<
		(message: PiloClientEventMessage | null) => void
	>();
	private readonly client: AppStoreClient;
	private readonly chat: ChatTranscriptStore | undefined;
	private readonly onLiveEvent: ((event: PiloClientEvent) => void) | undefined;
	private readonly showsChat: (projectId: string) => boolean;
	/** Identifies the current event connection; unset while disconnected. */
	private connection: object | undefined;
	private disconnect: (() => void) | undefined;
	/** Whether a sync finished on the current event connection. */
	private synced = false;
	/** Whether the stream was resumed and has delivered no event since. */
	private resumed = false;
	private syncing: Promise<void> | undefined;
	private syncAgain = false;
	private backgroundLocalGap: object | undefined;
	private readonly pending: PiloClientEvent[] = [];
	/** Counts project reads, so a reload superseded by a newer read is dropped. */
	private projectReads = 0;
	private projectReloadQueuedFor: object | undefined;
	private projectRefresh: Promise<void> | undefined;
	private readonly sessionReads = new Map<string, number>();
	private readonly sessionScans = new Map<string, Promise<void>>();
	private readonly sessionRefreshes = new Map<
		string,
		{ next: "cache" | "unwatched" | null }
	>();
	/** Counts external activity reads, so one a push or newer read overtook is dropped. */
	private readonly externalReads = new Map<string, number>();
	/** Counts applied bootstraps, each of which replaces the chat states. */
	private bootstraps = 0;
	/** The chats whose runtime state is being read, and whether to read again. */
	private readonly chatReads = new Map<string, { again: boolean }>();

	/**
	 * `chat`, when given, is the open chat's transcript: it gets every event
	 * batch as it arrives, and is read again when the stream lost events or
	 * was reconnected.
	 */
	constructor(
		client: AppStoreClient,
		chat?: ChatTranscriptStore,
		onLiveEvent?: (event: PiloClientEvent) => void,
		showsChat: (projectId: string) => boolean = () => true,
	) {
		this.client = client;
		this.chat = chat;
		this.onLiveEvent = onLiveEvent;
		this.showsChat = showsChat;
	}

	/** Whether runtime events are being received. */
	get connected() {
		return this.connection !== undefined;
	}

	/** A bootstrap or project reload, including one queued for this event batch. */
	get pendingProjectRefresh() {
		return this.syncing ?? this.projectRefresh;
	}

	/** Reads the theme for the first frame without waiting for the snapshot. */
	async preloadThemeSettings() {
		const settings = await this.client.loadThemeSettings();
		this.apply({ type: "theme_settings_loaded", settings });
	}

	/** Connects to runtime events and loads the first snapshot. */
	start() {
		this.resumed = false;
		return this.open();
	}

	/** Recovers from a failed status: reconnects if needed and loads again. */
	retry() {
		return this.connection ? this.sync() : this.start();
	}

	private async open() {
		await this.connect();
		if (!this.connection) return;
		void this.chat?.resync();
		await this.sync();
	}

	/**
	 * Loads, or loads again, the saved sessions of one project. A read the
	 * user did not ask for (`showProgress` false) keeps the project row as it
	 * is, as the WebUI's background refreshes do.
	 */
	loadSessions(projectId: string, showProgress = true) {
		return this.trackScan(
			projectId,
			this.readSessions(projectId, showProgress, "scan"),
		);
	}

	/** Track reads that may scan so background index reads can wait for them. */
	private trackScan(projectId: string, read: Promise<void>) {
		const scan = read.finally(() => {
			if (this.sessionScans.get(projectId) === scan) {
				this.sessionScans.delete(projectId);
			}
		});
		this.sessionScans.set(projectId, scan);
		return scan;
	}

	private async readBackgroundSessions(
		projectId: string,
		mode: "cache" | "unwatched",
	) {
		// Both modes can return the cached index. Wait for scans to commit
		// before claiming a read sequence so an older index cannot win.
		let scan = this.sessionScans.get(projectId);
		while (scan) {
			// oxlint-disable-next-line no-await-in-loop -- A newer scan may have started in the meantime.
			await scan;
			scan = this.sessionScans.get(projectId);
		}
		const read = this.readSessions(projectId, false, mode);
		return mode === "unwatched" ? this.trackScan(projectId, read) : read;
	}

	private async readSessions(
		projectId: string,
		showProgress: boolean,
		mode: "scan" | "cache" | "unwatched",
	) {
		const read = (this.sessionReads.get(projectId) ?? 0) + 1;
		this.sessionReads.set(projectId, read);
		if (showProgress) {
			this.apply({ type: "sessions_loading", projectId });
			// Pushes keep it current from here, as the WebUI read it once
			// per project it lists.
			void this.loadExternalActivity(projectId);
		}
		let action: AppAction;
		try {
			const sessions = await this.client.listSessions(
				projectId,
				mode === "cache",
				mode === "unwatched",
			);
			action = { type: "sessions_loaded", projectId, sessions };
		} catch (error) {
			// A background read must not replace an already loaded list with an error.
			if (
				!showProgress &&
				this.current().sessionIndexes[projectId]?.status === "loaded"
			) {
				return;
			}
			action = {
				type: "sessions_failed",
				projectId,
				message: errorMessage(error),
			};
		}
		if (this.sessionReads.get(projectId) === read) this.apply(action);
	}

	/** Removes a project; the runtime's answer replaces the catalog. */
	async removeProject(projectId: string) {
		const projects = await this.client.removeProject(projectId);
		this.chat?.forgetSavedLocal(projectId);
		this.apply({ type: "projects_loaded", projects });
	}

	/** Adds a project on a connection, then reloads the catalog. */
	async addProject(connectionId: string, path: string): Promise<Project> {
		const project = await this.client.addProject(connectionId, path);
		await this.reloadProjects();
		return project;
	}

	/**
	 * Shows a project, or one of its saved sessions, that may have been added
	 * or indexed since the last read; fails when the Host does not know it or
	 * the window did not end up showing it. `current` is asked after every
	 * wait: once it answers false nothing is selected.
	 */
	async navigateTo(
		projectId: string,
		sessionPath?: string,
		current: () => Promise<boolean> = () => Promise.resolve(true),
	) {
		const stillWanted = async () => {
			if (!(await current()))
				throw new Error("the navigation expired before it was applied");
		};
		const known = () =>
			this.current().projects.some((project) => project.id === projectId);
		// A project the Host just added also queues a reload that supersedes
		// ours, so read again until one lands.
		for (let attempt = 0; !known() && attempt < 20; attempt += 1) {
			if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 100));
			await this.reloadProjects();
			await stillWanted();
		}
		if (!known()) throw new Error(`project ${projectId} is not in this window`);
		if (sessionPath === undefined) {
			await this.selectProject(projectId);
			await stillWanted();
			if (this.current().navigation.projectId !== projectId)
				throw new Error(`the window did not open project ${projectId}`);
			return;
		}
		await this.loadSessions(projectId);
		await stillWanted();
		this.selectSession(projectId, sessionPath);
		const opened = this.current().navigation.session;
		if (
			opened?.projectId !== projectId ||
			opened.sessionPath === undefined ||
			runtimeSessionPathKey(opened.sessionPath) !==
				runtimeSessionPathKey(sessionPath)
		)
			throw new Error(`the window did not open session ${sessionPath}`);
	}

	/** Opens a new chat in the project, or keeps its already open draft. */
	selectProject(projectId: string, { focusComposer = true } = {}) {
		return this.selectNewChat(projectId, { temporary: false, focusComposer });
	}

	/**
	 * Opens a temporary chat in the project, which Pi does not save, or keeps
	 * the empty one already open there.
	 */
	selectTemporary(projectId: string) {
		return this.selectNewChat(projectId, {
			temporary: true,
			focusComposer: true,
		});
	}

	clearNewChatFocus() {
		this.pendingNewChatFocus.set(null);
	}

	private async selectNewChat(
		projectId: string,
		{
			temporary,
			focusComposer,
		}: { temporary: boolean; focusComposer: boolean },
	) {
		const state = this.current();
		if (
			!focusComposer &&
			(this.allocatingDraft === this.selectionRequest ||
				this.sidebarPreview() !== null)
		)
			return;
		const request = this.beginSelection();
		const openId = this.keepsOpenDraft(projectId, temporary)
			? state.navigation.session?.sessionId
			: undefined;
		const openKey = openId && chatSessionKey(projectId, openId);
		// A draft no longer has a sidebar row, so return to it via its project.
		const recover =
			!temporary &&
			!(openKey && state.unsentDrafts?.has(openKey)) &&
			[...(state.unsentDrafts ?? [])].find(
				([key, draft]) =>
					draft.projectId === projectId &&
					!state.pendingDrafts.has(key) &&
					!state.sentDrafts?.has(key),
			);
		const restoredId =
			recover && runtimeSessionIdFromKey(recover[0], projectId);
		if (!openId || restoredId) {
			let sessionId = restoredId || undefined;
			if (!sessionId) {
				this.allocatingDraft = request;
				try {
					const { sessionKey } = await this.client.createDraft(
						projectId,
						temporary,
					);
					if (request !== this.selectionRequest) return;
					const parsed = parseChatSessionKey(sessionKey);
					if (parsed?.[0] !== projectId)
						throw new Error("invalid draft session key");
					sessionId = parsed[1];
				} catch (error) {
					console.error("Creating a draft session failed", error);
					return;
				} finally {
					if (this.allocatingDraft === request)
						this.allocatingDraft = undefined;
				}
			}
			this.apply({ type: "project_selected", projectId, sessionId });
		}
		const open = this.current().navigation.session;
		if (focusComposer && open?.projectId === projectId) {
			this.pendingNewChatFocus.set(open);
		}
	}

	/** Whether the open chat is an unused new one of that kind in the project. */
	private keepsOpenDraft(projectId: string, temporary: boolean) {
		const state = this.current();
		const open = state.navigation.session;
		if (
			open?.projectId !== projectId ||
			open.sessionPath !== undefined ||
			open.sessionId === undefined ||
			isTemporarySessionId(open.sessionId) !== temporary
		)
			return false;
		const sessionKey = chatSessionKey(projectId, open.sessionId);
		const hasMessages =
			this.chat?.state().sessionKey === sessionKey &&
			this.chat.messageCount() > 0;
		const active = state.chatSessions.some(
			(chat) => chat.sessionKey === sessionKey && chat.activeTurn,
		);
		return (
			!hasMessages &&
			!active &&
			!state.pendingDrafts.has(sessionKey) &&
			!state.sentDrafts?.has(sessionKey)
		);
	}

	/** Keeps background startup state before Pi has accepted the prompt. */
	setPendingDraft(
		{ sessionKey, projectId }: ChatTranscriptTarget,
		text: string | null,
	) {
		this.current.update((state) => {
			if (text === null && !state.pendingDrafts.has(sessionKey)) return state;
			const pendingDrafts = new Map(state.pendingDrafts);
			if (text === null) pendingDrafts.delete(sessionKey);
			else {
				pendingDrafts.set(sessionKey, {
					projectId,
					title: text.replace(/\s+/g, " ").trim(),
					startedAt: Date.now(),
				});
			}
			return { ...state, pendingDrafts };
		});
	}

	/** Makes an accepted prompt visible even if Pi has not yet echoed it. */
	confirmDraft(
		{ sessionKey, sessionPath }: ChatTranscriptTarget,
		text: string,
	) {
		if (!sessionPath) this.apply({ type: "draft_sent", sessionKey, text });
	}

	/** Acknowledging the sidebar badge does not dismiss the error in the composer. */
	updateSendIssue(
		target: ChatTranscriptTarget,
		change: "view" | "dismiss" | { message: string },
	) {
		const key = chatSendIssueKey(target);
		this.current.update((state) => {
			const previous = state.sendIssues?.get(key);
			if (
				typeof change === "string" &&
				(!previous || (change === "view" && previous.seen))
			)
				return state;
			const sendIssues = new Map(state.sendIssues);
			if (change === "dismiss") sendIssues.delete(key);
			else if (change === "view" && previous)
				sendIssues.set(key, { ...previous, seen: true });
			else if (typeof change === "object")
				sendIssues.set(key, {
					projectId: target.projectId,
					message: change.message,
					createdAt: Date.now(),
					seen: false,
				});
			return { ...state, sendIssues };
		});
	}

	/** Keeps unsent new chats reachable via their project even without a sidebar row. */
	setUnsentDraft(
		{ sessionKey, projectId, sessionPath }: ChatTranscriptTarget,
		text: string | null,
	) {
		const sessionId = runtimeSessionIdFromKey(sessionKey, projectId);
		if (!sessionId || !isDraftSessionId(sessionId)) return;
		this.current.update((state) => {
			const title =
				sessionPath || state.sessionBindings?.has(sessionKey)
					? null
					: (text?.replace(/\s+/g, " ").trim() ?? null);
			const previous = state.unsentDrafts?.get(sessionKey);
			if ((previous?.title ?? null) === title) return state;
			const unsentDrafts = new Map(state.unsentDrafts);
			if (title === null) unsentDrafts.delete(sessionKey);
			else {
				unsentDrafts.set(sessionKey, {
					projectId,
					title,
					startedAt: previous?.startedAt ?? Date.now(),
				});
			}
			return { ...state, unsentDrafts };
		});
	}

	private beginSelection() {
		const request = ++this.selectionRequest;
		this.pendingSidebarSession.set(null);
		return request;
	}

	/** Highlights a saved session now; the sidebar commits the navigation after a frame. */
	previewSessionSelection(
		session: { projectId: string; sessionPath: string },
		showChat: () => void,
	) {
		const request = ++this.selectionRequest;
		const navigation = this.current().navigation;
		this.pendingSidebarSession.set({ navigation, session });
		return () => {
			if (request !== this.selectionRequest) return;
			if (!this.sidebarPreview() || !this.isShown()) {
				this.pendingSidebarSession.set(null);
				return;
			}
			batch(() => {
				showChat();
				this.selectSession(session.projectId, session.sessionPath);
			});
		};
	}

	/** Opens again a new chat Pi has not saved yet, by its draft session id. */
	selectDraft(projectId: string, sessionId: string) {
		this.beginSelection();
		this.apply({ type: "project_selected", projectId, sessionId });
	}

	/**
	 * Opens a session and, as the user is now looking at it, acknowledges its
	 * completed turns.
	 */
	selectSession(projectId: string, sessionPath: string) {
		this.beginSelection();
		const sessions = this.current().sessionIndexes[projectId]?.sessions;
		const pathKey = runtimeSessionPathKey(sessionPath);
		// Pi can report a different Windows spelling than the session index.
		const indexed =
			sessions?.find((entry) => entry.sessionPath === sessionPath) ??
			sessions?.find(
				(entry) => runtimeSessionPathKey(entry.sessionPath) === pathKey,
			);
		const path = indexed?.sessionPath ?? sessionPath;
		this.apply({ type: "session_selected", projectId, sessionPath: path });
		const opened = this.current().navigation.session;
		if (opened?.projectId === projectId && opened.sessionPath === path) {
			this.acknowledgeOpenSession();
		}
	}

	/**
	 * Renames a saved session. The sidebar shows the new title from the
	 * `sessions_indexed` event the runtime sends after the write.
	 */
	renameSession(projectId: string, sessionPath: string, title: string) {
		const session = this.current().sessionIndexes[projectId]?.sessions.find(
			(entry) => entry.sessionPath === sessionPath,
		);
		if (!session) return Promise.resolve();
		return this.client
			.updateSessionUiState(
				sessionPath,
				{ pinned: session.pinned, titleOverride: title },
				projectId,
			)
			.then(() => undefined);
	}

	loadCachedSessions(projectId: string) {
		return this.refreshSessionIndex(projectId, "cache");
	}

	async archiveSession(projectId: string, sessionPath: string) {
		const session = await this.client.archiveSession(projectId, sessionPath);
		this.apply({ type: "session_archive_changed", session, close: true });
		return session;
	}

	async unarchiveSession(projectId: string, sessionPath: string) {
		const session = await this.client.unarchiveSession(projectId, sessionPath);
		this.apply({ type: "session_archive_changed", session, close: false });
		return session;
	}

	/** Deletes a saved session; the one open in the chat pane closes. */
	async deleteSession(
		projectId: string,
		sessionPath: string,
	): Promise<SessionDeleteResult> {
		const pathKey = runtimeSessionPathKey(sessionPath);
		const state = this.current();
		const chat = state.chatSessions.find(
			(entry) =>
				entry.projectId === projectId &&
				entry.sessionPath &&
				runtimeSessionPathKey(entry.sessionPath) === pathKey,
		);
		const result = await this.client.deleteSession(projectId, sessionPath);
		this.chat?.forgetSavedLocal(
			projectId,
			sessionPath,
			draftBindingForPath(state, projectId, sessionPath)?.sessionKey ??
				chat?.sessionKey,
		);
		this.apply({ type: "session_deleted", projectId, sessionPath });
		return result;
	}

	/**
	 * Tells the runtime the user has seen the open session's completed turns,
	 * when it has any they have not. The state follows the runtime's read-state
	 * event.
	 */
	acknowledgeOpenSession() {
		if (!this.isShown()) return;
		const state = this.current();
		const opened = state.navigation.session;
		const { projectId, sessionPath } = opened ?? {};
		if (
			!projectId ||
			!sessionPath ||
			!isSessionUnread(state, projectId, sessionPath)
		) {
			return;
		}
		const read = state.readStates[readStateKey(projectId, sessionPath)];
		if (!read) return;
		this.client
			.markSessionRead(projectId, read.sessionPath, read.completedRevision)
			.catch((error: unknown) => {
				console.error("Marking the session read failed", error);
			});
	}

	/** Null invalidates work that depends on an uninterrupted live stream. */
	subscribeLiveEvents(listener: (event: PiloClientEvent | null) => void) {
		this.liveListeners.add(listener);
		return () => {
			this.liveListeners.delete(listener);
		};
	}

	/** Subscribes to raw stream messages (including events at or below bootstrap); null signals disconnect. */
	subscribeEventMessages(
		listener: (message: PiloClientEventMessage | null) => void,
	) {
		this.messageListeners.add(listener);
		return () => {
			this.messageListeners.delete(listener);
		};
	}

	/** Stops listening to runtime events. */
	stop() {
		const disconnect = this.disconnect;
		const connected = this.connected;
		this.connection = undefined;
		this.disconnect = undefined;
		this.synced = false;
		disconnect?.();
		if (connected) {
			for (const listener of this.liveListeners) listener(null);
			for (const listener of this.messageListeners) listener(null);
		}
	}

	private apply(...actions: AppAction[]) {
		this.current.set(actions.reduce(reduceAppState, this.current()));
	}

	private async connect() {
		this.stop();
		const connection = {};
		this.connection = connection;
		const disconnect = await this.client.connectEvents({
			onMessage: (message) => {
				if (this.connection === connection) this.receive(message);
			},
			onStatus: (connected) => {
				if (connected || this.connection !== connection) return;
				if (this.client.reconnectsEvents && !this.client.closed) {
					for (const listener of this.liveListeners) listener(null);
					for (const listener of this.messageListeners) listener(null);
				} else {
					this.dropped();
				}
			},
		});
		if (this.connection === connection) {
			this.disconnect = disconnect;
		} else {
			disconnect();
		}
	}

	/**
	 * The stream ended without `stop()`. After a runtime shutdown it stays
	 * closed. Otherwise a poll failed: a stream that had finished a sync is
	 * resumed and loaded again, once. If it drops again before delivering an
	 * event, or before its load finished, it waits for `retry()`, so a poll
	 * that keeps failing cannot reconnect and bootstrap in a loop.
	 */
	private dropped() {
		const resume = this.synced && !this.resumed;
		this.stop();
		if (this.client.closed) {
			this.apply({ type: "closed" });
		} else if (resume) {
			this.resumed = true;
			void this.open();
		} else {
			this.apply({
				type: "bootstrap_failed",
				message: t("app.runtimeEventStreamStopped"),
			});
		}
	}

	private receive(message: PiloClientEventMessage) {
		for (const listener of this.messageListeners) listener(message);
		if (message.type === "resyncRequired") {
			for (const listener of this.liveListeners) listener(null);
			if (!message.replayPending) this.backgroundLocalGap = {};
			void this.chat?.resync();
			void this.sync();
		} else if (message.type === "events") {
			for (const patch of message.sessionPatches ?? []) {
				if (patch.kind !== "binding" || patch.truncated) continue;
				const body = patch.body;
				if (
					body &&
					typeof body === "object" &&
					"sessionKey" in body &&
					body.sessionKey === patch.sessionKey &&
					"sessionPath" in body &&
					typeof body.sessionPath === "string" &&
					"piSessionId" in body &&
					typeof body.piSessionId === "string"
				) {
					this.apply({
						type: "session_bound",
						binding: {
							sessionKey: patch.sessionKey,
							sessionPath: body.sessionPath,
							piSessionId: body.piSessionId,
						},
					});
				}
			}
			this.chat?.receiveSessionPatches(message.sessionPatches ?? []);
			if (message.sessionResync) {
				void this.chat?.resync();
				void this.sync();
			}
			this.resumed = false;
			if (this.syncing) {
				this.pending.push(...message.events);
			} else {
				for (const event of message.events) this.handle(event);
			}
		}
	}

	private handle(event: PiloClientEvent) {
		if (isStaleEvent(this.current(), event)) return;
		this.chat?.acknowledgeBackgroundLocalTurn(event);
		if (event.type === "external_session_activity_changed") {
			const reads = this.externalReads.get(event.projectId) ?? 0;
			this.externalReads.set(event.projectId, reads + 1);
		}
		this.apply({ type: "event", event });
		if (event.sequence > this.current().latestSequence) {
			this.onLiveEvent?.(event);
			for (const listener of this.liveListeners) listener(event);
		}
		if (event.sessionKey !== undefined && changesChatSession(event)) {
			void this.refreshChatSession(event.sessionKey);
		}
		if (event.type === "configuration_changed") {
			this.queueProjectReload();
		} else if (
			event.type === "sessions_indexed" ||
			event.type === "assistant_message_start" ||
			changesSessionIndex(event)
		) {
			this.refreshSessionsFor(event);
		}
	}

	/** Reads a project's saved sessions again after an event that can change them. */
	private refreshSessionsFor(event: PiloClientEvent) {
		const state = this.current();
		const chat = state.chatSessions.find(
			(chat) => chat.sessionKey === event.sessionKey,
		);
		const projectId = event.projectId ?? chat?.projectId;
		if (!projectId) return;
		const index = state.sessionIndexes[projectId];
		if (event.type === "assistant_message_start") {
			// The user message is on disk by now. Find the new file without
			// waiting for the reply, but don't scan for each tool step of saved chats.
			const path = chat?.sessionPath;
			const open = state.navigation.session;
			const openDraft =
				open?.sessionId &&
				chatSessionKey(open.projectId, open.sessionId) === event.sessionKey;
			if (
				path
					? index?.sessions.some((entry) => entry.sessionPath === path)
					: !openDraft
			) {
				return;
			}
		}
		if (index || projectId === state.navigation.projectId) {
			// The Host's session watcher indexes file writes itself; a turn or
			// rename event scans only a project it does not watch.
			void this.refreshSessionIndex(
				projectId,
				event.type === "sessions_indexed" ? "cache" : "unwatched",
			);
		}
	}

	/** Coalesce updates without letting a cache read replace a queued scan. */
	private async refreshSessionIndex(
		projectId: string,
		mode: "cache" | "unwatched",
	) {
		const pending = this.sessionRefreshes.get(projectId);
		if (pending) {
			if (pending.next !== "unwatched") pending.next = mode;
			return;
		}
		const refresh: { next: "cache" | "unwatched" | null } = { next: mode };
		this.sessionRefreshes.set(projectId, refresh);
		try {
			while (refresh.next) {
				const mode = refresh.next;
				refresh.next = null;
				// oxlint-disable-next-line no-await-in-loop -- Keep background reads for this project serial.
				await this.readBackgroundSessions(projectId, mode);
			}
		} finally {
			this.sessionRefreshes.delete(projectId);
		}
	}

	/**
	 * Reads one chat's runtime state after an event that can change it, as
	 * the WebUI reads its chat states again on such events. One read per
	 * chat is in flight at a time; events during it cause one more after.
	 */
	async refreshChatSession(sessionKey: string) {
		const pending = this.chatReads.get(sessionKey);
		if (pending) {
			pending.again = true;
			return;
		}
		const read = { again: false };
		this.chatReads.set(sessionKey, read);
		do {
			read.again = false;
			const bootstraps = this.bootstraps;
			try {
				const chat = await this.client.chatState(sessionKey);
				// Do not overwrite a newer bootstrap or chat event with this read.
				if (this.bootstraps === bootstraps && !read.again) {
					this.apply({ type: "chat_session_loaded", sessionKey, chat });
					if (chat?.binding)
						this.apply({ type: "session_bound", binding: chat.binding });
				}
			} catch {
				// The state shown stays until the chat's next event or the next
				// bootstrap; a runtime that stopped answering ends the stream.
			}
		} while (read.again);
		this.chatReads.delete(sessionKey);
	}

	/**
	 * Reads which of the project's sessions an external Pi runs a turn in.
	 * The Host pushes later changes; a push that arrives meanwhile wins.
	 */
	private async loadExternalActivity(projectId: string) {
		if (!this.client.externalSessionActivity) return;
		const read = (this.externalReads.get(projectId) ?? 0) + 1;
		this.externalReads.set(projectId, read);
		try {
			const activities = await this.client.externalSessionActivity(projectId);
			if (this.externalReads.get(projectId) === read) {
				this.apply({ type: "external_activity_loaded", projectId, activities });
			}
		} catch (error) {
			// Unknown activity is not proof that external turns ended.
			console.debug("Reading external Pi activity failed", error);
		}
	}

	private queueProjectReload() {
		const connection = this.connection;
		if (!connection || this.projectReloadQueuedFor === connection) return;
		this.projectReloadQueuedFor = connection;
		const read = this.projectReads;
		this.trackProjectRefresh(
			Promise.resolve().then(() => {
				if (this.projectReloadQueuedFor !== connection) return;
				this.projectReloadQueuedFor = undefined;
				if (this.connection === connection && this.projectReads === read)
					return this.reloadProjects();
			}),
		);
	}

	private trackProjectRefresh(read: Promise<void>) {
		const refresh = read.finally(() => {
			if (this.projectRefresh === refresh) this.projectRefresh = undefined;
		});
		this.projectRefresh = refresh;
		return refresh;
	}

	private reloadProjects() {
		return this.trackProjectRefresh(this.readProjects());
	}

	private async readProjects() {
		const read = ++this.projectReads;
		try {
			const projects = await this.client.listProjects();
			if (this.projectReads === read) {
				this.apply({ type: "projects_loaded", projects });
			}
		} catch (error) {
			if (this.projectReads === read) {
				this.apply({ type: "bootstrap_failed", message: errorMessage(error) });
			}
		}
	}

	/** One bootstrap at a time; a request during one runs another after it. */
	private sync() {
		if (this.syncing) {
			this.syncAgain = true;
			return this.syncing;
		}
		this.syncing = this.runSync();
		return this.syncing;
	}

	private async runSync() {
		do {
			this.syncAgain = false;
			const backgroundLocalGap = this.backgroundLocalGap;
			this.projectReads += 1;
			const connection = this.connection;
			// A load for a stream that ended since is not shown: nothing would
			// keep it current.
			const current = () => this.connection === connection;
			try {
				// Theme settings and read states are read after the bootstrap cut,
				// so they hold every event at or below it.
				const requestedAt = performance.now();
				const snapshot = await this.client.bootstrap();
				const [settings, states] = await Promise.all([
					snapshot.uiState?.themeSettings ?? this.client.loadThemeSettings(),
					snapshot.uiState?.sessionReadStates ??
						this.client.loadSessionReadStates(),
				]);
				if (!current()) continue;
				this.bootstraps += 1;
				if (
					backgroundLocalGap &&
					backgroundLocalGap === this.backgroundLocalGap
				) {
					this.backgroundLocalGap = undefined;
					this.chat?.reconcileBackgroundLocalTurns(
						snapshot.chatSessions,
						requestedAt,
					);
				}
				this.apply(
					{ type: "bootstrapped", snapshot },
					{ type: "theme_settings_loaded", settings },
					{ type: "read_states_loaded", states },
				);
				for (const projectId of Object.keys(this.current().sessionIndexes)) {
					void this.refreshSessionIndex(projectId, "unwatched");
					// Pushes may have been missed while the stream was out.
					void this.loadExternalActivity(projectId);
				}
				this.synced = true;
			} catch (error) {
				if (current()) {
					this.apply({
						type: "bootstrap_failed",
						message: errorMessage(error),
					});
				}
			}
		} while (this.syncAgain);
		// Cleared in the same step as the queue is emptied: an event that
		// arrived between the two would wait for a sync that may never come.
		this.syncing = undefined;
		for (const event of this.pending.splice(0)) this.handle(event);
	}
}
