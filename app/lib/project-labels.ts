import { isDefaultWorkspace, type Project } from "@shared/api/projects-types";

import { t } from "../state/i18n";

export function projectDisplayName(project: Project): string {
	return isDefaultWorkspace(project)
		? t("sidebar.defaultWorkspace")
		: project.name;
}
