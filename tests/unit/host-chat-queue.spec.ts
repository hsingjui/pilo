import assert from "node:assert/strict";
import test from "node:test";

import type {
	ChatQueueEntry,
	ChatQueueKind,
	ChatQueueReceipt,
	ChatQueueSubmission,
	SessionSyncResult,
} from "../../shared/api/host-methods.ts";
import {
	parseSessionStreamMessage,
	type SessionStreamMessage,
} from "../../shared/api/host-transport-support.ts";
import {
	createChatSubmission,
	type ChatSubmission,
} from "../../shared/chat/chat-submission.ts";
import { setTranslationLocale } from "../../shared/i18n/translate.ts";
import {
	formatPendingQueueError,
	formatPendingQueueHeader,
	HostChatQueueStore,
	type HostQueueClient,
} from "../../web/src/remote/host-chat-queue.ts";

function makeEntry(
	id: string,
	text: string,
	state: ChatQueueEntry["state"] = { type: "pending" },
	kind: ChatQueueKind = "follow_up",
): ChatQueueEntry {
	return {
		id,
		kind,
		submission: { text },
		owner: "device-1",
		state,
		createdAtMs: 1_700_000_000_000,
	};
}

function createFakeQueueClient() {
	const listeners = new Map<
		string,
		Set<(message: SessionStreamMessage) => void>
	>();
	const calls: { method: string; args: unknown[] }[] = [];
	let currentEntries: ChatQueueEntry[] = [];
	let currentVersion = 0;
	let nextSyncResult: SessionSyncResult = { type: "patches", patches: [] };

	const client: HostQueueClient = {
		async enqueueChatQueue(sessionKey, kind, submission, clientRequestId) {
			calls.push({
				method: "enqueueChatQueue",
				args: [sessionKey, kind, submission, clientRequestId],
			});
			currentVersion += 1;
			const entry = makeEntry(
				`entry-${currentVersion}`,
				submission.text,
				{
					type: "pending",
				},
				kind,
			);
			currentEntries = [...currentEntries, entry];
			return {
				entryId: entry.id,
				version: currentVersion,
			} satisfies ChatQueueReceipt;
		},
		async updateChatQueue(sessionKey, entryId, submission) {
			calls.push({
				method: "updateChatQueue",
				args: [sessionKey, entryId, submission],
			});
			currentVersion += 1;
			currentEntries = currentEntries.map((entry) =>
				entry.id === entryId ? { ...entry, submission } : entry,
			);
			return { entryId, version: currentVersion };
		},
		async removeChatQueue(sessionKey, entryId) {
			calls.push({ method: "removeChatQueue", args: [sessionKey, entryId] });
			currentVersion += 1;
			currentEntries = currentEntries.filter((entry) => entry.id !== entryId);
			return { entryId, version: currentVersion };
		},
		async clearChatQueue(sessionKey) {
			calls.push({ method: "clearChatQueue", args: [sessionKey] });
			currentVersion += 1;
			currentEntries = [];
			return { version: currentVersion };
		},
		async resendChatQueue(sessionKey, entryId) {
			calls.push({ method: "resendChatQueue", args: [sessionKey, entryId] });
			currentVersion += 1;
			currentEntries = currentEntries.map((entry) =>
				entry.id === entryId
					? { ...entry, state: { type: "sent_to_pi" } }
					: entry,
			);
			return { entryId, version: currentVersion };
		},
		async getChatQueue(sessionKey) {
			calls.push({ method: "getChatQueue", args: [sessionKey] });
			return { entries: currentEntries, version: currentVersion };
		},
		async syncSession(sessionKey, since) {
			calls.push({ method: "syncSession", args: [sessionKey, since] });
			return nextSyncResult;
		},
		subscribeSession(sessionKey, _since, listener) {
			calls.push({ method: "subscribeSession", args: [sessionKey] });
			let set = listeners.get(sessionKey);
			if (!set) {
				set = new Set();
				listeners.set(sessionKey, set);
			}
			set.add(listener);
			return () => {
				set?.delete(listener);
			};
		},
		async interruptChat(sessionKey) {
			calls.push({ method: "interruptChat", args: [sessionKey] });
			const restored: ChatQueueSubmission[] = currentEntries
				.filter((e) => e.state.type === "pending")
				.map((e) => e.submission);
			currentEntries = currentEntries.filter((e) => e.state.type !== "pending");
			return { restored };
		},
	};

	return {
		client,
		calls,
		emit(sessionKey: string, message: SessionStreamMessage) {
			for (const listener of listeners.get(sessionKey) ?? []) {
				listener(message);
			}
		},
		setServerState(version: number, entries: ChatQueueEntry[]) {
			currentVersion = version;
			currentEntries = entries;
		},
		setSyncResult(result: SessionSyncResult) {
			nextSyncResult = result;
		},
	};
}

test("parseSessionStreamMessage parses patch, snapshot, error, and ignores invalid frames", () => {
	const patch = parseSessionStreamMessage({
		type: "session.patch",
		sessionKey: "p1:s1",
		version: 3,
		kind: "queue",
		body: { entries: [] },
	});
	assert.equal(patch?.type, "session.patch");
	if (patch?.type === "session.patch") {
		assert.equal(patch.version, 3);
		assert.equal(patch.kind, "queue");
	}

	const snapshot = parseSessionStreamMessage({
		type: "session.snapshot",
		sessionKey: "p1:s1",
		version: 5,
		state: { queue: { entries: [] } },
	});
	assert.equal(snapshot?.type, "session.snapshot");

	const err = parseSessionStreamMessage({
		type: "session.error",
		sessionKey: "p1:s1",
		error: { code: "NOT_FOUND", message: "missing" },
	});
	assert.equal(err?.type, "session.error");

	assert.equal(parseSessionStreamMessage({ type: "events", events: [] }), null);
	assert.equal(parseSessionStreamMessage({ type: "session.patch" }), null);
});

test("HostChatQueueStore applies snapshots, sequential patches, and resyncs on version gaps", async () => {
	const fake = createFakeQueueClient();
	const store = new HostChatQueueStore(fake.client);
	const key = "proj-1:sess-1";
	const unwatch = store.watchSession(key);

	const e1 = makeEntry("e1", "first");
	fake.emit(key, {
		type: "session.snapshot",
		sessionKey: key,
		version: 1,
		state: { queue: { entries: [e1] } },
	});
	assert.deepEqual(
		store.entries(key).map((e) => e.id),
		["e1"],
	);

	// Sequential patch (v2) updates entries directly.
	const e2 = makeEntry("e2", "second", { type: "sent_to_pi" }, "steer");
	fake.emit(key, {
		type: "session.patch",
		sessionKey: key,
		version: 2,
		kind: "queue",
		body: { entries: [e1, e2] },
	});
	assert.deepEqual(
		store.entries(key).map((e) => e.id),
		["e1", "e2"],
	);

	// Gap from v2 -> v5 triggers session.sync.
	const e3 = makeEntry("e3", "synced", { type: "unconfirmed" });
	fake.setSyncResult({
		type: "session.snapshot",
		snapshot: {
			sessionKey: key,
			version: 5,
			state: { queue: { entries: [e3] } },
		},
	});
	fake.emit(key, {
		type: "session.patch",
		sessionKey: key,
		version: 5,
		kind: "queue",
		body: { entries: [] },
	});
	await new Promise((r) => setTimeout(r, 10));

	assert.ok(fake.calls.some((c) => c.method === "syncSession"));
	assert.deepEqual(
		store.entries(key).map((e) => ({ id: e.id, state: e.state.type })),
		[{ id: "e3", state: "unconfirmed" }],
	);

	// `unconfirmed` entry is NEVER auto-resent; only explicit resend() calls Host.
	assert.equal(
		fake.calls.filter((c) => c.method === "resendChatQueue").length,
		0,
	);
	await store.resend(key, "e3");
	assert.equal(
		fake.calls.filter((c) => c.method === "resendChatQueue").length,
		1,
	);

	unwatch();
	store.dispose();
});

test("HostChatQueueStore enqueue sends clientRequestId and clearForStop restores pending drafts", async () => {
	const fake = createFakeQueueClient();
	const store = new HostChatQueueStore(fake.client);
	const key = "proj-1:sess-2";

	const result = await store.enqueue(
		{ sessionKey: key, projectId: "proj-1" },
		"follow_up",
		createChatSubmission("follow-up prompt", []),
	);
	assert.equal(result, "queued");
	const enqueueCall = fake.calls.find((c) => c.method === "enqueueChatQueue");
	assert.ok(enqueueCall);
	assert.equal(typeof enqueueCall.args[3], "string");
	assert.ok((enqueueCall.args[3] as string).length > 0);

	// Wait for refreshSession triggered after enqueue.
	await new Promise((r) => setTimeout(r, 10));
	assert.equal(store.entries(key).length, 1);

	const restoredDrafts: ChatSubmission[] = [];
	await store.clearForStop(
		{ sessionKey: key, projectId: "proj-1" },
		{
			restoreQueuedDraft(_target, submissions) {
				restoredDrafts.push(...submissions);
			},
		},
		() => fake.client.interruptChat!(key),
	);
	assert.equal(restoredDrafts.length, 1);
	assert.equal(restoredDrafts[0].text, "follow-up prompt");

	store.dispose();
});

test("PendingQueuePanel header pluralizes count via i18n and masks raw Host session-key errors", () => {
	setTranslationLocale("en-US");
	assert.equal(formatPendingQueueHeader(1), "1 pending message");
	assert.equal(formatPendingQueueHeader(2), "2 pending messages");

	const formattedError = formatPendingQueueError(
		'session \'["project:local:/tmp/demo","review-session-1"]\' is not running',
	);
	assert.ok(!formattedError.includes("project:local:"));
	assert.ok(!formattedError.includes("review-session-1"));
	assert.ok(formattedError.length > 0);
	assert.equal(formatPendingQueueError("   "), "Request failed");

	setTranslationLocale("zh-CN");
	assert.equal(formatPendingQueueHeader(1), "1 条待处理消息");
	setTranslationLocale("en-US");
});
