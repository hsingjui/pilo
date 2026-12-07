import type { Project } from "@shared/api/projects-types";

import { projectDisplayName } from "../../../app/lib/project-labels";
import { t } from "../../../app/state/i18n";

export { projectDisplayName };

export function connectionEnvLabel(project: Project): string {
	const kind = project.connection.kind;
	if (kind.type === "local") return t("common.local");
	if (kind.type === "wsl")
		return project.connection.name?.trim() || t("common.wsl");
	return project.connection.name?.trim() || t("common.ssh");
}
