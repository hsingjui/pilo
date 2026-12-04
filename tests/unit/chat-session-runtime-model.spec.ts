import assert from "node:assert/strict";
import test from "node:test";

import type { ChatSessionRuntimeState } from "../../shared/api/chat-session-types.ts";
import {
	chatRpcRenamesSession,
	chatRuntimeAcceptsCommands,
	chatRuntimeBusy,
	chatRuntimeHasOpenTurn,
	chatRuntimeProcessLive,
	chatRuntimeShowsActivity,
	findReusableChatRuntime,
	runtimeSessionIdFromKey,
} from "../../shared/chat/chat-session-runtime-model.ts";

function runtime(
	sessionKey: string,
	sessionPath: string,
	state: ChatSessionRuntimeState["snapshot"]["state"] = "running",
): ChatSessionRuntimeState {
	return {
		sessionKey,
		projectId: "project-1",
		sessionPath,
		prepared: true,
		initialized: true,
		activeTurn: true,
		snapshot: {
			generation: 1,
			state,
			connection: null,
			projectId: "project-1",
		},
	};
}

test("reuses the Host runtime that already owns an indexed session path", () => {
	const draftRuntime = runtime(
		JSON.stringify(["project-1", "draft-runtime-id"]),
		"/sessions/real-session.jsonl",
	);
	const reusable = findReusableChatRuntime(
		[draftRuntime],
		"project-1",
		"/sessions/real-session.jsonl",
	);
	assert.equal(reusable?.sessionKey, draftRuntime.sessionKey);
	assert.equal(
		runtimeSessionIdFromKey(reusable!.sessionKey, "project-1"),
		"draft-runtime-id",
	);
});

test("does not reuse stopped runtimes or keys from another project", () => {
	const stopped = runtime(
		JSON.stringify(["project-1", "stopped-id"]),
		"/sessions/a.jsonl",
		"stopped",
	);
	assert.equal(
		findReusableChatRuntime([stopped], "project-1", "/sessions/a.jsonl"),
		null,
	);
	assert.equal(
		runtimeSessionIdFromKey(
			JSON.stringify(["project-2", "runtime-id"]),
			"project-1",
		),
		null,
	);
});

test("matches Windows session spellings without folding POSIX case", () => {
	const windows = runtime("windows", "//?/D:/Sessions/Chat.jsonl");
	assert.equal(
		findReusableChatRuntime([windows], "project-1", "d:\\sessions\\chat.jsonl"),
		windows,
	);
	const posix = runtime("posix", "/sessions/Chat.jsonl");
	assert.equal(
		findReusableChatRuntime([posix], "project-1", "/sessions/chat.jsonl"),
		null,
	);
});

test("reports an open turn only while the Host runtime is actively running it", () => {
	const running = runtime(
		JSON.stringify(["project-1", "running-id"]),
		"/sessions/running.jsonl",
	);
	assert.equal(chatRuntimeHasOpenTurn(running), true);
	assert.equal(
		chatRuntimeHasOpenTurn({ ...running, activeTurn: false }),
		false,
	);
	assert.equal(
		chatRuntimeHasOpenTurn({
			...running,
			snapshot: { ...running.snapshot, state: "stopped" },
		}),
		false,
	);
	assert.equal(chatRuntimeHasOpenTurn(null), false);
});

test("recognizes the Pi rename response that renames a session", () => {
	assert.equal(
		chatRpcRenamesSession({
			type: "response",
			command: "set_session_name",
			success: true,
		}),
		true,
	);
	assert.equal(
		chatRpcRenamesSession({ type: "response", command: "prompt" }),
		false,
	);
	assert.equal(
		chatRpcRenamesSession({ type: "request", command: "set_session_name" }),
		false,
	);
	assert.equal(chatRpcRenamesSession("set_session_name"), false);
	assert.equal(chatRpcRenamesSession(null), false);
});

test("reads the process, readiness and work machines through one selector each", () => {
	const base = runtime(
		JSON.stringify(["project-1", "id"]),
		"/sessions/a.jsonl",
	);
	const states = [
		"stopped",
		"starting",
		"running",
		"stopping",
		"failed",
	] as const;
	for (const process of states) {
		for (const initialized of [false, true]) {
			for (const activeTurn of [false, true]) {
				for (const compacting of [false, true, undefined]) {
					const state: ChatSessionRuntimeState = {
						...base,
						initialized,
						activeTurn,
						compacting,
						snapshot: { ...base.snapshot, state: process },
					};
					const live = process === "running" || process === "starting";
					const label = JSON.stringify({
						process,
						initialized,
						activeTurn,
						compacting,
					});
					assert.equal(chatRuntimeProcessLive(state), live, label);
					assert.equal(
						chatRuntimeAcceptsCommands(state),
						initialized && process === "running",
						label,
					);
					assert.equal(
						chatRuntimeBusy(state),
						activeTurn || compacting === true,
						label,
					);
					assert.equal(
						chatRuntimeHasOpenTurn(state),
						activeTurn && live,
						label,
					);
					assert.equal(
						chatRuntimeShowsActivity(state),
						(activeTurn && live) ||
							(compacting === true && process === "running"),
						label,
					);
				}
			}
		}
	}
	for (const missing of [null, undefined]) {
		assert.equal(chatRuntimeProcessLive(missing), false);
		assert.equal(chatRuntimeAcceptsCommands(missing), false);
		assert.equal(chatRuntimeBusy(missing), false);
		assert.equal(chatRuntimeShowsActivity(missing), false);
	}
});
