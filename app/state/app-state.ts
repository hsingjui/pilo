import type { ChatSessionRuntimeState } from "@shared/api/chat-session-types";
import type { HostBootstrap, SessionBinding } from "@shared/api/host-methods";
import {
	chatSessionKey,
	parseChatSessionKey,
} from "@shared/api/chat-session-key";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import type { Project } from "@shared/api/projects-types";
import type {
	SessionExternalActivity,
	SessionIndexEntry,
} from "@shared/api/sessions-types";
import type { PreferencesSnapshot } from "@shared/host-preferences-types";
import type { SessionReadState } from "@shared/session-read-state";
import type { ThemeSettings } from "@shared/theme-settings-types";
import { PILO_MARKERS } from "@shared/pilo-markers";
import {
	chatRpcChangesActivity,
	chatRpcRenamesSession,
	chatRuntimeHasOpenTurn,
	chatRuntimeShowsActivity,
	runtimeSessionPathKey,
} from "@shared/chat/chat-session-runtime-model";
import { reuseSessionEntries } from "@shared/sidebar/session-index";
import type { ChatTranscriptTarget } from "./chat-transcript-store";

export type StartupStatus =
	| { type: "starting" }
	| { type: "ready" }
	| { type: "failed"; message: string }
	| { type: "closed" };

/** One project's saved sessions; a reload keeps the last list on screen. */
export type SessionIndexState = {
	status: "loading" | "loaded" | "failed";
	sessions: SessionIndexEntry[];
	message?: string;
};

/**
 * The open session. A Host draft retains its original id when it gets a file.
 */
export type SessionSelection = {
	projectId: string;
	/** The saved session's file; unset for a chat that was never saved. */
	sessionPath?: string;
	/** The Host draft id, retained after binding. */
	sessionId?: string;
};

const DRAFT_SESSION_PREFIX = "draft-session-";

/** Whether the session id is a Host draft id. */
export function isDraftSessionId(sessionId: string) {
	return sessionId.startsWith(DRAFT_SESSION_PREFIX);
}

const TEMPORARY_SESSION_PREFIX = "temporary-session-";

/** Whether Pi runs the chat without a session file. */
export function isTemporarySessionId(sessionId: string | undefined) {
	return !!sessionId?.startsWith(TEMPORARY_SESSION_PREFIX);
}

/** Whether the chat key (`chatSessionKey`) is a temporary chat's. */
export function isTemporarySessionKey(sessionKey: string) {
	const parsed = parseChatSessionKey(sessionKey);
	return parsed !== null && isTemporarySessionId(parsed[1]);
}

/**
 * What the user is looking at. It is kept in memory only, like the selection
 * of the WebUI: a restart opens the first project with no session.
 */
export type Navigation = {
	/** The project chosen for a new chat; unset until the user picks one. */
	projectId: string | null;
	/** The open session, if any. */
	session: SessionSelection | null;
};

type DraftSummary = {
	projectId: string;
	title: string;
	startedAt: number;
};

type ChatSendIssue = {
	projectId: string;
	message: string;
	seen: boolean;
	createdAt: number;
};

export type AppState = {
	status: StartupStatus;
	/** Event cut of the last bootstrap. */
	latestSequence: number;
	projects: Project[];
	chatSessions: ChatSessionRuntimeState[];
	sessionBindings?: ReadonlyMap<string, SessionBinding>;
	/** Drafts whose first prompt is still being sent, keyed by session key. */
	pendingDrafts: ReadonlyMap<string, DraftSummary>;
	/** New chats with unsent text or attachments, keyed by session key. */
	unsentDrafts?: ReadonlyMap<string, DraftSummary>;
	/** New chats with a confirmed user message, until their files are indexed. */
	sentDrafts?: ReadonlyMap<string, DraftSummary>;
	/** Send issues stay with the restored draft; viewing only clears the badge. */
	sendIssues?: ReadonlyMap<string, ChatSendIssue>;
	/**
	 * When each running chat (by session key) was first seen running, so the
	 * sidebar keeps running sessions in a stable order as their files change.
	 */
	runningSince: Record<string, number>;
	/**
	 * The saved sessions an external Pi (one this app did not start) runs a
	 * turn in, by project and then by `runtimeSessionPathKey` of the file,
	 * each with when it was first seen running.
	 */
	externalActivity: Record<string, Record<string, number>>;
	preferences: PreferencesSnapshot | null;
	themeSettings: ThemeSettings | null;
	sessionIndexes: Record<string, SessionIndexState>;
	readStates: Record<string, SessionReadState>;
	navigation: Navigation;
};

export type AppSnapshot = Pick<
	HostBootstrap,
	| "projects"
	| "chatSessions"
	| "latestSequence"
	| "preferences"
	| "startedDrafts"
	| "sessionBindings"
>;

export type AppAction =
	| { type: "bootstrapped"; snapshot: AppSnapshot }
	| { type: "bootstrap_failed"; message: string }
	| { type: "closed" }
	| { type: "projects_loaded"; projects: Project[] }
	| { type: "theme_settings_loaded"; settings: ThemeSettings }
	| { type: "read_states_loaded"; states: SessionReadState[] }
	| { type: "sessions_loading"; projectId: string }
	| {
			type: "sessions_loaded";
			projectId: string;
			sessions: SessionIndexEntry[];
	  }
	| { type: "sessions_failed"; projectId: string; message: string }
	| {
			type: "external_activity_loaded";
			projectId: string;
			activities: SessionExternalActivity[];
	  }
	| { type: "project_selected"; projectId: string; sessionId?: string }
	| { type: "draft_sent"; sessionKey: string; text: string }
	| { type: "session_bound"; binding: SessionBinding }
	| { type: "session_selected"; projectId: string; sessionPath: string }
	| {
			type: "session_archive_changed";
			session: SessionIndexEntry;
			close: boolean;
	  }
	| {
			type: "session_deleted";
			projectId: string;
			sessionPath: string;
	  }
	/** One chat's runtime state as just read; `null` when it has none. */
	| {
			type: "chat_session_loaded";
			sessionKey: string;
			chat: ChatSessionRuntimeState | null;
	  }
	| { type: "event"; event: PiloClientEvent };

export function createAppState(): AppState {
	return {
		status: { type: "starting" },
		latestSequence: 0,
		projects: [],
		chatSessions: [],
		pendingDrafts: new Map(),
		runningSince: {},
		externalActivity: {},
		preferences: null,
		themeSettings: null,
		sessionIndexes: {},
		readStates: {},
		navigation: { projectId: null, session: null },
	};
}

/** The chosen project, else the first one, as long as it still exists. */
export function activeProject(state: AppState): Project | null {
	const { projectId } = state.navigation;
	return (
		state.projects.find(({ id }) => id === projectId) ??
		state.projects[0] ??
		null
	);
}

/** Matches a saved file even when Pi and the index spell its path differently. */
export function matchesSavedSession(
	target: { projectId: string; sessionPath?: string | null } | null,
	projectId: string,
	sessionPath: string,
): boolean {
	return (
		target?.projectId === projectId &&
		!!target.sessionPath &&
		runtimeSessionPathKey(target.sessionPath) ===
			runtimeSessionPathKey(sessionPath)
	);
}

export function readStateKey(projectId: string, sessionPath: string) {
	return `${projectId}\n${runtimeSessionPathKey(sessionPath)}`;
}

export function chatSendIssueKey({
	projectId,
	sessionKey,
	sessionPath,
}: ChatTranscriptTarget) {
	const id = parseChatSessionKey(sessionKey)?.[1];
	return sessionPath && !(id && isDraftSessionId(id))
		? readStateKey(projectId, sessionPath)
		: sessionKey;
}

export function draftBindingForPath(
	state: AppState,
	projectId: string,
	sessionPath: string,
) {
	const pathKey = runtimeSessionPathKey(sessionPath);
	return [...(state.sessionBindings?.values() ?? [])].find(
		(binding) =>
			parseChatSessionKey(binding.sessionKey)?.[0] === projectId &&
			runtimeSessionPathKey(binding.sessionPath) === pathKey,
	);
}

function withSessionBinding(
	state: AppState,
	binding: SessionBinding,
): AppState {
	if (state.sessionBindings?.has(binding.sessionKey)) return state;
	const sessionBindings = new Map(state.sessionBindings).set(
		binding.sessionKey,
		binding,
	);
	const unsentDrafts = new Map(state.unsentDrafts);
	unsentDrafts.delete(binding.sessionKey);
	const next = { ...state, sessionBindings, unsentDrafts };
	const open = state.navigation.session;
	if (
		!open?.sessionId ||
		chatSessionKey(open.projectId, open.sessionId) !== binding.sessionKey
	)
		return next;
	return {
		...next,
		navigation: {
			...state.navigation,
			session: { ...open, sessionPath: binding.sessionPath },
		},
	};
}

export function isSessionUnread(
	state: AppState,
	projectId: string,
	sessionPath: string,
) {
	const read = state.readStates[readStateKey(projectId, sessionPath)];
	return read !== undefined && read.completedRevision > read.readRevision;
}

/** Whether an external Pi runs a turn in the saved session, as last reported. */
export function isExternalTurnOpen(
	state: AppState,
	projectId: string,
	sessionPath: string | null | undefined,
) {
	return (
		!!sessionPath &&
		state.externalActivity[projectId]?.[runtimeSessionPathKey(sessionPath)] !==
			undefined
	);
}

function newer<T extends { revision: number }>(current: T | null, next: T) {
	return current === null || next.revision > current.revision ? next : current;
}

function withSessionIndex(
	state: AppState,
	projectId: string,
	update: (current: SessionIndexState | undefined) => SessionIndexState,
): AppState {
	// A load can finish after its project was removed.
	if (!hasProject(state.projects, projectId)) return state;
	return {
		...state,
		sessionIndexes: {
			...state.sessionIndexes,
			[projectId]: update(state.sessionIndexes[projectId]),
		},
	};
}

function closeSelectedSession(
	state: AppState,
	projectId: string,
	sessionPath: string,
) {
	if (!matchesSavedSession(state.navigation.session, projectId, sessionPath))
		return state;
	return { ...state, navigation: { ...state.navigation, session: null } };
}

/** Replies, snapshots and events can arrive out of order; revisions only grow. */
function mergeReadState(
	current: SessionReadState | undefined,
	next: SessionReadState,
): SessionReadState {
	if (!current) return next;
	// Keep the Host's original path for acknowledging the latest completion.
	const latest =
		current.completedRevision > next.completedRevision ? current : next;
	return {
		...latest,
		readRevision: Math.max(current.readRevision, next.readRevision),
	};
}

function withoutRemovedProjects<T>(
	byProject: Record<string, T>,
	projects: Project[],
): Record<string, T> {
	const projectIds = new Set(projects.map(({ id }) => id));
	return Object.fromEntries(
		Object.entries(byProject).filter(([projectId]) =>
			projectIds.has(projectId),
		),
	);
}

/**
 * A project's external open turns as just reported. A file that keeps
 * running keeps the time it was first seen; nothing changes when the set of
 * files is the same.
 */
function withExternalActivity(
	state: AppState,
	projectId: string,
	activities: readonly SessionExternalActivity[],
	now = Date.now(),
): AppState {
	if (!hasProject(state.projects, projectId)) return state;
	const previous = state.externalActivity[projectId] ?? {};
	const next: Record<string, number> = {};
	for (const activity of activities) {
		if (!activity.turnOpen) continue;
		const key = runtimeSessionPathKey(activity.path);
		next[key] = previous[key] ?? now;
	}
	const keys = Object.keys(next);
	if (
		keys.length === Object.keys(previous).length &&
		keys.every((key) => key in previous)
	) {
		return state;
	}
	const externalActivity = { ...state.externalActivity };
	if (keys.length === 0) delete externalActivity[projectId];
	else externalActivity[projectId] = next;
	return { ...state, externalActivity };
}

function hasProject(projects: Project[], projectId: string) {
	return projects.some(({ id }) => id === projectId);
}

/** Drops a selection whose project is gone from a new project list. */
function withKnownSelection(
	{ projectId, session }: Navigation,
	projects: Project[],
): Navigation {
	return {
		projectId:
			projectId !== null && hasProject(projects, projectId) ? projectId : null,
		session:
			session && hasProject(projects, session.projectId) ? session : null,
	};
}

/**
 * Whether a bootstrap, and the loads that follow it, already hold what this
 * event reports. The native queue starts at module creation, so such events
 * can arrive after the snapshot that includes them. Chat events are never
 * stale by this rule: the bootstrap cut is not a transcript watermark.
 */
export function isStaleEvent(state: AppState, event: PiloClientEvent) {
	switch (event.type) {
		case "preferences_changed":
		case "theme_settings_changed":
		case "configuration_changed":
		case "sessions_indexed":
		case "session_index_error":
		case "session_read_state_changed":
			return event.sequence <= state.latestSequence;
		default:
			return false;
	}
}

/**
 * Whether the event is one after which a chat's runtime state is read
 * again: the events the WebUI refreshes its chat states on, told by its
 * own checks of Pi's answers, and Pi's answer to `get_state`.
 */
export function changesChatSession(event: PiloClientEvent): boolean {
	switch (event.type) {
		case "process_state":
		case "pi_reattached":
		case "user_message_start":
		case "assistant_message_start":
		case "assistant_message_end":
		case "auto_retry_start":
		case "compaction_start":
		case "compaction_end":
		case "runtime_error":
			return true;
		case "extension_ui_request":
			return (
				event.method === "setWidget" &&
				event.widgetKey === PILO_MARKERS.CACHE_KEEP_ALIVE
			);
		case "rpc_message":
			return (
				chatRpcChangesActivity(event.message) ||
				chatRpcRenamesSession(event.message) ||
				reportsState(event.message)
			);
		default:
			return false;
	}
}

/**
 * Pi's answer to `get_state`. The Host learns the chat's session file from
 * it, and the sidebar matches a running chat to its saved session by that
 * path, so a new chat shows as running only once this has been read.
 */
function reportsState(message: unknown) {
	return (
		typeof message === "object" &&
		message !== null &&
		"type" in message &&
		message.type === "response" &&
		"command" in message &&
		message.command === "get_state"
	);
}

/**
 * Whether the event can mean a project's saved sessions changed: a reply
 * ended, so Pi may have written the session file (a new chat's first), or
 * Pi took a session name. These events ask the Host to scan a project its
 * session watcher does not cover, unlike index updates it has committed.
 */
export function changesSessionIndex(event: PiloClientEvent): boolean {
	return (
		event.type === "assistant_message_end" ||
		(event.type === "rpc_message" && chatRpcRenamesSession(event.message))
	);
}

function withChatSession(
	chatSessions: ChatSessionRuntimeState[],
	sessionKey: string,
	chat: ChatSessionRuntimeState | null,
) {
	const index = chatSessions.findIndex(
		(held) => held.sessionKey === sessionKey,
	);
	if (index < 0) return chat ? [...chatSessions, chat] : chatSessions;
	return chat
		? chatSessions.map((held, at) => (at === index ? chat : held))
		: chatSessions.filter((_, at) => at !== index);
}

/**
 * The running chats' start times after `chatSessions` changed: a chat that
 * keeps running keeps its time, one that stopped is dropped.
 */
function withRunningSince(
	state: AppState,
	chatSessions: ChatSessionRuntimeState[],
	now = Date.now(),
): AppState {
	const runningSince: Record<string, number> = {};
	let changed = false;
	for (const chat of chatSessions) {
		if (!chatRuntimeShowsActivity(chat)) continue;
		const since = state.runningSince[chat.sessionKey];
		runningSince[chat.sessionKey] = since ?? now;
		if (since === undefined) changed = true;
	}
	if (
		!changed &&
		Object.keys(runningSince).length === Object.keys(state.runningSince).length
	) {
		return { ...state, chatSessions };
	}
	return { ...state, chatSessions, runningSince };
}

/** The bound file owns the sidebar row once indexed. */
export function indexedDraftSession(
	state: AppState,
	projectId: string,
	key: string,
) {
	const path = state.sessionBindings?.get(key)?.sessionPath;
	if (!path) return undefined;
	const pathKey = runtimeSessionPathKey(path);
	return state.sessionIndexes[projectId]?.sessions.find(
		(entry) => runtimeSessionPathKey(entry.sessionPath) === pathKey,
	);
}

function withSentDraft(
	state: AppState,
	sessionKey: string,
	text: string,
	startedAt = Date.now(),
): AppState {
	if (state.sentDrafts?.has(sessionKey)) return state;
	const parsed = parseChatSessionKey(sessionKey);
	if (!parsed) return state;
	const [projectId, sessionId] = parsed;
	if (
		!isDraftSessionId(sessionId) ||
		!hasProject(state.projects, projectId) ||
		indexedDraftSession(state, projectId, sessionKey)
	)
		return state;
	const sentDrafts = new Map(state.sentDrafts);
	sentDrafts.set(sessionKey, {
		projectId,
		title: text.replace(/\s+/g, " ").trim(),
		startedAt: state.pendingDrafts.get(sessionKey)?.startedAt ?? startedAt,
	});
	return { ...state, sentDrafts };
}

function pruneSentDrafts(
	state: AppState,
	runtimeMissing?: (sessionKey: string) => boolean,
): AppState {
	let sentDrafts: Map<string, DraftSummary> | undefined;
	for (const [key, draft] of state.sentDrafts ?? []) {
		if (
			!hasProject(state.projects, draft.projectId) ||
			indexedDraftSession(state, draft.projectId, key) ||
			(!state.pendingDrafts.has(key) && runtimeMissing?.(key))
		) {
			sentDrafts ??= new Map(state.sentDrafts);
			sentDrafts.delete(key);
		}
	}
	return sentDrafts ? { ...state, sentDrafts } : state;
}

/**
 * Moves the chat's compaction flag on the event itself, as the Host did, so the
 * UI does not wait for the chat state read the event also triggers.
 */
function withChatCompacting(
	state: AppState,
	event: { sessionKey?: string; sequence: number; generation: number },
	compacting: boolean,
): AppState {
	// A replayed event at or below the bootstrap cut is already in its chat state.
	if (event.sequence <= state.latestSequence) return state;
	const chat = state.chatSessions.find(
		(held) => held.sessionKey === event.sessionKey,
	);
	if (
		!chat ||
		chat.snapshot.generation !== event.generation ||
		Boolean(chat.compacting) === compacting
	)
		return state;
	return {
		...state,
		chatSessions: withChatSession(state.chatSessions, chat.sessionKey, {
			...chat,
			compacting,
		}),
	};
}

function reduceEvent(state: AppState, event: PiloClientEvent): AppState {
	if (isStaleEvent(state, event)) return state;
	switch (event.type) {
		case "preferences_changed":
			return {
				...state,
				preferences: newer(state.preferences, event.settings),
			};
		case "theme_settings_changed":
			return {
				...state,
				themeSettings: newer(state.themeSettings, event.settings),
			};
		case "session_index_error":
			return withSessionIndex(state, event.projectId, (current) => ({
				status: "failed",
				sessions: current?.sessions ?? [],
				message: event.message,
			}));
		case "external_session_activity_changed":
			return withExternalActivity(state, event.projectId, event.activities);
		case "user_message_start": {
			const { sessionKey, sequence, generation, text, timestampMs } = event;
			if (!sessionKey) return state;
			// Transcript replay can include turns from a draft runtime already gone.
			if (
				sequence <= state.latestSequence &&
				!state.chatSessions.some(
					(chat) =>
						chat.sessionKey === sessionKey &&
						chat.snapshot.generation === generation &&
						chatRuntimeHasOpenTurn(chat),
				)
			)
				return state;
			return withSentDraft(state, sessionKey, text, timestampMs);
		}
		case "compaction_start":
			return withChatCompacting(state, event, true);
		case "compaction_end":
			return withChatCompacting(state, event, false);
		case "pi_reattached":
			return withChatCompacting(state, event, event.compacting);
		case "session_read_state_changed": {
			const key = readStateKey(event.state.projectId, event.state.sessionPath);
			return {
				...state,
				readStates: {
					...state.readStates,
					[key]: mergeReadState(state.readStates[key], event.state),
				},
			};
		}
		default:
			return state;
	}
}

export function reduceAppState(state: AppState, action: AppAction): AppState {
	switch (action.type) {
		case "bootstrapped": {
			const { snapshot } = action;
			let next: AppState = {
				...withRunningSince(state, snapshot.chatSessions),
				status: { type: "ready" },
				latestSequence: snapshot.latestSequence,
				projects: snapshot.projects,
				preferences: newer(state.preferences, snapshot.preferences),
				sessionIndexes: withoutRemovedProjects(
					state.sessionIndexes,
					snapshot.projects,
				),
				externalActivity: withoutRemovedProjects(
					state.externalActivity,
					snapshot.projects,
				),
				navigation: withKnownSelection(state.navigation, snapshot.projects),
			};
			for (const binding of snapshot.sessionBindings ?? []) {
				next = withSessionBinding(next, binding);
			}
			// A fresh page may resume after the first user event without replaying it.
			for (const [key, draft] of Object.entries(snapshot.startedDrafts ?? {})) {
				next = withSentDraft(next, key, draft.title, draft.startedAt);
			}
			return pruneSentDrafts(
				next,
				(key) => !snapshot.chatSessions.some((chat) => chat.sessionKey === key),
			);
		}
		case "bootstrap_failed":
			return { ...state, status: { type: "failed", message: action.message } };
		case "closed":
			return { ...state, status: { type: "closed" } };
		case "projects_loaded":
			return {
				...withRunningSince(
					state,
					state.chatSessions.filter((chat) =>
						hasProject(action.projects, chat.projectId),
					),
				),
				projects: action.projects,
				sessionIndexes: withoutRemovedProjects(
					state.sessionIndexes,
					action.projects,
				),
				externalActivity: withoutRemovedProjects(
					state.externalActivity,
					action.projects,
				),
				navigation: withKnownSelection(state.navigation, action.projects),
			};
		case "theme_settings_loaded":
			return {
				...state,
				themeSettings: newer(state.themeSettings, action.settings),
			};
		case "read_states_loaded": {
			const readStates: AppState["readStates"] = {};
			for (const read of action.states) {
				const key = readStateKey(read.projectId, read.sessionPath);
				readStates[key] = mergeReadState(
					readStates[key] ?? state.readStates[key],
					read,
				);
			}
			return { ...state, readStates };
		}
		case "sessions_loading":
			return withSessionIndex(state, action.projectId, (current) => ({
				status: "loading",
				sessions: current?.sessions ?? [],
			}));
		case "sessions_loaded": {
			const current = state.sessionIndexes[action.projectId];
			// Unchanged entries keep their identity, so their rows stay as they are.
			const sessions = reuseSessionEntries(
				current?.sessions ?? [],
				action.sessions,
			);
			if (current?.status === "loaded" && sessions === current.sessions) {
				return state;
			}
			return pruneSentDrafts(
				withSessionIndex(state, action.projectId, () => ({
					status: "loaded",
					sessions,
				})),
			);
		}
		case "sessions_failed":
			return withSessionIndex(state, action.projectId, (current) => ({
				status: "failed",
				sessions: current?.sessions ?? [],
				message: action.message,
			}));
		case "external_activity_loaded":
			return withExternalActivity(state, action.projectId, action.activities);
		case "project_selected": {
			if (!hasProject(state.projects, action.projectId)) return state;
			const binding = action.sessionId
				? state.sessionBindings?.get(
						chatSessionKey(action.projectId, action.sessionId),
					)
				: undefined;
			// Choosing a project opens a new chat in it, as the WebUI does;
			// without a draft session id it only lands on the project picker.
			return {
				...state,
				navigation: {
					projectId: action.projectId,
					session:
						action.sessionId !== undefined
							? {
									projectId: action.projectId,
									sessionId: action.sessionId,
									...(binding ? { sessionPath: binding.sessionPath } : {}),
								}
							: null,
				},
			};
		}
		case "draft_sent":
			return withSentDraft(state, action.sessionKey, action.text);
		case "session_bound":
			return pruneSentDrafts(withSessionBinding(state, action.binding));
		case "session_selected": {
			const { projectId, sessionPath } = action;
			if (!hasProject(state.projects, projectId)) return state;
			return {
				...state,
				navigation: { projectId, session: { projectId, sessionPath } },
			};
		}
		case "session_archive_changed": {
			const { session, close } = action;
			const current = state.sessionIndexes[session.projectId];
			const sessions = current?.sessions ?? [];
			const next = withSessionIndex(state, session.projectId, () => ({
				...current,
				status: current?.status ?? "loaded",
				sessions: sessions.some(
					(entry) => entry.sessionPath === session.sessionPath,
				)
					? sessions.map((entry) =>
							entry.sessionPath === session.sessionPath ? session : entry,
						)
					: [...sessions, session],
			}));
			return close
				? closeSelectedSession(next, session.projectId, session.sessionPath)
				: next;
		}
		case "session_deleted": {
			const pathKey = runtimeSessionPathKey(action.sessionPath);
			const next = withSessionIndex(state, action.projectId, (current) => ({
				status: current?.status ?? "loaded",
				sessions: (current?.sessions ?? []).filter(
					(entry) => runtimeSessionPathKey(entry.sessionPath) !== pathKey,
				),
			}));
			const key = readStateKey(action.projectId, action.sessionPath);
			const sendIssues = new Map(next.sendIssues);
			sendIssues.delete(key);
			const binding = draftBindingForPath(
				state,
				action.projectId,
				action.sessionPath,
			);
			const sessionBindings = new Map(state.sessionBindings);
			if (binding) {
				sendIssues.delete(binding.sessionKey);
				sessionBindings.delete(binding.sessionKey);
			}
			return closeSelectedSession(
				{ ...next, sendIssues, sessionBindings },
				action.projectId,
				action.sessionPath,
			);
		}
		case "chat_session_loaded": {
			const { sessionKey, chat } = action;
			const chatSessions = withChatSession(
				state.chatSessions,
				sessionKey,
				chat,
			);
			const next =
				chatSessions === state.chatSessions
					? state
					: withRunningSince(state, chatSessions);
			if (!chat) return pruneSentDrafts(next, (key) => key === sessionKey);
			return next;
		}
		case "event":
			return reduceEvent(state, action.event);
	}
}
