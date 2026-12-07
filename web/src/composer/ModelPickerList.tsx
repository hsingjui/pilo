import type { PiModel } from "@shared/api/pi-runtime-types";
import { piModelsMatch } from "@shared/pi-model-selection";
import { Check, Star } from "lucide-react";

import { t } from "../../../app/state/i18n";
import { ModelListSkeleton } from "./ComposerSkeleton";
import { piModelKey } from "@shared/pi-model-selection";

export interface ModelPickerListProps {
	touchLayout: boolean;
	loading: boolean;
	busy: boolean;
	showModels: boolean;
	visibleModels: readonly PiModel[];
	activeModel: PiModel | null;
	defaultKey: string | null;
	ambiguousNames: ReadonlyMap<string, number>;
	view: "scope" | "all";
	normalizedSearch: string;
	listError: string | null;
	triggerDisabled: boolean;
	hasScopeReady: boolean;
	canSaveScope: boolean;
	onSelectModel: (model: PiModel) => void;
	onToggleDefault: (model: PiModel) => Promise<void> | void;
}

export function ModelPickerList({
	touchLayout,
	loading,
	busy,
	showModels,
	visibleModels,
	activeModel,
	defaultKey,
	ambiguousNames,
	view,
	normalizedSearch,
	listError,
	triggerDisabled,
	hasScopeReady,
	canSaveScope,
	onSelectModel,
	onToggleDefault,
}: ModelPickerListProps) {
	return (
		<div
			className={`scrollbar-pro min-h-0 flex-1 overflow-y-auto ${
				touchLayout
					? "mx-2 max-h-[min(256px,35dvh)] pb-2"
					: "max-h-60 px-1.5 pb-1.5"
			}`}
		>
			{loading && (!showModels || visibleModels.length === 0) ? (
				<ModelListSkeleton
					touchLayout={touchLayout}
					label={t("chat.readingModels")}
				/>
			) : !loading && !listError && visibleModels.length === 0 ? (
				<div className="px-3 py-6 text-center text-xs leading-snug text-muted-foreground">
					{!showModels
						? t("chat.scopeNotResolved")
						: normalizedSearch
							? t("chat.noModelMatches")
							: view === "scope"
								? t("chat.emptyScope")
								: t("chat.noModels")}
				</div>
			) : (
				<div className="flex flex-col gap-0.5">
					{visibleModels.map((model) => {
						const key = piModelKey(model.provider, model.id);
						const selected = piModelsMatch(model, activeModel);
						const isDefault = key === defaultKey;
						const showStar = view === "scope" && canSaveScope;
						const name = model.name || model.id;
						const needsId =
							(ambiguousNames.get(`${model.provider}\0${name}`) ?? 0) > 1;
						const subtitle = needsId
							? `${model.provider} · ${model.id}`
							: model.provider;
						return (
							<div key={key} className="relative flex items-center">
								<button
									type="button"
									disabled={triggerDisabled}
									onClick={() => onSelectModel(model)}
									className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-(--pilo-sheet-item-radius) text-left transition-colors hover:bg-hover active:bg-hover ${
										touchLayout
											? "min-h-12 px-3 py-2"
											: "min-h-10 px-2.5 py-1.5"
									} ${selected ? "bg-muted/70" : ""} ${
										showStar ? (touchLayout ? "pr-14" : "pr-10") : ""
									}`}
								>
									<span className="notranslate min-w-0 flex-1" translate="no">
										<span className="block truncate text-sm leading-snug font-medium text-popover-foreground">
											{name}
										</span>
										<span className="mt-0.5 block truncate text-xs leading-snug text-muted-foreground">
											{subtitle}
										</span>
									</span>
									<span className="flex size-4 shrink-0 items-center justify-center">
										{selected ? (
											<Check className="size-3.5 text-primary" />
										) : null}
									</span>
								</button>
								{showStar ? (
									<button
										type="button"
										disabled={triggerDisabled || !hasScopeReady || busy}
										onClick={() => void onToggleDefault(model)}
										aria-label={t("chat.scopeDefaultModelLabel", {
											model: name,
										})}
										title={t("chat.scopeDefaultModel")}
										className={`absolute right-1 inline-flex shrink-0 cursor-pointer items-center justify-center rounded-(--pilo-sheet-item-radius) text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-45 ${
											touchLayout ? "size-11" : "size-8"
										}`}
									>
										<Star
											className="size-4"
											fill={isDefault ? "currentColor" : "none"}
										/>
									</button>
								) : null}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}
