import { isDefaultWorkspace, type Project } from "@shared/api/projects-types";

import { hostPerspective } from "../hosts/host-perspective";
import { connectionLabel } from "./connection-label";
import { t } from "../state/i18n";

export function projectLabel(project: Project) {
	return isDefaultWorkspace(project)
		? t("sidebar.defaultWorkspace")
		: project.name;
}

export function projectConnectionLabel({ connection }: Project) {
	const { remoteName } = hostPerspective();
	return remoteName &&
		connection.kind.type === "local" &&
		connection.name === "Local"
		? remoteName
		: connectionLabel(connection, remoteName);
}
