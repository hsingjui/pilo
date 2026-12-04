import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
	Archive,
	ArchiveRestore,
	GitFork,
	Loader2,
	Menu,
	Minimize2,
	MoreVertical,
	Pencil,
	Plus,
	Trash2,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { parseChatSessionKey } from "@shared/api/chat-session-key";
import type { HostClient } from "@shared/api/host-client";
import type { SessionIndexEntry } from "@shared/api/sessions-types";

import {
	appLocale,
	initializeI18n,
	isAppLocaleReady,
	t,
} from "../../../app/shell/i18n";
import {
	conversationContext,
	openChatTarget,
} from "../../../app/shell/open-chat";
import { SessionForker } from "../../../app/shell/session-fork";
import { AppStore } from "../../../app/state/app-store";
import { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { ModelCatalogStore } from "../../../app/state/model-catalog";
import { effect } from "../reactive";
import { ChatConversationView } from "../chat/ChatConversationView";
import { ExtensionUiDialog } from "../chat/ExtensionUiDialog";
import { PendingQueuePanel } from "../chat/PendingQueuePanel";
import {
	DeleteSessionDialog,
	RenameSessionDialog,
} from "../chat/SessionDialogs";
import { WebComposerController } from "../composer/web-composer-controller";
import { WorkspaceComposer } from "../composer/WorkspaceComposer";
import { useSignal } from "../reactive/react";
import { HostChatQueueStore } from "../remote/host-chat-queue";
import { createWebHostClient } from "../remote/transport";
import { isDesktopViewport } from "../remote/viewport";
import { WebExtensionUiStore } from "../remote/web-extension-ui";
import { ToastStack, WebAppToasts } from "../shell/toasts";
import { WorkspaceSidebar } from "../sidebar/WorkspaceSidebar";

export interface RemoteWorkspaceProps {
	token: string;
	onAuthExpired: () => void;
	onSignOut: () => void;
}

interface WorkspaceRuntime {
	client: HostClient;
	store: AppStore;
	chat: ChatTranscriptStore;
	catalog: ModelCatalogStore;
	runConfig: ChatRunConfigStore;
	queue: HostChatQueueStore;
	composer: WebComposerController;
	extensionUi: WebExtensionUiStore;
	forker: SessionForker;
	toasts: WebAppToasts;
	reconnect: () => void;
	dispose: () => void;
}

function createWorkspaceRuntime(
	token: string,
	onAuthExpired: () => void,
): WorkspaceRuntime {
	initializeI18n();
	const { transport, client } = createWebHostClient(token, onAuthExpired);
	const chat = new ChatTranscriptStore(client, conversationContext());
	const store = new AppStore(client, chat);
	const transcriptSubscriptions = new Map<string, () => void>();
	const stopWatchingTranscripts = effect(() => {
		const watched = new Set(chat.watchedSessions());
		for (const [key, stop] of transcriptSubscriptions) {
			if (watched.has(key)) continue;
			stop();
			transcriptSubscriptions.delete(key);
		}
		for (const key of watched) {
			if (transcriptSubscriptions.has(key)) continue;
			transcriptSubscriptions.set(
				key,
				client.subscribeSession(key, 0, (message) => {
					if (message.type === "session.patch")
						chat.receiveSessionPatches([message]);
					else if (message.type === "session.snapshot") void chat.resync();
				}),
			);
		}
	});
	const catalog = new ModelCatalogStore(client);
	const runConfig = new ChatRunConfigStore(client, catalog.state);
	const toasts = new WebAppToasts();
	const queue = new HostChatQueueStore(client);
	const extensionUi = new WebExtensionUiStore(client, toasts);

	const composer = new WebComposerController({
		client,
		queue,
		runConfig,
		toasts,
		chatSessions: () => store.state().chatSessions,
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
						event.type === "extension_ui_request" &&
						event.method === "notify" &&
						event.message
					) {
						toasts.show({ variant: "info", title: event.message });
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
		client,
		store,
		chat,
		catalog,
		runConfig,
		queue,
		composer,
		extensionUi,
		forker,
		toasts,
		reconnect: () => {
			transport.reconnectNow();
			store.retry();
		},
		dispose: () => {
			disposed = true;
			stopEvents?.();
			stopWatchingTranscripts();
			for (const stop of transcriptSubscriptions.values()) stop();
			extensionUi.dispose();
			queue.dispose();
			toasts.dispose();
			store.stop();
			client.dispose();
		},
	};
}

export function RemoteWorkspace({
	token,
	onAuthExpired,
	onSignOut,
}: RemoteWorkspaceProps) {
	const [runtime, setRuntime] = useState<WorkspaceRuntime | null>(null);

	useEffect(() => {
		const next = createWorkspaceRuntime(token, onAuthExpired);
		setRuntime(next);
		return () => {
			next.dispose();
		};
	}, [token, onAuthExpired]);

	if (!runtime) {
		return (
			<div className="flex h-dvh w-full items-center justify-center gap-2 bg-background text-sm text-muted-foreground">
				<Loader2 className="h-4 w-4 animate-spin" />
				<span>{t("common.loading")}</span>
			</div>
		);
	}

	return <RemoteWorkspaceView runtime={runtime} onSignOut={onSignOut} />;
}

function RemoteWorkspaceView({
	runtime,
	onSignOut,
}: {
	runtime: WorkspaceRuntime;
	onSignOut: () => void;
}) {
	const {
		client,
		store,
		chat,
		catalog,
		runConfig,
		queue,
		composer,
		extensionUi,
		forker,
		toasts,
	} = runtime;

	// Subscribe to reactive i18n so locale switches re-render the tree.
	useSignal(() => {
		appLocale();
		return isAppLocaleReady();
	});

	const appState = useSignal(store.state);
	const isDesktop = useSignal(isDesktopViewport);
	const forkState = useSignal(forker.state);
	const transcriptState = useSignal(chat.state);
	const isBusy = useSignal(() => composer.running());

	const [drawerOpen, setDrawerOpen] = useState(false);
	const [renaming, setRenaming] = useState<{
		projectId: string;
		session: SessionIndexEntry;
	} | null>(null);
	const [deleting, setDeleting] = useState<{
		projectId: string;
		session: SessionIndexEntry;
	} | null>(null);

	useEffect(() => {
		const notice = forkState.notice;
		if (notice) {
			toasts.show({
				variant: notice.kind === "error" ? "error" : "info",
				title: notice.title,
				description: notice.description,
			});
			forker.dismissNotice();
		}
	}, [forkState.notice, forker, toasts]);

	const activeSelection = appState.navigation.session;
	const activeProjectId =
		activeSelection?.projectId ??
		appState.navigation.projectId ??
		appState.projects[0]?.id ??
		null;
	const activeProject = useMemo(
		() => appState.projects.find((p) => p.id === activeProjectId) ?? null,
		[appState.projects, activeProjectId],
	);

	const activeSessionEntry = useMemo(() => {
		if (!activeSelection?.sessionPath) return null;
		const index = appState.sessionIndexes[activeSelection.projectId];
		return (
			index?.sessions.find(
				(s) => s.sessionPath === activeSelection.sessionPath,
			) ?? null
		);
	}, [activeSelection, appState.sessionIndexes]);

	// Use PR #63 Host-assigned draft bindings via shared openChatTarget().
	const activeChatTarget = useMemo(() => openChatTarget(appState), [appState]);
	const activeSessionKey = activeChatTarget?.sessionKey ?? null;

	// Load model catalog whenever the active project changes.
	useEffect(() => {
		if (!activeProject) return;
		void catalog.open(activeProject.id, activeProject.connection.id);
	}, [activeProject, catalog]);

	// Keep chat transcript, composer target, runConfig, and Host L2-1 queue
	// subscription synchronized with the active session.
	useEffect(() => {
		if (!activeChatTarget) {
			composer.setTarget(null);
			chat.close();
			runConfig.close();
			return;
		}
		const sessionPath = activeChatTarget.sessionPath ?? undefined;
		const target = {
			sessionKey: activeChatTarget.sessionKey,
			projectId: activeChatTarget.projectId,
			sessionPath,
		};
		composer.setTarget(target);
		void chat.open(
			{
				sessionKey: activeChatTarget.sessionKey,
				projectId: activeChatTarget.projectId,
				sessionPath: activeChatTarget.sessionPath ?? null,
			},
			appState.status.type === "ready",
		);
		void runConfig.open(target);
		const unwatchQueue = queue.watchSession(activeChatTarget.sessionKey);
		return () => {
			unwatchQueue();
		};
	}, [
		activeChatTarget?.sessionKey,
		activeChatTarget?.projectId,
		activeChatTarget?.sessionPath,
		appState.status.type,
		chat,
		composer,
		queue,
		runConfig,
	]);

	// Automatically load sessions for all known projects.
	useEffect(() => {
		for (const project of appState.projects) {
			if (!appState.sessionIndexes[project.id]) {
				void store.loadSessions(project.id, false);
			}
		}
	}, [appState.projects, appState.sessionIndexes, store]);

	useSignal(queue.revision);
	const queueEntries = activeSessionKey ? queue.entries(activeSessionKey) : [];

	const sessionTitle =
		activeSessionEntry?.titleOverride?.trim() ||
		activeSessionEntry?.name?.trim() ||
		activeSessionEntry?.firstUserMessagePreview?.trim() ||
		(activeProject ? activeProject.name : "Pilo Remote");

	const contextPercent = useSignal(() => {
		const percent = runConfig.state()?.session?.contextPercent;
		if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
		return Math.round(percent);
	});

	const lastAssistantMessageId = useMemo(() => {
		const live = transcriptState.conversation?.messages ?? [];
		const all = [
			...transcriptState.historyPrefix.filter((m) => !m.historyPlaceholder),
			...live,
		];
		for (let i = all.length - 1; i >= 0; i -= 1) {
			const msg = all[i];
			if (msg && msg.role === "assistant" && !msg.streaming) {
				return msg.id;
			}
		}
		return null;
	}, [transcriptState.historyPrefix, transcriptState.conversation]);

	const handleForkSession = (messageId?: string) => {
		const targetId = messageId ?? lastAssistantMessageId;
		if (!targetId) {
			toasts.show({ variant: "info", title: t("chat.forkUnsaved") });
			return;
		}
		void forker.forkAssistant(targetId);
	};

	const handleCompactContext = async () => {
		if (!activeSessionKey) return;
		try {
			await client.sendChatCommand(activeSessionKey, { type: "compact" });
			toasts.show({ variant: "info", title: t("chat.compacting") });
		} catch {
			toasts.show({ variant: "error", title: t("chat.compactFailedAction") });
		}
	};

	const handleToggleArchiveActive = async () => {
		if (!activeSessionEntry || !activeSelection) return;
		if (activeSessionEntry.archivedAt) {
			await store.unarchiveSession(
				activeSelection.projectId,
				activeSessionEntry.sessionPath,
			);
		} else {
			await store.archiveSession(
				activeSelection.projectId,
				activeSessionEntry.sessionPath,
			);
			toasts.show({ variant: "info", title: t("app.sessionArchived") });
		}
	};

	const handleSwitchToBackgroundSession = (
		projectId: string,
		sessionKey: string,
	) => {
		const parsed = parseChatSessionKey(sessionKey);
		const sessions = appState.sessionIndexes[projectId]?.sessions ?? [];
		const matched = sessions.find(
			(s) => s.sessionPath === parsed?.[1] || s.piSessionId === parsed?.[1],
		);
		if (matched) {
			store.selectSession(projectId, matched.sessionPath);
		} else if (parsed?.[1]) {
			store.selectDraft(projectId, parsed[1]);
		}
	};

	return (
		<div className="flex h-[100dvh] w-full overflow-hidden bg-background text-foreground">
			<WorkspaceSidebar
				store={store}
				isDesktop={isDesktop}
				open={drawerOpen}
				onClose={() => setDrawerOpen(false)}
				onSignOut={onSignOut}
				onRenameSession={(projectId, session) =>
					setRenaming({ projectId, session })
				}
				onDeleteSession={(projectId, session) =>
					setDeleting({ projectId, session })
				}
			/>

			<div className="flex min-w-0 flex-1 flex-col">
				<header
					className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/85 px-3 py-1.5 backdrop-blur-xs sm:px-4"
					style={{
						paddingTop: "calc(0.375rem + env(safe-area-inset-top, 0px))",
					}}
				>
					<div className="flex min-w-0 items-center gap-2">
						{!isDesktop ? (
							<button
								type="button"
								onClick={() => setDrawerOpen(true)}
								aria-label={t("common.sessions")}
								className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border bg-background text-foreground hover:bg-hover transition-colors"
							>
								<Menu className="h-4 w-4" />
							</button>
						) : null}
						<div className="min-w-0">
							<h1 className="truncate text-sm font-semibold leading-tight text-foreground">
								{sessionTitle}
							</h1>
							{activeProject ? (
								<div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
									<span className="truncate">{activeProject.name}</span>
									{activeProject.metadata.gitBranch ? (
										<>
											<span>·</span>
											<span className="truncate font-mono">
												{activeProject.metadata.gitBranch}
											</span>
										</>
									) : null}
								</div>
							) : null}
						</div>
					</div>

					<div className="flex shrink-0 items-center gap-1.5">
						{contextPercent !== null ? (
							<span
								title={t("chat.contextUsage", {
									percent: `${contextPercent}%`,
								})}
								className="inline-flex items-center rounded-full border border-border bg-secondary/70 px-2 py-0.5 font-mono text-[11px] text-muted-foreground"
							>
								{contextPercent}%
							</span>
						) : null}

						{appState.status.type === "failed" ? (
							<button
								type="button"
								onClick={runtime.reconnect}
								className="rounded-lg bg-destructive/15 px-2.5 py-1 text-xs font-medium text-destructive hover:bg-destructive/25"
							>
								{t("common.retry")}
							</button>
						) : null}

						{activeProjectId ? (
							<button
								type="button"
								onClick={() =>
									void store.selectProject(activeProjectId, {
										focusComposer: true,
									})
								}
								title={t("common.add")}
								className="inline-flex h-8 items-center gap-1 rounded-lg border border-border bg-secondary px-2 text-xs font-medium text-secondary-foreground hover:bg-hover transition-colors"
							>
								<Plus className="h-3.5 w-3.5" />
								<span className="hidden sm:inline">{t("common.add")}</span>
							</button>
						) : null}

						{activeSessionKey ? (
							<DropdownMenu.Root>
								<DropdownMenu.Trigger asChild>
									<button
										type="button"
										aria-label={t("common.more")}
										className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border bg-background text-muted-foreground hover:bg-hover hover:text-foreground"
									>
										<MoreVertical className="h-4 w-4" />
									</button>
								</DropdownMenu.Trigger>
								<DropdownMenu.Portal>
									<DropdownMenu.Content
										sideOffset={6}
										align="end"
										className="z-50 min-w-[180px] rounded-xl border border-border bg-card p-1 text-xs text-card-foreground shadow-xl"
									>
										<DropdownMenu.Item
											disabled={
												!lastAssistantMessageId || !!forkState.forkingMessageId
											}
											onSelect={() => handleForkSession()}
											className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 outline-none hover:bg-hover focus:bg-hover data-[disabled]:opacity-40"
										>
											{forkState.forkingMessageId ? (
												<Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
											) : (
												<GitFork className="h-3.5 w-3.5 text-muted-foreground" />
											)}
											<span>{t("chat.forkNewSession")}</span>
										</DropdownMenu.Item>

										<DropdownMenu.Item
											onSelect={() => void handleCompactContext()}
											className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 outline-none hover:bg-hover focus:bg-hover"
										>
											<Minimize2 className="h-3.5 w-3.5 text-muted-foreground" />
											<span>{t("chat.compactContext")}</span>
										</DropdownMenu.Item>

										{activeSessionEntry && activeSelection ? (
											<>
												<DropdownMenu.Separator className="my-1 h-px bg-border" />
												<DropdownMenu.Item
													onSelect={() =>
														setRenaming({
															projectId: activeSelection.projectId,
															session: activeSessionEntry,
														})
													}
													className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 outline-none hover:bg-hover focus:bg-hover"
												>
													<Pencil className="h-3.5 w-3.5 text-muted-foreground" />
													<span>{t("chat.renameSession")}</span>
												</DropdownMenu.Item>

												<DropdownMenu.Item
													onSelect={() => void handleToggleArchiveActive()}
													className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 outline-none hover:bg-hover focus:bg-hover"
												>
													{activeSessionEntry.archivedAt ? (
														<ArchiveRestore className="h-3.5 w-3.5 text-muted-foreground" />
													) : (
														<Archive className="h-3.5 w-3.5 text-muted-foreground" />
													)}
													<span>{t("sidebar.archive")}</span>
												</DropdownMenu.Item>

												<DropdownMenu.Item
													onSelect={() =>
														setDeleting({
															projectId: activeSelection.projectId,
															session: activeSessionEntry,
														})
													}
													className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-destructive outline-none hover:bg-destructive/10 focus:bg-destructive/10"
												>
													<Trash2 className="h-3.5 w-3.5" />
													<span>{t("chat.deleteSession")}</span>
												</DropdownMenu.Item>
											</>
										) : null}
									</DropdownMenu.Content>
								</DropdownMenu.Portal>
							</DropdownMenu.Root>
						) : null}
					</div>
				</header>

				<ExtensionUiDialog
					extensionUi={extensionUi}
					activeSessionKey={activeSessionKey ?? undefined}
					onSwitchToSession={handleSwitchToBackgroundSession}
				/>

				<ChatConversationView
					chat={chat}
					client={client}
					sessionKey={activeSessionKey}
					projectId={activeProjectId}
					sessionPath={activeChatTarget?.sessionPath ?? null}
					projectName={activeProject?.name ?? null}
					sessionTitle={activeSessionEntry ? sessionTitle : null}
					resolveLocalImageUrl={composer.resolveLocalImageUrl}
					onForkMessage={(messageId) => handleForkSession(messageId)}
					forkingMessageId={forkState.forkingMessageId}
					forkDisabled={isBusy || !!forkState.forkingMessageId}
				/>

				{activeSessionKey ? (
					<PendingQueuePanel
						entries={queueEntries}
						onResend={(entryId) => void queue.resend(activeSessionKey, entryId)}
						onUpdate={(entryId, text) =>
							void queue.update(activeSessionKey, entryId, { text })
						}
						onRemove={(entryId) => void queue.remove(activeSessionKey, entryId)}
						onClear={() => void queue.clear(activeSessionKey)}
					/>
				) : null}

				<WorkspaceComposer
					composer={composer}
					runConfig={runConfig}
					catalog={catalog}
					disabled={!activeProjectId}
				/>
			</div>

			<RenameSessionDialog
				open={renaming !== null}
				initialTitle={
					renaming?.session.titleOverride ??
					renaming?.session.name ??
					renaming?.session.firstUserMessagePreview ??
					""
				}
				onCancel={() => setRenaming(null)}
				onConfirm={async (newTitle) => {
					if (!renaming) return;
					try {
						await store.renameSession(
							renaming.projectId,
							renaming.session.sessionPath,
							newTitle,
						);
						setRenaming(null);
					} catch {
						toasts.show({
							variant: "error",
							title: t("chat.renameSessionFailed"),
						});
					}
				}}
			/>

			<DeleteSessionDialog
				open={deleting !== null}
				sessionTitle={
					deleting?.session.titleOverride ||
					deleting?.session.name ||
					deleting?.session.firstUserMessagePreview ||
					t("common.session")
				}
				onCancel={() => setDeleting(null)}
				onConfirm={async () => {
					if (!deleting) return;
					try {
						await store.deleteSession(
							deleting.projectId,
							deleting.session.sessionPath,
						);
						setDeleting(null);
					} catch {
						toasts.show({
							variant: "error",
							title: t("app.deleteSessionFailed"),
						});
					}
				}}
			/>

			<ToastStack toasts={toasts} />
		</div>
	);
}
