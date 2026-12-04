import assert from "node:assert/strict";
import test from "node:test";

import extension from "../../crates/pilo-server/extensions/transcript-history.js";

function branch() {
	const entries = new Map();
	const listeners = new Map();
	let leaf = null;
	let handler;
	let reply;
	let entryReads = 0;
	const ctx = {
		sessionManager: {
			getLeafId: () => leaf,
			getEntry: (id) => {
				entryReads += 1;
				return entries.get(id);
			},
			getBranch: (id) => {
				const result = [];
				for (let entry; (entry = entries.get(id)); id = entry.parentId)
					result.push(entry);
				return result.toReversed();
			},
		},
		ui: {
			confirm: async (title, message) => {
				assert.equal(title, "pilo.transcript-history.v1");
				reply = JSON.parse(message);
			},
		},
	};
	extension({
		on: (type, listener) => listeners.set(type, listener),
		registerCommand: (name, command) => {
			assert.equal(name, "pilo-transcript-history");
			handler = command.handler;
		},
	});
	return {
		append(type, fields) {
			const id = String(entries.size);
			entries.set(id, { id, parentId: leaf, type, ...fields });
			leaf = id;
			return id;
		},
		message(role, text) {
			return this.append("message", {
				message: { role, content: [{ type: "text", text }] },
			});
		},
		emit(type) {
			listeners.get(type)?.({}, ctx);
		},
		entryReads: () => entryReads,
		async request(args) {
			await handler(JSON.stringify({ id: "probe", ...args }), ctx);
			assert.equal(reply.error, undefined);
			return reply;
		},
	};
}

function decode(pages) {
	const lines = Buffer.concat(
		pages.map(({ jsonl }) => Buffer.from(jsonl, "base64")),
	).toString();
	return lines.trim() ? lines.trimEnd().split("\n").map(JSON.parse) : [];
}

test("large branch reads only the entry range around the requested history rows", async () => {
	const pi = branch();
	for (let turn = 0; turn < 400; turn += 1) {
		pi.message("user", `prompt ${turn}`);
		pi.message("assistant", `reply ${turn}`);
	}
	const tail = await pi.request({
		window: { messageLimit: 2, includeMessageIndex: true },
	});
	assert.deepEqual(
		[tail.range.start, tail.range.end, tail.range.total, tail.cursor],
		[798, 800, 800, null],
	);
	assert.deepEqual(
		decode([tail]).map(({ id }) => id),
		["798", "799"],
	);
	assert.equal(tail.directory.rows.length, 800);
	assert.equal(tail.directory.rows[798].preview, "prompt 399");
	assert.equal(pi.entryReads(), 2);

	const older = await pi.request({
		window: { startMessage: 45, messageLimit: 2 },
	});
	assert.equal(older.cursor, null);
	assert.equal(older.directory, undefined);
	assert.equal(older.range.offset, 44);
	assert.deepEqual(
		decode([older]).map(({ id }) => id),
		["44", "45", "46", "47"],
	);
	assert.equal(pi.entryReads(), 6);

	const empty = await pi.request({
		window: { startMessage: 999, messageLimit: 2 },
	});
	assert.equal(empty.range.start, empty.range.end);
	assert.equal(empty.range.start, 800);
	assert.deepEqual(decode([empty]), []);
	assert.equal(pi.entryReads(), 6);
});

test("projection ranges retain tools, compaction and settlement across transport pages", async () => {
	const pi = branch();
	pi.message("user", "question");
	pi.append("message", {
		message: {
			role: "assistant",
			content: [{ type: "toolCall", id: "a", name: "read" }],
		},
	});
	pi.append("message", {
		message: {
			role: "toolResult",
			toolCallId: "a",
			content: [{ type: "text", text: "x".repeat(2 * 1024 * 1024) }],
		},
	});
	pi.message("assistant", "answer");
	pi.append("compaction", { summary: "compact" });
	pi.append("custom", {
		customType: "pilo.turn-completed.v1",
		data: { completedAtMs: 23 },
	});
	pi.emit("agent_start");
	pi.message("user", "live");
	pi.message("assistant", "not settled");
	const tail = await pi.request({ window: { messageLimit: 1 } });
	assert.equal(tail.range.total, 3);
	assert.equal(tail.leaf, "5");
	assert.ok(tail.cursor);
	const first = await pi.request({ leaf: tail.leaf, cursor: tail.cursor });
	assert.equal(first.cursor, null);
	assert.deepEqual(
		decode([first, tail]).map(({ id }) => id),
		["0", "1", "2", "3", "4", "5"],
	);
	pi.emit("agent_settled");
	const settled = await pi.request({ window: { messageLimit: 2 } });
	assert.equal(settled.range.total, 5);
	assert.deepEqual(
		decode([settled]).map(({ id }) => id),
		["6", "7"],
	);
});

test("entry-budget pages end at an available user boundary", async () => {
	const pi = branch();
	for (let turn = 0; turn < 60; turn += 1) {
		pi.message("user", "question");
		pi.message("assistant", "part 1");
		pi.message("assistant", "part 2");
	}
	const last = await pi.request({ window: { messageLimit: 120 } });
	const lastEntries = decode([last]);
	assert.equal(lastEntries.length, 126);
	assert.equal(lastEntries[0].message.role, "user");
	assert.equal(last.cursor.end, undefined);
	const first = await pi.request({ leaf: last.leaf, cursor: last.cursor });
	assert.equal(first.cursor, null);
	assert.equal(decode([first, last]).length, 180);
});
