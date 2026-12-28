import {
	PI_THINKING_LEVELS,
	type PiModel,
	type PiThinkingLevel,
} from "@shared/api/pi-runtime-types";
import type {
	ProjectModelScope,
	ProjectScopedModel,
} from "@shared/project-model-scope";

export function piModelKey(provider: string, id: string): string {
	return `${provider}\0${id}`;
}

export function piModelsMatch(
	a: Pick<PiModel, "provider" | "id"> | null | undefined,
	b: Pick<PiModel, "provider" | "id"> | null | undefined,
): boolean {
	return Boolean(a && b && a.provider === b.provider && a.id === b.id);
}

export function findMatchingPiModel(
	models: readonly PiModel[],
	model: Pick<PiModel, "provider" | "id"> | null | undefined,
): PiModel | null {
	if (!model) return null;
	return models.find((candidate) => piModelsMatch(candidate, model)) ?? null;
}

export function getPiQuickCycleModels(models: readonly PiModel[]): PiModel[] {
	const scoped: PiModel[] = [];
	for (const model of models) {
		const scopeOrder = model.scopeOrder;
		if (typeof scopeOrder !== "number") continue;
		const insertAt = scoped.findIndex(
			(candidate) => (candidate.scopeOrder ?? 0) > scopeOrder,
		);
		if (insertAt === -1) scoped.push(model);
		else scoped.splice(insertAt, 0, model);
	}
	return scoped.length > 0 ? scoped : [...models];
}

export function isPiScopeCatalogResolved(models: readonly PiModel[]): boolean {
	return models.every(
		(model) =>
			model.scopeOrder !== undefined && model.scopeThinkingLevel !== undefined,
	);
}

export function getProjectScopeModels(
	models: readonly PiModel[],
	scope: ProjectModelScope | null,
	catalog: readonly PiModel[] = models,
): PiModel[] {
	if (!scope) return [];
	if (scope.models === null)
		return getPiQuickCycleModels(catalog).flatMap((entry) => {
			const model = findMatchingPiModel(models, entry);
			return model
				? [
						{
							...entry,
							...model,
							scopeOrder: entry.scopeOrder,
							scopeThinkingLevel: entry.scopeThinkingLevel,
						},
					]
				: [];
		});
	return scope.models.flatMap((entry, scopeOrder) => {
		const model = findMatchingPiModel(models, {
			provider: entry.provider,
			id: entry.modelId,
		});
		return model
			? [{ ...model, scopeOrder, scopeThinkingLevel: entry.thinkingLevel }]
			: [];
	});
}

export function getProjectScopeDefaultModel(
	models: readonly PiModel[],
	scope: ProjectModelScope | null,
): PiModel | null {
	const scopeOrder = scope?.models?.findIndex((entry) => entry.isDefault) ?? -1;
	const entry = scope?.models?.[scopeOrder];
	if (!entry) return null;
	const model = findMatchingPiModel(models, {
		provider: entry.provider,
		id: entry.modelId,
	});
	return model
		? { ...model, scopeOrder, scopeThinkingLevel: entry.thinkingLevel }
		: null;
}

export function getProjectScopeDraft(
	models: readonly PiModel[],
	scope: ProjectModelScope,
): ProjectScopedModel[] {
	return (
		scope.models?.map((entry) => ({
			...entry,
			isDefault: entry.isDefault ?? false,
		})) ??
		getPiQuickCycleModels(models).map((model) => ({
			provider: model.provider,
			modelId: model.id,
			thinkingLevel: model.scopeThinkingLevel ?? null,
			isDefault: false,
		}))
	);
}

export type ProjectScopeDraft = {
	initial: readonly ProjectScopedModel[];
	models: ProjectScopedModel[];
	/** 草稿中是否显式选择了“恢复 Pi 默认”（保存时写 null，取消时可收回）。 */
	inheritPi?: boolean;
	initialInherited?: boolean;
};

function scopeMemberMatches(
	entry: ProjectScopedModel,
	provider: string,
	modelId: string,
): boolean {
	return entry.provider === provider && entry.modelId === modelId;
}

export function projectScopeDraftHasModel(
	draft: ProjectScopeDraft | null,
	provider: string,
	modelId: string,
): boolean {
	return (
		draft?.models.some((entry) =>
			scopeMemberMatches(entry, provider, modelId),
		) ?? false
	);
}

export function isProjectScopeDraftDirty(
	draft: ProjectScopeDraft | null,
): boolean {
	if (draft === null) return false;
	if (Boolean(draft.inheritPi) !== Boolean(draft.initialInherited)) {
		return true;
	}
	if (draft.inheritPi) return false;
	return JSON.stringify(draft.initial) !== JSON.stringify(draft.models);
}

/** Keep removed initial members visible so they can be re-added. */
export function getUnavailableProjectScopeDraftModels(
	draft: ProjectScopeDraft,
	available: readonly PiModel[],
): ProjectScopedModel[] {
	return [...draft.initial, ...draft.models].filter(
		(entry, index, entries) =>
			!available.some((model) =>
				scopeMemberMatches(entry, model.provider, model.id),
			) &&
			entries.findIndex((candidate) =>
				scopeMemberMatches(candidate, entry.provider, entry.modelId),
			) === index,
	);
}

export function toggleProjectScopeDraftModel(
	draft: ProjectScopeDraft,
	provider: string,
	modelId: string,
): ProjectScopeDraft {
	const matches = (entry: ProjectScopedModel) =>
		scopeMemberMatches(entry, provider, modelId);
	if (draft.models.some(matches)) {
		return {
			...draft,
			inheritPi: false,
			models: draft.models.filter((entry) => !matches(entry)),
		};
	}
	const entry = draft.initial.find(matches) ?? {
		provider,
		modelId,
		thinkingLevel: null,
	};
	return {
		...draft,
		inheritPi: false,
		models: [...draft.models, { ...entry, isDefault: false }],
	};
}

export function addProjectScopeDraftModels(
	draft: ProjectScopeDraft,
	models: readonly PiModel[],
): ProjectScopeDraft {
	const additions = models
		.filter(
			(model) => !projectScopeDraftHasModel(draft, model.provider, model.id),
		)
		.map((model) => ({
			provider: model.provider,
			modelId: model.id,
			thinkingLevel:
				draft.initial.find((entry) =>
					scopeMemberMatches(entry, model.provider, model.id),
				)?.thinkingLevel ?? null,
			isDefault: false,
		}));
	if (additions.length === 0) return draft;
	return {
		...draft,
		inheritPi: false,
		models: [...draft.models, ...additions],
	};
}

export function toggleProjectScopeDefaultModel(
	models: readonly PiModel[],
	scope: ProjectModelScope,
	model: PiModel,
): ProjectScopedModel[] {
	const current = scope.models?.find((entry) => entry.isDefault);
	const wasDefault =
		current && scopeMemberMatches(current, model.provider, model.id);
	const next = getProjectScopeDraft(models, scope);
	for (const entry of next) {
		entry.isDefault =
			!wasDefault && scopeMemberMatches(entry, model.provider, model.id);
	}
	return next;
}

export function getProjectScopeModelThinkingLevel(
	scope: ProjectModelScope | null | undefined,
	model:
		| (Pick<PiModel, "provider" | "id"> & {
				scopeThinkingLevel?: PiThinkingLevel | null;
		  })
		| null
		| undefined,
	catalogModels?: readonly PiModel[],
): PiThinkingLevel | null {
	if (!scope || !model) return null;
	if (scope.models === null) {
		const matched = catalogModels
			? (findMatchingPiModel(catalogModels, model) ?? model)
			: model;
		return matched.scopeThinkingLevel ?? null;
	}
	const entry = scope.models.find((candidate) =>
		scopeMemberMatches(candidate, model.provider, model.id),
	);
	return entry?.thinkingLevel ?? null;
}

export function toggleProjectScopeModelThinkingLevel(
	models: readonly PiModel[],
	scope: ProjectModelScope,
	model: Pick<PiModel, "provider" | "id">,
	level: PiThinkingLevel,
): ProjectScopedModel[] | null {
	const next = getProjectScopeDraft(models, scope);
	const entry = next.find((candidate) =>
		scopeMemberMatches(candidate, model.provider, model.id),
	);
	if (!entry) return null;
	entry.thinkingLevel = entry.thinkingLevel === level ? null : level;
	return next;
}

function thinkingLevelRank(level: PiThinkingLevel): number {
	return PI_THINKING_LEVELS.indexOf(level);
}

/**
 * Clamps a preferred thinking level to the closest level a model supports.
 * Non-off preferences stay reasoning-enabled when any non-off level exists.
 */
export function clampPiThinkingLevel(
	target: PiThinkingLevel,
	available: readonly PiThinkingLevel[],
): PiThinkingLevel | null {
	if (available.length === 0) return null;
	if (available.includes(target)) return target;
	const byRankAsc = PI_THINKING_LEVELS.filter((level) =>
		available.includes(level),
	);
	if (target === "off") return byRankAsc[0] ?? null;
	const nonOff = byRankAsc.filter((level) => level !== "off");
	if (nonOff.length === 0) return byRankAsc[0] ?? null;
	const targetRank = thinkingLevelRank(target);
	let lowerOrEqual: PiThinkingLevel | null = null;
	for (const level of nonOff) {
		if (thinkingLevelRank(level) <= targetRank) lowerOrEqual = level;
	}
	return lowerOrEqual ?? nonOff[0] ?? null;
}

export function resolveEffectivePiThinkingLevel(options: {
	model: PiModel | null | undefined;
	modelDefault?: PiThinkingLevel | null;
	globalDefault?: PiThinkingLevel | null;
	fallback?: PiThinkingLevel | null;
}): PiThinkingLevel | null {
	const levels = getPiModelThinkingLevels(options.model);
	if (options.modelDefault) {
		return levels.length > 0
			? (clampPiThinkingLevel(options.modelDefault, levels) ??
					options.modelDefault)
			: options.modelDefault;
	}
	if (options.globalDefault && levels.length > 0) {
		return clampPiThinkingLevel(options.globalDefault, levels);
	}
	return options.fallback ?? options.model?.defaultThinkingLevel ?? null;
}

/** Cycle the supplied list as-is, including an empty or custom Scope. */
export function getNextPiModel(
	models: readonly PiModel[],
	currentModel: PiModel | null,
): PiModel | null {
	if (models.length === 0) return null;
	const index = models.findIndex((model) => piModelsMatch(model, currentModel));
	const next = models[(index + 1) % models.length] ?? null;
	return piModelsMatch(next, currentModel) ? null : next;
}

/** The input is already the effective Scope; never fall back to all models. */
export const getNextPiScopeModel = getNextPiModel;

export function getPiModelThinkingLevels(
	model: PiModel | null | undefined,
): readonly PiThinkingLevel[] {
	return model?.thinkingLevels ?? [];
}

export function getPiQuickCycleThinkingLevel(
	model: PiModel,
): PiThinkingLevel | null {
	return typeof model.scopeOrder === "number"
		? (model.scopeThinkingLevel ?? model.defaultThinkingLevel ?? null)
		: (model.defaultThinkingLevel ?? null);
}

/** 检查模型是否明确不支持图片输入；未声明 `input` 能力时保守放行。 */
export function piModelSupportsImages(
	model: PiModel | null | undefined,
): boolean {
	if (!model || !Array.isArray(model.input) || model.input.length === 0) {
		return true;
	}
	return model.input.some((item) => item.toLowerCase() === "image");
}

/** Display names of the thinking levels, as the picker shows them. */
export const PI_THINKING_LEVEL_LABELS: Record<PiThinkingLevel, string> = {
	off: "Off",
	minimal: "Minimal",
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "XHigh",
	max: "Max",
};

export function piThinkingLevelLabel(level: PiThinkingLevel | null): string {
	return level ? PI_THINKING_LEVEL_LABELS[level] : "—";
}
