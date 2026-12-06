import { isDefaultWorkspace, type Project } from "@shared/api/projects-types";

import { sidebarGroups } from "../../../app/shell/sidebar-projects";

/**
 * Picks the initial project for the WebUI in sidebar display order:
 * prefers the first non-default-workspace project, falling back to the
 * first grouped project (or raw project when all connections are hidden).
 */
export function selectDefaultWebProject(
	projects: readonly Project[],
): Project | null {
	const ordered = sidebarGroups(projects).flatMap((group) => group.projects);
	return (
		ordered.find((project) => !isDefaultWorkspace(project)) ??
		ordered[0] ??
		projects.find((project) => !isDefaultWorkspace(project)) ??
		projects[0] ??
		null
	);
}

/**
 * Picks which visible sidebar project starts expanded:
 * prefers the first non-default-workspace project, falling back to the
 * first visible project when only default workspaces are shown.
 */
export function selectDefaultExpandedProjectId(
	groups: readonly { projects: readonly Project[] }[],
): string | null {
	const visible = groups.flatMap((group) => group.projects);
	return (
		visible.find((project) => !isDefaultWorkspace(project))?.id ??
		visible[0]?.id ??
		null
	);
}
