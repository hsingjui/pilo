import assert from "node:assert/strict";
import test from "node:test";

import type { ChatSessionRuntimeState } from "../../shared/api/chat-session-types.ts";
import type { SessionPatch } from "../../shared/api/host-methods.ts";
import type {
	SessionHistoryResult,
	TranscriptSnapshot,
} from "../../shared/api/pilo-client.ts";
import { createScope, signal } from "../../web/src/reactive/index.ts";
import type { AppState } from "../../app/state/app-state.ts";
import type { AppStore } from "../../app/state/app-store.ts";
import {
	ChatTranscriptStore,
	type ChatTranscriptClient,
} from "../../app/state/chat-transcript-store.ts";
import {
	conversationContext,
	followOpenSession,
} from "../../app/state/open-chat.ts";

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function makeHistory(...texts: string[]): SessionHistoryResult {
	return {
		fingerprint: { fileSize: texts.length * 100, fileMtimeNs: "1" },
		history: {
			model: null,
			thinkingLevel: null,
			name: null,
			sourceMessageCount: texts.length,
			events: texts.map((text, index) => ({
				type: "user_message_start" as const,
				text,
				timestampMs: index + 1,
			})),
		},
	};
}

function makeSnapshot(
	version: number,
	live: TranscriptSnapshot["live"],
): TranscriptSnapshot {
	return {
		version,
		eventSequence: version,
		sessionKey: "k1",
		generation: 1,
		turnId: 1,
		history: makeHistory("saved"),
		live,
	};
}

function createHarness() {
	const snapshots: ReturnType<typeof deferred<TranscriptSnapshot>>[] = [];
	const historyCalls: string[] = [];
	const runtime: ChatSessionRuntimeState = {
		sessionKey: "k1",
		projectId: "p1",
		sessionPath: "/s.jsonl",
		prepared: true,
		initialized: true,
		activeTurn: true,
		compacting: false,
		snapshot: {
			state: "running",
			generation: 1,
			restartCount: 0,
			lastError: null,
			stderrTail: [],
		},
	};
	let nextHistory = makeHistory("saved", "asked", "reply");

	const client: ChatTranscriptClient = {
		async chatState() {
			return runtime;
		},
		chatTranscriptSnapshot() {
			const pending = deferred<TranscriptSnapshot>();
			snapshots.push(pending);
			return pending.promise;
		},
		async loadHistory(_projectId, sessionPath) {
			historyCalls.push(sessionPath);
			return nextHistory;
		},
		async syncSession(sessionKey, since) {
			return {
				type: "session.snapshot",
				snapshot: { sessionKey, version: since, state: {} },
			};
		},
	};

	const store = new ChatTranscriptStore(client, conversationContext());
	const target = { sessionKey: "k1", projectId: "p1", sessionPath: "/s.jsonl" };
	const texts = () =>
		store
			.messages()
			.map((message) =>
				message.role === "user" ? message.text : message.text,
			);

	return {
		store,
		target,
		snapshots,
		historyCalls,
		setHistory: (value: SessionHistoryResult) => {
			nextHistory = value;
		},
		texts,
	};
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

test("ChatTranscriptStore reloads persisted history when a live snapshot turn truncates and the session file updates", async () => {
	const { store, target, snapshots, historyCalls, setHistory, texts } =
		createHarness();
	const opened = store.open(target, true);
	await settle();
	snapshots[0]?.resolve(
		makeSnapshot(10, {
			type: "active",
			events: [
				{ type: "user_message_start", text: "asked", generation: 1 },
				{ type: "assistant_text_delta", delta: "reply", generation: 1 },
			],
		}),
	);
	await opened;
	assert.equal(store.state().source, "snapshot");
	assert.deepEqual(texts(), ["saved", "asked", "reply"]);

	const truncatePatch: SessionPatch = {
		sessionKey: "k1",
		version: 11,
		kind: "transcript",
		body: { ops: [{ op: "truncate", turnId: 1 }] },
	};
	store.receiveSessionPatches([truncatePatch]);
	setHistory(makeHistory("saved", "asked", "reply", "queued follow-up"));
	store.historyChanged();
	await settle();
	snapshots[1]?.resolve(makeSnapshot(11, { type: "truncated" }));
	await settle();

	assert.equal(historyCalls.length, 1);
	assert.equal(store.state().source, "history");
	assert.deepEqual(texts(), ["saved", "asked", "reply", "queued follow-up"]);
});

test("ChatTranscriptStore reloads history when a file update arrives during a foreground resync that resolves truncated", async () => {
	const { store, target, snapshots, historyCalls, setHistory, texts } =
		createHarness();
	const opened = store.open(target, true);
	await settle();
	snapshots[0]?.resolve(
		makeSnapshot(10, {
			type: "active",
			events: [
				{ type: "user_message_start", text: "asked", generation: 1 },
				{ type: "assistant_text_delta", delta: "reply", generation: 1 },
			],
		}),
	);
	await opened;

	setHistory(makeHistory("saved", "asked", "reply", "sent while hidden"));
	const refreshed = store.refresh();
	await settle();
	store.historyChanged();
	snapshots[1]?.resolve(makeSnapshot(20, { type: "truncated" }));
	await refreshed;

	assert.equal(historyCalls.length, 1);
	assert.equal(store.state().source, "history");
	assert.deepEqual(texts(), ["saved", "asked", "reply", "sent while hidden"]);
});

test("ChatTranscriptStore resync reloads persisted history for a running truncated chat when sync returns no new patches", async () => {
	const { store, target, snapshots, historyCalls, setHistory, texts } =
		createHarness();
	setHistory(makeHistory("saved", "step 1"));
	const opened = store.open(target, true);
	await settle();
	snapshots[0]?.resolve(makeSnapshot(10, { type: "truncated" }));
	await opened;
	assert.equal(store.state().source, "history");
	assert.deepEqual(texts(), ["saved", "step 1"]);

	// While backgrounded, Pi writes step 2 to disk without publishing transcript patches.
	setHistory(makeHistory("saved", "step 1", "step 2"));
	const synced = store.resync();
	await settle();
	snapshots[1]?.resolve(makeSnapshot(10, { type: "truncated" }));
	await synced;

	assert.equal(historyCalls.length, 2);
	assert.equal(store.state().source, "history");
	assert.deepEqual(texts(), ["saved", "step 1", "step 2"]);
});

test("ChatTranscriptStore retries failed resyncs and falls back to snapshot read on non-contiguous sync patches", async (t) => {
	const snapshots: ReturnType<typeof deferred<TranscriptSnapshot>>[] = [];
	const runtime: ChatSessionRuntimeState = {
		sessionKey: "k1",
		projectId: "p1",
		sessionPath: "/s.jsonl",
		prepared: true,
		initialized: true,
		activeTurn: true,
		compacting: false,
		snapshot: {
			state: "running",
			generation: 1,
			restartCount: 0,
			lastError: null,
			stderrTail: [],
		},
	};
	let resyncCalls = 0;
	let failNextSync = false;
	let syncMode: "resumed" | "gap-patch" | "empty-patch" = "resumed";
	let nextHistory = makeHistory("saved", "step 1");
	let historyCalls = 0;
	const client: ChatTranscriptClient = {
		async chatState() {
			return runtime;
		},
		chatTranscriptSnapshot() {
			const pending = deferred<TranscriptSnapshot>();
			snapshots.push(pending);
			return pending.promise;
		},
		async loadHistory() {
			historyCalls += 1;
			return nextHistory;
		},
		async syncSession(sessionKey) {
			resyncCalls += 1;
			if (failNextSync) {
				failNextSync = false;
				throw new Error("transient network error");
			}
			if (syncMode === "empty-patch") {
				return { type: "session.patch", patches: [] };
			}
			if (syncMode === "resumed") {
				return {
					type: "session.patch",
					patches: [
						{
							sessionKey,
							version: 11,
							kind: "transcript",
							body: {
								ops: [
									{
										op: "update_turn",
										turnId: 1,
										fields: {
											events: [
												{
													type: "assistant_text_delta",
													delta: " resumed",
													generation: 1,
												},
											],
										},
									},
								],
							},
						},
					],
				};
			}
			return {
				type: "session.patch",
				patches: [
					{
						sessionKey,
						version: 15,
						kind: "transcript",
						body: { ops: [] },
					},
				],
			};
		},
	};

	const store = new ChatTranscriptStore(client, conversationContext());
	t.after(() => store.close());

	const opened = store.open(
		{ sessionKey: "k1", projectId: "p1", sessionPath: "/s.jsonl" },
		true,
	);
	await settle();
	snapshots[0]?.resolve(
		makeSnapshot(10, {
			type: "active",
			events: [
				{ type: "user_message_start", text: "asked", generation: 1 },
				{ type: "assistant_text_delta", delta: "start", generation: 1 },
			],
		}),
	);
	await opened;

	// First resync fails transiently, then scheduled retry catches up automatically.
	resyncCalls = 0;
	failNextSync = true;
	t.mock.timers.enable({ apis: ["setTimeout"] });
	const firstResync = await store.resync();
	assert.equal(firstResync, false);
	assert.equal(resyncCalls, 1);

	t.mock.timers.tick(1_000);
	await Promise.resolve();
	await Promise.resolve();
	t.mock.timers.reset();
	await settle();

	assert.equal(resyncCalls, 2);
	assert.deepEqual(
		store.messages().map((m) => m.text),
		["saved", "asked", "start resumed"],
	);

	// Non-contiguous patch returned by session.sync falls back to a full snapshot read.
	syncMode = "gap-patch";
	const recovered = store.resync();
	await settle();
	snapshots[1]?.resolve(
		makeSnapshot(15, {
			type: "active",
			events: [
				{ type: "user_message_start", text: "asked", generation: 1 },
				{ type: "assistant_text_delta", delta: "latest", generation: 1 },
			],
		}),
	);
	await recovered;
	assert.deepEqual(
		store.messages().map((m) => m.text),
		["saved", "asked", "latest"],
	);

	// Empty session.patch on a waiting (truncated) turn still reloads persisted history.
	const toTruncated = store.refresh();
	await settle();
	store.historyChanged();
	snapshots[2]?.resolve(makeSnapshot(16, { type: "truncated" }));
	await toTruncated;
	assert.equal(historyCalls, 1);

	nextHistory = makeHistory("saved", "step 1", "step 2");
	syncMode = "empty-patch";
	const syncedEmpty = store.resync();
	await settle();
	snapshots[3]?.resolve(makeSnapshot(16, { type: "truncated" }));
	await syncedEmpty;
	assert.equal(historyCalls, 2);
	assert.deepEqual(
		store.messages().map((m) => m.text),
		["saved", "step 1", "step 2"],
	);
});

test("ChatTranscriptStore shows a queued follow-up user message and live reply immediately from update_turn patches", async () => {
	const { store, target, snapshots, texts } = createHarness();
	const opened = store.open(target, true);
	await settle();
	snapshots[0]?.resolve(
		makeSnapshot(10, {
			type: "active",
			events: [
				{ type: "user_message_start", text: "first", generation: 1 },
				{ type: "assistant_text_delta", delta: "first reply", generation: 1 },
			],
		}),
	);
	await opened;
	assert.deepEqual(texts(), ["saved", "first", "first reply"]);

	store.receiveSessionPatches([
		{
			sessionKey: "k1",
			version: 11,
			kind: "transcript",
			body: {
				ops: [
					{
						op: "update_turn",
						turnId: 1,
						fields: {
							events: [
								{
									type: "user_message_start",
									text: "queued follow-up",
									generation: 1,
								},
							],
							liveStartedAtMs: 200,
							liveElapsedMs: 0,
						},
					},
				],
			},
		},
		{
			sessionKey: "k1",
			version: 12,
			kind: "transcript",
			body: {
				ops: [
					{
						op: "update_turn",
						turnId: 1,
						fields: {
							events: [
								{
									type: "assistant_text_delta",
									delta: "second reply",
									generation: 1,
								},
							],
						},
					},
				],
			},
		},
	]);

	assert.equal(store.state().source, "snapshot");
	assert.deepEqual(texts(), [
		"saved",
		"first",
		"first reply",
		"queued follow-up",
		"second reply",
	]);
});

function makeWindowsAppState(fileSize: number): AppState {
	return {
		navigation: {
			projectId: "p1",
			session: {
				projectId: "p1",
				sessionPath: "C:\\Users\\demo\\.pi\\agent\\sessions\\s1.jsonl",
			},
		},
		chatSessions: [],
		sessionIndexes: {
			p1: {
				status: "loaded",
				sessions: [
					{
						piSessionId: "s1",
						sessionPath: "c:/Users/demo/.pi/agent/sessions/s1.jsonl",
						fileSize,
						fileMtimeNs: String(fileSize),
					},
				],
			},
		},
		externalActivity: {},
		pendingDrafts: new Map(),
		sentDrafts: new Map(),
		sessionBindings: new Map(),
	} as unknown as AppState;
}

test("followOpenSession matches Windows session path spellings when triggering historyChanged", () => {
	const state = signal<AppState>(makeWindowsAppState(100));
	const historyChangedCalls: number[] = [];
	const openedFingerprints: unknown[] = [];
	const fakeStore = {
		state,
		connected: true,
	} as unknown as AppStore;
	const fakeChat = {
		open: (
			_target: unknown,
			_connected: boolean,
			options?: { expectedFingerprint?: unknown },
		) => {
			openedFingerprints.push(options?.expectedFingerprint ?? null);
			return Promise.resolve();
		},
		close: () => undefined,
		adoptSessionPath: () => undefined,
		setExternalTurnOpen: () => undefined,
		historyChanged: () => {
			historyChangedCalls.push(1);
		},
	} as unknown as ChatTranscriptStore;

	let stop: (() => void) | undefined;
	createScope((dispose) => {
		stop = dispose;
		followOpenSession(fakeStore, fakeChat);
	});
	assert.deepEqual(openedFingerprints, [{ fileSize: 100, fileMtimeNs: "100" }]);

	state.set(makeWindowsAppState(200));
	assert.equal(historyChangedCalls.length, 1);
	stop?.();
});
