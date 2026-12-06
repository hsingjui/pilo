import type { Connection } from "@shared/api/pi-runtime-types";
import { isDefaultWorkspace, type Project } from "@shared/api/projects-types";

import { t } from "../../../app/state/i18n";

export function projectDisplayName(project: Project): string {
	return isDefaultWorkspace(project)
		? t("sidebar.defaultWorkspace")
		: project.name;
}

export function connectionLabel(connection: Connection): string {
	if (connection.name?.trim()) return connection.name.trim();
	if (connection.kind.type === "local") return t("common.local");
	if (connection.kind.type === "wsl") return t("common.wsl");
	return t("common.ssh");
}

export function connectionEnvLabel(project: Project): string {
	const kind = project.connection.kind;
	if (kind.type === "local") return t("common.local");
	if (kind.type === "wsl")
		return project.connection.name?.trim() || t("common.wsl");
	return project.connection.name?.trim() || t("common.ssh");
}
