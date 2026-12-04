import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { HostClient } from "@shared/api/host-client";
import type { RunConfig, RunConfigPartial } from "@shared/api/host-methods";
import type { PiloClientEventOptions } from "@shared/api/pilo-client";
import { ChatRunConfigStore } from "../../app/state/chat-run-config.ts";
import { WebComposerController } from "../../web/src/composer/web-composer-controller.ts";
import { HostChatQueueStore } from "../../web/src/remote/host-chat-queue.ts";
import { WebAppToasts } from "../../web/src/shell/toasts.tsx";

const target = { projectId: "p", sessionKey: "s" };
const unused = () => {
	throw new Error("Unexpected call");
};

async function setup(t: TestContext, failStart = false) {
	const calls: { method: string; params: unknown }[] = [];
	const listeners = new Set<PiloClientEventOptions>();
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
	const client = new HostClient({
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
				case "chat.start":
					if (failStart) throw new Error("Host could not start chat");
					break;
				case "chat.rpc": {
					const { command } = params as { command: { id: string } };
					for (const listener of listeners) {
						listener.onMessage({
							type: "events",
							events: [
								{
									type: "rpc_message",
									sequence: 1,
									generation: 1,
									sessionKey: target.sessionKey,
									message: { type: "response", id: command.id, success: true },
								},
							],
						});
					}
					break;
				}
				default:
					throw new Error(`Unexpected call: ${method}`);
			}
			return reply as T;
		},
		upload: unused,
		download: unused,
		events: () => ({
			subscribeEvents(options) {
				listeners.add(options);
				options.onStatus(true);
				return () => {
					listeners.delete(options);
				};
			},
			subscribeTerminal: unused,
		}),
		dispose() {},
	});
	const runConfig = new ChatRunConfigStore(client, () => null);
	const queue = new HostChatQueueStore(client);
	const toasts = new WebAppToasts();
	const composer = new WebComposerController({
		client,
		runConfig,
		queue,
		toasts,
		chatSessions: () => [],
	});
	t.after(() => {
		runConfig.close();
		queue.dispose();
		toasts.dispose();
	});
	composer.setTarget(target);
	await runConfig.open(target);
	calls.length = 0;
	return { composer, calls };
}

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
