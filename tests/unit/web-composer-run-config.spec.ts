import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { chatSessionKey } from "@shared/api/chat-session-key";
import { HostClient } from "@shared/api/host-client";
import {
	HostApiError,
	type RunConfig,
	type RunConfigPartial,
	type SessionSyncResult,
} from "@shared/api/host-methods";
import type {
	HostTransport,
	SessionStreamMessage,
} from "@shared/api/host-transport-support";
import type { ProjectPiModels } from "@shared/api/pi-models-types";
import type { PiModel } from "@shared/api/pi-runtime-types";
import type { PiloClientEventOptions } from "@shared/api/pilo-client";
import type { Project } from "@shared/api/projects-types";
import type { SessionHistoryResult } from "@shared/api/sessions-types";
import { getComposerContextUsage } from "@shared/chat/session-stats";
import type { ProjectModelScope } from "@shared/project-model-scope";
import { SessionScopedTransport } from "../../app/hosts/session-scoped-transport.ts";
import { t as translate } from "../../app/shell/i18n.ts";
import { conversationContext } from "../../app/shell/open-chat.ts";
import { AppStore } from "../../app/state/app-store.ts";
import { ChatRunConfigStore } from "../../app/state/chat-run-config.ts";
import { ChatTranscriptStore } from "../../app/state/chat-transcript-store.ts";
import { ModelCatalogStore } from "../../app/state/model-catalog.ts";
import { WebComposerController } from "../../web/src/composer/web-composer-controller.ts";
import { createScope, effect } from "../../web/src/reactive/index.ts";
import { HostChatQueueStore } from "../../web/src/remote/host-chat-queue.ts";
import { WebAppToasts } from "../../web/src/shell/toasts.tsx";
import { attachWebWorkspaceLifecycle } from "../../web/src/workspace/workspace-lifecycle.ts";
import { createTranscriptSubscriptions } from "../../web/src/remote/transcript-subscriptions.ts";

const target = { projectId: "p", sessionKey: "s" };
const unused = () => {
	throw new Error("Unexpected call");
};

async function setup(
	t: TestContext,
	failStart = false,
	promptError?: HostApiError | (() => Error | undefined),
	sessionScoped = false,
	setupOptions?: {
		running?: boolean;
		enqueueError?: () => Error | undefined;
		retryDelaysMs?: readonly number[];
	},
) {
	const calls: { method: string; params: unknown }[] = [];
	const initial = {
		model: null,
		thinking: null,
		sendMode: "steer",
		version: 0,
	} satisfies RunConfig["desired"];
	let config: RunConfig = {
		desired: initial,
		applied: initial,
		pending: false,
		error: null,
	};
	let streamListener: ((message: SessionStreamMessage) => void) | undefined;
	let eventListener: PiloClientEventOptions["onMessage"] | undefined;
	let syncResult: SessionSyncResult | Promise<SessionSyncResult> | undefined;
	const transport: HostTransport = {
		async call<T>(method: string, params: unknown): Promise<T> {
			calls.push({ method, params });
			let reply: unknown;
			switch (method) {
				case "chat.runConfig.get":
					reply = config;
					break;
				case "chat.runConfig.set": {
					const { partial } = params as { partial: RunConfigPartial };
					const desired = {
						...config.desired,
						...partial,
						version: config.desired.version + 1,
					};
					config = { ...config, desired, applied: desired };
					reply = { version: desired.version };
					break;
				}
				case "chat.state":
					reply = null;
					break;
				case "session.sync":
					if (!syncResult) throw new Error("Sync failed");
					reply = syncResult;
					break;
				case "chat.start":
					if (failStart) throw new Error("Host could not start chat");
					break;
				case "chat.rpc": {
					const error =
						typeof promptError === "function" ? promptError() : promptError;
					if (error) throw error;
					reply = { response: { disposition: "started" } };
					break;
				}
				case "chat.queue.enqueue": {
					const error = setupOptions?.enqueueError?.();
					if (error) throw error;
					reply = { entryId: "q-1", version: 1 };
					break;
				}
				case "chat.queue.get":
					reply = { entries: [], version: 1 };
					break;
				default:
					throw new Error(`Unexpected call: ${method}`);
			}
			return reply as T;
		},
		upload: unused,
		download: unused,
		events: () => ({
			subscribeEvents(options) {
				eventListener = options.onMessage;
				options.onStatus(true);
				return () => undefined;
			},
			subscribeSession(sessionKey, since, listener) {
				assert.equal(sessionKey, target.sessionKey);
				assert.equal(since, 0);
				streamListener = listener;
				return () => {
					streamListener = undefined;
				};
			},
			subscribeTerminal: unused,
		}),
		dispose() {},
	};
	const client = new HostClient(
		sessionScoped ? new SessionScopedTransport(transport) : transport,
	);
	const runConfig = new ChatRunConfigStore(client, () => null);
	const queue = new HostChatQueueStore(client);
	const toasts = new WebAppToasts();
	const composer = new WebComposerController({
		client,
		runConfig,
		queue,
		toasts,
		chatSessions: () =>
			setupOptions?.running
				? [
						{
							sessionKey: target.sessionKey,
							projectId: target.projectId,
							prepared: true,
							initialized: true,
							activeTurn: true,
							snapshot: {
								state: "running",
								connectionKey: "local",
								projectPath: "/tmp/p",
								model: null,
								thinkingLevel: null,
								lastError: null,
							},
						},
					]
				: [],
		retryDelaysMs: setupOptions?.retryDelaysMs ?? [0, 0],
	});
	t.after(() => {
		composer.dispose();
		runConfig.close();
		queue.dispose();
		toasts.dispose();
	});
	composer.setTarget(target);
	await runConfig.open(target);
	assert.ok(streamListener);
	assert.ok(!calls.some(({ method }) => method === "session.sync"));
	calls.length = 0;
	return {
		composer,
		calls,
		runConfig,
		emit(message: SessionStreamMessage) {
			streamListener?.(message);
		},
		emitEventBatch: eventListener,
		setSyncResult(result: SessionSyncResult | Promise<SessionSyncResult>) {
			syncResult = result;
		},
	};
}

function peerConfig(version: number): RunConfig {
	const desired = {
		model: { provider: "peer-provider", id: "peer-model" },
		thinking: "high",
		sendMode: "follow_up",
		version,
	} satisfies RunConfig["desired"];
	return { desired, applied: desired, pending: false, error: null };
}

test("peer run config arrives on the session subscription without polling or applying duplicate patches", async (t) => {
	const { calls, emit, emitEventBatch, runConfig } = await setup(
		t,
		false,
		undefined,
		true,
	);
	const patch = {
		type: "session.patch",
		sessionKey: target.sessionKey,
		version: 2,
		kind: "run_config",
		body: peerConfig(1),
	} as const;
	emit({ ...patch, version: 1, kind: "queue", body: {} });
	emit(patch);
	assert.equal(runConfig.state()?.model?.id, "peer-model");
	assert.equal(runConfig.state()?.thinkingLevel, "high");
	assert.equal(runConfig.sendMode(), "follow_up");
	const state = runConfig.state();
	emitEventBatch?.({ type: "events", events: [], sessionPatches: [patch] });
	emit(patch);
	assert.equal(runConfig.state(), state);
	assert.deepEqual(calls, []);
	runConfig.close();
	emit({ ...patch, version: 3 });
	assert.equal(runConfig.state(), null);
});

test("a truncated patch and concurrent gap cause one one-shot sync and apply its snapshot", async (t) => {
	const { calls, emit, runConfig, setSyncResult } = await setup(t);
	setSyncResult({
		type: "session.snapshot",
		snapshot: {
			sessionKey: target.sessionKey,
			version: 4,
			state: { run_config: peerConfig(2) },
		},
	});
	emit({
		type: "session.patch",
		sessionKey: target.sessionKey,
		version: 1,
		kind: "run_config",
		truncated: true,
		body: null,
	});
	emit({
		type: "session.patch",
		sessionKey: target.sessionKey,
		version: 3,
		kind: "queue",
		body: {},
	});
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(runConfig.state()?.model?.id, "peer-model");
	assert.deepEqual(calls, [
		{
			method: "session.sync",
			params: { sessionKey: target.sessionKey, since: 0 },
		},
	]);
});

test("a failed sync on a version gap does not interrupt later live patches", async (t) => {
	const { calls, emit, runConfig } = await setup(t);
	emit({
		type: "session.patch",
		sessionKey: target.sessionKey,
		version: 3,
		kind: "queue",
		body: {},
	});
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(runConfig.state()?.model, null);
	emit({
		type: "session.patch",
		sessionKey: target.sessionKey,
		version: 4,
		kind: "run_config",
		body: peerConfig(1),
	});
	assert.equal(runConfig.state()?.model?.id, "peer-model");
	assert.deepEqual(calls, [
		{
			method: "session.sync",
			params: { sessionKey: target.sessionKey, since: 0 },
		},
	]);
});

test("a gap during sync is recovered if the first reply does not cover it", async (t) => {
	const { calls, emit, runConfig, setSyncResult } = await setup(t);
	const first = Promise.withResolvers<SessionSyncResult>();
	setSyncResult(first.promise);
	const sessionKey = target.sessionKey;
	const queuePatch = {
		type: "session.patch",
		sessionKey,
		kind: "queue",
		body: {},
	} as const;
	emit({ ...queuePatch, version: 2 });
	emit({ ...queuePatch, version: 4 });
	setSyncResult({
		type: "session.patch",
		patches: [
			{ ...queuePatch, version: 2 },
			{ sessionKey, version: 3, kind: "run_config", body: peerConfig(1) },
			{ ...queuePatch, version: 4 },
		],
	});
	first.resolve({
		type: "session.patch",
		patches: [{ ...queuePatch, version: 2 }],
	});
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(runConfig.state()?.model?.id, "peer-model");
	assert.deepEqual(calls, [
		{ method: "session.sync", params: { sessionKey, since: 0 } },
		{ method: "session.sync", params: { sessionKey, since: 2 } },
	]);
});

test("the React composer writes send mode to the Host and sends the prompt without applying Pi config", async (t) => {
	const { composer, calls } = await setup(t);
	composer.setSendMode("follow_up");
	assert.equal(composer.state().sendMode, "follow_up");
	assert.deepEqual(calls[0], {
		method: "chat.runConfig.set",
		params: {
			sessionKey: target.sessionKey,
			partial: { sendMode: "follow_up" },
		},
	});
	composer.setValue("hello");
	await composer.send();
	assert.equal(composer.state().value, "");
	assert.equal(composer.state().status, null);
	assert.deepEqual(
		calls
			.filter(({ method }) => ["chat.start", "chat.rpc"].includes(method))
			.map(({ method }) => method),
		["chat.start", "chat.rpc"],
	);
	const prompt = calls.find(({ method }) => method === "chat.rpc")?.params as {
		command: { type: string; message: string };
		clientRequestId: string;
	};
	assert.equal(prompt.command.type, "prompt");
	assert.equal(prompt.command.message, "hello");
	assert.ok(prompt.clientRequestId);
});

test("an empty React composer does not start the Host chat", async (t) => {
	const { composer, calls } = await setup(t);
	await composer.send();
	assert.deepEqual(calls, []);
});

test("a Host start error restores the React composer draft without sending a prompt", async (t) => {
	const { composer, calls } = await setup(t, true);
	composer.setValue("retry me");
	await composer.send();
	assert.deepEqual(
		calls.map(({ method }) => method),
		["chat.start"],
	);
	assert.equal(composer.state().value, "retry me");
	assert.equal(composer.state().status, "Host could not start chat");
});

test("React restores a refused prompt but not one with an unknown outcome", async (t) => {
	const check = async (code: "conflict" | "outcome_unknown", value: string) => {
		const { composer, calls } = await setup(
			t,
			false,
			new HostApiError(code, "prompt refused"),
		);
		composer.setValue("retry me");
		await composer.send();
		assert.equal(composer.state().value, value);
		assert.equal(
			composer.state().status,
			code === "conflict"
				? "prompt refused"
				: translate("chat.promptOutcomeUnknown"),
		);
		assert.equal(calls.filter(({ method }) => method === "chat.rpc").length, 1);
	};
	await Promise.all([
		check("conflict", "retry me"),
		check("outcome_unknown", ""),
	]);
});

test("React composer retries a lost HTTP reply with the same clientRequestId", async (t) => {
	let attempts = 0;
	const { composer, calls } = await setup(t, false, () => {
		attempts += 1;
		return attempts === 1 ? new TypeError("Failed to fetch") : undefined;
	});
	composer.setValue("hello after drop");
	await composer.send();
	assert.equal(composer.state().value, "");
	assert.equal(composer.state().status, null);
	const rpcCalls = calls.filter(({ method }) => method === "chat.rpc");
	assert.equal(rpcCalls.length, 2);
	const first = rpcCalls[0].params as { clientRequestId: string };
	const second = rpcCalls[1].params as { clientRequestId: string };
	assert.ok(first.clientRequestId);
	assert.equal(second.clientRequestId, first.clientRequestId);
});

test("disposing the React workspace cancels a send waiting in retry backoff", async (t) => {
	const { composer, calls } = await setup(
		t,
		false,
		() => new TypeError("Failed to fetch"),
		false,
		{ retryDelaysMs: [250] },
	);
	composer.setValue("pending at unmount");
	const sending = composer.send();
	await new Promise<void>((resolve) => setImmediate(resolve));
	assert.equal(calls.filter(({ method }) => method === "chat.rpc").length, 1);
	assert.equal(composer.state().sending, true);

	composer.dispose();
	await sending;
	assert.equal(calls.filter(({ method }) => method === "chat.rpc").length, 1);
	assert.equal(composer.state().status, null);
});

test("React composer ends an exhausted send without offering a replay", async (t) => {
	let attempts = 0;
	const { composer, calls } = await setup(t, false, () => {
		attempts += 1;
		return attempts <= 3
			? new HostApiError("timeout", "Host request timed out: chat.rpc", true)
			: undefined;
	});
	composer.setValue("survive outage");
	await composer.send();
	assert.equal(composer.state().value, "");
	assert.equal(composer.state().status, translate("chat.promptOutcomeUnknown"));
	assert.equal(composer.state().sending, false);
	assert.equal("retrySend" in composer, false);

	const requestIds = () =>
		calls
			.filter(({ method }) => method === "chat.rpc")
			.map(
				({ params }) => (params as { clientRequestId: string }).clientRequestId,
			);
	const [exhaustedId] = requestIds();
	assert.ok(exhaustedId);
	assert.deepEqual(requestIds(), [exhaustedId, exhaustedId, exhaustedId]);

	composer.dismissStatus();
	await composer.send();
	assert.equal(requestIds().length, 3);

	composer.setValue("new submission");
	await composer.send();
	const newId = requestIds()[3];
	assert.ok(newId);
	assert.notEqual(newId, exhaustedId);
});

test("React composer restores the draft and stops when an automatic retry is definitively rejected", async (t) => {
	let attempts = 0;
	const { composer, calls } = await setup(t, false, () => {
		attempts += 1;
		return attempts === 1
			? new TypeError("Failed to fetch")
			: new HostApiError("conflict", "session busy");
	});
	composer.setValue("rejected on retry");
	await composer.send();
	assert.equal(composer.state().value, "rejected on retry");
	assert.equal(composer.state().status, "session busy");
	assert.equal(calls.filter(({ method }) => method === "chat.rpc").length, 2);
});

test("React composer retries a queued send with the same clientRequestId after a lost HTTP reply", async (t) => {
	let attempts = 0;
	const { composer, calls } = await setup(t, false, undefined, false, {
		running: true,
		enqueueError: () => {
			attempts += 1;
			return attempts === 1 ? new TypeError("Failed to fetch") : undefined;
		},
	});
	composer.setValue("queued follow up");
	await composer.send();
	assert.equal(composer.state().value, "");
	assert.equal(composer.state().status, null);
	const enqueueCalls = calls.filter(
		({ method }) => method === "chat.queue.enqueue",
	);
	assert.equal(enqueueCalls.length, 2);
	const first = enqueueCalls[0].params as { clientRequestId: string };
	const second = enqueueCalls[1].params as { clientRequestId: string };
	assert.ok(first.clientRequestId);
	assert.equal(second.clientRequestId, first.clientRequestId);
});

async function flushMicrotasks(turns = 12): Promise<void> {
	for (let i = 0; i < turns; i += 1) {
		// oxlint-disable-next-line no-await-in-loop -- Drain nested Promise chains deterministically.
		await new Promise<void>((resolve) => setImmediate(resolve));
	}
}

function createWorkspaceHarness(
	t: TestContext,
	options?: {
		delayModels?: Promise<void>;
	},
) {
	const project: Project = {
		id: "proj-1",
		name: "pilo",
		path: "/tmp/pilo",
		connection: { id: "local", kind: "local", name: "Local" },
		createdAtMs: 1,
		isDefaultWorkspace: false,
	};
	const sonnet: PiModel = {
		provider: "anthropic",
		id: "claude-sonnet-4-5",
		name: "Claude Sonnet 4.5",
		reasoning: true,
		contextWindow: 200_000,
		defaultThinkingLevel: "medium",
		thinkingLevels: ["off", "low", "medium", "high"],
		scopeOrder: 0,
		scopeThinkingLevel: "medium",
	};
	const cachedModels: ProjectPiModels = {
		projectId: project.id,
		models: [sonnet],
		commands: [],
		defaultModel: sonnet,
		defaultThinkingLevel: "medium",
		refreshedAtMs: 10,
	};
	const scope: ProjectModelScope = {
		projectId: project.id,
		models: null,
		updatedAtMs: 10,
	};
	const sessionPath = "/tmp/pilo/session-1.jsonl";
	const historyResult: SessionHistoryResult = {
		history: {
			sessionId: "pi-session-1",
			sessionPath,
			cwd: project.path,
			createdAtMs: 1,
			name: "Saved Session",
			model: { provider: sonnet.provider, id: sonnet.id },
			thinkingLevel: "high",
			headerMissing: false,
			events: [],
			stats: {
				tokens: { input: 30_000, output: 10_000, cacheRead: 0, cacheWrite: 0 },
				cost: 0.12,
				contextTokens: 40_000,
			},
		},
		fileSize: 1024,
		fileMtimeNs: "100",
		totalMessages: 0,
		startMessage: 0,
		messageIndex: [],
	};

	const calls: string[] = [];
	const eventListeners = new Set<PiloClientEventOptions["onMessage"]>();
	const transport: HostTransport = {
		async call<T>(method: string): Promise<T> {
			calls.push(method);
			switch (method) {
				case "host.bootstrap":
					return {
						projects: [project],
						chatSessions: [],
						latestSequence: 1,
						preferences: { revision: 1, values: {} },
					} as unknown as T;
				case "theme.get":
					return { revision: 1, mode: "system", themeFamily: "lody" } as T;
				case "session.readStates":
					return [] as T;
				case "session.list":
					return [
						{
							projectId: project.id,
							sessionPath,
							piSessionId: "pi-session-1",
							createdAtMs: 1,
							updatedAtMs: 2,
							fileSize: 1024,
							fileMtimeNs: "100",
						},
					] as T;
				case "session.draft.create":
					return {
						sessionKey: chatSessionKey(project.id, "draft-session-1"),
					} as T;
				case "models.get":
					if (options?.delayModels) await options.delayModels;
					return cachedModels as T;
				case "models.scope.get":
					return scope as T;
				case "chat.runConfig.get":
					return {
						desired: {
							model: null,
							thinking: null,
							sendMode: "steer",
							version: 0,
						},
						applied: {
							model: null,
							thinking: null,
							sendMode: "steer",
							version: 0,
						},
						pending: false,
						error: null,
					} satisfies RunConfig as T;
				case "chat.state":
					return null as T;
				case "session.history":
					return historyResult as T;
				case "project.list":
					return [{ ...project }] as T;
				default:
					throw new Error(`Unexpected call: ${method}`);
			}
		},
		upload: unused,
		download: unused,
		events: () => ({
			subscribeEvents(opts) {
				eventListeners.add(opts.onMessage);
				opts.onStatus(true);
				return () => {
					eventListeners.delete(opts.onMessage);
				};
			},
			subscribeSession() {
				return () => undefined;
			},
			subscribeTerminal: unused,
		}),
		dispose() {},
	};

	const client = new HostClient(transport);
	const chat = new ChatTranscriptStore(client, conversationContext());
	const store = new AppStore(client, chat);
	const catalog = new ModelCatalogStore(client);
	const runConfig = new ChatRunConfigStore(client, catalog.state);
	const disposeLifecycle = attachWebWorkspaceLifecycle({
		store,
		chat,
		catalog,
		runConfig,
	});

	t.after(() => {
		disposeLifecycle();
		runConfig.close();
		catalog.close();
		chat.close();
		store.stop();
		client.dispose();
	});

	return {
		project,
		sonnet,
		sessionPath,
		calls,
		store,
		chat,
		catalog,
		runConfig,
		emitConfigurationChanged() {
			for (const listener of eventListeners) {
				listener({
					type: "events",
					events: [{ type: "configuration_changed", sequence: 2 }],
				});
			}
		},
	};
}

test("web workspace lifecycle selects the active project on startup and resolves default model and context usage", async (t) => {
	const { sonnet, store, catalog, runConfig, calls, emitConfigurationChanged } =
		createWorkspaceHarness(t);

	await store.start();
	await flushMicrotasks();

	assert.equal(store.state().navigation.projectId, "proj-1");
	assert.equal(catalog.state()?.loaded, true);
	assert.equal(catalog.state()?.refreshing, false);
	assert.equal(runConfig.state()?.ready, true);
	assert.equal(runConfig.state()?.model?.id, sonnet.id);
	assert.equal(runConfig.state()?.model?.contextWindow, sonnet.contextWindow);
	assert.equal(runConfig.state()?.thinkingLevel, "medium");

	const context = getComposerContextUsage(
		runConfig.state()?.session ?? null,
		runConfig.state()?.model?.contextWindow,
	);
	assert.equal(context.contextWindow, 200_000);
	assert.equal(context.contextPercent, 0);

	// Reloading the project list must not reopen or reset the loaded catalog.
	const modelGetsBefore = calls.filter((m) => m === "models.get").length;
	emitConfigurationChanged();
	await flushMicrotasks();
	assert.equal(calls.filter((m) => m === "models.get").length, modelGetsBefore);
	assert.equal(catalog.state()?.loaded, true);
});

test("web workspace lifecycle enriches saved session model with contextWindow once catalog arrives", async (t) => {
	const releaseModels = Promise.withResolvers<void>();
	const { project, sonnet, sessionPath, store, runConfig } =
		createWorkspaceHarness(t, { delayModels: releaseModels.promise });

	await store.start();
	await flushMicrotasks();
	await store.loadSessions(project.id, false);
	store.selectSession(project.id, sessionPath);
	await flushMicrotasks();

	// History metadata arrived before the catalog finished loading: stub model lacks contextWindow.
	assert.equal(runConfig.state()?.model?.id, sonnet.id);
	assert.equal(runConfig.state()?.model?.contextWindow, undefined);
	assert.equal(runConfig.state()?.session?.contextTokens, 40_000);

	// Once the catalog resolves, followRunConfig enriches the saved model and context usage computes.
	releaseModels.resolve();
	await flushMicrotasks();

	assert.equal(runConfig.state()?.model?.name, sonnet.name);
	assert.equal(runConfig.state()?.model?.contextWindow, 200_000);
	const context = getComposerContextUsage(
		runConfig.state()?.session ?? null,
		runConfig.state()?.model?.contextWindow,
	);
	assert.equal(context.contextTokens, 40_000);
	assert.equal(context.contextWindow, 200_000);
	assert.equal(context.contextPercent, 20);
});

test("React composer shows the sent message and live status immediately before Host replies", async (t) => {
	const releaseStart = Promise.withResolvers<void>();
	const releaseRpc = Promise.withResolvers<void>();
	const transport: HostTransport = {
		async call<T>(method: string): Promise<T> {
			switch (method) {
				case "chat.runConfig.get":
					return {
						desired: {
							model: null,
							thinking: null,
							sendMode: "steer",
							version: 0,
						},
						applied: {
							model: null,
							thinking: null,
							sendMode: "steer",
							version: 0,
						},
						pending: false,
						error: null,
					} satisfies RunConfig as T;
				case "chat.start":
					await releaseStart.promise;
					return undefined as T;
				case "chat.rpc":
					await releaseRpc.promise;
					return { response: { disposition: "started" } } as T;
				default:
					throw new Error(`Unexpected call: ${method}`);
			}
		},
		upload: unused,
		download: unused,
		events: () => ({
			subscribeEvents: () => () => undefined,
			subscribeSession: () => () => undefined,
			subscribeTerminal: unused,
		}),
		dispose() {},
	};
	const client = new HostClient(transport);
	const chat = new ChatTranscriptStore(client, conversationContext());
	const runConfig = new ChatRunConfigStore(client, () => null);
	const queue = new HostChatQueueStore(client);
	const toasts = new WebAppToasts();
	const composer = new WebComposerController({
		client,
		runConfig,
		queue,
		toasts,
		transcript: chat,
		chatSessions: () => [],
		retryDelaysMs: [0],
	});
	t.after(() => {
		composer.dispose();
		chat.close();
		runConfig.close();
		queue.dispose();
		toasts.dispose();
	});

	await chat.open(target, true, { freshDraft: true });
	composer.setTarget(target);
	composer.setValue("hello right now");

	const sending = composer.send();
	// Synchronously optimistic before chat.start resolves.
	assert.equal(composer.lastSubmission()?.sessionKey, target.sessionKey);
	assert.equal(composer.running(), true);
	const afterSubmit = chat.state().conversation?.messages ?? [];
	assert.equal(afterSubmit.length, 2);
	assert.equal(afterSubmit[0]?.role, "user");
	assert.equal(afterSubmit[0]?.text, "hello right now");
	assert.equal(afterSubmit[1]?.role, "assistant");
	assert.equal(afterSubmit[1]?.streaming, true);
	assert.equal(afterSubmit[1]?.pendingStatus, "starting");

	releaseStart.resolve();
	await flushMicrotasks(4);
	const afterStart = chat.state().conversation?.messages ?? [];
	assert.equal(afterStart[1]?.role, "assistant");
	assert.equal(afterStart[1]?.pendingStatus, "sending");

	releaseRpc.resolve();
	await sending;
	const afterRpc = chat.state().conversation?.messages ?? [];
	assert.equal(afterRpc.length, 2);
	assert.equal(afterRpc[1]?.role, "assistant");
	assert.equal(afterRpc[1]?.pendingStatus, undefined);
	assert.equal(afterRpc[1]?.streaming, true);
});

test("React composer drops the optimistic message when Host rejects or fails to start", async (t) => {
	const checkFailure = async (mode: "start_fail" | "rejected" | "queued") => {
		const transport: HostTransport = {
			async call<T>(method: string): Promise<T> {
				switch (method) {
					case "chat.runConfig.get":
						return {
							desired: {
								model: null,
								thinking: null,
								sendMode: "steer",
								version: 0,
							},
							applied: {
								model: null,
								thinking: null,
								sendMode: "steer",
								version: 0,
							},
							pending: false,
							error: null,
						} satisfies RunConfig as T;
					case "chat.start":
						if (mode === "start_fail") throw new Error("start failed");
						return undefined as T;
					case "chat.rpc":
						if (mode === "rejected") {
							throw new HostApiError("conflict", "session busy");
						}
						return { response: { disposition: "queued" } } as T;
					default:
						throw new Error(`Unexpected call: ${method}`);
				}
			},
			upload: unused,
			download: unused,
			events: () => ({
				subscribeEvents: () => () => undefined,
				subscribeSession: () => () => undefined,
				subscribeTerminal: unused,
			}),
			dispose() {},
		};
		const client = new HostClient(transport);
		const chat = new ChatTranscriptStore(client, conversationContext());
		const runConfig = new ChatRunConfigStore(client, () => null);
		const queue = new HostChatQueueStore(client);
		const toasts = new WebAppToasts();
		const composer = new WebComposerController({
			client,
			runConfig,
			queue,
			toasts,
			transcript: chat,
			chatSessions: () => [],
			retryDelaysMs: [0],
		});
		t.after(() => {
			composer.dispose();
			chat.close();
			runConfig.close();
			queue.dispose();
			toasts.dispose();
		});

		await chat.open(target, true, { freshDraft: true });
		composer.setTarget(target);
		composer.setValue(`msg-${mode}`);
		await composer.send();

		assert.deepEqual(chat.state().conversation?.messages ?? [], []);
		assert.equal(composer.running(), false);
		assert.equal(
			composer.state().value,
			mode === "queued" ? "" : `msg-${mode}`,
		);
	};

	await Promise.all([
		checkFailure("start_fail"),
		checkFailure("rejected"),
		checkFailure("queued"),
	]);
});

test("toggling temporary chat in WebUI keeps transcript and runConfig ready without flashing loading", async (t) => {
	const project: Project = {
		id: "proj-1",
		name: "pilo",
		path: "/tmp/pilo",
		connection: { id: "local", kind: "local", name: "Local" },
		createdAtMs: 1,
		isDefaultWorkspace: false,
	};
	const sonnet: PiModel = {
		provider: "anthropic",
		id: "claude-sonnet-4-5",
		name: "Claude Sonnet 4.5",
		reasoning: true,
		contextWindow: 200_000,
		defaultThinkingLevel: "medium",
		thinkingLevels: ["off", "low", "medium", "high"],
		scopeOrder: 0,
		scopeThinkingLevel: "medium",
	};
	let draftSeq = 0;
	const channelFloor = 37;
	const pendingChatStates: Array<() => void> = [];
	const transport: HostTransport = {
		async call<T>(method: string, params: unknown): Promise<T> {
			switch (method) {
				case "host.bootstrap":
					return {
						projects: [project],
						chatSessions: [],
						latestSequence: 1,
						preferences: { revision: 1, values: {} },
					} as unknown as T;
				case "theme.get":
					return { revision: 1, mode: "system", themeFamily: "lody" } as T;
				case "session.readStates":
					return [] as T;
				case "session.draft.create": {
					draftSeq += 1;
					const { temporary } = params as { temporary: boolean };
					const id = temporary
						? `temporary-session-${draftSeq}`
						: `draft-session-${draftSeq}`;
					return { sessionKey: chatSessionKey(project.id, id) } as T;
				}
				case "models.get":
					return {
						projectId: project.id,
						models: [sonnet],
						commands: [],
						defaultModel: sonnet,
						defaultThinkingLevel: "medium",
						refreshedAtMs: 10,
					} satisfies ProjectPiModels as T;
				case "models.scope.get":
					return {
						projectId: project.id,
						models: null,
						updatedAtMs: 10,
					} satisfies ProjectModelScope as T;
				case "chat.runConfig.get":
					return {
						desired: {
							model: null,
							thinking: null,
							sendMode: "steer",
							version: 0,
						},
						applied: {
							model: null,
							thinking: null,
							sendMode: "steer",
							version: 0,
						},
						pending: false,
						error: null,
					} satisfies RunConfig as T;
				case "chat.state":
					await new Promise<void>((resolve) => {
						pendingChatStates.push(resolve);
					});
					return null as T;
				case "session.sync": {
					const { sessionKey } = params as { sessionKey: string };
					return {
						type: "session.snapshot",
						snapshot: {
							sessionKey,
							version: channelFloor,
							state: {},
						},
					} satisfies SessionSyncResult as T;
				}
				case "chat.stop":
					return undefined as T;
				default:
					throw new Error(`Unexpected call: ${method}`);
			}
		},
		upload: unused,
		download: unused,
		events: () => ({
			subscribeEvents(opts) {
				opts.onStatus(true);
				return () => undefined;
			},
			subscribeSession(sessionKey, _since, listener) {
				// Simulate a raised SessionChannels.floor pushing an empty snapshot on subscribe.
				queueMicrotask(() => {
					listener({
						type: "session.snapshot",
						sessionKey,
						version: channelFloor,
						state: {},
					});
				});
				return () => undefined;
			},
			subscribeTerminal: unused,
		}),
		dispose() {},
	};

	const client = new HostClient(transport);
	const chat = new ChatTranscriptStore(client, conversationContext());
	const store = new AppStore(client, chat);
	const transcripts = createTranscriptSubscriptions(client, chat);
	const catalog = new ModelCatalogStore(client);
	const runConfig = new ChatRunConfigStore(client, catalog.state);
	const disposeLifecycle = attachWebWorkspaceLifecycle({
		store,
		chat,
		catalog,
		runConfig,
		transcripts,
		client,
	});
	t.after(() => {
		disposeLifecycle();
		transcripts.dispose();
		runConfig.close();
		catalog.close();
		chat.close();
		store.stop();
		client.dispose();
	});

	await store.start();
	while (pendingChatStates.length > 0) pendingChatStates.shift()?.();
	await flushMicrotasks();

	const transcriptStatuses: string[] = [];
	const runConfigReadyStates: Array<boolean | undefined> = [];
	let stopWatch: (() => void) | undefined;
	createScope((stop) => {
		stopWatch = stop;
		effect(() => {
			transcriptStatuses.push(chat.state().status);
		});
		effect(() => {
			runConfigReadyStates.push(runConfig.state()?.ready);
		});
	});
	t.after(() => stopWatch?.());

	// Toggle temporary chat ON, then OFF while chat.state RPCs are still in flight.
	await store.selectTemporary(project.id);
	await flushMicrotasks();
	await store.selectProject(project.id, { focusComposer: true });
	await flushMicrotasks();
	while (pendingChatStates.length > 0) pendingChatStates.shift()?.();
	await flushMicrotasks();

	assert.ok(transcriptStatuses.length > 0);
	assert.ok(
		transcriptStatuses.every((status) => status === "ready"),
		`expected transcript status to stay ready, got: ${JSON.stringify(transcriptStatuses)}`,
	);
	assert.ok(
		runConfigReadyStates.every((ready) => ready === true),
		`expected runConfig.ready to stay true, got: ${JSON.stringify(runConfigReadyStates)}`,
	);
	assert.equal(runConfig.state()?.model?.id, sonnet.id);
});
