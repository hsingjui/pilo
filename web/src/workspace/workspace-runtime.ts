import type { HostClient } from "@shared/api/host-client";
import type { HostTransportConnectionState } from "@shared/api/host-transport";
import { userErrorMessage } from "@shared/app-error";
import { isAutoTitleFailedNotifyEvent } from "@shared/chat/extension-notifications";

import { createComposerAssistance } from "../../../app/composer/composer-assistance";
import { initializeI18n, t } from "../../../app/state/i18n";
import {
	conversationContext,
	indexedChatSessionId,
	openChatTarget,
} from "../../../app/state/open-chat";
import { SessionForker } from "../../../app/state/session-fork";
import { isExternalTurnOpen } from "../../../app/state/app-state";
import { AppStore } from "../../../app/state/app-store";
import { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { ModelCatalogStore } from "../../../app/state/model-catalog";
import { TerminalStore } from "../../../app/state/terminal-store";
import { WorkspaceStore } from "../../../app/state/workspace-store";
import { createTranscriptSubscriptions } from "../remote/transcript-subscriptions";
import { WebComposerController } from "../composer/web-composer-controller";
import {
	type Accessor,
	createScope,
	effect,
	signal,
	untracked,
} from "../reactive";
import { HostChatQueueStore } from "../remote/host-chat-queue";
import { createWebHostClient } from "../remote/transport";
import { WebExtensionUiStore } from "../remote/web-extension-ui";
import { WebAppToasts } from "../shell/toast-store";
import { selectDefaultWebProject } from "./default-project";
import { attachWebWorkspaceLifecycle } from "./workspace-lifecycle";

const ACTIVE_PROJECT_STORAGE_PREFIX = "pilo.web.activeProjectId:";
const LEGACY_ACTIVE_PROJECT_PREFIX = "pilo.nsh.remote.active-project.v1:";

function readSavedActiveProjectId(hostId?: string): string | null {
	if (!hostId || typeof window === "undefined") return null;
	try {
		const raw =
			window.sessionStorage.getItem(
				`${ACTIVE_PROJECT_STORAGE_PREFIX}${hostId}`,
			) ??
			window.sessionStorage.getItem(`${LEGACY_ACTIVE_PROJECT_PREFIX}${hostId}`);
		const trimmed = raw?.trim();
		return trimmed || null;
	} catch {
		return null;
	}
}

function writeSavedActiveProjectId(
	hostId: string | undefined,
	projectId: string,
): void {
	if (!hostId || !projectId || typeof window === "undefined") return;
	try {
		window.sessionStorage.setItem(
			`${ACTIVE_PROJECT_STORAGE_PREFIX}${hostId}`,
			projectId,
		);
	} catch {
		// Ignore sessionStorage failures.
	}
}

export type WebRecoveryState = "idle" | "reconnecting" | "recovered";

export interface WorkspaceRuntime {
	id: number;
	client: HostClient;
	store: AppStore;
	chat: ChatTranscriptStore;
	catalog: ModelCatalogStore;
	runConfig: ChatRunConfigStore;
	queue: HostChatQueueStore;
	composer: WebComposerController;
	extensionUi: WebExtensionUiStore;
	forker: SessionForker;
	workspace: WorkspaceStore;
	terminals: TerminalStore;
	toasts: WebAppToasts;
	connectionState: Accessor<HostTransportConnectionState>;
	recoveryState: Accessor<WebRecoveryState>;
	enhanceEnabled: Accessor<boolean>;
	predictionUnavailable: Accessor<boolean>;
	pendingCompactBySession: Accessor<Record<string, { instructions?: string }>>;
	compactingSessions: Accessor<ReadonlySet<string>>;
	compactContext: (instructions?: string) => Promise<void>;
	cancelPendingCompact: (sessionKey: string) => void;
	setAssistanceBlocked: (blocked: boolean) => void;
	reconnect: () => void;
	dispose: () => void;
}

let runtimeSequence = 0;

export function createWorkspaceRuntime(
	token: string,
	onAuthExpired: () => void,
): WorkspaceRuntime {
	initializeI18n();
	const id = ++runtimeSequence;
	const {
		transport,
		client,
		connectionState,
		hostId,
		disposeConnectionListeners,
	} = createWebHostClient(token, onAuthExpired);
	const chat = new ChatTranscriptStore(client, conversationContext());
	const store = new AppStore(client, chat);
	const transcripts = createTranscriptSubscriptions(client, chat);
	const catalog = new ModelCatalogStore(client);
	const runConfig = new ChatRunConfigStore(
		client,
		catalog.state,
		() => store.state().preferences?.values.defaultThinkingLevel ?? null,
	);
	const toasts = new WebAppToasts();
	const workspace = new WorkspaceStore();
	const terminals = new TerminalStore(client);
	const queue = new HostChatQueueStore(client);
	const extensionUi = new WebExtensionUiStore(client, toasts, {
		showPluginNotifications: () =>
			store.state().preferences?.values.showPluginNotifications ?? false,
	});

	const recoveryState = signal<WebRecoveryState>("idle");
	const enhanceEnabled = signal(false);
	const predictionUnavailable = signal(false);
	const assistanceBlocked = signal(false);
	const pendingCompactBySession = signal<
		Record<string, { instructions?: string }>
	>({});
	const compactingSessions = signal<ReadonlySet<string>>(new Set());

	const disposeScope = attachWebWorkspaceLifecycle({
		store,
		chat,
		catalog,
		runConfig,
		transcripts,
		client,
		toasts,
		initialProjectId: () => readSavedActiveProjectId(hostId()),
		onActiveProjectChange: (projectId) =>
			writeSavedActiveProjectId(hostId(), projectId),
		isConnected: () => connectionState() === "connected",
	});

	const cancelPendingCompact = (sessionKey: string) => {
		pendingCompactBySession.update((current) => {
			if (!Object.prototype.hasOwnProperty.call(current, sessionKey)) {
				return current;
			}
			const next = { ...current };
			delete next[sessionKey];
			return next;
		});
	};

	const runCompactNow = async (
		target: {
			sessionKey: string;
			projectId: string;
			sessionPath?: string | null;
		},
		instructions?: string,
	) => {
		if (compactingSessions().has(target.sessionKey)) return;
		compactingSessions.update((prev) => {
			const next = new Set(prev);
			next.add(target.sessionKey);
			return next;
		});
		try {
			await client.startChat({
				sessionKey: target.sessionKey,
				projectId: target.projectId,
				sessionPath: target.sessionPath ?? undefined,
			});
			const command: Record<string, unknown> = {
				type: "compact",
				...(instructions ? { customInstructions: instructions } : {}),
			};
			if (client.hasMethod("chat.rpc")) {
				const reply = await client.sendChatRpc(target.sessionKey, command);
				const raw = reply?.response;
				if (
					raw &&
					typeof raw === "object" &&
					(raw as { success?: unknown }).success === false
				) {
					const err = (raw as { error?: unknown }).error;
					throw new Error(typeof err === "string" ? err : "Compaction failed");
				}
			} else {
				await client.sendChatCommand(target.sessionKey, command);
			}
			void runConfig.refresh();
			toasts.show({ variant: "info", title: t("chat.compactSuccess") });
		} catch (error) {
			toasts.show({
				variant: "error",
				title: t("chat.compactFailed"),
				description: userErrorMessage(error),
			});
		} finally {
			compactingSessions.update((prev) => {
				if (!prev.has(target.sessionKey)) return prev;
				const next = new Set(prev);
				next.delete(target.sessionKey);
				return next;
			});
		}
	};

	let assistanceDismiss: (() => void) | null = null;
	const compactContext = async (instructions?: string) => {
		const target = openChatTarget(store.state());
		if (!target) return;
		const busy =
			composer.running() ||
			Boolean(
				store
					.state()
					.chatSessions.find((s) => s.sessionKey === target.sessionKey)
					?.compacting,
			) ||
			compactingSessions().has(target.sessionKey);
		if (busy) {
			pendingCompactBySession.update((prev) => ({
				...prev,
				[target.sessionKey]: { instructions },
			}));
			toasts.show({ variant: "info", title: t("chat.compactScheduled") });
			return;
		}
		await runCompactNow(target, instructions);
	};

	const composer = new WebComposerController({
		client,
		queue,
		runConfig,
		toasts,
		chatSessions: () => store.state().chatSessions,
		transcript: chat,
		onNewChat: () => {
			const projectId =
				store.state().navigation.projectId ??
				selectDefaultWebProject(store.state().projects)?.id;
			if (!projectId) return;
			terminals.select(null);
			workspace.selectChat(projectId);
			void store.selectProject(projectId, { focusComposer: true });
		},
		onCompact: (instructions) => compactContext(instructions),
		onSuggestionDismissed: () => assistanceDismiss?.(),
	});

	let hasConnectedOnce = false;
	let recoveredTimer: ReturnType<typeof setTimeout> | undefined;
	let disposeRuntimeScope = () => {};
	createScope((stop) => {
		disposeRuntimeScope = stop;

		effect(() => {
			const state = connectionState();
			clearTimeout(recoveredTimer);
			if (state === "connected") {
				recoveryState.set(hasConnectedOnce ? "recovered" : "idle");
				if (hasConnectedOnce) {
					recoveredTimer = setTimeout(() => recoveryState.set("idle"), 2_500);
				}
				hasConnectedOnce = true;
			} else if (hasConnectedOnce) {
				recoveryState.set("reconnecting");
			}
		});

		const assistance = createComposerAssistance(
			client,
			store,
			() => {
				const appState = store.state();
				const target = composer.target();
				const sessionKey = target?.sessionKey ?? null;
				const currentProject = target
					? (appState.projects.find((p) => p.id === target.projectId) ?? null)
					: null;
				const config = runConfig.state();
				const currentConfig = config?.sessionKey === sessionKey ? config : null;
				const draft = composer.state();
				const transcript = chat.state();
				const activeTarget = openChatTarget(appState);
				const readOnly = Boolean(
					target &&
					isExternalTurnOpen(appState, target.projectId, target.sessionPath),
				);
				return {
					projectId: target?.projectId ?? null,
					connectionId: currentProject?.connection.id ?? "",
					sessionKey,
					sessionId:
						currentConfig?.session?.sessionId ??
						indexedChatSessionId(appState, target),
					draft: draft.value,
					hasAttachments: draft.images.length > 0 || draft.mentions.length > 0,
					connected: connectionState() === "connected",
					active:
						connectionState() === "connected" &&
						!assistanceBlocked() &&
						sessionKey !== null &&
						sessionKey === activeTarget?.sessionKey,
					busy:
						draft.sending ||
						composer.running() ||
						Boolean(transcript.conversation?.active),
					blocked:
						readOnly ||
						Boolean(currentConfig?.headerMissing) ||
						assistanceBlocked(),
					model: currentConfig?.model ?? null,
					loading:
						transcript.sessionKey !== sessionKey ||
						transcript.status !== "ready",
				};
			},
			client.eventStream(),
		);
		assistanceDismiss = assistance.dismiss;

		effect(() => {
			const res = assistance.result();
			const target = composer.target();
			enhanceEnabled.set(assistance.canEnhance());
			predictionUnavailable.set(res?.unavailable === true);
			if (target) {
				untracked(() =>
					composer.setSuggestion(target.sessionKey, res?.text ?? null),
				);
			}
		});

		// Trigger queued compaction as soon as the active run completes.
		effect(() => {
			const pending = pendingCompactBySession();
			const target = openChatTarget(store.state());
			if (!target) return;
			const scheduled = pending[target.sessionKey];
			if (!scheduled) return;
			const running = composer.running();
			const runtimeCompacting = Boolean(
				store
					.state()
					.chatSessions.find((s) => s.sessionKey === target.sessionKey)
					?.compacting,
			);
			if (
				running ||
				runtimeCompacting ||
				compactingSessions().has(target.sessionKey)
			) {
				return;
			}
			untracked(() => {
				cancelPendingCompact(target.sessionKey);
				void runCompactNow(target, scheduled.instructions);
			});
		});
	});

	const forker = new SessionForker(client, {
		target: () => openChatTarget(store.state()),
		messages: () => {
			const s = chat.state();
			return [
				...s.historyPrefix.filter((m) => !m.historyPlaceholder),
				...(s.conversation?.messages ?? []),
			];
		},
		disabled: () => {
			const s = chat.state();
			return (
				connectionState() !== "connected" ||
				s.status !== "ready" ||
				(s.conversation?.messages.some(
					(m) => m.role === "assistant" && m.streaming,
				) ??
					false)
			);
		},
		onForked: (projectId, sessionPath) => {
			store.selectSession(projectId, sessionPath);
			toasts.show({ variant: "info", title: t("chat.forkNewSession") });
		},
	});

	let stopEvents: (() => void) | null = null;
	let disposed = false;
	void client
		.connectEvents({
			onMessage: (message) => {
				if (message.type !== "events") return;
				const active = openChatTarget(store.state());
				for (const event of message.events) {
					extensionUi.receive(
						event,
						active
							? { sessionKey: active.sessionKey, projectId: active.projectId }
							: null,
						(text) => composer.setValue(text),
					);
					if (
						isAutoTitleFailedNotifyEvent(event) &&
						active?.sessionKey === event.sessionKey
					) {
						toasts.show({
							variant: "error",
							title: `${t("settings.automaticNamingFailed")}: ${userErrorMessage(event.message)}`,
						});
					}
				}
			},
			onStatus: () => undefined,
		})
		.then((unsub) => {
			if (disposed) unsub();
			else stopEvents = unsub;
		});

	store.start();

	return {
		id,
		client,
		store,
		chat,
		catalog,
		runConfig,
		queue,
		composer,
		extensionUi,
		forker,
		workspace,
		terminals,
		toasts,
		connectionState,
		recoveryState,
		enhanceEnabled,
		predictionUnavailable,
		pendingCompactBySession,
		compactingSessions,
		compactContext,
		cancelPendingCompact,
		setAssistanceBlocked: (blocked) => assistanceBlocked.set(blocked),
		reconnect: () => {
			transport.reconnectNow();
			store.retry();
		},
		dispose: () => {
			disposed = true;
			clearTimeout(recoveredTimer);
			stopEvents?.();
			disposeRuntimeScope();
			disposeScope();
			disposeConnectionListeners();
			runConfig.close();
			catalog.close();
			chat.close();
			transcripts.dispose();
			extensionUi.dispose();
			composer.dispose();
			queue.dispose();
			terminals.dispose();
			toasts.dispose();
			store.stop();
			client.dispose();
		},
	};
}
