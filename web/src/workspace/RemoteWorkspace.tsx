import { parseChatSessionKey } from "@shared/api/chat-session-key";
import {
	sessionMentionValue,
	type SessionMention,
} from "@shared/chat/session-mentions";
import { userErrorMessage } from "@shared/app-error";
import {
	lazy,
	Suspense,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { appLocale, isAppLocaleReady, t } from "../../../app/state/i18n";
import { openChatTarget } from "../../../app/state/open-chat";
import {
	isExternalTurnOpen,
	isTemporarySessionId,
	matchesSavedSession,
} from "../../../app/state/app-state";
import { ChatConversationView } from "../chat/ChatConversationView";
import { ImageLightbox } from "../chat/ChatImageLightbox";
import { preloadMarkdownRenderer } from "../chat/MarkdownText";
import { useScrollbarGutterWidth } from "../chat/use-scrollbar-gutter";
import { useSignal } from "../reactive/react";
import {
	applyDesktopPreferences,
	applyDesktopThemeSettings,
} from "../remote/theme";
import { isDesktopViewport } from "../remote/viewport";
import { ToastStack } from "../shell/toasts";
import {
	SidebarDrawerShell,
	type WorkspaceSidebarDrawerHandle,
} from "../sidebar/SidebarDrawerShell";
import type { SidebarViewMode } from "../sidebar/SidebarHeader";
import {
	SidebarProjectListSkeleton,
	WorkspaceSidebarSkeleton,
} from "../sidebar/SidebarSkeleton";
import { LoadErrorNotice } from "../ui/load-error-notice";
import {
	SessionHeaderMenu,
	type SessionHeaderMenuProps,
} from "./SessionHeaderMenu";
import { WorkspaceComposerDock } from "./WorkspaceComposerDock";
import { WorkspaceStartupErrorBanner } from "./WorkspaceConnectionBanner";
import { WorkspaceHeader } from "./WorkspaceHeader";
import { WorkspaceOverlayPanels } from "./WorkspaceOverlayPanels";
import {
	type DeleteSessionTarget,
	type RenameSessionTarget,
	WorkspaceSessionDialogs,
} from "./WorkspaceSessionDialogs";
import { WorkspaceLoadError, WorkspaceSkeleton } from "./WorkspaceSkeleton";
import { selectDefaultWebProject } from "./default-project";
import {
	WORKSPACE_MAIN_SAFE_AREA_STYLE,
	workspaceHeaderControlSlotClass,
} from "./layout-classes";
import { projectDisplayName } from "./project-labels";
import { useDrawerEdgeSwipe } from "./use-drawer-edge-swipe";
import { useWorkspaceFileLinks } from "./use-workspace-file-links";
import type { WebRecoveryState, WorkspaceRuntime } from "./workspace-runtime";
import { claimWorkspaceRuntime } from "./workspace-runtime-loader";

function SidebarLoadError({ onClose }: { onClose: () => void }) {
	return <LoadErrorNotice className="p-4" onClose={onClose} />;
}

const WorkspaceSidebar = lazy(() =>
	import("../sidebar/WorkspaceSidebar").then(
		(mod) => ({ default: mod.WorkspaceSidebar }),
		() => ({ default: SidebarLoadError }),
	),
);

export {
	SessionHeaderMenu,
	type SessionHeaderMenuProps,
	type WebRecoveryState,
};

export interface RemoteWorkspaceProps {
	token: string;
	onAuthExpired: () => void;
	onSignOut: () => void;
}

export function RemoteWorkspace({
	token,
	onAuthExpired,
	onSignOut,
}: RemoteWorkspaceProps) {
	const [result, setResult] = useState<{
		token: string;
		runtime: WorkspaceRuntime | null;
	} | null>(null);

	useEffect(() => {
		let cancelled = false;
		let created: WorkspaceRuntime | null = null;
		setResult(null);
		// Let StrictMode's probe clean up before claiming the one prewarmed connection.
		queueMicrotask(() => {
			if (cancelled) return;
			void claimWorkspaceRuntime(token, () => {
				if (!cancelled) onAuthExpired();
			}).then(
				(next) => {
					if (cancelled) {
						next.dispose();
						return;
					}
					created = next;
					setResult({ token, runtime: next });
				},
				() => {
					if (!cancelled) setResult({ token, runtime: null });
				},
			);
		});
		return () => {
			cancelled = true;
			created?.dispose();
		};
	}, [token, onAuthExpired]);

	const current = result?.token === token ? result : null;
	if (current?.runtime === null) return <WorkspaceLoadError />;
	const runtime = current?.runtime;
	if (!runtime) {
		const ready = isAppLocaleReady();
		return (
			<WorkspaceSkeleton
				label={ready ? t("common.loading") : undefined}
				titlePlaceholder={
					ready
						? t("chat.todayPrompt")
						: appLocale() === "zh-CN"
							? "今天要做点什么？"
							: "What would you like to work on today?"
				}
			/>
		);
	}

	return (
		<RemoteWorkspaceView
			key={runtime.id}
			runtime={runtime}
			onSignOut={onSignOut}
		/>
	);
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
		workspace,
		terminals,
		toasts,
	} = runtime;

	const localeReady = useSignal(() => {
		appLocale();
		return isAppLocaleReady();
	});

	const appState = useSignal(store.state);
	const connState = useSignal(runtime.connectionState);
	const recoveryState = useSignal(runtime.recoveryState);
	const enhanceEnabled = useSignal(runtime.enhanceEnabled);
	const predictionUnavailable = useSignal(runtime.predictionUnavailable);
	const pendingCompactBySession = useSignal(runtime.pendingCompactBySession);
	const compactingSessions = useSignal(runtime.compactingSessions);
	const isDesktop = useSignal(isDesktopViewport);
	const forkState = useSignal(forker.state);
	const transcriptState = useSignal(chat.state);
	const isBusy = useSignal(() => composer.running());
	const lastSubmission = useSignal(composer.lastSubmission);
	const lastDraftSubmission = useSignal(composer.lastDraftSubmission);

	const [drawerOpen, setDrawerOpen] = useState(false);
	const [desktopSidebarOpen, setDesktopSidebarOpen] = useState(true);
	const [sidebarMode, setSidebarMode] = useState<SidebarViewMode>("projects");
	const [sidebarSectionOverrides, setSidebarSectionOverrides] = useState<
		Record<string, boolean>
	>({});
	const [searchOpen, setSearchOpen] = useState(false);
	const [renaming, setRenaming] = useState<RenameSessionTarget | null>(null);
	const [deleting, setDeleting] = useState<DeleteSessionTarget | null>(null);
	const [workspaceImagePreview, setWorkspaceImagePreview] = useState<{
		url: string;
		name: string;
	} | null>(null);

	const activeWorkspaceProjectId = appState.navigation.projectId;
	const activeFile = useSignal(() =>
		workspace.activeFile(store.state().navigation.projectId),
	);
	const activeGit = useSignal(() => {
		const pid = store.state().navigation.projectId;
		return pid && workspace.isGitActive(pid) ? pid : null;
	});
	const activeTerminal = useSignal(() =>
		terminals.activeTab(store.state().navigation.projectId),
	);
	const hasMountedTerminals = useSignal(() => terminals.tabs().length > 0);
	const workspaceShowing = Boolean(activeTerminal || activeFile || activeGit);

	useEffect(() => {
		runtime.setAssistanceBlocked(
			workspaceShowing ||
				searchOpen ||
				renaming !== null ||
				deleting !== null ||
				workspaceImagePreview !== null,
		);
	}, [
		runtime,
		workspaceShowing,
		searchOpen,
		renaming,
		deleting,
		workspaceImagePreview,
	]);

	useEffect(() => {
		const idList = appState.projects.map((p) => p.id);
		workspace.reconcileProjects(idList);
		terminals.reconcileProjects(new Set(idList));
	}, [appState.projects, workspace, terminals]);

	// The drawer unmounts while closed, but a first send still expands its project.
	useEffect(() => {
		if (!lastDraftSubmission) return;
		const { projectId } = lastDraftSubmission;
		const { projects, sessionIndexes } = store.state();
		const project = projects.find((item) => item.id === projectId);
		const projectKey = `project:${projectId}`;
		const envKey = project ? `env:${project.connection.id}` : null;
		setSidebarSectionOverrides((prev) => {
			const expandEnv = envKey !== null && prev[envKey] === false;
			if (prev[projectKey] === true && !expandEnv) return prev;
			return {
				...prev,
				[projectKey]: true,
				...(expandEnv ? { [envKey]: true } : {}),
			};
		});
		if (!sessionIndexes[projectId]) void store.loadSessions(projectId);
	}, [lastDraftSubmission, store]);

	const toggleSidebarSection = (key: string, defaultExpanded: boolean) => {
		setSidebarSectionOverrides((prev) => ({
			...prev,
			[key]: !(prev[key] ?? defaultExpanded),
		}));
	};

	const canUseGit =
		client.hasMethod("git.status") && client.hasMethod("git.diff");
	const canUseTerminal =
		client.hasMethod("terminal.open") &&
		client.hasMethod("terminal.write") &&
		client.hasMethod("terminal.resize") &&
		client.hasMethod("terminal.close");
	const canPreviewFiles = client.hasMethod("project.file.preview");

	const showChatLayer = useCallback(() => {
		terminals.select(null);
		workspace.selectChat(activeWorkspaceProjectId);
	}, [terminals, workspace, activeWorkspaceProjectId]);

	const { handleOpenFileLink, handleOpenToolFilePath } = useWorkspaceFileLinks({
		projects: appState.projects,
		activeWorkspaceProjectId,
		client,
		canPreviewFiles,
		terminals,
		workspace,
		toasts,
		onPreviewImage: setWorkspaceImagePreview,
	});

	const [workspaceRoot, setWorkspaceRoot] = useState<HTMLDivElement | null>(
		null,
	);
	const drawerDragRef = useRef<WorkspaceSidebarDrawerHandle | null>(null);
	const chatScrollRef = useRef<HTMLDivElement | null>(null);
	const scrollbarGutterWidth = useScrollbarGutterWidth(
		chatScrollRef,
		appState.status.type !== "starting",
	);

	const sidebarOpen = isDesktop ? desktopSidebarOpen : drawerOpen;
	const handleCloseSidebar = () => {
		if (isDesktop) setDesktopSidebarOpen(false);
		else setDrawerOpen(false);
	};
	const handleOpenDrawer = useCallback(() => setDrawerOpen(true), []);
	useDrawerEdgeSwipe({
		root: workspaceRoot,
		enabled:
			!isDesktop &&
			!drawerOpen &&
			!workspaceShowing &&
			!searchOpen &&
			!renaming &&
			!deleting,
		drawerDragRef,
		onOpen: handleOpenDrawer,
	});

	// Follow desktop Host theme family (builtin or custom) and preferences (locale, fonts).
	useEffect(() => {
		applyDesktopThemeSettings(appState.themeSettings);
	}, [appState.themeSettings]);

	useEffect(() => {
		applyDesktopPreferences(appState.preferences?.values);
		if (!(appState.preferences?.values.showPluginNotifications ?? false)) {
			extensionUi.clearNotifications();
		}
	}, [appState.preferences, extensionUi]);

	// Cmd+K / Ctrl+K opens global search palette.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				(event.metaKey || event.ctrlKey) &&
				!event.shiftKey &&
				!event.altKey &&
				event.key.toLowerCase() === "k"
			) {
				event.preventDefault();
				setSearchOpen((prev) => !prev);
			}
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, []);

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
		selectDefaultWebProject(appState.projects)?.id ??
		null;
	const activeProject = useMemo(
		() => appState.projects.find((p) => p.id === activeProjectId) ?? null,
		[appState.projects, activeProjectId],
	);

	const activeSessionEntry = useMemo(() => {
		if (!activeSelection?.sessionPath) return null;
		const index = appState.sessionIndexes[activeSelection.projectId];
		return (
			index?.sessions.find((session) =>
				matchesSavedSession(
					activeSelection,
					session.projectId,
					session.sessionPath,
				),
			) ?? null
		);
	}, [activeSelection, appState.sessionIndexes]);

	const activeChatTarget = useMemo(() => openChatTarget(appState), [appState]);
	const activeSessionKey = activeChatTarget?.sessionKey ?? null;

	useEffect(() => {
		if (!activeChatTarget) {
			composer.setTarget(null);
			return;
		}
		composer.setTarget({
			sessionKey: activeChatTarget.sessionKey,
			projectId: activeChatTarget.projectId,
			sessionPath: activeChatTarget.sessionPath ?? undefined,
		});
	}, [
		activeChatTarget?.sessionKey,
		activeChatTarget?.projectId,
		activeChatTarget?.sessionPath,
		composer,
	]);

	useEffect(() => {
		if (!activeSessionKey) return;
		return queue.watchSession(activeSessionKey);
	}, [activeSessionKey, queue]);

	// Prioritize the active project's session list first, then load remaining
	// projects shortly after so multi-project workspaces do not saturate startup.
	useEffect(() => {
		if (appState.projects.length === 0) return;
		if (activeProjectId && !appState.sessionIndexes[activeProjectId]) {
			void store.loadSessions(activeProjectId, false);
		}
		const rest = appState.projects.filter(
			(project) =>
				project.id !== activeProjectId && !appState.sessionIndexes[project.id],
		);
		if (rest.length === 0) return;
		const timer = window.setTimeout(() => {
			for (const project of rest) {
				void store.loadSessions(project.id, false);
			}
		}, 120);
		return () => window.clearTimeout(timer);
	}, [appState.projects, appState.sessionIndexes, activeProjectId, store]);

	// Warm the mobile sidebar content without mounting the drawer or blocking first paint.
	useEffect(() => {
		if (isDesktop || appState.status.type !== "ready") return;
		const preload = () => {
			void import("../sidebar/WorkspaceSidebar").catch(() => {});
		};
		if (typeof window.requestIdleCallback === "function") {
			const handle = window.requestIdleCallback(preload, { timeout: 2_000 });
			return () => window.cancelIdleCallback(handle);
		}
		const timer = window.setTimeout(preload, 600);
		return () => window.clearTimeout(timer);
	}, [isDesktop, appState.status.type]);

	// Warm the lazy Markdown engine immediately when opening a saved session, or
	// in idle time once the workspace is ready so the first reply renders cleanly.
	useEffect(() => {
		if (activeChatTarget?.sessionPath) {
			void preloadMarkdownRenderer().catch(() => {});
			return;
		}
		if (appState.status.type !== "ready") return;
		if (typeof window.requestIdleCallback === "function") {
			const handle = window.requestIdleCallback(
				() => {
					void preloadMarkdownRenderer().catch(() => {});
				},
				{ timeout: 1_500 },
			);
			return () => window.cancelIdleCallback(handle);
		}
		const timer = window.setTimeout(() => {
			void preloadMarkdownRenderer().catch(() => {});
		}, 300);
		return () => window.clearTimeout(timer);
	}, [appState.status.type, activeChatTarget?.sessionPath]);

	useSignal(queue.revision);
	const queueEntries = activeSessionKey ? queue.entries(activeSessionKey) : [];

	const visibleMessageCount =
		transcriptState.historyPrefix.filter((m) => !m.historyPlaceholder).length +
		(transcriptState.conversation?.messages.length ?? 0);
	const temporaryOpen = isTemporarySessionId(
		appState.navigation.session?.sessionId,
	);
	const savedSessionOpen =
		!temporaryOpen && Boolean(activeChatTarget?.sessionPath);
	const isEmptyHero =
		transcriptState.status !== "loading" &&
		transcriptState.status !== "failed" &&
		transcriptState.status !== "not_loaded" &&
		!transcriptState.waitingForReply &&
		visibleMessageCount === 0;
	const headerOverlay = isEmptyHero && appState.status.type !== "failed";

	const sessionTitle =
		activeSessionEntry?.titleOverride?.trim() ||
		activeSessionEntry?.name?.trim() ||
		activeSessionEntry?.firstUserMessagePreview?.trim() ||
		(temporaryOpen ? t("app.temporaryChat") : null);

	const showHeaderTitle =
		temporaryOpen || savedSessionOpen || visibleMessageCount > 0;
	const headerTitleText = sessionTitle ?? t("app.newChat");

	const workPreferences = useMemo(
		() => ({
			collapseCompletedActivity:
				appState.preferences?.values.collapseCompletedActivity ?? true,
			compactOutput: appState.preferences?.values.compactOutput ?? false,
			showWorkDuration: appState.preferences?.values.showWorkDuration ?? true,
		}),
		[appState.preferences],
	);

	const { composerSessionMentions, composerSessionMentionsMap } =
		useMemo(() => {
			const list: { path: string; title: string; projectName: string }[] = [];
			const map = new Map<string, SessionMention>();
			for (const project of appState.projects) {
				if (project.connection.id !== activeProject?.connection.id) continue;
				const projectLabel = projectDisplayName(project);
				const sessions = appState.sessionIndexes[project.id]?.sessions ?? [];
				for (const entry of sessions) {
					if (entry.archivedAt != null || !entry.sessionPath) continue;
					const title =
						entry.titleOverride?.trim() ||
						entry.name?.trim() ||
						entry.firstUserMessagePreview?.trim() ||
						t("common.session");
					list.push({
						path: entry.sessionPath,
						title,
						projectName: projectLabel,
					});
					map.set(sessionMentionValue(entry.sessionPath), {
						path: entry.sessionPath,
						title,
						projectId: project.id,
						projectName: projectLabel,
						connectionId: project.connection.id,
						updatedAt:
							typeof entry.updatedAt === "number"
								? entry.updatedAt
								: Date.parse(String(entry.updatedAt ?? "")) || 0,
					});
				}
			}
			return {
				composerSessionMentions: list,
				composerSessionMentionsMap: map,
			};
		}, [
			activeProject?.connection.id,
			appState.projects,
			appState.sessionIndexes,
		]);

	const activeChatSession = useMemo(
		() =>
			activeSessionKey
				? (appState.chatSessions.find(
						(entry) => entry.sessionKey === activeSessionKey,
					) ?? null)
				: null,
		[appState.chatSessions, activeSessionKey],
	);
	const activeCacheKeepAlive = activeChatSession?.cacheKeepAlive ?? null;
	const activeSessionCompacting = activeChatSession?.compacting === true;

	const handleForkSession = (messageId: string) => {
		if (!messageId) {
			toasts.show({ variant: "info", title: t("chat.forkUnsaved") });
			return;
		}
		void forker.forkAssistant(messageId);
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

	const handleMarkdownCopyFeedback = useCallback(
		(copied: boolean) => {
			toasts.show(
				copied
					? { variant: "success", title: t("chat.copied") }
					: { variant: "error", title: t("chat.copyFailed") },
			);
		},
		[toasts],
	);

	const handleCopyText = (text: string) => {
		void navigator.clipboard?.writeText(text).then(() => {
			toasts.show({ variant: "info", title: t("chat.copied") });
		});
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

	const headerBtnBaseClass = `${workspaceHeaderControlSlotClass(isDesktop)} cursor-pointer transition-[background-color,color,transform] duration-[var(--dur-1)] hover:bg-hover active:scale-[0.95] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-40`;
	const headerBtnClass = `${headerBtnBaseClass} text-foreground`;

	const toggleTemporaryChat = () => {
		if (!activeProjectId) return;
		if (temporaryOpen) {
			void store.selectProject(activeProjectId, { focusComposer: true });
		} else {
			void store.selectTemporary(activeProjectId);
		}
	};

	const sessionId = activeSessionEntry?.piSessionId ?? null;
	const sessionPath = activeChatTarget?.sessionPath ?? null;
	const activeCompacting =
		activeSessionCompacting ||
		(activeSessionKey ? compactingSessions.has(activeSessionKey) : false);
	const activePendingCompact = Boolean(
		activeSessionKey && pendingCompactBySession[activeSessionKey],
	);
	const activeReadOnly = Boolean(
		activeProjectId &&
		isExternalTurnOpen(appState, activeProjectId, sessionPath ?? undefined),
	);
	const showConnectionBanner =
		(connState !== "connected" && connState !== "connecting") ||
		recoveryState === "recovered";

	if (appState.status.type === "starting" || !localeReady) {
		return (
			<WorkspaceSkeleton
				label={localeReady ? t("common.loading") : undefined}
				titlePlaceholder={
					localeReady
						? t("chat.todayPrompt")
						: appLocale() === "zh-CN"
							? "今天要做点什么？"
							: "What would you like to work on today?"
				}
				isDesktop={isDesktop}
			/>
		);
	}

	if (appState.status.type === "closed") {
		return (
			<div
				data-testid="mobile-runtime-stopped"
				className="flex h-full min-h-0 w-full flex-col items-center justify-center gap-2 bg-background p-6 text-center text-foreground"
			>
				<p className="text-base font-medium text-foreground">
					{t("app.runtimeStopped")}
				</p>
				<p className="max-w-sm text-sm text-muted-foreground">
					{t("app.runtimeStoppedDescription")}
				</p>
			</div>
		);
	}

	return (
		<div
			ref={setWorkspaceRoot}
			className="pilo-mobile-swipe-surface flex h-full min-h-0 w-full overflow-hidden bg-background text-foreground"
		>
			<SidebarDrawerShell
				isDesktop={isDesktop}
				open={sidebarOpen}
				onClose={handleCloseSidebar}
				drawerDragRef={drawerDragRef}
			>
				{(sidebarVisible) => (
					<Suspense
						fallback={
							isDesktop ? (
								<WorkspaceSidebarSkeleton />
							) : (
								<div className="p-4">
									<SidebarProjectListSkeleton isDesktop={false} />
								</div>
							)
						}
					>
						<WorkspaceSidebar
							store={store}
							isDesktop={isDesktop}
							open={sidebarOpen}
							sidebarVisible={sidebarVisible}
							mode={sidebarMode}
							sectionOverrides={sidebarSectionOverrides}
							onToggleSection={toggleSidebarSection}
							onChangeMode={setSidebarMode}
							onClose={handleCloseSidebar}
							onOpenSearch={() => setSearchOpen(true)}
							onRenameSession={setRenaming}
							onDeleteError={(message) =>
								toasts.show({
									variant: "error",
									title: t("app.deleteSessionFailed"),
									description: message,
								})
							}
							onArchiveNotice={(archived, error) => {
								if (error) {
									toasts.show({
										variant: "error",
										title: archived
											? t("app.archiveSessionFailed")
											: t("app.unarchiveSessionFailed"),
										description: error,
									});
								} else if (archived) {
									toasts.show({
										variant: "info",
										title: t("app.sessionArchived"),
									});
								}
							}}
							onDefaultWorkspaceShown={(connectionId, shown) => {
								void client
									.savePreferences({
										defaultWorkspaceVisibility: { [connectionId]: shown },
									})
									.catch((error: unknown) => {
										console.warn(
											"Failed to save default workspace visibility",
											error,
										);
									});
							}}
						/>
					</Suspense>
				)}
			</SidebarDrawerShell>

			<main
				className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
				style={WORKSPACE_MAIN_SAFE_AREA_STYLE}
			>
				<WorkspaceHeader
					isDesktop={isDesktop}
					desktopSidebarOpen={desktopSidebarOpen}
					headerOverlay={headerOverlay}
					showHeaderTitle={showHeaderTitle}
					headerTitleText={headerTitleText}
					temporaryOpen={temporaryOpen}
					savedSessionOpen={savedSessionOpen}
					hasActiveProject={Boolean(activeProjectId)}
					canUseGit={Boolean(activeProject && canUseGit)}
					canUseTerminal={Boolean(activeProject && canUseTerminal)}
					headerBtnBaseClass={headerBtnBaseClass}
					headerBtnClass={headerBtnClass}
					sessionId={sessionId}
					sessionPath={sessionPath}
					archived={Boolean(activeSessionEntry?.archivedAt)}
					canManageSession={Boolean(activeSessionEntry && activeSelection)}
					isBusy={isBusy}
					onToggleSidebar={() => {
						if (isDesktop) setDesktopSidebarOpen((v) => !v);
						else setDrawerOpen(true);
					}}
					onOpenGit={() => {
						if (!activeProject) return;
						terminals.select(null);
						workspace.openGit(activeProject.id);
					}}
					onOpenTerminal={() => {
						if (!activeProject) return;
						void terminals
							.selectOrOpen(activeProject.id)
							.catch((error: unknown) => {
								toasts.show({
									variant: "error",
									title: t("terminal.openFailed"),
									description: userErrorMessage(error),
								});
							});
					}}
					onNewChat={() => {
						if (!activeProjectId) return;
						showChatLayer();
						void store.selectProject(activeProjectId, { focusComposer: true });
					}}
					onToggleTemporaryChat={toggleTemporaryChat}
					onCopyText={handleCopyText}
					onRenameSession={() => {
						if (!activeSessionEntry || !activeSelection) return;
						setRenaming({
							projectId: activeSelection.projectId,
							sessionPath: activeSessionEntry.sessionPath,
							title:
								activeSessionEntry.titleOverride ??
								activeSessionEntry.name ??
								activeSessionEntry.firstUserMessagePreview ??
								"",
						});
					}}
					onToggleArchiveSession={() => void handleToggleArchiveActive()}
					onDeleteSession={() => {
						if (!activeSessionEntry || !activeSelection) return;
						setDeleting({
							projectId: activeSelection.projectId,
							session: activeSessionEntry,
						});
					}}
				/>

				{appState.status.type === "failed" && !showConnectionBanner ? (
					<WorkspaceStartupErrorBanner onReconnect={runtime.reconnect} />
				) : null}

				<ChatConversationView
					chat={chat}
					client={client}
					isDesktop={isDesktop}
					sessionKey={activeSessionKey}
					projectId={activeProjectId}
					sessionPath={sessionPath}
					projectName={activeProject ? projectDisplayName(activeProject) : null}
					sessionTitle={activeSessionEntry ? sessionTitle : null}
					projects={appState.projects}
					activeProject={activeProject}
					workPreferences={workPreferences}
					lastSubmission={lastSubmission}
					onSelectProject={(projectId) =>
						void store.selectProject(projectId, { focusComposer: false })
					}
					onFileLink={handleOpenFileLink}
					onOpenFile={canPreviewFiles ? handleOpenToolFilePath : undefined}
					onCopyFeedback={handleMarkdownCopyFeedback}
					sessionMentions={composerSessionMentionsMap}
					compacting={activeCompacting}
					resolveLocalImageUrl={composer.resolveLocalImageUrl}
					canFork={savedSessionOpen}
					onForkMessage={handleForkSession}
					forkingMessageId={forkState.forkingMessageId}
					forkDisabled={
						connState !== "connected" || isBusy || !!forkState.forkingMessageId
					}
					scrollContainerRef={chatScrollRef}
					scrollbarGutterWidth={scrollbarGutterWidth}
				/>

				<WorkspaceComposerDock
					client={client}
					chat={chat}
					composer={composer}
					runConfig={runConfig}
					catalog={catalog}
					queue={queue}
					extensionUi={extensionUi}
					toasts={toasts}
					isDesktop={isDesktop}
					scrollbarGutterWidth={scrollbarGutterWidth}
					showConnectionBanner={showConnectionBanner}
					connState={connState}
					recoveryState={recoveryState}
					activeProjectId={activeProjectId}
					activeSessionKey={activeSessionKey}
					activeCacheKeepAlive={activeCacheKeepAlive}
					queueEntries={queueEntries}
					composerSessionMentions={composerSessionMentions}
					composerSessionMentionsMap={composerSessionMentionsMap}
					activeReadOnly={activeReadOnly}
					enhanceEnabled={enhanceEnabled}
					sendShortcut={
						appState.preferences?.values.sendMessageShortcut ?? "enter"
					}
					predictionUnavailable={predictionUnavailable}
					activeCompacting={activeCompacting}
					activePendingCompact={activePendingCompact}
					canPreviewFiles={canPreviewFiles}
					onReconnect={runtime.reconnect}
					onSignOut={onSignOut}
					onSwitchToBackgroundSession={handleSwitchToBackgroundSession}
					onCancelPendingCompact={runtime.cancelPendingCompact}
					onCompactContext={() => runtime.compactContext()}
					onOpenToolFilePath={handleOpenToolFilePath}
					onPreviewImage={setWorkspaceImagePreview}
				/>

				<WorkspaceOverlayPanels
					workspaceShowing={workspaceShowing}
					hasMountedTerminals={hasMountedTerminals}
					activeTerminal={activeTerminal}
					activeFile={activeFile}
					activeGit={activeGit}
					activeWorkspaceProjectId={activeWorkspaceProjectId}
					projects={appState.projects}
					client={client}
					workspace={workspace}
					terminals={terminals}
					preferences={appState.preferences?.values}
					isDesktop={isDesktop}
					canPreviewFiles={canPreviewFiles}
					headerBtnClass={headerBtnClass}
					toasts={toasts}
					onShowChatLayer={showChatLayer}
					onOpenFileLink={handleOpenFileLink}
					onOpenToolFilePath={handleOpenToolFilePath}
					onPreviewImage={setWorkspaceImagePreview}
				/>

				<ImageLightbox
					src={workspaceImagePreview?.url ?? null}
					alt={workspaceImagePreview?.name ?? ""}
					onClose={() => setWorkspaceImagePreview(null)}
				/>
			</main>

			<WorkspaceSessionDialogs
				store={store}
				client={client}
				appState={appState}
				toasts={toasts}
				isDesktop={isDesktop}
				isBusy={isBusy}
				activeSelection={activeSelection}
				searchOpen={searchOpen}
				renaming={renaming}
				deleting={deleting}
				onCloseSearch={() => setSearchOpen(false)}
				onCloseRename={() => setRenaming(null)}
				onCloseDelete={() => setDeleting(null)}
			/>

			<ToastStack toasts={toasts} />
		</div>
	);
}
