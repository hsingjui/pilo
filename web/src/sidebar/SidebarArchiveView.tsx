import type { Project } from "@shared/api/projects-types";
import type { SidebarSession } from "@shared/sidebar/sidebar-types";
import type { ReactNode } from "react";

import { t } from "../../../app/state/i18n";
import { projectDisplayName } from "../workspace/project-labels";
import { SidebarArchiveSkeleton } from "./SidebarSkeleton";

export interface SidebarArchiveGroup {
	project: Project;
	sessions: SidebarSession[];
}

export interface SidebarArchiveViewProps {
	projectId?: string;
	groups: readonly SidebarArchiveGroup[];
	loading: boolean;
	failed: boolean;
	isDesktop: boolean;
	renderSessionRow: (
		session: SidebarSession,
		showProjectName: boolean,
	) => ReactNode;
}

export function SidebarArchiveView({
	projectId,
	groups,
	loading,
	failed,
	isDesktop,
	renderSessionRow,
}: SidebarArchiveViewProps) {
	return (
		<div
			key={`archive:${projectId ?? "all"}`}
			className="pilo-view-enter flex flex-col gap-3"
		>
			{groups.map(({ project, sessions }) => (
				<div key={project.id} className="flex flex-col gap-1">
					{projectId === undefined ? (
						<div className="px-2">
							<span className="block truncate text-sm font-medium text-sidebar-foreground-muted">
								{projectDisplayName(project)}
							</span>
						</div>
					) : null}
					{sessions.map((session) => renderSessionRow(session, false))}
				</div>
			))}
			{loading && groups.length === 0 ? (
				<SidebarArchiveSkeleton
					isDesktop={isDesktop}
					showProjectHeader={projectId === undefined}
					label={t("sidebar.refreshingSessions")}
				/>
			) : loading || failed || groups.length === 0 ? (
				<div className="px-3 py-6 text-center text-sm text-sidebar-foreground-muted">
					{loading
						? t("sidebar.refreshingSessions")
						: failed
							? t("sidebar.loadArchivedFailed")
							: t("sidebar.noArchivedSessions")}
				</div>
			) : null}
		</div>
	);
}
