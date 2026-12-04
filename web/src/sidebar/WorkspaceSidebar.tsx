import { useMemo, useState } from "react";

import { chatSessionKey } from "@shared/api/chat-session-key";
import type { Project } from "@shared/api/projects-types";
import type { SessionIndexEntry } from "@shared/api/sessions-types";
import { chatRuntimeShowsActivity } from "@shared/chat/chat-session-runtime-model";

import { t } from "../../../app/shell/i18n";
import {
	isSessionUnread,
	type AppState,
	type SessionSelection,
} from "../../../app/state/app-state";
import type { AppStore } from "../../../app/state/app-store";
import { useSignal } from "../reactive/react";
import {
	colorSchemePreference,
	cycleColorSchemePreference,
	cycleWebFontScale,
	fontScale,
} from "../remote/theme";

export interface WorkspaceSidebarProps {
	store: AppStore;
	isDesktop: boolean;
	open: boolean;
	onClose: () => void;
	onSignOut: () => void;
	onRenameSession: (projectId: string, session: SessionIndexEntry) => void;
	onDeleteSession: (projectId: string, session: SessionIndexEntry) => void;
}

function formatRelativeTime(isoDate?: string | null): string {
	if (!isoDate) return "";
	const timestampMs = Date.parse(isoDate);
	if (!Number.isFinite(timestampMs)) return "";
	const diffSec = Math.max(0, Math.floor((Date.now() - timestampMs) / 1000));
	if (diffSec < 60) return "now";
	const diffMin = Math.floor(diffSec / 60);
	if (diffMin < 60) return `${diffMin}m`;
	const diffHour = Math.floor(diffMin / 60);
	if (diffHour < 24) return `${diffHour}h`;
	const diffDay = Math.floor(diffHour / 24);
	if (diffDay < 30) return `${diffDay}d`;
	return `${Math.floor(diffDay / 30)}mo`;
}

function sessionDisplayTitle(session: SessionIndexEntry): string {
	return (
		session.titleOverride?.trim() ||
		session.name?.trim() ||
		session.firstUserMessagePreview?.trim() ||
		t("sidebar.newSession")
	);
}

function isSessionSelected(
	selection: SessionSelection | null,
	projectId: string,
	sessionPath: string,
): boolean {
	return (
		selection?.projectId === projectId && selection.sessionPath === sessionPath
	);
}

function isSessionRunning(
	state: AppState,
	projectId: string,
	session: SessionIndexEntry,
): boolean {
	const key = chatSessionKey(projectId, session.piSessionId);
	const byPath = state.chatSessions.some(
		(chat) =>
			chat.projectId === projectId &&
			(chat.sessionPath === session.sessionPath || chat.sessionKey === key) &&
			chatRuntimeShowsActivity(chat),
	);
	if (byPath) return true;
	return Boolean(state.runningSince[key]);
}

export function WorkspaceSidebar({
	store,
	isDesktop,
	open,
	onClose,
	onSignOut,
	onRenameSession,
	onDeleteSession,
}: WorkspaceSidebarProps) {
	const state = useSignal(store.state);
	const scheme = useSignal(colorSchemePreference);
	const currentFontScale = useSignal(fontScale);
	const [query, setQuery] = useState("");
	const [showArchived, setShowArchived] = useState(false);
	const [collapsedProjects, setCollapsedProjects] = useState<
		Record<string, boolean>
	>({});

	const normalizedQuery = query.trim().toLowerCase();

	const projectGroups = useMemo(() => {
		return state.projects.map((project: Project) => {
			const index = state.sessionIndexes[project.id];
			const allSessions = index?.sessions ?? [];
			const filtered = allSessions.filter((session) => {
				if (!showArchived && Boolean(session.archivedAt)) return false;
				if (!normalizedQuery) return true;
				const haystack = [
					project.name,
					session.titleOverride ?? "",
					session.name ?? "",
					session.firstUserMessagePreview ?? "",
				]
					.join(" ")
					.toLowerCase();
				return haystack.includes(normalizedQuery);
			});
			return {
				project,
				status: index?.status ?? "loading",
				sessions: filtered,
			};
		});
	}, [state.projects, state.sessionIndexes, showArchived, normalizedQuery]);

	const toggleProject = (projectId: string) => {
		setCollapsedProjects((prev) => ({
			...prev,
			[projectId]: !prev[projectId],
		}));
	};

	const handleSelectSession = (projectId: string, sessionPath: string) => {
		store.selectSession(projectId, sessionPath);
		if (!isDesktop) onClose();
	};

	const handleNewSession = (projectId: string) => {
		store.selectProject(projectId, { focusComposer: true });
		if (!isDesktop) onClose();
	};

	if (!isDesktop && !open) return null;

	const fontLabel =
		currentFontScale === "small"
			? "A-"
			: currentFontScale === "large"
				? "A+"
				: "A";

	const sidebarContent = (
		<aside
			aria-label="Sessions"
			className="flex h-full w-[280px] max-w-[85vw] shrink-0 flex-col border-r border-border bg-card text-card-foreground select-none"
		>
			{/* Brand & new chat header */}
			<div className="flex items-center justify-between gap-2 border-b border-border px-3.5 py-3">
				<div className="flex min-w-0 items-center gap-2">
					<span
						className={`h-2 w-2 shrink-0 rounded-full ${
							state.status.type === "ready"
								? "bg-status-success"
								: state.status.type === "starting"
									? "bg-status-warning animate-pulse"
									: "bg-status-danger"
						}`}
					/>
					<span className="truncate text-sm font-semibold tracking-tight">
						Pilo
					</span>
				</div>
				<div className="flex items-center gap-1">
					{state.projects[0] ? (
						<button
							type="button"
							onClick={() =>
								handleNewSession(
									state.navigation.projectId ?? state.projects[0].id,
								)
							}
							className="rounded-md bg-secondary px-2 py-1 text-xs font-medium text-secondary-foreground hover:bg-hover transition-colors"
							title={t("sidebar.newSession")}
						>
							+ {t("sidebar.newSession")}
						</button>
					) : null}
					{!isDesktop ? (
						<button
							type="button"
							onClick={onClose}
							aria-label="Close sidebar"
							className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							×
						</button>
					) : null}
				</div>
			</div>

			{/* Search */}
			<div className="px-3 py-2.5">
				<input
					type="search"
					value={query}
					onChange={(e) => setQuery(e.target.value)}
					placeholder="Search sessions…"
					className="h-9 w-full rounded-lg border border-input bg-background px-3 text-xs text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-ring"
				/>
			</div>

			{/* Project & session list */}
			<div className="flex-1 overflow-y-auto px-2 pb-3">
				{state.status.type === "starting" && state.projects.length === 0 ? (
					<div className="px-3 py-6 text-center text-xs text-muted-foreground">
						Loading workspace…
					</div>
				) : state.projects.length === 0 ? (
					<div className="px-3 py-6 text-center text-xs text-muted-foreground">
						No projects connected
					</div>
				) : (
					<div className="space-y-3">
						{projectGroups.map(({ project, status, sessions }) => {
							const collapsed = Boolean(collapsedProjects[project.id]);
							const branch = project.metadata.gitBranch;
							return (
								<div key={project.id} className="space-y-0.5">
									<div className="group flex items-center justify-between gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover/60">
										<button
											type="button"
											onClick={() => toggleProject(project.id)}
											className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
										>
											<span className="w-3 text-[10px]">
												{collapsed ? "▸" : "▾"}
											</span>
											<span className="truncate font-semibold text-foreground/85">
												{project.name}
											</span>
											{branch ? (
												<span className="truncate rounded bg-secondary px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
													{branch}
												</span>
											) : null}
										</button>
										<button
											type="button"
											onClick={() => handleNewSession(project.id)}
											title={t("sidebar.newSession")}
											className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-hover hover:text-foreground"
										>
											+
										</button>
									</div>

									{!collapsed ? (
										<div className="space-y-0.5 pl-1">
											{status === "loading" && sessions.length === 0 ? (
												<div className="px-3 py-2 text-xs text-muted-foreground">
													Loading…
												</div>
											) : sessions.length === 0 ? (
												<div className="px-3 py-1.5 text-xs text-muted-foreground/75">
													{t("sidebar.noSessions")}
												</div>
											) : (
												sessions.map((session) => {
													const selected = isSessionSelected(
														state.navigation.session,
														project.id,
														session.sessionPath,
													);
													const running = isSessionRunning(
														state,
														project.id,
														session,
													);
													const unread = isSessionUnread(
														state,
														project.id,
														session.sessionPath,
													);
													const isArchived = Boolean(session.archivedAt);
													return (
														<div
															key={session.sessionPath}
															className={`group/row flex min-h-[40px] items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm transition-colors ${
																selected
																	? "bg-secondary text-secondary-foreground font-medium"
																	: "text-foreground/85 hover:bg-hover"
															}`}
														>
															<button
																type="button"
																onClick={() =>
																	handleSelectSession(
																		project.id,
																		session.sessionPath,
																	)
																}
																className="flex min-w-0 flex-1 items-center gap-2 text-left"
															>
																{running ? (
																	<span
																		className="h-2 w-2 shrink-0 rounded-full bg-status-success animate-pulse"
																		title="Running"
																	/>
																) : unread ? (
																	<span
																		className="h-2 w-2 shrink-0 rounded-full bg-primary"
																		title="Unread"
																	/>
																) : (
																	<span className="h-2 w-2 shrink-0 rounded-full bg-transparent" />
																)}
																<span className="truncate text-[13px] leading-snug">
																	{sessionDisplayTitle(session)}
																</span>
															</button>
															<span className="shrink-0 text-[11px] text-muted-foreground group-hover/row:hidden">
																{formatRelativeTime(
																	session.lastMessageAt ?? session.updatedAt,
																)}
															</span>
															<div className="hidden shrink-0 items-center gap-0.5 group-hover/row:flex">
																<button
																	type="button"
																	onClick={(e) => {
																		e.stopPropagation();
																		onRenameSession(project.id, session);
																	}}
																	title={t("sidebar.rename")}
																	className="rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-background hover:text-foreground"
																>
																	✎
																</button>
																<button
																	type="button"
																	onClick={(e) => {
																		e.stopPropagation();
																		if (isArchived) {
																			void store.unarchiveSession(
																				project.id,
																				session.sessionPath,
																			);
																		} else {
																			void store.archiveSession(
																				project.id,
																				session.sessionPath,
																			);
																		}
																	}}
																	title={isArchived ? "Unarchive" : "Archive"}
																	className="rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-background hover:text-foreground"
																>
																	{isArchived ? "↩" : "⇩"}
																</button>
																<button
																	type="button"
																	onClick={(e) => {
																		e.stopPropagation();
																		onDeleteSession(project.id, session);
																	}}
																	title={t("common.delete")}
																	className="rounded px-1 py-0.5 text-[11px] text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
																>
																	✕
																</button>
															</div>
														</div>
													);
												})
											)}
										</div>
									) : null}
								</div>
							);
						})}
					</div>
				)}
			</div>

			{/* Footer controls */}
			<div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-border px-3 py-2.5 text-xs">
				<div className="flex items-center gap-1">
					<button
						type="button"
						onClick={() => setShowArchived((v) => !v)}
						className={`rounded-md px-2 py-1 transition-colors ${
							showArchived
								? "bg-secondary text-secondary-foreground font-medium"
								: "text-muted-foreground hover:bg-hover hover:text-foreground"
						}`}
					>
						Archived
					</button>
					<button
						type="button"
						onClick={() => cycleColorSchemePreference()}
						title="Color scheme"
						className="rounded-md px-2 py-1 text-muted-foreground hover:bg-hover hover:text-foreground transition-colors"
					>
						{scheme === "dark" ? "Dark" : scheme === "light" ? "Light" : "Auto"}
					</button>
					<button
						type="button"
						onClick={() => cycleWebFontScale()}
						title="Font size"
						className="rounded-md px-2 py-1 text-muted-foreground hover:bg-hover hover:text-foreground transition-colors"
					>
						{fontLabel}
					</button>
				</div>
				<button
					type="button"
					onClick={onSignOut}
					className="rounded-md px-2 py-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive transition-colors"
				>
					{t("settings.remoteSignOut")}
				</button>
			</div>
		</aside>
	);

	if (isDesktop) return sidebarContent;

	return (
		<div className="fixed inset-0 z-40 flex">
			<div
				className="fixed inset-0 bg-black/45 backdrop-blur-[1px]"
				onClick={onClose}
				aria-hidden="true"
			/>
			<div className="relative z-10 flex h-full">{sidebarContent}</div>
		</div>
	);
}
