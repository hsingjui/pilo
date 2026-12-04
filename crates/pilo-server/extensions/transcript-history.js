const PAGE_BYTES = 2 * 1024 * 1024;
const PAGE_ENTRIES = 128;
const COMMAND = "pilo-transcript-history";
const REPLY = "pilo.transcript-history.v1";

function historyPage(manager, cursor, leaf, singleEntry, range) {
	let id = cursor ? cursor.id : (singleEntry ?? range?.last ?? leaf);
	if (range && range.last === null) id = null;
	const first = cursor?.first ?? range?.first;
	let end = cursor?.end;
	let count = 0;
	let size = 0;
	let boundary;
	const pieces = [];
	while (id !== null && count < PAGE_ENTRIES && size < PAGE_BYTES) {
		const entry = manager.getEntry(id);
		if (!entry) throw new Error("Transcript entry no longer exists");
		const projected =
			!singleEntry &&
			entry.type === "message" &&
			entry.message.role === "user" &&
			Array.isArray(entry.message.content)
				? {
						...entry,
						message: {
							...entry.message,
							content: entry.message.content.map((part) =>
								part.type === "image" ? { ...part, data: undefined } : part,
							),
						},
					}
				: entry;
		const jsonl = Buffer.from(JSON.stringify(projected) + "\n", "utf8");
		const limit = end ?? jsonl.length;
		if (!Number.isSafeInteger(limit) || limit <= 0 || limit > jsonl.length)
			throw new Error("Invalid transcript cursor");
		const start = Math.max(0, limit - (PAGE_BYTES - size));
		pieces.push(jsonl.subarray(start, limit));
		size += limit - start;
		if (start > 0) {
			end = start;
			break;
		}
		end = undefined;
		id = singleEntry || id === first ? null : entry.parentId;
		if (
			!singleEntry &&
			entry.type === "message" &&
			entry.message.role === "user"
		)
			boundary = { id, size, pieces: pieces.length };
		count += 1;
	}
	if (id !== null && boundary) {
		id = boundary.id;
		size = boundary.size;
		pieces.length = boundary.pieces;
		end = undefined;
	}
	return {
		leaf,
		cursor: id === null ? null : { id, end, first },
		jsonl: Buffer.concat(pieces.reverse(), size).toString("base64"),
	};
}

function timestamp(entry) {
	for (const value of [entry.timestamp, entry.message?.timestamp]) {
		const ms = typeof value === "string" ? Date.parse(value) : value;
		if (Number.isSafeInteger(ms)) return ms;
	}
}

function addText(row, text, preview = true) {
	if (typeof text !== "string") return;
	let remaining = preview ? Math.max(0, 240 - [...row.preview].length) : 0;
	for (const char of text) {
		if (remaining === 0) break;
		row.preview += char;
		remaining -= 1;
	}
	row.estimatedChars += text.length;
}

function sizeOf(value) {
	return Buffer.byteLength(JSON.stringify(value ?? null));
}

function estimatePayload(value, budget = { remaining: 128 }) {
	if (budget.remaining-- <= 0) return 0;
	if (typeof value === "string") return value.length + 2;
	if (value === null || typeof value !== "object") return sizeOf(value);
	let size = 2;
	for (const key in value) {
		if (budget.remaining <= 0) break;
		size += Array.isArray(value) ? 1 : key.length + 4;
		size += estimatePayload(value[key], budget);
	}
	return size;
}

function textOf(value) {
	return typeof value === "string" ? value : JSON.stringify(value ?? "");
}

function userText(content) {
	return Array.isArray(content)
		? content
				.filter((part) => part.type !== "image")
				.map((part) => textOf(part.type === "text" ? part.text : part))
				.join("\n")
		: textOf(content);
}

class BranchIndex {
	leaf = null;
	rows = [];
	segment = null;
	assistant = null;
	metadata = {
		model: null,
		name: null,
		thinkingLevel: null,
		sourceMessageCount: 0,
		stats: {
			userMessages: 0,
			assistantMessages: 0,
			toolCalls: 0,
			toolResults: 0,
			totalMessages: 0,
			tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			cost: 0,
			contextTokens: null,
		},
	};

	startRow(role, entry) {
		const row = {
			id: entry.id,
			role,
			timestampMs: timestamp(entry),
			preview: "",
			estimatedChars: 0,
		};
		this.rows.push({ row, segment: this.segment });
		return row;
	}

	append(entry) {
		const stats = this.metadata.stats;
		const message = entry.type === "message" ? entry.message : undefined;
		if (!this.segment || message?.role === "user") {
			if (this.segment) this.segment.last = this.leaf;
			this.segment = { first: entry.id, start: this.rows.length };
		}
		this.leaf = entry.id;
		let usage;
		if (message) {
			this.metadata.sourceMessageCount += 1;
			if (message.role === "system") return;
			stats.totalMessages += 1;
			if (message.role === "user") {
				this.assistant = null;
				stats.userMessages += 1;
				const row = this.startRow("user", entry);
				const text = userText(message.content);
				addText(row, text);
				if (!text && message.content?.some?.((part) => part.type === "image"))
					row.preview = "[image]";
				return;
			}
			const row = (this.assistant ??= this.startRow("assistant", entry));
			if (message.role === "assistant") {
				stats.assistantMessages += 1;
				usage = message.usage;
				for (const part of Array.isArray(message.content)
					? message.content
					: []) {
					if (part.type === "text") addText(row, part.text);
					else if (part.type === "thinking") addText(row, part.thinking, false);
					else if (part.type === "toolCall") {
						stats.toolCalls += 1;
						const name = part.name ?? "unknown";
						if (!row.preview) row.preview = `${name} …`;
						row.estimatedChars +=
							Buffer.byteLength(name) + estimatePayload(part.arguments);
					}
				}
				const contextTokens =
					usage?.totalTokens ??
					(usage?.input ?? 0) +
						(usage?.output ?? 0) +
						(usage?.cacheRead ?? 0) +
						(usage?.cacheWrite ?? 0);
				if (
					contextTokens > 0 &&
					!["aborted", "error"].includes(message.stopReason)
				)
					stats.contextTokens = contextTokens;
			} else if (message.role === "toolResult") {
				stats.toolResults += 1;
				usage = message.usage;
				const { role, toolCallId, toolName, isError, timestamp, ...result } =
					message;
				row.estimatedChars += estimatePayload(result);
			} else if (message.role === "bashExecution") {
				if (!row.preview) row.preview = "bash …";
				row.estimatedChars += message.output?.length ?? 0;
			} else {
				addText(row, textOf(message));
			}
		} else if (entry.type === "compaction") {
			this.assistant = null;
			addText(this.startRow("compaction", entry), entry.summary);
			stats.contextTokens = null;
			usage = entry.usage;
		} else if (entry.type === "branch_summary") usage = entry.usage;
		else if (entry.type === "model_change")
			this.metadata.model = { provider: entry.provider, id: entry.modelId };
		else if (entry.type === "thinking_level_change")
			this.metadata.thinkingLevel = entry.thinkingLevel ?? null;
		else if (entry.type === "session_info")
			this.metadata.name = entry.name ?? this.metadata.name;
		else if (entry.type === "custom_message" && entry.display !== false) {
			const row = (this.assistant ??= this.startRow("assistant", entry));
			addText(row, textOf(entry.content));
		} else if (
			entry.type === "custom" &&
			entry.customType === "pilo.turn-completed.v1" &&
			Number.isSafeInteger(entry.data?.completedAtMs) &&
			entry.data.completedAtMs > 0
		) {
			this.assistant = null;
		}
		if (usage) {
			for (const field of ["input", "output", "cacheRead", "cacheWrite"]) {
				const count = usage[field] ?? 0;
				stats.tokens[field] += count;
				stats.tokens.total += count;
			}
			stats.cost += usage.cost?.total ?? 0;
		}
	}

	range(window) {
		const total = this.rows.length;
		const limit = Math.max(1, Math.min(256, window.messageLimit));
		const start = Math.min(
			window.startMessage ?? Math.max(0, total - limit),
			total,
		);
		const end = Math.min(total, start + limit);
		const first = this.rows[start]?.segment;
		const last = start < end ? this.rows[end - 1].segment.last : undefined;
		return {
			total,
			start,
			end,
			offset: first?.start ?? total,
			first: first?.first,
			last: start < end ? (last ?? this.leaf) : null,
			followedByUser: last !== undefined,
			metadata: this.metadata,
		};
	}

	directory(start) {
		const rows = [];
		let bytes = 2;
		let next = start;
		while (next < this.rows.length) {
			const row = this.rows[next].row;
			bytes += sizeOf(row) + 1;
			if (bytes > PAGE_BYTES) break;
			rows.push(row);
			next += 1;
		}
		return { rows, next: next < this.rows.length ? next : null };
	}
}

function extendIndex(manager, leaf, index) {
	if (leaf === index.leaf) return index;
	if (index.leaf === null) {
		for (const entry of manager.getBranch(leaf)) index.append(entry);
		return index;
	}
	let id = leaf;
	const tail = [];
	while (id !== null && id !== index.leaf) {
		const entry = manager.getEntry(id);
		if (!entry) throw new Error("Transcript entry no longer exists");
		tail.push(entry);
		id = entry.parentId;
	}
	if (id !== index.leaf) index = new BranchIndex();
	for (let i = tail.length - 1; i >= 0; i--) index.append(tail[i]);
	return index;
}

export default function (pi) {
	let liveBase;
	let index = new BranchIndex();
	pi.on("session_start", () => {
		liveBase = undefined;
		index = new BranchIndex();
	});
	pi.on("agent_start", (_event, ctx) => {
		if (liveBase === undefined) liveBase = ctx.sessionManager.getLeafId();
	});
	pi.on("agent_settled", () => {
		liveBase = undefined;
	});
	pi.registerCommand(COMMAND, {
		description: "Read a bounded Pi transcript history page",
		handler: async (args, ctx) => {
			const request = JSON.parse(args);
			if (typeof request.id !== "string") return;
			let response;
			try {
				const manager = ctx.sessionManager;
				const leaf =
					request.leaf === undefined
						? liveBase === undefined
							? manager.getLeafId()
							: liveBase
						: request.leaf;
				if (request.window || request.directory !== undefined) {
					index = extendIndex(manager, leaf, index);
				}
				const range = request.window ? index.range(request.window) : undefined;
				if (request.directory !== undefined) {
					response = { leaf, directory: index.directory(request.directory) };
				} else {
					response = historyPage(
						manager,
						request.cursor,
						leaf,
						request.entry,
						range,
					);
					if (range) {
						response.range = range;
						if (request.window.includeMessageIndex)
							response.directory = index.directory(0);
					}
				}
			} catch (error) {
				response = { error: String(error) };
			}
			await ctx.ui.confirm(
				REPLY,
				JSON.stringify({ id: request.id, ...response }),
				{ timeout: 5000 },
			);
		},
	});
}
