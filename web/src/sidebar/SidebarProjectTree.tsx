import type { Connection } from "@shared/api/pi-runtime-types";
import { isDefaultWorkspace, type Project } from "@shared/api/projects-types";
import type { SidebarSession } from "@shared/sidebar/sidebar-types";
import {
	Archive,
	Check,
	ChevronRight,
	Folder,
	Loader2,
	Monitor,
	MoreHorizontal,
	Server,
	SquarePen,
} from "lucide-react";
import type { ReactNode } from "react";

import { t } from "../../../app/state/i18n";
import { sidebarSessions } from "../../../app/state/sidebar-projects";
import type { AppState } from "../../../app/state/app-state";
import {
	Collapsible,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui";
import { projectDisplayName } from "../workspace/project-labels";
import type { SidebarRowClasses } from "./SidebarSessionRow";
import { SidebarSessionRowsSkeleton } from "./SidebarSkeleton";

export const PROJECT_SESSION_BATCH_SIZE = 50;

export interface SidebarEnvGroup {
	connection: Connection;
	projects: Project[];
}

function sidebarConnectionLabel(connection: Connection): string {
	if (connection.kind.type !== "local" || connection.name !== "Local") {
		return connection.name;
	}
	return t("common.local");
}

export interface SidebarProjectTreeProps {
	state: AppState;
	envGroups: readonly SidebarEnvGroup[];
	selectedProjectId: string | null;
	defaultExpandedProjectId: string | null;
	defaultWorkspaceShown?: Readonly<Record<string, boolean>>;
	sectionOverrides: Readonly<Record<string, boolean>>;
	projectLimits: Readonly<Record<string, number>>;
	isDesktop: boolean;
	classes: SidebarRowClasses;
	onToggleSection: (key: string, defaultExpanded: boolean) => void;
	onLoadSessions: (projectId: string) => void;
	onShowArchive: (scope: { projectId?: string }) => void;
	onNewSession: (projectId: string) => void;
	onShowMoreSessions: (projectId: string, nextLimit: number) => void;
	onDefaultWorkspaceShown?: (connectionId: string, shown: boolean) => void;
	renderSessionRow: (
		session: SidebarSession,
		showProjectName: boolean,
	) => ReactNode;
}

export function SidebarProjectTree({
	state,
	envGroups,
	selectedProjectId,
	defaultExpandedProjectId,
	defaultWorkspaceShown,
	sectionOverrides,
	projectLimits,
	isDesktop,
	classes,
	onToggleSection,
	onLoadSessions,
	onShowArchive,
	onNewSession,
	onShowMoreSessions,
	onDefaultWorkspaceShown,
	renderSessionRow,
}: SidebarProjectTreeProps) {
	const {
		rowRadiusClass,
		rowHeightClass,
		rowActionClass,
		menuTriggerClass,
		rowFrameClass,
	} = classes;

	return (
		<div key="projects-tree" className="pilo-view-enter flex flex-col gap-3">
			{envGroups.map((group) => {
				const envKey = `env:${group.connection.id}`;
				const envExpanded = sectionOverrides[envKey] ?? true;
				const envName = sidebarConnectionLabel(group.connection);
				const EnvIcon = group.connection.kind.type === "ssh" ? Server : Monitor;
				const defaultShown =
					defaultWorkspaceShown?.[group.connection.id] === true;
				return (
					<div key={group.connection.id}>
						<div
							className={`flex ${rowHeightClass} items-center transition-[background-color,border-color] duration-[var(--dur-1)] ${rowRadiusClass} ${rowFrameClass(false)}`}
						>
							<button
								type="button"
								aria-expanded={envExpanded}
								onClick={() => onToggleSection(envKey, true)}
								className={`flex ${rowHeightClass} min-w-0 flex-1 cursor-pointer items-center gap-2 ${rowRadiusClass} px-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-foreground-muted`}
							>
								<EnvIcon className="size-4 shrink-0 text-sidebar-foreground-muted" />
								<span className="min-w-0 flex-1 truncate text-xs leading-snug font-medium text-sidebar-foreground-muted">
									{envName}
								</span>
								<span className="flex h-5 w-4 shrink-0 items-center justify-center">
									<ChevronRight
										className={`pilo-chevron-motion size-3.5 text-sidebar-foreground-muted ${
											envExpanded ? "rotate-90" : ""
										}`}
									/>
								</span>
							</button>

							<DropdownMenu>
								<DropdownMenuTrigger asChild>
									<button
										type="button"
										aria-label={t("sidebar.connectionMenu")}
										className={menuTriggerClass}
									>
										<MoreHorizontal className="size-4" />
									</button>
								</DropdownMenuTrigger>
								<DropdownMenuContent
									sideOffset={4}
									align="end"
									className="w-52"
								>
									<DropdownMenuItem
										disabled={!onDefaultWorkspaceShown}
										onSelect={() =>
											onDefaultWorkspaceShown?.(
												group.connection.id,
												!defaultShown,
											)
										}
										className="justify-between gap-2"
									>
										<span className="min-w-0 flex-1 truncate leading-tight">
											{t("sidebar.showDefaultWorkspace")}
										</span>
										{defaultShown ? (
											<Check className="size-3.5 shrink-0 text-primary" />
										) : null}
									</DropdownMenuItem>
								</DropdownMenuContent>
							</DropdownMenu>
						</div>

						<Collapsible open={envExpanded}>
							<div className="flex flex-col gap-1 pt-1">
								{group.projects.map((project) => {
									const projKey = `project:${project.id}`;
									const defaultExpanded =
										project.id === defaultExpandedProjectId;
									const projExpanded =
										sectionOverrides[projKey] ?? defaultExpanded;
									const index = state.sessionIndexes[project.id];
									const loading = index?.status === "loading";
									const sessions = sidebarSessions(
										state,
										project.id,
										t("app.newChat"),
									);
									const sessionCount = sessions.length;
									const visibleLimit = Math.min(
										sessions.length,
										projectLimits[project.id] ?? PROJECT_SESSION_BATCH_SIZE,
									);
									const isSelectedProject = project.id === selectedProjectId;
									const projectRowHeightClass = isDesktop
										? "min-h-(--pilo-sidebar-project-height)"
										: rowHeightClass;
									const projectActionClass = isDesktop
										? "pointer-events-none inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-foreground-muted opacity-0 transition-[opacity,background-color,color] duration-[var(--dur-1)] group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-sidebar-foreground/15 hover:text-sidebar-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
										: rowActionClass;
									const projectMetaFadeClass = isDesktop
										? "transition-opacity duration-[var(--dur-1)] group-hover:opacity-0 group-focus-within:opacity-0"
										: "";
									return (
										<div key={project.id}>
											<div
												className={`group relative flex ${projectRowHeightClass} items-center transition-[background-color,border-color] duration-[var(--dur-1)] ${rowRadiusClass} ${rowFrameClass(isSelectedProject)}`}
											>
												<button
													type="button"
													aria-expanded={projExpanded}
													onClick={() => {
														onToggleSection(projKey, defaultExpanded);
														if (!projExpanded) {
															onLoadSessions(project.id);
														}
													}}
													className={`flex ${projectRowHeightClass} min-w-0 flex-1 cursor-pointer items-center gap-1.5 ${rowRadiusClass} px-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-foreground-muted`}
												>
													<Folder className="size-3.5 shrink-0 text-sidebar-foreground-muted opacity-80" />
													<span
														translate={
															isDefaultWorkspace(project) ? undefined : "no"
														}
														className={`${
															isDefaultWorkspace(project) ? "" : "notranslate "
														}min-w-0 flex-1 truncate leading-tight font-semibold ${
															isDesktop ? "text-xs" : "text-sm"
														} ${
															isSelectedProject
																? "text-(--pilo-project-selected-foreground)"
																: "text-sidebar-foreground dark:text-sidebar-foreground/75 group-hover:text-sidebar-hover-foreground"
														}`}
													>
														{projectDisplayName(project)}
													</span>
													{loading ? (
														<Loader2
															className={`size-3.5 shrink-0 animate-spin text-sidebar-foreground-muted ${projectMetaFadeClass}`}
														/>
													) : sessionCount > 0 ? (
														<span
															className={`shrink-0 text-xs leading-snug tabular-nums text-sidebar-foreground-muted ${projectMetaFadeClass}`}
														>
															{sessionCount}
														</span>
													) : null}
													<span
														className={`flex h-5 w-4 shrink-0 items-center justify-center ${projectMetaFadeClass}`}
													>
														<ChevronRight
															className={`pilo-chevron-motion size-3.5 text-sidebar-foreground-muted ${
																projExpanded ? "rotate-90" : ""
															}`}
														/>
													</span>
												</button>
												<div
													className={`flex shrink-0 items-center ${
														isDesktop
															? "absolute top-1/2 right-1 z-10 -translate-y-1/2 gap-0.5"
															: ""
													}`}
												>
													<button
														type="button"
														onClick={() =>
															onShowArchive({ projectId: project.id })
														}
														aria-label={t("sidebar.archivedSessions")}
														title={t("sidebar.archivedSessions")}
														className={projectActionClass}
													>
														<Archive
															className={isDesktop ? "size-3.5" : "size-4"}
														/>
													</button>
													<button
														type="button"
														onClick={() => onNewSession(project.id)}
														aria-label={t("sidebar.newSession")}
														title={t("sidebar.newSession")}
														className={projectActionClass}
													>
														<SquarePen
															className={isDesktop ? "size-3.5" : "size-4"}
														/>
													</button>
												</div>
											</div>

											<Collapsible open={projExpanded}>
												{sessions.length === 0 ? (
													loading ? (
														<SidebarSessionRowsSkeleton
															isDesktop={isDesktop}
															label={t("common.loading")}
														/>
													) : (
														<button
															type="button"
															onClick={() => onNewSession(project.id)}
															className={`mt-1 flex ${rowHeightClass} w-full cursor-pointer items-center gap-2 ${rowRadiusClass} pr-2 pl-8 text-left text-sm leading-tight text-sidebar-foreground-muted transition-colors hover:bg-sidebar-hover active:bg-sidebar-hover`}
														>
															<SquarePen className="size-3.5 shrink-0" />
															<span className="min-w-0 flex-1 truncate">
																{t("sidebar.noSessions")} ·{" "}
																{t("sidebar.newSession")}
															</span>
														</button>
													)
												) : (
													<div className="mt-1 flex flex-col gap-1 pb-2">
														{sessions
															.slice(0, visibleLimit)
															.map((session) =>
																renderSessionRow(session, false),
															)}
														{sessions.length > PROJECT_SESSION_BATCH_SIZE ? (
															<div className="flex flex-col items-center gap-1 pt-1">
																<span className="px-2 text-center text-xs leading-snug text-sidebar-foreground-muted">
																	{t("sidebar.loadedSessionCount", {
																		visible: visibleLimit,
																		total: sessions.length,
																	})}
																</span>
																{visibleLimit < sessions.length ? (
																	<button
																		type="button"
																		onClick={() =>
																			onShowMoreSessions(
																				project.id,
																				visibleLimit +
																					PROJECT_SESSION_BATCH_SIZE,
																			)
																		}
																		className={`inline-flex min-h-10 cursor-pointer items-center ${rowRadiusClass} px-3 text-xs leading-snug text-sidebar-foreground-muted transition-colors hover:bg-sidebar-hover hover:text-sidebar-foreground`}
																	>
																		{t("sidebar.viewAll")}
																	</button>
																) : null}
															</div>
														) : null}
													</div>
												)}
											</Collapsible>
										</div>
									);
								})}
							</div>
						</Collapsible>
					</div>
				);
			})}
		</div>
	);
}
