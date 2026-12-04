import {
	cleanup,
	computed,
	effect,
	signal,
	Text,
	token,
	untracked,
	View,
} from "nsh";

import { HostClient } from "@shared/api/host-client";
import type { HostApiMethodName } from "@shared/api/host-methods";
import type { HostHelloMessage } from "@shared/api/host-transport";
import { HELLO_TIMEOUT_MS } from "@shared/api/host-transport-support";
import { userErrorMessage } from "@shared/app-error";
import { AppToasts, showToast } from "../app/shell/app-toasts";
import { t } from "../app/shell/i18n";
import {
	conversationContext,
	endLeftTemporaryChats,
	followOpenSession,
	followRunConfig,
	openChatTarget,
} from "../app/shell/open-chat";
import { followOpenSessionRead } from "../app/shell/read-open-session";
import { SessionForker } from "../app/shell/session-fork";
import { AppStore } from "../app/state/app-store";
import { ChatRunConfigStore } from "../app/state/chat-run-config";
import { ChatTranscriptStore } from "../app/state/chat-transcript-store";
import { createWorkspaceComposer } from "../app/state/chat-workspace";
import { ModelCatalogStore } from "../app/state/model-catalog";
import { Button } from "../app/ui/button";
import { Spinner } from "../app/ui/spinner";
import { ErrorState } from "../app/ui/state-view";
import {
	createWebQueuePersistence,
	RemoteChatQueue,
} from "./remote-chat-queue";
import { ChatExtensionUi } from "../app/chat/chat-extension-ui";
import { webDesktopShell } from "./web-desktop-shell";
import { pollTranscript } from "./transcript-poll";
import { dismissEarlyBootShell } from "./web-early-boot";
import { browserSessionStorage, reloadRemotePage } from "./web-remote-browser";
import {
	canUseWebWorkspace,
	createWebHostTransport,
	type WebRemoteConnectionState,
	type WebRemoteRecoveryState,
} from "./web-host-transport";
import { createWebWorkspaceStorage } from "./web-workspace-storage";

type MobileShellModule = typeof import("./mobile-app-shell");
export type MobileShellLoadState = MobileShellModule | "error" | null;

export interface MobileRemoteWorkspaceProps {
	shellModule: () => MobileShellLoadState;
	token: string;
	onAuthExpired: () => void;
	onSignOut?: () => void;
}

export function MobileRemoteWorkspace(props: MobileRemoteWorkspaceProps) {
	const transport = createWebHostTransport(props.token, props.onAuthExpired);
	const client = new HostClient(transport, { includeBootstrapUiState: true });
	const stream = client.eventStream();
	const hello = signal<HostHelloMessage | null>(null);
	const connectionState = signal<WebRemoteConnectionState>(
		transport.currentState,
	);
	const recoveryState = signal<WebRemoteRecoveryState>("idle");
	let connected = false;
	let recoveredTimer: ReturnType<typeof setTimeout> | undefined;
	const disconnectState = stream.onConnectionState?.((state) => {
		connectionState.set(state);
		clearTimeout(recoveredTimer);
		if (state === "connected") {
			recoveryState.set(connected ? "recovered" : "idle");
			if (connected) {
				recoveredTimer = setTimeout(() => recoveryState.set("idle"), 2_500);
			}
			connected = true;
		} else if (connected) {
			recoveryState.set("reconnecting");
		}
	});
	const hostId = computed(() => hello()?.hostId ?? null);
	const helloTimedOut = signal(false);
	let helloTimer: ReturnType<typeof setTimeout> | undefined;
	const waitForHello = () => {
		clearTimeout(helloTimer);
		helloTimedOut.set(false);
		helloTimer = setTimeout(() => helloTimedOut.set(true), HELLO_TIMEOUT_MS);
	};
	waitForHello();
	const disconnectHello = stream.onHello?.((message) => {
		if (message.hostId) clearTimeout(helloTimer);
		hello.set(message);
	});
	const disconnect = stream.subscribeEvents({
		onStatus: () => {},
		onMessage: () => {},
	});
	cleanup(() => {
		clearTimeout(recoveredTimer);
		clearTimeout(helloTimer);
		disconnectHello?.();
		disconnectState?.();
		disconnect();
		client.dispose();
	});
	const reconnect = () => {
		if (!hostId()) waitForHello();
		transport.reconnectNow();
	};
	return (
		<View class="min-h-0 flex-1">
			{() => {
				const id = hostId();
				if (!id && connectionState() === "connecting" && !helloTimedOut()) {
					return (
						<View class="flex-1 flex-row items-center justify-center gap-2 p-6">
							<Spinner size={16} color={token("muted-foreground")} />
							<Text class="font-sans text-sm text-(length:--pilo-ui-text-sm) text-muted-foreground">
								{() => t("settings.remoteConnecting")}
							</Text>
						</View>
					);
				}
				return id ? (
					<ConnectedWorkspace
						shellModule={props.shellModule}
						client={client}
						hostId={id}
						deviceId={untracked(hello)?.deviceId}
						connectionState={connectionState}
						recoveryState={recoveryState}
						canUseWorkspace={(...methods) =>
							hello() !== null && canUseWebWorkspace(client, ...methods)
						}
						onReconnect={reconnect}
						onSignOut={props.onSignOut}
					/>
				) : (
					(() => {
						dismissEarlyBootShell();
						return (
							<View class="flex-1 items-center justify-center gap-3 p-6">
								<Text class="text-center font-sans text-foreground">
									{() => {
										switch (connectionState()) {
											case "incompatible":
												return t("settings.remoteProtocolIncompatible");
											case "offline":
												return t("settings.remoteOffline");
											case "connecting":
												return t("errors.timeout");
											default:
												return t("settings.remoteReconnecting");
										}
									}}
								</Text>
								{() =>
									connectionState() === "incompatible" ? null : (
										<Button class="min-h-11" onPress={reconnect}>
											<Text>{() => t("common.retry")}</Text>
										</Button>
									)
								}
								<Button
									class="min-h-11"
									variant="ghost"
									onPress={props.onSignOut}
								>
									<Text>{() => t("settings.remoteSignOut")}</Text>
								</Button>
							</View>
						);
					})()
				);
			}}
		</View>
	);
}

function ConnectedWorkspace(props: {
	shellModule: () => MobileShellLoadState;
	client: HostClient;
	hostId: string;
	deviceId?: string;
	connectionState: () => WebRemoteConnectionState;
	recoveryState: () => WebRemoteRecoveryState;
	canUseWorkspace: (...methods: HostApiMethodName[]) => boolean;
	onReconnect: () => void;
	onSignOut?: () => void;
}) {
	const { client, hostId } = props;
	const chat = new ChatTranscriptStore(client, conversationContext());
	const store = new AppStore(client, chat);
	const transcriptPolls = new Map<string, () => void>();
	effect(() => {
		const watched =
			props.connectionState() === "connected" &&
			client.hasMethod("session.sync")
				? new Set(chat.watchedSessions())
				: new Set<string>();
		for (const [key, stop] of transcriptPolls) {
			if (watched.has(key)) continue;
			stop();
			transcriptPolls.delete(key);
		}
		for (const key of watched) {
			if (transcriptPolls.has(key)) continue;
			transcriptPolls.set(
				key,
				pollTranscript(key, (key, waitMs) => chat.pollSession(key, waitMs)),
			);
		}
	});
	const catalog = new ModelCatalogStore(client);
	const runConfig = new ChatRunConfigStore(client, catalog.state);
	const toasts = new AppToasts();
	const tabStorage = browserSessionStorage();
	const queue = new RemoteChatQueue(
		client,
		createWebQueuePersistence(tabStorage, hostId, props.deviceId),
	);
	const extensionUi = new ChatExtensionUi(client, toasts);
	const workspaceStorage =
		tabStorage && createWebWorkspaceStorage(tabStorage, hostId);
	workspaceStorage?.restoreDrafts((target, text) =>
		store.setUnsentDraft(target, text),
	);
	const initialProjectId = workspaceStorage?.readActiveProject();
	const activeProjectId = computed(() => store.state().navigation.projectId);
	effect(() => {
		const projectId = activeProjectId();
		if (projectId) workspaceStorage?.writeActiveProject(projectId);
	});
	const composer = createWorkspaceComposer({
		client,
		hostId,
		shell: webDesktopShell,
		store,
		chat,
		catalog,
		runConfig,
		queue,
		toasts,
		draftTextStorage: workspaceStorage?.draftText,
		extensionUi,
	});

	composer.followBackgroundSessions();
	followOpenSession(store, chat);
	endLeftTemporaryChats(
		store,
		chat,
		(sessionKey, reason) => client.stopChat(sessionKey, reason),
		{
			onLeaving: ({ graceMs, restore, onDismiss }) => {
				const toastId = toasts.show({
					variant: "info",
					title: t("app.temporaryChatLeaving"),
					countdown: (count) => t("app.temporaryChatClearingIn", { count }),
					timeout: graceMs,
					onDismiss,
					action: {
						label: t("app.returnToTemporaryChat"),
						onPress: restore,
					},
				});
				return () => {
					if (toastId) toasts.dismiss(toastId);
				};
			},
		},
	);
	followOpenSessionRead(store);
	followRunConfig(store, runConfig, catalog, chat);

	let alive = true;
	const forkDisabled = () =>
		props.connectionState() !== "connected" ||
		!client.hasMethod("chat.rpc") ||
		chat.state().status !== "ready" ||
		composer.state().sending ||
		composer.running() ||
		composer.readOnly();
	const forker = new SessionForker(client, {
		target: () => openChatTarget(store.state()),
		messages: () => chat.messages(),
		disabled: forkDisabled,
		onForked: (projectId, sessionPath, source) => {
			void store.loadSessions(projectId, false).then(() => {
				if (
					alive &&
					source === openChatTarget(store.state())?.sessionKey &&
					store.state().navigation.projectId === projectId
				) {
					store.selectSession(projectId, sessionPath);
				}
			});
		},
	});
	effect(() => {
		const notice = forker.state().notice;
		if (!notice) return;
		untracked(() => {
			toasts.show({
				variant: notice.kind,
				title: notice.title,
				description: notice.description,
			});
			forker.dismissNotice();
		});
	});

	// The socket takes an independent queue snapshot, including updates older
	// than its replay cursor. Older Hosts still provide only queue events.
	let hasQueueSnapshot = false;
	const disconnectQueueSnapshot = client.eventStream().onHello?.((message) => {
		if (message.hostId !== hostId) return;
		hasQueueSnapshot = message.queueSnapshot !== undefined;
		if (message.queueSnapshot) {
			queue.applySnapshot(message.latestSequence, message.queueSnapshot);
		}
	});
	const liveEvents = client.connectEvents({
		onStatus: () => {},
		onMessage: (message) => {
			if (message.type === "resyncRequired") {
				if (message.queueSnapshot) {
					queue.applySnapshot(message.latestSequence, message.queueSnapshot);
				} else if (!hasQueueSnapshot) {
					queue.reset();
				}
			}
			if (message.type !== "events") return;
			for (const event of message.events) {
				extensionUi.receive(event, composer);
				queue.receive(event);
			}
		},
	});

	cleanup(() => {
		alive = false;
		for (const stop of transcriptPolls.values()) stop();
		extensionUi.dispose();
		disconnectQueueSnapshot?.();
		void liveEvents.then((disconnect) => disconnect());
		store.stop();
	});

	void store.start();

	const renderShell = (MobileAppShell: MobileShellModule["MobileAppShell"]) => (
		<MobileAppShell
			store={store}
			shell={webDesktopShell}
			chat={chat}
			composer={composer}
			initialProjectId={initialProjectId}
			queue={queue}
			extensionUi={extensionUi}
			forker={forker}
			forkDisabled={forkDisabled}
			runConfig={runConfig}
			catalog={catalog}
			searchSessions={client}
			connectionState={props.connectionState}
			recoveryState={props.recoveryState}
			onReconnect={props.onReconnect}
			onSignOut={props.onSignOut}
			workspaceClient={client}
			assistanceClient={client}
			canUseWorkspace={props.canUseWorkspace}
			onPauseCacheKeepAlive={(sessionKey) =>
				void client.pauseCacheKeepAlive(sessionKey).catch((error: unknown) => {
					showToast(toasts, {
						variant: "error",
						title: t("settings.cacheKeepAlivePauseAction"),
						description: userErrorMessage(error),
					});
				})
			}
			onDefaultWorkspaceShown={(connectionId, shown) => {
				void client
					.savePreferences({
						defaultWorkspaceVisibility: { [connectionId]: shown },
					})
					.catch((error: unknown) => {
						console.warn("Failed to save default workspace visibility", error);
					});
			}}
			readProjectImage={(projectId, path) =>
				client.readProjectImage(projectId, path)
			}
			readHistoryImage={(projectId, sessionPath, imageId) =>
				client.readHistoryImage(projectId, sessionPath, imageId)
			}
			toasts={toasts}
		/>
	);
	return () => {
		const loaded = props.shellModule();
		if (loaded === "error") {
			dismissEarlyBootShell();
			return (
				<ErrorState
					class="flex-1"
					title={() => t("common.loadFailed")}
					retryLabel={() => t("common.retry")}
					onRetry={reloadRemotePage}
				/>
			);
		}
		return loaded ? (
			renderShell(loaded.MobileAppShell)
		) : (
			<View class="flex-1 items-center justify-center">
				<Spinner accessibilityLabel={t("common.loading")} />
			</View>
		);
	};
}
