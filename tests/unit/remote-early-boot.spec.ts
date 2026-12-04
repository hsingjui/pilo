import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type {
	AbortSignalLike,
	FetchLike,
	FetchResponseLike,
	WebSocketFactory,
	WebSocketLike,
} from "@shared/api/host-transport-support";
import {
	createEarlyBootFetch,
	createEarlyBootWebSocketFactory,
	type EarlyBootHandle,
	type EarlyBootSocketRecord,
} from "@shared/remote-early-boot";

function makeRecord(options: {
	url: string;
	protocols?: string[];
	buffered?: unknown[];
	closed?: boolean;
}): {
	record: EarlyBootSocketRecord;
	sent: string[];
	emitMessage: (data: unknown) => void;
	emitClose: () => void;
	closedCount: () => number;
} {
	const queue = [...(options.buffered ?? [])];
	const sent: string[] = [];
	let closed = options.closed ?? false;
	let closedCount = 0;
	let onMessage: ((event: { data: unknown }) => void) | null = null;
	let onClose: ((event: unknown) => void) | null = null;

	const record: EarlyBootSocketRecord = {
		url: options.url,
		protocols: options.protocols,
		get readyState() {
			return closed ? 3 : 1;
		},
		get closed() {
			return closed;
		},
		takeMessages() {
			return queue.splice(0);
		},
		attach(msg, cls) {
			onMessage = msg;
			onClose = cls;
			return () => {
				if (onMessage === msg) onMessage = null;
				if (onClose === cls) onClose = null;
			};
		},
		send(data) {
			sent.push(data);
		},
		close() {
			closed = true;
			closedCount += 1;
		},
	};

	return {
		record,
		sent,
		emitMessage(data) {
			if (onMessage) onMessage({ data });
			else queue.push(data);
		},
		emitClose() {
			closed = true;
			if (onClose) onClose({});
		},
		closedCount: () => closedCount,
	};
}

function makeFakeResponse(status: number, body: unknown): FetchResponseLike {
	return {
		ok: status >= 200 && status < 300,
		status,
		json: () => Promise.resolve(body),
		arrayBuffer: () => Promise.resolve(new ArrayBuffer(0)),
		text: () => Promise.resolve(JSON.stringify(body)),
	};
}

describe("remote-early-boot", () => {
	it("adopts a matching early WebSocket, replays buffered frames in FIFO order, and forwards live frames", async () => {
		const url = "ws://127.0.0.1:47653/api/v2/events?after=12";
		const protocols = ["pilo", "pilo-token.secret"];
		const fake = makeRecord({
			url,
			protocols,
			buffered: [
				JSON.stringify({ type: "hello", hostId: "h1" }),
				JSON.stringify({ type: "events", events: [{ sequence: 13 }] }),
			],
		});
		let adopted = false;
		const handle: EarlyBootHandle = {
			adoptSocket(reqUrl, reqProtocols) {
				if (
					adopted ||
					reqUrl !== url ||
					reqProtocols?.join(",") !== protocols.join(",")
				) {
					return null;
				}
				adopted = true;
				return fake.record;
			},
		};

		const fallbackUrls: string[] = [];
		const fallback: WebSocketFactory = (reqUrl) => {
			fallbackUrls.push(reqUrl);
			return {
				readyState: 1,
				addEventListener() {},
				removeEventListener() {},
				send() {},
				close() {},
			} as WebSocketLike;
		};

		const factory = createEarlyBootWebSocketFactory(() => handle, fallback);
		const socket = factory(url, protocols);

		const received: unknown[] = [];
		let closedEvents = 0;
		socket.addEventListener("message", (event) => received.push(event.data));
		socket.addEventListener("close", () => {
			closedEvents += 1;
		});

		assert.equal(received.length, 0, "replay runs on microtask after attach");
		await Promise.resolve();
		assert.equal(received.length, 2);
		assert.deepEqual(JSON.parse(String(received[0])), {
			type: "hello",
			hostId: "h1",
		});
		assert.deepEqual(JSON.parse(String(received[1])), {
			type: "events",
			events: [{ sequence: 13 }],
		});

		fake.emitMessage(JSON.stringify({ type: "pong" }));
		assert.equal(received.length, 3);
		assert.deepEqual(JSON.parse(String(received[2])), { type: "pong" });

		socket.send(JSON.stringify({ type: "ping" }));
		assert.deepEqual(fake.sent, [JSON.stringify({ type: "ping" })]);

		fake.emitClose();
		assert.equal(closedEvents, 1);

		// Subsequent reconnect falls back to normal WebSocket factory.
		factory(url, protocols);
		assert.deepEqual(fallbackUrls, [url]);
	});

	it("reuses a matching early host.bootstrap fetch once and falls back on mismatch or network error", async () => {
		const bootstrapUrl = "http://127.0.0.1:47653/api/v2/call/host.bootstrap";
		const body = JSON.stringify({
			includePreferences: true,
			includeUiState: true,
		});
		const earlyResponse = makeFakeResponse(200, {
			ok: true,
			result: { projects: [{ id: "p1" }] },
		});

		let taken = false;
		const handle: EarlyBootHandle = {
			takeBootstrap(url, token, reqBody) {
				if (
					taken ||
					url !== bootstrapUrl ||
					token !== "tok-1" ||
					reqBody !== body
				) {
					return null;
				}
				taken = true;
				return Promise.resolve(earlyResponse);
			},
		};

		const fallbackCalls: string[] = [];
		const fallback: FetchLike = (url) => {
			fallbackCalls.push(url);
			return Promise.resolve(
				makeFakeResponse(200, { ok: true, result: { projects: [] } }),
			);
		};

		const fetchFn = createEarlyBootFetch(() => handle, fallback);

		// First matching call consumes early bootstrap without touching fallback.
		const first = await fetchFn(bootstrapUrl, {
			method: "POST",
			headers: { authorization: "Bearer tok-1" },
			body,
		});
		assert.equal(first, earlyResponse);
		assert.equal(fallbackCalls.length, 0);

		// Second call goes to fallback.
		await fetchFn(bootstrapUrl, {
			method: "POST",
			headers: { authorization: "Bearer tok-1" },
			body,
		});
		assert.deepEqual(fallbackCalls, [bootstrapUrl]);

		// Network error on early fetch falls back cleanly to normal fetch.
		const failingHandle: EarlyBootHandle = {
			takeBootstrap: () => Promise.reject(new Error("connection reset")),
		};
		const recoveringFetch = createEarlyBootFetch(() => failingHandle, fallback);
		const recovered = await recoveringFetch(bootstrapUrl, {
			method: "POST",
			headers: { authorization: "Bearer tok-1" },
			body,
		});
		assert.equal(recovered.status, 200);
		assert.equal(fallbackCalls.length, 2);

		// Aborted signal rejects immediately without consuming fallback.
		const abortedSignal: AbortSignalLike = {
			aborted: true,
			addEventListener() {},
			removeEventListener() {},
		};
		const hangingHandle: EarlyBootHandle = {
			takeBootstrap: () => new Promise<FetchResponseLike>(() => {}),
		};
		const abortFetch = createEarlyBootFetch(() => hangingHandle, fallback);
		await assert.rejects(
			() =>
				abortFetch(bootstrapUrl, {
					method: "POST",
					headers: { authorization: "Bearer tok-1" },
					body,
					signal: abortedSignal,
				}),
			{ name: "AbortError" },
		);
	});
});
