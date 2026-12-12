import assert from "node:assert/strict";
import test from "node:test";

import { createStreamingTextBuffer } from "../../shared/chat/streaming-text-buffer.ts";

test("snaps immediately on initial observation even when streaming is active", () => {
	const buffer = createStreamingTextBuffer();
	const initial = buffer.sync({
		text: "Already received before opening the session.",
		streaming: true,
		key: "msg-1:text-0",
	});
	assert.deepEqual(initial, {
		text: "Already received before opening the session.",
		pending: false,
	});
});

test("smoothly paces incremental streaming bursts across frames and finishes cleanly", () => {
	const buffer = createStreamingTextBuffer();
	assert.deepEqual(
		buffer.sync({ text: "Start", streaming: true, key: "msg-1:text-0" }),
		{ text: "Start", pending: false },
	);

	const full =
		"Start — a burst of streamed Markdown text that should reveal smoothly across frames.";
	const synced = buffer.sync({
		text: full,
		streaming: true,
		key: "msg-1:text-0",
	});
	assert.equal(synced.text, "Start");
	assert.equal(synced.pending, true);

	let now = 0;
	let previousLength = synced.text.length;
	let frames = 0;
	let current = synced;
	while (current.pending && frames < 120) {
		now += 16;
		frames += 1;
		current = buffer.step(now);
		assert.ok(current.text.length >= previousLength);
		assert.ok(full.startsWith(current.text));
		previousLength = current.text.length;
	}

	assert.equal(current.pending, false);
	assert.equal(current.text, full);
	assert.ok(
		frames >= 4 && frames <= 30,
		`expected smooth reveal over multiple frames, got ${frames}`,
	);
});

test("accelerates catch-up when a large burst arrives so backlog does not stall", () => {
	const buffer = createStreamingTextBuffer();
	buffer.sync({ text: "", streaming: true, key: "msg-1:text-0" });

	const burst = "x".repeat(600);
	const synced = buffer.sync({
		text: burst,
		streaming: true,
		key: "msg-1:text-0",
	});
	assert.equal(synced.pending, true);

	const firstFrame = buffer.step(16);
	assert.ok(
		firstFrame.text.length > 40 && firstFrame.text.length < 200,
		`expected proportional first-frame reveal, got ${firstFrame.text.length}`,
	);
});

test("flushes immediately when streaming ends or smoothing is disabled", () => {
	const buffer = createStreamingTextBuffer();
	buffer.sync({ text: "Hello", streaming: true, key: "msg-1:text-0" });
	const pending = buffer.sync({
		text: "Hello, world! This is a buffered streaming tail.",
		streaming: true,
		key: "msg-1:text-0",
	});
	assert.equal(pending.pending, true);

	const settled = buffer.sync({
		text: "Hello, world! This is a buffered streaming tail.",
		streaming: false,
		key: "msg-1:text-0",
	});
	assert.deepEqual(settled, {
		text: "Hello, world! This is a buffered streaming tail.",
		pending: false,
	});

	buffer.sync({ text: "A", streaming: true, key: "msg-2:text-0" });
	const reduced = buffer.sync({
		text: "A much longer delta while reduced motion is on.",
		streaming: true,
		key: "msg-2:text-0",
		enabled: false,
	});
	assert.deepEqual(reduced, {
		text: "A much longer delta while reduced motion is on.",
		pending: false,
	});
});

test("snaps immediately when the logical key changes or text is replaced non-monotonically", () => {
	const buffer = createStreamingTextBuffer();
	buffer.sync({ text: "First", streaming: true, key: "msg-1:text-0" });
	buffer.sync({
		text: "First message with pending delta",
		streaming: true,
		key: "msg-1:text-0",
	});

	const recycled = buffer.sync({
		text: "Recycled row content",
		streaming: true,
		key: "msg-9:text-0",
	});
	assert.deepEqual(recycled, {
		text: "Recycled row content",
		pending: false,
	});

	buffer.sync({
		text: "Recycled row content + streaming tail",
		streaming: true,
		key: "msg-9:text-0",
	});
	const rewritten = buffer.sync({
		text: "Completely rewritten text",
		streaming: true,
		key: "msg-9:text-0",
	});
	assert.deepEqual(rewritten, {
		text: "Completely rewritten text",
		pending: false,
	});
});

test("never splits UTF-16 surrogate pairs or CRLF sequences", () => {
	const buffer = createStreamingTextBuffer({
		catchUpMs: 1000,
		minCharsPerSec: 60,
		defaultFrameMs: 16,
	});
	buffer.sync({ text: "", streaming: true, key: "unicode" });
	const emojiText = "😀🚀✨\r\n🎉";
	buffer.sync({ text: emojiText, streaming: true, key: "unicode" });

	let now = 0;
	let current = { text: "", pending: true };
	while (current.pending) {
		now += 16;
		current = buffer.step(now);
		const lastCode = current.text.charCodeAt(current.text.length - 1);
		assert.ok(
			!(lastCode >= 0xd800 && lastCode <= 0xdbff),
			`split surrogate pair in ${JSON.stringify(current.text)}`,
		);
		assert.notEqual(
			lastCode,
			13,
			`split CRLF in ${JSON.stringify(current.text)}`,
		);
	}
	assert.equal(current.text, emojiText);
});

test("handles zero or backwards frame timestamps without corrupting progress", () => {
	const buffer = createStreamingTextBuffer();
	buffer.sync({ text: "", streaming: true, key: "clock" });
	const full = "Clock jitter test string for smooth streaming.";
	buffer.sync({ text: full, streaming: true, key: "clock" });

	const first = buffer.step(100);
	assert.ok(first.text.length > 0);
	const sameTime = buffer.step(100);
	assert.equal(sameTime.text, first.text);
	const backwards = buffer.step(90);
	assert.equal(backwards.text, first.text);
	const resumed = buffer.step(106);
	assert.ok(resumed.text.length > first.text.length);
});
