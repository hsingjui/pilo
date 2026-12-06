import type { PiModel } from "@shared/api/pi-runtime-types";
import type {
	ProjectModelScope,
	ProjectScopedModel,
} from "@shared/project-model-scope";
import { Check } from "lucide-react";

import { t } from "../../../app/shell/i18n";

export function modelIdentity(provider: string, id: string): string {
	return `${provider}\0${id}`;
}

export interface ModelScopeEditorProps {
	models: readonly PiModel[];
	scope: ProjectModelScope | null;
	normalizedSearch: string;
	draftKeys: ReadonlySet<string>;
	savingScope: boolean;
	onDraftKeysChange: (next: Set<string>) => void;
	onSaveScope: (models: ProjectScopedModel[] | null) => Promise<void> | void;
	onClose: () => void;
}

export function ModelScopeEditor({
	models,
	scope,
	normalizedSearch,
	draftKeys,
	savingScope,
	onDraftKeysChange,
	onSaveScope,
	onClose,
}: ModelScopeEditorProps) {
	const filteredModels = models.filter(
		(model) =>
			!normalizedSearch ||
			model.id.toLowerCase().includes(normalizedSearch) ||
			model.name.toLowerCase().includes(normalizedSearch) ||
			model.provider.toLowerCase().includes(normalizedSearch),
	);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex shrink-0 items-center justify-between gap-2 px-2.5 pb-1.5 text-2xs text-muted-foreground">
				<span>
					{draftKeys.size} / {models.length}
				</span>
				<div className="flex items-center gap-2">
					<button
						type="button"
						onClick={() => {
							const next = new Set(draftKeys);
							for (const model of filteredModels) {
								next.add(modelIdentity(model.provider, model.id));
							}
							onDraftKeysChange(next);
						}}
						className="cursor-pointer hover:text-foreground"
					>
						{t("chat.selectSearchResults")}
					</button>
					<button
						type="button"
						onClick={() => onDraftKeysChange(new Set())}
						className="cursor-pointer hover:text-foreground"
					>
						{t("chat.clearScopeSelection")}
					</button>
				</div>
			</div>
			<div className="scrollbar-pro max-h-60 min-h-0 flex-1 overflow-y-auto px-1.5 pb-1.5">
				{filteredModels.map((model) => {
					const key = modelIdentity(model.provider, model.id);
					const checked = draftKeys.has(key);
					return (
						<button
							key={key}
							type="button"
							onClick={() => {
								const next = new Set(draftKeys);
								if (checked) next.delete(key);
								else next.add(key);
								onDraftKeysChange(next);
							}}
							className="flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs hover:bg-hover"
						>
							<span
								className={`flex size-4 shrink-0 items-center justify-center rounded-sm border ${
									checked
										? "border-primary bg-primary text-primary-foreground"
										: "border-border"
								}`}
							>
								{checked ? <Check className="size-3" /> : null}
							</span>
							<span className="min-w-0 flex-1 truncate text-popover-foreground">
								{model.name || model.id}
							</span>
							<span className="shrink-0 text-2xs text-muted-foreground">
								{model.provider}
							</span>
						</button>
					);
				})}
			</div>
			<div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/60 px-2.5 py-2 text-xs">
				<button
					type="button"
					disabled={savingScope}
					onClick={() => {
						void Promise.resolve(onSaveScope(null)).then(onClose);
					}}
					className="cursor-pointer text-muted-foreground hover:text-foreground disabled:opacity-45"
				>
					{t("chat.restorePiScope")}
				</button>
				<div className="flex items-center gap-1.5">
					<button
						type="button"
						disabled={savingScope}
						onClick={onClose}
						className="cursor-pointer rounded-md px-2.5 py-1 text-muted-foreground hover:bg-hover hover:text-foreground"
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						disabled={savingScope}
						onClick={() => {
							const existingByKey = new Map(
								(scope?.models ?? []).map((entry) => [
									modelIdentity(entry.provider, entry.modelId),
									entry,
								]),
							);
							const nextModels: ProjectScopedModel[] = models
								.filter((m) => draftKeys.has(modelIdentity(m.provider, m.id)))
								.map((m) => {
									const key = modelIdentity(m.provider, m.id);
									const prev = existingByKey.get(key);
									return {
										provider: m.provider,
										modelId: m.id,
										thinkingLevel: prev?.thinkingLevel ?? null,
										...(prev?.isDefault ? { isDefault: true } : {}),
									};
								});
							void Promise.resolve(onSaveScope(nextModels)).then(onClose);
						}}
						className="cursor-pointer rounded-md bg-primary px-2.5 py-1 font-medium text-primary-foreground hover:opacity-90 disabled:opacity-45"
					>
						{t("common.save")}
					</button>
				</div>
			</div>
		</div>
	);
}
