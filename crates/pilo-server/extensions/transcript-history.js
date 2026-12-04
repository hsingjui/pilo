const PAGE_BYTES = 2 * 1024 * 1024;
const PAGE_ENTRIES = 128;
const COMMAND = "pilo-transcript-history";
const REPLY = "pilo.transcript-history.v1";

function historyPage(manager, cursor, leaf, singleEntry) {
	let id = cursor ? cursor.id : (singleEntry ?? leaf);
	let end = cursor?.end;
	let count = 0;
	let size = 0;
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
		id = singleEntry ? null : entry.parentId;
		count += 1;
	}
	return {
		leaf,
		cursor: id === null ? null : { id, end },
		jsonl: Buffer.concat(pieces.reverse(), size).toString("base64"),
	};
}

export default function (pi) {
	let liveBase;
	pi.on("session_start", () => {
		liveBase = undefined;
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
							? (manager.getBranch().at(-1)?.id ?? null)
							: liveBase
						: request.leaf;
				response = historyPage(manager, request.cursor, leaf, request.entry);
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
