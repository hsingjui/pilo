import assert from "node:assert/strict";
import test from "node:test";

import {
	CHAT_MESSAGE_ENTRANCE_TTL_MS,
	createChatMessageEntranceTracker,
} from "@shared/chat/chat-message-entrance";
import type { ChatMessage } from "@shared/chat/conversation-types";

function userMsg(id: string, text = "hello"): ChatMessage {
	return { id, role: "user", text, time: "09:00" };
}

function assistantMsg(id: string, streaming = true): ChatMessage {
	return { id, role: "assistant", text: "", time: "09:00", streaming };
}

function placeholderMsg(id: string): ChatMessage {
	return {
		id,
		role: "user",
		text: "older",
		time: "08:00",
		historyPlaceholder: true,
	};
}

test("opening an existing session or switching sessions never animates existing messages", () => {
	const tracker = createChatMessageEntranceTracker();
	const messages = [userMsg("u1"), assistantMsg("a1", false)];

	tracker.sync(
		{
			sessionKey: "s1",
			ready: false,
			totalCount: 0,
			historyPrefixLength: 0,
			liveMessages: [],
		},
		1000,
	);
	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 2,
			historyPrefixLength: 0,
			liveMessages: messages,
		},
		1050,
	);

	assert.equal(tracker.consumeByIndex(0, "user", 1050), null);
	assert.equal(tracker.consumeByIndex(1, "assistant", 1050), null);
	assert.equal(tracker.peekById("u1", "user", 1050), null);

	// Switching to a cached ready session also establishes a silent baseline.
	tracker.sync(
		{
			sessionKey: "s2",
			ready: true,
			totalCount: 2,
			historyPrefixLength: 0,
			liveMessages: [userMsg("u2"), assistantMsg("a2", false)],
		},
		1100,
	);
	assert.equal(tracker.consumeByIndex(0, "user", 1100), null);
	assert.equal(tracker.peekById("u2", "user", 1100), null);
});

test("sending the first message in an empty draft chat animates user and staggered assistant", () => {
	const tracker = createChatMessageEntranceTracker();

	tracker.sync(
		{
			sessionKey: "draft-1",
			ready: true,
			totalCount: 0,
			historyPrefixLength: 0,
			liveMessages: [],
		},
		1000,
	);

	const submission = { sessionKey: "draft-1" };
	tracker.sync(
		{
			sessionKey: "draft-1",
			ready: true,
			totalCount: 2,
			historyPrefixLength: 0,
			liveMessages: [userMsg("u1"), assistantMsg("a1", true)],
			lastSubmission: submission,
		},
		1020,
	);

	assert.deepEqual(tracker.peekById("u1", "user", 1020), {
		kind: "user",
		staggered: false,
	});
	assert.deepEqual(tracker.peekById("a1", "assistant", 1020), {
		kind: "assistant",
		staggered: true,
	});

	// Consuming is one-shot so recycling/remounting never replays.
	assert.deepEqual(tracker.consumeByIndex(0, "user", 1020), {
		kind: "user",
		staggered: false,
	});
	assert.equal(tracker.consumeByIndex(0, "user", 1020), null);
	assert.equal(tracker.peekById("u1", "user", 1020), null);

	tracker.consumeById("a1");
	assert.equal(tracker.peekById("a1", "assistant", 1020), null);
	assert.equal(tracker.consumeByIndex(1, "assistant", 1020), null);
});

test("sending a new message in an active chat animates only newly appended tail messages", () => {
	const tracker = createChatMessageEntranceTracker();
	const prefix = [placeholderMsg("p0"), placeholderMsg("p1")];
	const initialLive = [userMsg("u2"), assistantMsg("a3", false)];

	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 4,
			historyPrefixLength: prefix.length,
			liveMessages: initialLive,
		},
		2000,
	);

	// Loading earlier history replaces placeholders without changing totalCount.
	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 4,
			historyPrefixLength: prefix.length,
			liveMessages: initialLive,
		},
		2050,
	);
	assert.equal(tracker.consumeByIndex(2, "user", 2050), null);

	// User sends a new message (indices 4 and 5).
	const nextLive = [...initialLive, userMsg("u4"), assistantMsg("a5", true)];
	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 6,
			historyPrefixLength: prefix.length,
			liveMessages: nextLive,
			lastSubmission: { sessionKey: "s1" },
		},
		2100,
	);

	assert.equal(tracker.consumeByIndex(2, "user", 2100), null);
	assert.deepEqual(tracker.consumeByIndex(4, "user", 2100), {
		kind: "user",
		staggered: false,
	});
	assert.deepEqual(tracker.consumeByIndex(5, "assistant", 2100), {
		kind: "assistant",
		staggered: true,
	});

	// Re-reading the session with regenerated IDs and same count does not re-animate.
	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 6,
			historyPrefixLength: prefix.length,
			liveMessages: [
				userMsg("r2"),
				assistantMsg("r3", false),
				userMsg("r4"),
				assistantMsg("r5", true),
			],
		},
		2200,
	);
	assert.equal(tracker.consumeByIndex(4, "user", 2200), null);
	assert.equal(tracker.peekById("r4", "user", 2200), null);
});

test("bulk catch-up growth and expired tickets do not animate", () => {
	const tracker = createChatMessageEntranceTracker();

	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 2,
			historyPrefixLength: 0,
			liveMessages: [userMsg("u0"), assistantMsg("a1", false)],
		},
		3000,
	);

	// Bulk jump (+4 messages) is treated as a sync, not a live send.
	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 6,
			historyPrefixLength: 0,
			liveMessages: [
				userMsg("u0"),
				assistantMsg("a1", false),
				userMsg("u2"),
				assistantMsg("a3", false),
				userMsg("u4"),
				assistantMsg("a5", false),
			],
		},
		3050,
	);
	assert.equal(tracker.consumeByIndex(2, "user", 3050), null);
	assert.equal(tracker.consumeByIndex(4, "user", 3050), null);

	// Single live user message appended, but consumed after TTL expires.
	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 7,
			historyPrefixLength: 0,
			liveMessages: [
				userMsg("u0"),
				assistantMsg("a1", false),
				userMsg("u2"),
				assistantMsg("a3", false),
				userMsg("u4"),
				assistantMsg("a5", false),
				userMsg("u6"),
			],
		},
		3100,
	);
	assert.equal(
		tracker.consumeByIndex(6, "user", 3100 + CHAT_MESSAGE_ENTRANCE_TTL_MS + 1),
		null,
	);
});

test("switching back to a session with the same lastSubmission object does not re-animate", () => {
	const tracker = createChatMessageEntranceTracker();
	const submission = { sessionKey: "s1" };

	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 2,
			historyPrefixLength: 0,
			liveMessages: [userMsg("u0"), assistantMsg("a1", true)],
			lastSubmission: submission,
		},
		4000,
	);
	assert.deepEqual(tracker.consumeByIndex(0, "user", 4000), {
		kind: "user",
		staggered: false,
	});

	tracker.sync(
		{
			sessionKey: "s2",
			ready: true,
			totalCount: 1,
			historyPrefixLength: 0,
			liveMessages: [userMsg("other")],
		},
		4050,
	);

	// Switching back with the already-seen submission must stay silent.
	tracker.sync(
		{
			sessionKey: "s1",
			ready: true,
			totalCount: 2,
			historyPrefixLength: 0,
			liveMessages: [userMsg("u0"), assistantMsg("a1", false)],
			lastSubmission: submission,
		},
		4100,
	);
	assert.equal(tracker.consumeByIndex(0, "user", 4100), null);
	assert.equal(tracker.peekById("u0", "user", 4100), null);
});
