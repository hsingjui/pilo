import type { ChatSessionRuntimeState } from "@shared/api/chat-session-types";

export function chatRpcChangesActivity(message: unknown) {
	return (
		typeof message === "object" &&
		message !== null &&
		"type" in message &&
		message.type === "response" &&
		"command" in message &&
		(message.command === "prompt" || message.command === "compact")
	);
}

export function chatRpcRenamesSession(message: unknown) {
	return (
		typeof message === "object" &&
		message !== null &&
		"type" in message &&
		message.type === "response" &&
		"command" in message &&
		message.command === "set_session_name" &&
		"success" in message &&
		message.success === true
	);
}

/*
 * A Host chat runtime is three independent machines; read them only through the
 * selectors below:
 * - process (`snapshot.state`): stopped → starting → running → stopping → stopped,
 *   or failed;
 * - readiness (`initialized`): Pi has loaded the chat's session and takes RPCs;
 * - work (`activeTurn`, `compacting`): an agent turn and a compaction, tracked
 *   apart because a compaction can end while a turn is still open.
 */

/** The Pi process is up or coming up; a starting one may already own a prompt. */
export function chatRuntimeProcessLive(
	state: ChatSessionRuntimeState | null | undefined,
) {
	return (
		state?.snapshot.state === "running" || state?.snapshot.state === "starting"
	);
}

/**
 * Pi is running with the chat's session loaded, so a passive RPC (commands,
 * a scheduled compaction) can be sent without starting a stopped process.
 */
export function chatRuntimeAcceptsCommands(
	state: ChatSessionRuntimeState | null | undefined,
) {
	return Boolean(
		state?.initialized &&
		(!state.snapshot || state.snapshot.state === "running"),
	);
}

/** The Host reports a turn or a compaction in flight; sends must wait or queue. */
export function chatRuntimeBusy(
	state: ChatSessionRuntimeState | null | undefined,
) {
	return Boolean(state?.activeTurn || state?.compacting);
}

export function chatRuntimeHasOpenTurn(
	state: ChatSessionRuntimeState | null | undefined,
) {
	return state?.activeTurn === true && chatRuntimeProcessLive(state);
}

/** Whether the sidebar shows the chat as running: an open turn, or a compaction. */
export function chatRuntimeShowsActivity(
	state: ChatSessionRuntimeState | null | undefined,
) {
	return (
		chatRuntimeHasOpenTurn(state) ||
		(state?.compacting === true && state.snapshot.state === "running")
	);
}

// Pi and the session index can spell the same Windows path with different separators,
// drive letter casing, or verbatim prefixes (`\\?\`).
export function runtimeSessionPathKey(path: string): string {
	let normalized = path;
	if (/^\\\\\?\\UNC\\/i.test(normalized)) {
		normalized = `\\\\${normalized.slice(8)}`;
	} else if (/^\\\\\?\\[a-z]:[\\/]/i.test(normalized)) {
		normalized = normalized.slice(4);
	}
	if (/^[a-z]:[\\/]/i.test(normalized)) {
		return `${normalized[0].toLowerCase()}${normalized.slice(1).replaceAll("\\", "/")}`;
	}
	return normalized.startsWith("\\\\")
		? normalized.replaceAll("\\", "/")
		: normalized;
}

export function findReusableChatRuntime(
	states: readonly ChatSessionRuntimeState[],
	projectId: string,
	sessionPath: string,
): ChatSessionRuntimeState | null {
	const pathKey = runtimeSessionPathKey(sessionPath);
	return (
		states.find(
			(state) =>
				state.projectId === projectId &&
				typeof state.sessionPath === "string" &&
				runtimeSessionPathKey(state.sessionPath) === pathKey &&
				chatRuntimeProcessLive(state),
		) ?? null
	);
}

export function runtimeSessionIdFromKey(
	sessionKey: string,
	projectId: string,
): string | null {
	try {
		const parsed = JSON.parse(sessionKey) as unknown;
		if (
			Array.isArray(parsed) &&
			parsed.length === 2 &&
			parsed[0] === projectId &&
			typeof parsed[1] === "string" &&
			parsed[1].length > 0
		) {
			return parsed[1];
		}
	} catch {
		// Non-standard keys cannot be represented by ChatPage's project/session id pair.
	}
	return null;
}
