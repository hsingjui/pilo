import { chatSessionKey } from "@shared/api/chat-session-key";
import { isDefaultWorkspace } from "@shared/api/projects-types";
import type { SidebarSession } from "@shared/sidebar/sidebar-types";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";

import { t } from "../../../app/state/i18n";
import {
	recentSessions as buildRecentSessions,
	sessionRowKey,
	sidebarGroups,
	sidebarSessions,
} from "../../../app/state/sidebar-projects";
import {
	activeProject,
	type AppState,
	isDraftSessionId,
	matchesSavedSession,
	type SessionSelection,
} from "../../../app/state/app-state";
import type { AppStore } from "../../../app/state/app-store";
import { useSignal } from "../reactive/react";
import {
	selectDefaultExpandedProjectId,
	selectDefaultWebProject,
} from "../workspace/default-project";
import {
	sidebarRowActionSlotClass,
	sidebarRowHeightClass,
	sidebarRowRadiusClass,
} from "../workspace/layout-classes";
import { projectDisplayName } from "../workspace/project-labels";
import { SidebarFooterControls } from "./SidebarFooterControls";
import {
	type ArchiveScope,
	SidebarHeader,
	type SidebarViewMode,
} from "./SidebarHeader";
import { SidebarProjectTree } from "./SidebarProjectTree";
import { type SidebarRowClasses, SidebarSessionRow } from "./SidebarSessionRow";
import {
	SidebarArchiveSkeleton,
	SidebarProjectListSkeleton,
} from "./SidebarSkeleton";

const SidebarArchiveView = lazy(() =>
	import("./SidebarArchiveView").then((mod) => ({
		default: mod.SidebarArchiveView,
	})),
);

interface WorkspaceSidebarProps {
	store: AppStore;
	isDesktop: boolean;
	open: boolean;
	sidebarVisible: boolean;
	mode: SidebarViewMode;
	onChangeMode: (mode: SidebarViewMode) => void;
	onClose: () => void;
	onOpenSearch: () => void;
	onRenameSession: (target: {
		projectId: string;
		sessionPath: string;
		title: string;
	}) => void;
	onDeleteError?: (message: string) => void;
	onArchiveNotice?: (archived: boolean, error?: string) => void;
	onDefaultWorkspaceShown?: (connectionId: string, shown: boolean) => void;
}

function isSidebarSessionSelected(
	selection: SessionSelection | null,
	session: SidebarSession,
): boolean {
	if (!selection || selection.projectId !== session.projectId) return false;
	return session.sessionPath
		? matchesSavedSession(selection, session.projectId, session.sessionPath)
		: selection.sessionId === session.id;
}

/**
 * Mirrors desktop `ProjectSection` selection: a project row is only selected
 * when viewing an unstarted draft for that project (once a session or draft has
 * its own sidebar row, only that row is selected).
 */
function resolveSelectedProjectId(state: AppState): string | null {
	const open = state.navigation.session;
	if (open === null) {
		return state.navigation.projectId ?? activeProject(state)?.id ?? null;
	}
	if (open.sessionPath || open.sessionId === undefined) return null;
	const key = chatSessionKey(open.projectId, open.sessionId);
	if (
		state.pendingDrafts.has(key) ||
		state.sentDrafts?.has(key) ||
		(isDraftSessionId(open.sessionId) && state.sendIssues?.has(key))
	) {
		return null;
	}
	return open.projectId;
}

export function WorkspaceSidebar({
	store,
	isDesktop,
	open,
	sidebarVisible,
	mode,
	onChangeMode,
	onClose,
	onOpenSearch,
	onRenameSession,
	onDeleteError,
	onArchiveNotice,
	onDefaultWorkspaceShown,
}: WorkspaceSidebarProps) {
	const state = useSignal(store.state);

	const [archiveView, setArchiveView] = useState<ArchiveScope | null>(null);
	const [confirmingDeleteKey, setConfirmingDeleteKey] = useState<string | null>(
		null,
	);
	const [sectionOverrides, setSectionOverrides] = useState<
		Record<string, boolean>
	>({});
	const [projectLimits, setProjectLimits] = useState<Record<string, number>>(
		{},
	);
	const [nowMs, setNowMs] = useState(() => Date.now());

	const showSessionTime = state.preferences?.values.showSessionTime === true;

	useEffect(() => {
		if (!open) {
			setConfirmingDeleteKey(null);
		}
	}, [open]);

	useEffect(() => {
		if (!sidebarVisible || !showSessionTime) return;
		setNowMs(Date.now());
		const timer = setInterval(() => setNowMs(Date.now()), 15_000);
		return () => clearInterval(timer);
	}, [sidebarVisible, showSessionTime]);

	const showArchive = (scope: ArchiveScope | null) => {
		setConfirmingDeleteKey(null);
		setArchiveView(scope);
	};

	const activeSelection = state.navigation.session;
	const activeProjectId = state.navigation.projectId;
	const selectedProjectId = resolveSelectedProjectId(state);
	const projects = state.projects;
	const defaultWorkspaceShown =
		state.preferences?.values.defaultWorkspaceVisibility;

	const envGroups = useMemo(
		() =>
			sidebarGroups(projects).map((group) => ({
				...group,
				projects: group.projects.filter(
					(project) =>
						!isDefaultWorkspace(project) ||
						defaultWorkspaceShown?.[group.connection.id] === true,
				),
			})),
		[projects, defaultWorkspaceShown],
	);

	const defaultExpandedProjectId = useMemo(() => {
		if (
			activeProjectId &&
			envGroups.some((group) =>
				group.projects.some((project) => project.id === activeProjectId),
			)
		) {
			return activeProjectId;
		}
		return selectDefaultExpandedProjectId(envGroups);
	}, [activeProjectId, envGroups]);

	const projectNameById = useMemo(
		() =>
			new Map(
				projects.map((project) => [project.id, projectDisplayName(project)]),
			),
		[projects],
	);

	// Load sessions for the default-expanded project when the sidebar opens.
	useEffect(() => {
		if (!sidebarVisible || !defaultExpandedProjectId) return;
		if (!store.state().sessionIndexes[defaultExpandedProjectId]) {
			void store.loadSessions(defaultExpandedProjectId);
		}
	}, [sidebarVisible, defaultExpandedProjectId, store]);

	// Lazily load cached sessions for projects covered by the archive view.
	useEffect(() => {
		if (!archiveView) return;
		const targets =
			archiveView.projectId === undefined
				? projects
				: projects.filter((project) => project.id === archiveView.projectId);
		const indexes = store.state().sessionIndexes;
		for (const project of targets) {
			const index = indexes[project.id];
			if (!index || index.status === "failed") {
				void store.loadCachedSessions(project.id);
			}
		}
	}, [archiveView, projects, store]);

	const recent = useMemo(() => {
		if (!sidebarVisible || mode !== "recent") return [];
		return buildRecentSessions(state, t("app.newChat"));
	}, [sidebarVisible, mode, state]);

	const archiveData = useMemo(() => {
		if (!archiveView) {
			return { groups: [], loading: false, failed: false };
		}
		const scoped =
			archiveView.projectId === undefined
				? projects
				: projects.filter((project) => project.id === archiveView.projectId);
		const groups = scoped
			.map((project) => ({
				project,
				sessions: sidebarSessions(
					state,
					project.id,
					t("app.newChat"),
					"archived",
				).sort((a, b) => (b.archivedAt ?? 0) - (a.archivedAt ?? 0)),
			}))
			.filter(({ sessions }) => sessions.length > 0)
			.sort(
				(a, b) =>
					(b.sessions[0]?.archivedAt ?? 0) - (a.sessions[0]?.archivedAt ?? 0),
			);
		const loading = scoped.some(({ id }) => {
			const status = state.sessionIndexes[id]?.status;
			return status === undefined || status === "loading";
		});
		const failed = scoped.some(
			({ id }) => state.sessionIndexes[id]?.status === "failed",
		);
		return { groups, loading, failed };
	}, [archiveView, projects, state]);

	const toggleSection = (key: string, defaultExpanded: boolean) => {
		setSectionOverrides((prev) => ({
			...prev,
			[key]: !(prev[key] ?? defaultExpanded),
		}));
	};

	const handleSelectSession = (session: SidebarSession) => {
		setConfirmingDeleteKey(null);
		if (session.sessionPath) {
			store.selectSession(session.projectId, session.sessionPath);
		} else {
			store.selectDraft(session.projectId, session.id);
		}
		if (!isDesktop) onClose();
	};

	const handleNewSession = (projectId?: string) => {
		setConfirmingDeleteKey(null);
		const targetProjectId =
			projectId ?? activeProjectId ?? selectDefaultWebProject(projects)?.id;
		if (!targetProjectId) return;
		void store.selectProject(targetProjectId, { focusComposer: true });
		if (!isDesktop) onClose();
	};

	const handleToggleArchive = async (
		session: SidebarSession,
		archived: boolean,
	) => {
		try {
			if (archived) {
				await store.archiveSession(session.projectId, session.sessionPath);
			} else {
				await store.unarchiveSession(session.projectId, session.sessionPath);
			}
			onArchiveNotice?.(archived);
		} catch (error) {
			onArchiveNotice?.(
				archived,
				error instanceof Error ? error.message : String(error),
			);
		}
	};

	const handleConfirmDelete = async (session: SidebarSession) => {
		setConfirmingDeleteKey(null);
		try {
			await store.deleteSession(session.projectId, session.sessionPath);
		} catch (error) {
			onDeleteError?.(error instanceof Error ? error.message : String(error));
		}
	};

	const classes = useMemo<SidebarRowClasses>(() => {
		const rowRadiusClass = sidebarRowRadiusClass(isDesktop);
		const rowHeightClass = sidebarRowHeightClass(isDesktop);
		const actionSlotClass = sidebarRowActionSlotClass(isDesktop);
		const rowActionClass = isDesktop
			? `inline-flex ${actionSlotClass} shrink-0 cursor-pointer items-center justify-center ${rowRadiusClass} text-sidebar-foreground-muted transition-[background-color,color,transform] duration-[var(--dur-1)] hover:bg-sidebar-hover hover:text-sidebar-foreground active:scale-[0.94]`
			: `inline-flex ${actionSlotClass} shrink-0 cursor-pointer items-center justify-center ${rowRadiusClass} text-sidebar-foreground-muted transition-[background-color,color,transform] duration-[var(--dur-1)] hover:bg-sidebar-hover active:scale-[0.94] active:bg-sidebar-hover hover:text-sidebar-foreground`;
		const menuTriggerClass = isDesktop
			? `inline-flex ${actionSlotClass} shrink-0 cursor-pointer items-center justify-center ${rowRadiusClass} text-sidebar-foreground-muted transition-[background-color,color,opacity] duration-[var(--dur-1)] hover:bg-sidebar-hover hover:text-sidebar-foreground active:bg-sidebar-hover data-[state=open]:bg-sidebar-hover data-[state=open]:text-sidebar-foreground`
			: `inline-flex ${actionSlotClass} shrink-0 cursor-pointer items-center justify-center ${rowRadiusClass} text-sidebar-foreground-muted transition-[background-color,color] duration-[var(--dur-1)] hover:bg-sidebar-hover active:bg-sidebar-hover hover:text-sidebar-foreground data-[state=open]:bg-sidebar-hover data-[state=open]:text-sidebar-foreground`;
		const rowFrameClass = (isSelected: boolean, isMenuOpen = false) =>
			isDesktop
				? isSelected
					? "border pilo-sidebar-selected"
					: isMenuOpen
						? "border border-transparent bg-sidebar-hover"
						: "border border-transparent hover:bg-sidebar-hover"
				: isSelected
					? "pilo-mobile-selected"
					: isMenuOpen
						? "bg-sidebar-hover"
						: "hover:bg-sidebar-hover active:bg-sidebar-hover";
		return {
			rowRadiusClass,
			rowHeightClass,
			rowActionClass,
			menuTriggerClass,
			rowFrameClass,
		};
	}, [isDesktop]);

	const renderSessionRow = (
		session: SidebarSession,
		showProjectName = false,
	) => {
		const key = sessionRowKey(session);
		const selected = isSidebarSessionSelected(activeSelection, session);
		const unread =
			Boolean(session.unread) &&
			!store.isViewingSession(session.projectId, session.sessionPath);
		return (
			<SidebarSessionRow
				key={key}
				session={session}
				rowKey={key}
				isDesktop={isDesktop}
				selected={selected}
				unread={unread}
				confirming={confirmingDeleteKey === key}
				showSessionTime={showSessionTime}
				nowMs={nowMs}
				projectName={
					showProjectName ? projectNameById.get(session.projectId) : undefined
				}
				classes={classes}
				onSelect={handleSelectSession}
				onCloseMobile={onClose}
				onRename={onRenameSession}
				onRefreshProject={(projectId) => void store.loadSessions(projectId)}
				onToggleArchive={(s, archived) => void handleToggleArchive(s, archived)}
				onRequestDelete={setConfirmingDeleteKey}
				onConfirmDelete={(s) => void handleConfirmDelete(s)}
			/>
		);
	};

	return (
		<aside
			className={`flex flex-col bg-sidebar text-sidebar-foreground select-none ${
				isDesktop ? "pilo-sidebar-surface overflow-hidden" : "h-full w-full"
			}`}
			style={
				isDesktop
					? undefined
					: {
							paddingTop: "env(safe-area-inset-top, 0px)",
							paddingBottom: "max(0.5rem, env(safe-area-inset-bottom, 0px))",
							paddingLeft: "env(safe-area-inset-left, 0px)",
						}
			}
		>
			<SidebarHeader
				isDesktop={isDesktop}
				mode={mode}
				archiveView={archiveView}
				archiveProjectName={
					archiveView?.projectId
						? projectNameById.get(archiveView.projectId)
						: undefined
				}
				hasProjects={projects.length > 0}
				classes={classes}
				onOpenSearch={onOpenSearch}
				onCloseMobile={onClose}
				onNewSession={() => handleNewSession()}
				onChangeMode={onChangeMode}
				onShowArchive={showArchive}
			/>

			{/* Scrollable session tree / recent / archived list */}
			<div className="scrollbar-none min-h-0 flex-1 overflow-y-auto px-3 pb-4">
				{archiveView ? (
					<Suspense
						fallback={
							<SidebarArchiveSkeleton
								isDesktop={isDesktop}
								showProjectHeader={!archiveView.projectId}
								label={t("common.loading")}
							/>
						}
					>
						<SidebarArchiveView
							projectId={archiveView.projectId}
							groups={archiveData.groups}
							loading={archiveData.loading}
							failed={archiveData.failed}
							isDesktop={isDesktop}
							renderSessionRow={renderSessionRow}
						/>
					</Suspense>
				) : state.status.type === "starting" ? (
					<SidebarProjectListSkeleton isDesktop={isDesktop} />
				) : mode === "recent" ? (
					recent.length === 0 ? (
						<div
							key="recent-empty"
							className="pilo-view-enter px-3 py-10 text-center text-sm leading-tight text-sidebar-foreground-muted"
						>
							{t("sidebar.noSessions")}
						</div>
					) : (
						<div
							key="recent-list"
							className="pilo-view-enter flex flex-col gap-1"
						>
							{recent.map((session) => renderSessionRow(session, true))}
						</div>
					)
				) : envGroups.length === 0 ? (
					<div
						key="projects-empty"
						className="pilo-view-enter px-3 py-10 text-center text-sm leading-tight text-sidebar-foreground-muted"
					>
						{projects.length === 0
							? t("app.addProjectFirst")
							: t("sidebar.noSessions")}
					</div>
				) : (
					<SidebarProjectTree
						state={state}
						envGroups={envGroups}
						selectedProjectId={selectedProjectId}
						defaultExpandedProjectId={defaultExpandedProjectId}
						defaultWorkspaceShown={defaultWorkspaceShown}
						sectionOverrides={sectionOverrides}
						projectLimits={projectLimits}
						isDesktop={isDesktop}
						classes={classes}
						onToggleSection={toggleSection}
						onLoadSessions={(projectId) => void store.loadSessions(projectId)}
						onShowArchive={showArchive}
						onNewSession={handleNewSession}
						onShowMoreSessions={(projectId, nextLimit) =>
							setProjectLimits((prev) => ({ ...prev, [projectId]: nextLimit }))
						}
						onDefaultWorkspaceShown={onDefaultWorkspaceShown}
						renderSessionRow={renderSessionRow}
					/>
				)}
			</div>

			<SidebarFooterControls
				isDesktop={isDesktop}
				archiveActive={archiveView !== null}
				classes={classes}
				onToggleArchive={() =>
					showArchive(
						archiveView !== null && archiveView.projectId === undefined
							? null
							: {},
					)
				}
			/>
		</aside>
	);
}
