import type { PiThinkingLevel } from "@shared/api/pi-runtime-types";

export type ProjectScopedModel = {
	provider: string;
	modelId: string;
	thinkingLevel: PiThinkingLevel | null;
	/** Omitted in legacy data; only true marks a new-chat default. */
	isDefault?: boolean;
};

export type ProjectModelScope = {
	projectId: string;
	/** null inherits Pi; [] is an explicitly empty project override. */
	models: ProjectScopedModel[] | null;
	updatedAtMs: number;
};
