import { useEffect, useMemo, useState } from "react";

import { chatSessionKey } from "@shared/api/chat-session-key";
import type { SessionIndexEntry } from "@shared/api/sessions-types";
import { randomId } from "@shared/random-id";

import { t } from "../../../app/shell/i18n";
import { AppStore } from "../../../app/state/app-store";
import { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { ModelCatalogStore } from "../../../app/state/model-catalog";
import { ChatConversationView } from "../chat/ChatConversationView";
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
import { ToastStack, WebAppToasts } from "../shell/toasts";
import { WorkspaceSidebar } from "../sidebar/WorkspaceSidebar";

export interface RemoteWorkspaceProps {
	token: string;
	onAuthExpired: () => void;
	onSignOut: () => void;
}

interface WorkspaceRuntime {
	store: AppStore;
	chat: ChatTranscriptStore;
	catalog: ModelCatalogStore;
	runConfig: ChatRunConfigStore;
	queue: HostChatQueueStore;
	composer: WebComposerController;
	toasts: WebAppToasts;
	reconnect: () => void;
	dispose: () => void;
}

function createWorkspaceRuntime(
	token: string,
	onAuthExpired: () => void,
): WorkspaceRuntime {
	const { transport, client } = createWebHostClient(token, onAuthExpired);
	const chat = new ChatTranscriptStore(client, {
		createMessageId: () => `msg-${randomId()}`,
		createContentId: () => `cnt-${randomId()}`,
		now: () => Date.now(),
		formatTime: (ms) =>
			new Date(ms).toLocaleTimeString([], {
				hour: "2-digit",
				minute: "2-digit",
			}),
	});
	const store = new AppStore(client, chat);
	const catalog = new ModelCatalogStore(client);
	const runConfig = new ChatRunConfigStore(client, catalog.state);
	const toasts = new WebAppToasts();
	const queue = new HostChatQueueStore(client);

	const composer = new WebComposerController({
		client,
		queue,
		runConfig,
		toasts,
		chatSessions: () => store.state().chatSessions,
	});

	store.start();

	return {
		store,
		chat,
		catalog,
		runConfig,
		queue,
		composer,
		toasts,
		reconnect: () => {
			transport.reconnectNow();
			store.retry();
		},
		dispose: () => {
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
			<div className="flex h-dvh w-full items-center justify-center bg-background text-sm text-muted-foreground">
				Loading workspace...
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
	const { store, chat, catalog, runConfig, queue, composer, toasts } = runtime;
	const appState = useSignal(store.state);
	const isDesktop = useSignal(isDesktopViewport);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [renaming, setRenaming] = useState<{
		projectId: string;
		session: SessionIndexEntry;
	} | null>(null);
	const [deleting, setDeleting] = useState<{
		projectId: string;
		session: SessionIndexEntry;
	} | null>(null);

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

	const activeSessionKey = useMemo(() => {
		if (!activeProjectId) return null;
		if (activeSessionEntry) {
			return chatSessionKey(activeProjectId, activeSessionEntry.piSessionId);
		}
		if (activeSelection?.sessionId) {
			return chatSessionKey(activeProjectId, activeSelection.sessionId);
		}
		return null;
	}, [activeProjectId, activeSessionEntry, activeSelection]);

	// Load model catalog whenever the active project changes.
	useEffect(() => {
		if (!activeProject) return;
		void catalog.open(activeProject.id, activeProject.connection.id);
	}, [activeProject, catalog]);

	// Keep chat transcript, composer target, runConfig, and Host L2-1 queue
	// subscription synchronized with the active session.
	useEffect(() => {
		if (!activeProjectId || !activeSessionKey) {
			composer.setTarget(null);
			chat.close();
			runConfig.close();
			return;
		}
		const sessionPath = activeSelection?.sessionPath ?? null;
		const target = {
			sessionKey: activeSessionKey,
			projectId: activeProjectId,
			sessionPath: sessionPath ?? undefined,
		};
		composer.setTarget(target);
		void chat.open(
			{
				sessionKey: activeSessionKey,
				projectId: activeProjectId,
				sessionPath,
			},
			appState.status.type === "ready",
		);
		void runConfig.open(target);
		const unwatchQueue = queue.watchSession(activeSessionKey);
		return () => {
			unwatchQueue();
		};
	}, [
		activeProjectId,
		activeSessionKey,
		activeSelection?.sessionPath,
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
		(activeProject ? `${activeProject.name} — New session` : "Pilo Remote");

	const contextPercent = useSignal(() => {
		const percent = runConfig.state()?.session?.contextPercent;
		if (typeof percent !== "number" || !Number.isFinite(percent)) return null;
		return Math.round(percent);
	});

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
				{/* Top header */}
				<header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b border-border bg-card/80 px-3 backdrop-blur-xs sm:px-4">
					<div className="flex min-w-0 items-center gap-2">
						{!isDesktop ? (
							<button
								type="button"
								onClick={() => setDrawerOpen(true)}
								aria-label="Open sessions"
								className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-foreground hover:bg-hover transition-colors"
							>
								☰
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

					<div className="flex shrink-0 items-center gap-2">
						{contextPercent !== null ? (
							<span
								title="Context window usage"
								className="hidden rounded-full border border-border bg-secondary/70 px-2.5 py-0.5 font-mono text-[11px] text-muted-foreground sm:inline-flex"
							>
								{contextPercent}% ctx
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
									store.selectProject(activeProjectId, { focusComposer: true })
								}
								className="rounded-lg border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground hover:bg-hover transition-colors"
							>
								+ New
							</button>
						) : null}
					</div>
				</header>

				{/* Conversation transcript */}
				<ChatConversationView
					chat={chat}
					projectName={activeProject?.name ?? null}
					sessionTitle={activeSessionEntry ? sessionTitle : null}
				/>

				{/* Host-backed L2-1 pending queue */}
				{activeSessionKey ? (
					<PendingQueuePanel
						entries={queueEntries}
						onResend={(entryId) => void queue.resend(activeSessionKey, entryId)}
						onUpdate={(entryId, text) =>
							void queue.update(activeSessionKey, entryId, { text })
						}
						onRemove={(entryId) => void queue.remove(activeSessionKey, entryId)}
						onClearAll={() => void queue.clear(activeSessionKey)}
					/>
				) : null}

				{/* Composer */}
				<WorkspaceComposer
					composer={composer}
					runConfig={runConfig}
					catalog={catalog}
					disabled={!activeProjectId}
				/>
			</div>

			<RenameSessionDialog
				session={renaming?.session ?? null}
				onClose={() => setRenaming(null)}
				onSubmit={(newTitle) => {
					if (!renaming) return;
					void store.renameSession(
						renaming.projectId,
						renaming.session.sessionPath,
						newTitle,
					);
				}}
			/>

			<DeleteSessionDialog
				session={deleting?.session ?? null}
				onClose={() => setDeleting(null)}
				onConfirm={() => {
					if (!deleting) return;
					void store.deleteSession(
						deleting.projectId,
						deleting.session.sessionPath,
					);
				}}
			/>

			<ToastStack toasts={toasts} />
		</div>
	);
}
