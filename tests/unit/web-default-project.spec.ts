import assert from "node:assert/strict";
import test from "node:test";

import { chatSessionKey } from "@shared/api/chat-session-key";
import { HostClient } from "@shared/api/host-client";
import type { HostTransport } from "@shared/api/host-transport-support";
import type { Connection } from "@shared/api/pi-runtime-types";
import type { Project } from "@shared/api/projects-types";

import { conversationContext } from "../../app/state/open-chat.ts";
import { AppStore } from "../../app/state/app-store.ts";
import { ChatRunConfigStore } from "../../app/state/chat-run-config.ts";
import { ChatTranscriptStore } from "../../app/state/chat-transcript-store.ts";
import { ModelCatalogStore } from "../../app/state/model-catalog.ts";
import { __setLifecycleForTesting } from "../../web/src/reactive/index.ts";
import {
	selectDefaultExpandedProjectId,
	selectDefaultWebProject,
} from "../../web/src/workspace/default-project.ts";
import { attachWebWorkspaceLifecycle } from "../../web/src/workspace/workspace-lifecycle.ts";

function makeConnection(
	id: string,
	type: "local" | "ssh" = "local",
	shownInHome = true,
): Connection {
	return {
		id,
		name: id,
		kind:
			type === "local"
				? { type: "local" }
				: { type: "ssh", host: `${id}.example`, user: "dev", port: 22 },
		shownInHome,
	};
}

function makeProject(
	id: string,
	name: string,
	connection: Connection,
): Project {
	return {
		id,
		name,
		path: `/workspace/${name}`,
		connection,
		metadata: {
			cwd: `/workspace/${name}`,
			gitBranch: null,
			piVersion: "0.0.0",
			refreshedAtMs: 0,
		},
		createdAtMs: 0,
		lastOpenedAtMs: 0,
	};
}

test("selectDefaultWebProject skips default workspaces and respects sidebar group order", () => {
	const local = makeConnection("local", "local");
	const ssh = makeConnection("ssh-1", "ssh");
	const localDefault = makeProject("default-workspace:local", "Default", local);
	const localFirst = makeProject("proj-local-1", "pilo", local);
	const localSecond = makeProject("proj-local-2", "docs", local);
	const sshDefault = makeProject("default-workspace:ssh-1", "Default", ssh);
	const sshFirst = makeProject("proj-ssh-1", "remote-api", ssh);

	// Even if SSH projects appear earlier in the raw array, local group is ordered first.
	assert.equal(
		selectDefaultWebProject([
			sshDefault,
			sshFirst,
			localDefault,
			localFirst,
			localSecond,
		])?.id,
		localFirst.id,
	);

	// When local only has its default workspace, pick the first non-default project in SSH.
	assert.equal(
		selectDefaultWebProject([localDefault, sshDefault, sshFirst])?.id,
		sshFirst.id,
	);

	// When only default workspaces exist, fall back to the first one.
	assert.equal(
		selectDefaultWebProject([sshDefault, localDefault])?.id,
		localDefault.id,
	);

	assert.equal(selectDefaultWebProject([]), null);
});

test("selectDefaultExpandedProjectId expands the first non-default visible project", () => {
	const local = makeConnection("local", "local");
	const ssh = makeConnection("ssh-1", "ssh");
	const localDefault = makeProject("default-workspace:local", "Default", local);
	const localFirst = makeProject("proj-local-1", "pilo", local);
	const localSecond = makeProject("proj-local-2", "docs", local);
	const sshFirst = makeProject("proj-ssh-1", "remote-api", ssh);

	// Default workspace visible alongside regular projects -> expand first regular project.
	assert.equal(
		selectDefaultExpandedProjectId([
			{ projects: [localDefault, localFirst, localSecond] },
			{ projects: [sshFirst] },
		]),
		localFirst.id,
	);

	// Default workspace hidden -> expand first regular project.
	assert.equal(
		selectDefaultExpandedProjectId([
			{ projects: [localFirst, localSecond] },
			{ projects: [sshFirst] },
		]),
		localFirst.id,
	);

	// First group only shows default workspace, next group has a regular project.
	assert.equal(
		selectDefaultExpandedProjectId([
			{ projects: [localDefault] },
			{ projects: [sshFirst] },
		]),
		sshFirst.id,
	);

	// Only default workspace is visible -> fall back to it.
	assert.equal(
		selectDefaultExpandedProjectId([{ projects: [localDefault] }]),
		localDefault.id,
	);

	// No visible projects.
	assert.equal(selectDefaultExpandedProjectId([{ projects: [] }]), null);
});

test("attachWebWorkspaceLifecycle selects the first non-default project on startup", async (t) => {
	const local = makeConnection("local", "local");
	const localDefault = makeProject("default-workspace:local", "Default", local);
	const localFirst = makeProject("proj-local-1", "pilo", local);
	const localSecond = makeProject("proj-local-2", "docs", local);
	const projects = [localDefault, localFirst, localSecond];
	let draftCounter = 0;

	const transport: HostTransport = {
		async call<T>(method: string, params: unknown): Promise<T> {
			switch (method) {
				case "host.bootstrap":
					return {
						projects,
						chatSessions: [],
						latestSequence: 1,
						preferences: {
							revision: 1,
							values: {
								defaultWorkspaceVisibility: { local: true },
							},
						},
						themeSettings: null,
						readStates: [],
					} as T;
				case "theme.get":
					return { revision: 1, mode: "system", themeFamily: "lody" } as T;
				case "session.readStates":
					return [] as T;
				case "session.draft.create": {
					const { projectId } = params as { projectId: string };
					draftCounter += 1;
					return {
						sessionKey: chatSessionKey(
							projectId,
							`draft-session-${draftCounter}`,
						),
					} as T;
				}
				case "models.get":
					return {
						models: [],
						commands: [],
						defaultModel: null,
						defaultThinkingLevel: null,
						scannedAtMs: 1,
					} as T;
				case "models.scope.get":
					return null as T;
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
					} as T;
				case "chat.state":
					return null as T;
				case "project.list":
					return projects as T;
				default:
					throw new Error(`Unexpected call: ${method}`);
			}
		},
		upload() {
			throw new Error("Unexpected upload");
		},
		download() {
			throw new Error("Unexpected download");
		},
		events: () => ({
			subscribeEvents(opts) {
				opts.onStatus(true);
				return () => undefined;
			},
			subscribeSession() {
				return () => undefined;
			},
			subscribeTerminal() {
				throw new Error("Unexpected terminal subscribe");
			},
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

	await store.start();
	await new Promise((resolve) => setTimeout(resolve, 0));

	assert.equal(store.state().navigation.projectId, localFirst.id);
	assert.equal(store.state().navigation.session?.projectId, localFirst.id);
});

test("attachWebWorkspaceLifecycle resyncs the active chat when returning from background while connected", async (t) => {
	let connected = true;
	let resyncCalls = 0;
	const transport: HostTransport = {
		async call<T>(method: string): Promise<T> {
			switch (method) {
				case "host.bootstrap":
					return {
						projects: [],
						chatSessions: [],
						latestSequence: 0,
						uiState: {
							themeSettings: {
								mode: "system",
								family: "default",
								customThemeName: null,
								customThemeCss: null,
								savedCustomThemes: [],
								revision: 1,
							},
							sessionReadStates: [],
						},
					} as T;
				default:
					return null as T;
			}
		},
		upload() {
			throw new Error("Unexpected upload");
		},
		download() {
			throw new Error("Unexpected download");
		},
		events: () => ({
			subscribeEvents(opts) {
				opts.onStatus(true);
				return () => undefined;
			},
			subscribeSession() {
				return () => undefined;
			},
			subscribeTerminal() {
				throw new Error("Unexpected terminal subscribe");
			},
		}),
		dispose() {},
	};

	const client = new HostClient(transport);
	const chat = new ChatTranscriptStore(client, conversationContext());
	chat.resync = async () => {
		resyncCalls += 1;
		return true;
	};
	const store = new AppStore(client, chat);
	const catalog = new ModelCatalogStore(client);
	const runConfig = new ChatRunConfigStore(client, catalog.state);
	__setLifecycleForTesting("active");
	const disposeLifecycle = attachWebWorkspaceLifecycle({
		store,
		chat,
		catalog,
		runConfig,
		isConnected: () => connected,
	});

	t.after(() => {
		__setLifecycleForTesting("active");
		disposeLifecycle();
		runConfig.close();
		catalog.close();
		chat.close();
		store.stop();
		client.dispose();
	});

	__setLifecycleForTesting("background");
	__setLifecycleForTesting("active");
	assert.equal(resyncCalls, 1);

	connected = false;
	__setLifecycleForTesting("background");
	__setLifecycleForTesting("active");
	assert.equal(resyncCalls, 1);
});
