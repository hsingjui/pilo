import type { Project } from "@shared/api/projects-types";

import { hostPerspective } from "../hosts/host-perspective";
import { projectDisplayName } from "../lib/project-labels";
import { connectionLabel } from "./connection-label";

export const projectLabel = projectDisplayName;

export function projectConnectionLabel({ connection }: Project) {
	const { remoteName } = hostPerspective();
	return remoteName &&
		connection.kind.type === "local" &&
		connection.name === "Local"
		? remoteName
		: connectionLabel(connection, remoteName);
}
