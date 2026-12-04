import type {
	FetchLike,
	FetchRequestInitLike,
	FetchResponseLike,
	WebSocketFactory,
	WebSocketLike,
} from "./api/host-transport-support";
import { WS_OPEN } from "./api/host-transport-support";

export interface EarlyBootSocketRecord {
	readonly url: string;
	readonly protocols?: readonly string[];
	readonly readyState: number;
	readonly closed: boolean;
	takeMessages(): unknown[];
	attach(
		onMessage: (event: { data: unknown }) => void,
		onClose: (event: unknown) => void,
	): () => void;
	send(data: string): void;
	close(code?: number, reason?: string): void;
}

export interface EarlyBootDraft {
	readonly text: string;
	readonly selectionStart: number | null;
	readonly selectionEnd: number | null;
}

export interface EarlyBootHandle {
	adoptSocket?(
		url: string,
		protocols?: readonly string[],
	): EarlyBootSocketRecord | null;
	takeBootstrap?(
		url: string,
		token: string,
		body: string,
	): Promise<FetchResponseLike> | null;
	consumeDraft?(): EarlyBootDraft | null;
	dismissShell?(): void;
}

class AdoptedEarlyWebSocket implements WebSocketLike {
	private readonly messageListeners = new Set<
		(event: { data: unknown }) => void
	>();
	private readonly closeListeners = new Set<(event: unknown) => void>();
	private readonly errorListeners = new Set<(event: unknown) => void>();
	private readonly record: EarlyBootSocketRecord;
	private readonly queueMicrotaskFn: (fn: () => void) => void;
	private detachRecord: (() => void) | undefined;
	private replayScheduled = false;
	private replayed = false;
	private closedLocally = false;

	constructor(
		record: EarlyBootSocketRecord,
		queueMicrotaskFn: (fn: () => void) => void = (fn) => {
			void Promise.resolve().then(fn);
		},
	) {
		this.record = record;
		this.queueMicrotaskFn = queueMicrotaskFn;
	}

	get readyState(): number {
		return this.closedLocally ? 3 : this.record.readyState;
	}

	addEventListener(
		type: "message",
		listener: (event: { data: unknown }) => void,
	): void;
	addEventListener(
		type: "error" | "close",
		listener: (event: unknown) => void,
	): void;
	addEventListener(
		type: "message" | "error" | "close",
		listener: ((event: { data: unknown }) => void) | ((event: unknown) => void),
	): void {
		if (type === "message") {
			this.messageListeners.add(listener as (event: { data: unknown }) => void);
			this.scheduleReplay();
		} else if (type === "close") {
			this.closeListeners.add(listener as (event: unknown) => void);
			this.scheduleReplay();
		} else {
			this.errorListeners.add(listener as (event: unknown) => void);
		}
	}

	removeEventListener(
		type: "message",
		listener: (event: { data: unknown }) => void,
	): void;
	removeEventListener(
		type: "error" | "close",
		listener: (event: unknown) => void,
	): void;
	removeEventListener(
		type: "message" | "error" | "close",
		listener: ((event: { data: unknown }) => void) | ((event: unknown) => void),
	): void {
		if (type === "message") {
			this.messageListeners.delete(
				listener as (event: { data: unknown }) => void,
			);
		} else if (type === "close") {
			this.closeListeners.delete(listener as (event: unknown) => void);
		} else {
			this.errorListeners.delete(listener as (event: unknown) => void);
		}
	}

	send(data: string): void {
		if (this.closedLocally) return;
		this.record.send(data);
	}

	close(code?: number, reason?: string): void {
		if (this.closedLocally) return;
		this.closedLocally = true;
		this.detachRecord?.();
		this.detachRecord = undefined;
		this.record.close(code, reason);
	}

	private scheduleReplay(): void {
		if (this.replayScheduled || this.replayed || this.closedLocally) return;
		this.replayScheduled = true;
		this.queueMicrotaskFn(() => {
			this.replayScheduled = false;
			if (this.replayed || this.closedLocally) return;
			this.replayed = true;

			const buffered = this.record.takeMessages();
			const wasClosed = this.record.closed;

			if (!wasClosed) {
				this.detachRecord = this.record.attach(
					(event) => {
						if (this.closedLocally) return;
						for (const listener of Array.from(this.messageListeners)) {
							listener(event);
						}
					},
					(event) => {
						if (this.closedLocally) return;
						for (const listener of Array.from(this.closeListeners)) {
							listener(event);
						}
					},
				);
			}

			for (const data of buffered) {
				if (this.closedLocally) return;
				for (const listener of Array.from(this.messageListeners)) {
					listener({ data });
				}
			}

			if (wasClosed && !this.closedLocally) {
				for (const listener of Array.from(this.closeListeners)) {
					listener({});
				}
			}
		});
	}
}

/**
 * Wraps a WebSocket factory so the first matching connection adopts an early
 * pre-WASM socket (replaying buffered frames like `hello` in order) and all
 * subsequent reconnects open normal sockets.
 */
export function createEarlyBootWebSocketFactory(
	getHandle: () => EarlyBootHandle | null | undefined,
	fallback: WebSocketFactory,
	queueMicrotaskFn?: (fn: () => void) => void,
): WebSocketFactory {
	return (url, protocols) => {
		try {
			const record = getHandle()?.adoptSocket?.(url, protocols);
			if (record && (!record.closed || record.readyState === WS_OPEN)) {
				return new AdoptedEarlyWebSocket(record, queueMicrotaskFn);
			}
		} catch {
			// Fall back to a normal WebSocket when early boot adoption fails.
		}
		return fallback(url, protocols);
	};
}

function bearerTokenFromInit(
	init: FetchRequestInitLike | undefined,
): string | null {
	const auth = init?.headers?.authorization ?? init?.headers?.Authorization;
	if (typeof auth !== "string" || !auth.startsWith("Bearer ")) return null;
	const token = auth.slice("Bearer ".length).trim();
	return token.length > 0 ? token : null;
}

/**
 * Wraps `fetch` so an already-in-flight early `host.bootstrap` response from
 * the page pre-boot script is reused once for the exact same URL, token and
 * request body, falling back cleanly to `fallback` on network failure.
 */
export function createEarlyBootFetch(
	getHandle: () => EarlyBootHandle | null | undefined,
	fallback: FetchLike,
): FetchLike {
	return async (url, init) => {
		const isBootstrap =
			init?.method === "POST" &&
			url.endsWith("/api/v2/call/host.bootstrap") &&
			typeof init.body === "string";
		if (isBootstrap) {
			const token = bearerTokenFromInit(init);
			if (token) {
				let early: Promise<FetchResponseLike> | null | undefined;
				try {
					early = getHandle()?.takeBootstrap?.(url, token, init.body as string);
				} catch {
					early = null;
				}
				if (early) {
					try {
						const signal = init.signal;
						if (signal?.aborted) {
							const error = new Error("Host request aborted");
							error.name = "AbortError";
							throw error;
						}
						if (!signal) {
							return await early;
						}
						return await new Promise<FetchResponseLike>((resolve, reject) => {
							const onAbort = () => {
								const error = new Error("Host request aborted");
								error.name = "AbortError";
								reject(error);
							};
							signal.addEventListener("abort", onAbort);
							early.then(
								(response) => {
									signal.removeEventListener("abort", onAbort);
									resolve(response);
								},
								(error) => {
									signal.removeEventListener("abort", onAbort);
									reject(error);
								},
							);
						});
					} catch (error) {
						if (error instanceof Error && error.name === "AbortError") {
							throw error;
						}
						// Network failure on the speculative pre-boot fetch: retry normally.
					}
				}
			}
		}
		return fallback(url, init);
	};
}
