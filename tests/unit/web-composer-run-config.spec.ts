import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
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
import type { PiloClientEventOptions } from "@shared/api/pilo-client";
import { SessionScopedTransport } from "../../app/hosts/session-scoped-transport.ts";
import { t as translate } from "../../app/shell/i18n.ts";
import { ChatRunConfigStore } from "../../app/state/chat-run-config.ts";
import { WebComposerController } from "../../web/src/composer/web-composer-controller.ts";
import { HostChatQueueStore } from "../../web/src/remote/host-chat-queue.ts";
import { WebAppToasts } from "../../web/src/shell/toasts.tsx";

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
		assert.equal(composer.state().canRetry, false);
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
	assert.equal(composer.state().canRetry, false);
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
	assert.equal(composer.state().canRetry, false);
});

test("React composer surfaces retryable failure when retries exhaust and retrySend reuses the same clientRequestId", async (t) => {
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
	assert.equal(composer.state().canRetry, true);

	await composer.retrySend();
	assert.equal(composer.state().value, "");
	assert.equal(composer.state().status, null);
	assert.equal(composer.state().canRetry, false);

	const rpcCalls = calls.filter(({ method }) => method === "chat.rpc");
	assert.equal(rpcCalls.length, 4);
	const ids = new Set(
		rpcCalls.map(
			({ params }) => (params as { clientRequestId: string }).clientRequestId,
		),
	);
	assert.equal(ids.size, 1);
});

test("React composer restores draft when manual retrySend receives a definitive Host rejection", async (t) => {
	let attempts = 0;
	const { composer } = await setup(t, false, () => {
		attempts += 1;
		if (attempts <= 3) return new TypeError("Failed to fetch");
		return new HostApiError("conflict", "session busy");
	});
	composer.setValue("rejected on retry");
	await composer.send();
	assert.equal(composer.state().canRetry, true);
	assert.equal(composer.state().value, "");

	await composer.retrySend();
	assert.equal(composer.state().canRetry, false);
	assert.equal(composer.state().value, "rejected on retry");
	assert.equal(composer.state().status, "session busy");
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
	assert.equal(composer.state().canRetry, false);
	const enqueueCalls = calls.filter(
		({ method }) => method === "chat.queue.enqueue",
	);
	assert.equal(enqueueCalls.length, 2);
	const first = enqueueCalls[0].params as { clientRequestId: string };
	const second = enqueueCalls[1].params as { clientRequestId: string };
	assert.ok(first.clientRequestId);
	assert.equal(second.clientRequestId, first.clientRequestId);
});
