import type { PiModel, PiThinkingLevel } from "@shared/api/pi-runtime-types";
import {
	getProjectScopeModelThinkingLevel,
	piModelKey,
	piModelsMatch,
	piThinkingLevelLabel,
	toggleProjectScopeDefaultModel,
	toggleProjectScopeModelThinkingLevel,
} from "@shared/pi-model-selection";
import type {
	ProjectModelScope,
	ProjectScopedModel,
} from "@shared/project-model-scope";
import { RefreshCw, Search, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { isTouchViewport } from "../remote/viewport";
import {
	BottomSheet,
	PiLogo,
	Popover,
	PopoverContent,
	PopoverTrigger,
	Skeleton,
} from "../ui";
import { ModelListSkeleton } from "./ComposerSkeleton";
import { ThinkingLevelGrid } from "./ThinkingLevelGrid";

const ModelPickerList = lazy(() =>
	import("./ModelPickerList").then((mod) => ({
		default: mod.ModelPickerList,
	})),
);
const ModelScopeEditor = lazy(() =>
	import("./ModelScopeEditor").then((mod) => ({
		default: mod.ModelScopeEditor,
	})),
);

export interface ComposerRunConfigProps {
	models: readonly PiModel[];
	scopeModels?: readonly PiModel[];
	scope?: ProjectModelScope | null;
	scopeReady?: boolean;
	loading?: boolean;
	savingScope?: boolean;
	error?: string | null;
	activeModel: PiModel | null;
	activeThinking: PiThinkingLevel | null;
	thinkingLevels: readonly PiThinkingLevel[];
	configReady?: boolean;
	disabled?: boolean;
	onSelectModel: (model: PiModel) => void;
	onSelectThinking: (level: PiThinkingLevel) => void;
	onRefresh?: () => Promise<void> | void;
	onSaveScope?: (models: ProjectScopedModel[] | null) => Promise<void> | void;
}

export function ComposerRunConfig({
	models,
	scopeModels = [],
	scope = null,
	scopeReady = false,
	loading = false,
	savingScope = false,
	error = null,
	activeModel,
	activeThinking,
	thinkingLevels,
	configReady = true,
	disabled = false,
	onSelectModel,
	onSelectThinking,
	onRefresh,
	onSaveScope,
}: ComposerRunConfigProps) {
	const isTouch = useSignal(isTouchViewport);
	const [open, setOpen] = useState(false);
	const [preserveFocus, setPreserveFocus] = useState(false);
	const [query, setQuery] = useState("");
	const [view, setView] = useState<"scope" | "all">("scope");
	const [saveError, setSaveError] = useState<string | null>(null);
	const [editingScope, setEditingScope] = useState(false);
	const [scopeDraftKeys, setScopeDraftKeys] = useState<Set<string>>(new Set());

	const hasScopeReady = scope !== null && scopeReady;

	useEffect(() => {
		if (!loading && !hasScopeReady && models.length > 0) {
			setView("all");
		}
	}, [loading, hasScopeReady, models.length]);

	const modelPending = !activeModel && (loading || !configReady);
	const thinkingPending = modelPending || (!activeThinking && !configReady);
	const triggerDisabled = !configReady || disabled;

	const modelLabel = activeModel?.name?.trim() || activeModel?.id || "—";
	const thinkingLabel = piThinkingLevelLabel(activeThinking);

	const defaultKey = useMemo(() => {
		const entry = scope?.models?.find((m) => m.isDefault);
		return entry ? piModelKey(entry.provider, entry.modelId) : null;
	}, [scope]);

	const modelDefaultThinking = useMemo(
		() => getProjectScopeModelThinkingLevel(scope, activeModel, models),
		[scope, activeModel, models],
	);

	const canToggleDefaultThinking = useMemo(
		() =>
			Boolean(
				onSaveScope &&
				hasScopeReady &&
				activeModel &&
				scopeModels.some((candidate) => piModelsMatch(candidate, activeModel)),
			),
		[onSaveScope, hasScopeReady, activeModel, scopeModels],
	);

	const normalizedSearch = query.trim().toLowerCase();
	const showModels = view === "all" || hasScopeReady;

	const visibleModels = useMemo(() => {
		if (!showModels) return [];
		const source = view === "all" ? models : scopeModels;
		if (!normalizedSearch) return source;
		return source.filter((m) =>
			`${m.name ?? ""} ${m.id} ${m.provider}`
				.toLowerCase()
				.includes(normalizedSearch),
		);
	}, [showModels, view, models, scopeModels, normalizedSearch]);

	const ambiguousNames = useMemo(() => {
		const counts = new Map<string, number>();
		for (const m of models) {
			const key = `${m.provider}\0${m.name || m.id}`;
			counts.set(key, (counts.get(key) ?? 0) + 1);
		}
		return counts;
	}, [models]);

	const listError = saveError ?? error;
	const busy = loading || savingScope;

	const handleOpenChange = (next: boolean) => {
		if (!next && savingScope) return;
		setOpen(next);
		if (!next) {
			setQuery("");
			setSaveError(null);
		}
	};

	const handleToggleDefault = async (model: PiModel) => {
		if (!scope || !hasScopeReady || busy || triggerDisabled || !onSaveScope) {
			return;
		}
		setSaveError(null);
		try {
			await onSaveScope(
				toggleProjectScopeDefaultModel(scopeModels, scope, model),
			);
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : String(err));
		}
	};

	const handleToggleDefaultThinking = async (level: PiThinkingLevel) => {
		if (
			!scope ||
			!activeModel ||
			!hasScopeReady ||
			busy ||
			triggerDisabled ||
			!onSaveScope
		) {
			return;
		}
		const next = toggleProjectScopeModelThinkingLevel(
			scopeModels,
			scope,
			activeModel,
			level,
		);
		if (!next) return;
		setSaveError(null);
		try {
			await onSaveScope(next);
		} catch (err) {
			setSaveError(err instanceof Error ? err.message : String(err));
		}
	};

	const renderTrigger = (onClick?: () => void) => {
		const showThinking = thinkingPending || thinkingLevels.length > 0;
		return (
			<button
				type="button"
				disabled={triggerDisabled}
				data-chat-run-config-trigger=""
				onPointerDown={(e) => e.preventDefault()}
				onClick={onClick}
				aria-label={t("chat.runConfigLabel", {
					model: modelPending ? t("chat.loadingModels") : modelLabel,
					thinking: thinkingPending
						? t("chat.readingReasoning")
						: showThinking
							? thinkingLabel
							: t("chat.noReasoning"),
				})}
				className="notranslate -ml-1 inline-flex h-(--pilo-ui-composer-control-size) min-w-10 shrink cursor-pointer select-none items-center gap-0.5 overflow-hidden rounded-md px-0 text-xs leading-snug font-normal text-muted-foreground transition-colors hover:bg-hover active:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-50 lg:ml-0 lg:min-w-0 lg:gap-1 lg:px-2"
				translate="no"
			>
				<PiLogo className="size-4 shrink-0 text-foreground" />
				{modelPending ? (
					<Skeleton inline className="h-2.5 w-20 shrink-0 rounded-full" />
				) : (
					<>
						<span className="min-w-0 shrink truncate text-foreground">
							{modelLabel}
						</span>
						{showThinking ? (
							<>
								<span
									aria-hidden="true"
									className="shrink-0 text-muted-foreground/60"
								>
									·
								</span>
								{thinkingPending ? (
									<Skeleton
										inline
										className="h-2.5 w-8 shrink-0 rounded-full"
									/>
								) : (
									<span className="min-w-0 truncate text-muted-foreground">
										{thinkingLabel}
									</span>
								)}
							</>
						) : null}
					</>
				)}
			</button>
		);
	};

	const pickerBody = (touchLayout: boolean) => (
		<div className="flex min-h-0 flex-1 flex-col">
			{/* Scope / All segmented tabs + refresh */}
			<div
				className={`flex shrink-0 items-center gap-2 ${
					touchLayout ? "px-3 py-2" : "px-2.5 pt-2 pb-1.5"
				}`}
			>
				<div
					role="tablist"
					className="inline-flex gap-0.5 rounded-[10px] bg-muted/60 p-0.5"
				>
					{(["scope", "all"] as const).map((option) => {
						const active = view === option;
						const label =
							option === "scope" ? t("chat.scopedModels") : t("chat.allModels");
						return (
							<button
								key={option}
								type="button"
								role="tab"
								aria-selected={active}
								onClick={() => setView(option)}
								className={`inline-flex cursor-pointer items-center justify-center rounded-(--pilo-sheet-item-radius) px-3 text-sm leading-tight transition-colors ${
									touchLayout ? "min-h-11 min-w-20" : "min-h-8 min-w-16 text-xs"
								} ${
									active
										? "bg-popover text-popover-foreground shadow-xs"
										: "text-muted-foreground hover:text-popover-foreground"
								}`}
							>
								{label}
							</button>
						);
					})}
				</div>
				{onRefresh ? (
					<button
						type="button"
						disabled={savingScope}
						onClick={() => {
							if (!loading) void onRefresh();
						}}
						aria-label={t("chat.refreshModels")}
						title={t("chat.refreshModels")}
						className={`ml-auto inline-flex shrink-0 cursor-pointer items-center justify-center rounded-(--pilo-sheet-item-radius) text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-45 ${
							touchLayout ? "size-11" : "size-8"
						}`}
					>
						<RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
					</button>
				) : null}
			</div>

			{/* Always-visible model search */}
			<div
				className={`shrink-0 ${touchLayout ? "px-3 pb-2" : "px-2.5 pb-1.5"}`}
			>
				<div className="relative flex items-center">
					<Search className="pointer-events-none absolute left-3 size-4 text-muted-foreground" />
					<input
						type="search"
						data-mobile-search-input=""
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("chat.searchModels")}
						aria-label={t("chat.searchModels")}
						className={`w-full rounded-(--pilo-sheet-item-radius) border border-input-border bg-input-field pr-8 pl-10 text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none ${
							touchLayout ? "min-h-11 text-sm" : "h-8 text-xs"
						}`}
					/>
					{query ? (
						<button
							type="button"
							onClick={() => setQuery("")}
							aria-label={t("common.close")}
							className="absolute right-1.5 inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:text-foreground"
						>
							<X className="size-3.5" />
						</button>
					) : null}
				</div>
			</div>

			{listError ? (
				<div className="mx-3 mb-2 rounded-lg bg-destructive/5 p-2 text-xs leading-snug text-destructive">
					{listError}
				</div>
			) : null}

			{editingScope && onSaveScope ? (
				<Suspense
					fallback={
						<ModelListSkeleton
							touchLayout={touchLayout}
							label={t("common.loading")}
						/>
					}
				>
					<ModelScopeEditor
						models={models}
						scope={scope}
						normalizedSearch={normalizedSearch}
						draftKeys={scopeDraftKeys}
						savingScope={savingScope}
						onDraftKeysChange={setScopeDraftKeys}
						onSaveScope={onSaveScope}
						onClose={() => setEditingScope(false)}
					/>
				</Suspense>
			) : (
				<>
					<Suspense
						fallback={
							<ModelListSkeleton
								touchLayout={touchLayout}
								label={t("common.loading")}
							/>
						}
					>
						<ModelPickerList
							touchLayout={touchLayout}
							loading={loading}
							busy={busy}
							showModels={showModels}
							visibleModels={visibleModels}
							activeModel={activeModel}
							defaultKey={defaultKey}
							ambiguousNames={ambiguousNames}
							view={view}
							normalizedSearch={normalizedSearch}
							listError={listError}
							triggerDisabled={triggerDisabled}
							hasScopeReady={hasScopeReady}
							canSaveScope={onSaveScope !== undefined}
							onSelectModel={(model) => {
								onSelectModel(model);
								if (!touchLayout) handleOpenChange(false);
							}}
							onToggleDefault={handleToggleDefault}
						/>
					</Suspense>

					{!touchLayout && onSaveScope && view === "scope" ? (
						<div className="flex shrink-0 items-center justify-between border-t border-border/60 px-2.5 py-1.5 text-2xs text-muted-foreground">
							<span>
								{scope?.models != null
									? t("chat.scopeCustom")
									: t("chat.scopeInherited")}
							</span>
							<button
								type="button"
								disabled={savingScope}
								onClick={() => {
									setScopeDraftKeys(
										new Set(
											scopeModels.map((m) => piModelKey(m.provider, m.id)),
										),
									);
									setEditingScope(true);
								}}
								className="cursor-pointer font-medium text-foreground/85 hover:text-primary"
							>
								{t("chat.editScope")}
							</button>
						</div>
					) : null}

					<ThinkingLevelGrid
						touchLayout={touchLayout}
						thinkingLevels={thinkingLevels}
						activeThinking={activeThinking}
						defaultThinking={modelDefaultThinking}
						canToggleDefault={canToggleDefaultThinking}
						defaultDisabled={busy || triggerDisabled}
						thinkingPending={thinkingPending}
						configReady={configReady}
						disabled={savingScope}
						onSelectThinking={(level) => {
							onSelectThinking(level);
							if (!touchLayout) handleOpenChange(false);
						}}
						onToggleDefaultThinking={handleToggleDefaultThinking}
					/>
				</>
			)}
		</div>
	);

	if (isTouch) {
		return (
			<>
				{renderTrigger(() => {
					// A modal focus trap would pull focus from the chat input.
					setPreserveFocus(
						document.activeElement?.matches("[data-chat-composer-input]") ??
							false,
					);
					handleOpenChange(true);
				})}
				<BottomSheet
					open={open}
					onOpenChange={handleOpenChange}
					title={t("chat.model")}
					closeLabel={t("common.close")}
					dismissDisabled={savingScope}
					preserveFocus={preserveFocus}
				>
					{pickerBody(true)}
				</BottomSheet>
			</>
		);
	}

	return (
		<Popover open={open} onOpenChange={handleOpenChange}>
			<PopoverTrigger asChild>{renderTrigger()}</PopoverTrigger>
			<PopoverContent
				side="top"
				align="start"
				sideOffset={8}
				className="flex w-80 max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0 text-sm"
			>
				{pickerBody(false)}
			</PopoverContent>
		</Popover>
	);
}
