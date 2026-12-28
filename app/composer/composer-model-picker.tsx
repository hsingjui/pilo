import {
	type Bounds,
	computed,
	effect,
	type JSX,
	Scroll,
	signal,
	split,
	Text,
	token,
	untracked,
	View,
} from "nsh";

import type { PiModel } from "@shared/api/pi-runtime-types";
import {
	addProjectScopeDraftModels,
	getProjectScopeDraft,
	getUnavailableProjectScopeDraftModels,
	isProjectScopeDraftDirty,
	piModelsMatch,
	projectScopeDraftHasModel,
	toggleProjectScopeDefaultModel,
	toggleProjectScopeDraftModel,
	type ProjectScopeDraft,
} from "@shared/pi-model-selection";
import type {
	ProjectModelScope,
	ProjectScopedModel,
} from "@shared/project-model-scope";

import { t } from "../state/i18n";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { insetFocusOutline } from "../ui/focus-ring-style";
import { Icon } from "../ui/icon";
import { Input } from "../ui/input";
import { MenuCheck } from "../ui/menu-check";
import { MenuItem, type MenuItemProps } from "../ui/menu-item";
import { tactileTransition } from "../ui/motion";
import { RowGlide, RowGlideContext } from "../ui/row-glide";
import { scrollbarLook, scrollbarTheme } from "../ui/scrollbar";
import { Spinner } from "../ui/spinner";
import { Tab } from "../ui/tab";
import { Tabs } from "../ui/tabs";
import { styleVar } from "../ui/theme-style";

export interface ComposerModelPickerProps {
	/** Every model of the project's catalog. */
	models: () => readonly PiModel[];
	/** The Scope's effective models, in cycle order. */
	scopeModels: () => readonly PiModel[];
	/** The project's saved Scope; `null` until it is read. */
	scope: () => ProjectModelScope | null;
	/** The catalog resolved every model's Scope membership. */
	scopeReady: () => boolean;
	selected: () => PiModel | null;
	/** The catalog is loading or refreshing. */
	loading: () => boolean;
	/** The last catalog refresh's failure. */
	error: () => string | null;
	saving: () => boolean;
	disabled: () => boolean;
	onSelect: (model: PiModel) => void;
	onRefresh?: () => void;
	/** Saves the project Scope (`null` inherits Pi's); without it the Scope is read-only. */
	onSaveScope?: (models: ProjectScopedModel[] | null) => Promise<void>;
}

function identity(provider: string, id: string) {
	return JSON.stringify([provider, id]);
}

function GlideModelRow(props: {
	class?: string;
	disabled?: boolean;
	children: JSX.Element;
}) {
	const glide = RowGlideContext();
	let bounds: Bounds | null = null;
	return (
		<View
			class={props.class}
			onLayout={(event) => {
				bounds = event.bounds;
			}}
			onMouseEnter={() => {
				if (!props.disabled) glide?.show(bounds);
			}}
			onMouseLeave={() => glide?.leave()}
			onFocusIn={() => {
				if (!props.disabled) glide?.show(bounds);
			}}
			onFocusOut={() => glide?.leave()}
		>
			{props.children}
		</View>
	);
}

function ModelMenuItem(props: MenuItemProps & { containerClass?: string }) {
	const [local, rest] = split(props, ["class", "containerClass"]);
	const glide = RowGlideContext();
	return (
		// Let the wrapper take pointer events so hovering a clipped row cannot focus and reveal it.
		<View
			class={classNames("group", local.containerClass)}
			style={{ pointerEvents: "box-only" }}
			focusable={false}
			accessible={false}
			disabled={props.disabled}
			onPress={props.onSelect}
		>
			<MenuItem
				{...rest}
				glide={false}
				closeOnSelect={false}
				focusStyle={{
					...insetFocusOutline(token("ring")),
					backgroundColor: props.checked
						? token("pilo-menu-checked-background")
						: "transparent",
				}}
				class={classNames(
					// Hover fill must win over both checked and keyboard-focus backgrounds when no glide is active.
					glide
						? "px-2 group-hover:text-hover-foreground"
						: "px-2 enabled:group-hover:bg-hover! group-hover:text-hover-foreground",
					local.class,
				)}
			/>
		</View>
	);
}

/**
 * The run-config menu's model panel, as the React composer's compact
 * `ChatModelPicker`: Scope / all models, a search, refresh, the Scope's
 * default star and the Scope editor.
 */
export function ComposerModelPicker(props: ComposerModelPickerProps) {
	const query = signal("");
	const view = signal<"scope" | "all">("scope");
	const draft = signal<ProjectScopeDraft | null>(null);
	const saveError = signal<string | null>(null);

	const editing = computed(() => draft() !== null);
	const search = () => query().trim().toLowerCase();
	const matches = (provider: string, id: string, name = "") =>
		[name, id, provider].some((value) =>
			value.toLowerCase().includes(search()),
		);
	const scopeReady = () => props.scope() !== null && props.scopeReady();
	// A catalog without Scope metadata, such as the connection's models shown
	// for a project not probed yet, still lists its models under All.
	effect(() => {
		if (!props.loading() && !scopeReady() && props.models().length > 0) {
			untracked(() => view.set("all"));
		}
	});
	const showModels = () => editing() || view() === "all" || scopeReady();
	const visibleModels = () =>
		(editing() || view() === "all"
			? props.models()
			: props.scopeModels()
		).filter((model) => matches(model.provider, model.id, model.name));
	const defaultValue = () => {
		const entry = props.scope()?.models?.find((model) => model.isDefault);
		return entry ? identity(entry.provider, entry.modelId) : null;
	};
	const listError = () => saveError() ?? props.error();
	const busy = () => props.loading() || props.saving();
	const unavailable = () => {
		const current = draft();
		return current
			? getUnavailableProjectScopeDraftModels(current, props.models()).filter(
					(entry) => matches(entry.provider, entry.modelId),
				)
			: [];
	};
	const dirty = () => isProjectScopeDraftDirty(draft());

	const save = async (models: ProjectScopedModel[] | null) => {
		if (!props.onSaveScope || props.saving()) return;
		saveError.set(null);
		try {
			await props.onSaveScope(models);
			draft.set(null);
		} catch (error) {
			saveError.set(error instanceof Error ? error.message : String(error));
		}
	};
	const toggleDefault = (model: PiModel) => {
		const scope = props.scope();
		if (!scope || !scopeReady() || busy() || props.disabled()) return;
		void save(
			toggleProjectScopeDefaultModel(props.scopeModels(), scope, model),
		);
	};
	const startEditing = () => {
		const scope = props.scope();
		if (!scope) return;
		const initial = getProjectScopeDraft(props.scopeModels(), scope);
		draft.set({
			initial,
			models: [...initial],
			inheritPi: scope.models === null,
			initialInherited: scope.models === null,
		});
		saveError.set(null);
	};
	const stageRestorePiDefault = () => {
		const current = draft();
		if (!current) return;
		const piDefaults = getProjectScopeDraft(props.models(), {
			projectId: props.scope()?.projectId ?? "",
			models: null,
			updatedAtMs: 0,
		});
		draft.set({
			...current,
			inheritPi: true,
			models: piDefaults,
		});
		saveError.set(null);
	};
	const toggle = (provider: string, modelId: string) => {
		const current = draft();
		if (current)
			draft.set(toggleProjectScopeDraftModel(current, provider, modelId));
	};
	const selectSearchResults = () => {
		const current = draft();
		if (current)
			draft.set(addProjectScopeDraftModels(current, visibleModels()));
	};

	const refreshButton = () => (
		<Button
			testID="run-config-refresh"
			variant="ghost"
			size="icon"
			class="size-8 shrink-0 rounded-lg"
			disabled={props.saving() || !props.onRefresh}
			accessibilityLabel={t("chat.refreshModels")}
			onPress={() => {
				if (props.loading()) return;
				props.onRefresh?.();
			}}
		>
			<Icon
				name="RefreshCw"
				size={14}
				color={token("muted-foreground")}
				class={props.loading() ? "animate-spin" : undefined}
			/>
		</Button>
	);

	const searchField = () => (
		<View class="px-1 pb-2">
			<View class="relative justify-center">
				<Input
					testID="run-config-model-search"
					autoFocus
					value={query()}
					placeholder={t("chat.searchModels")}
					accessibilityLabel={t("chat.searchModels")}
					size="sm"
					class="pl-8"
					onChange={(event) => query.set(event.value)}
				/>
				<View class="pointer-events-none absolute inset-y-0 left-2.5 justify-center">
					<Icon name="Search" size={14} color={token("muted-foreground")} />
				</View>
			</View>
		</View>
	);

	const errorText = () =>
		listError() ? (
			<View class="mx-1 mb-2 rounded-lg bg-destructive/5 p-2">
				<Text class="font-sans text-xs text-destructive">{listError}</Text>
			</View>
		) : null;

	const loadingText = () =>
		props.loading() &&
		(!showModels() ||
			(visibleModels().length === 0 && unavailable().length === 0)) ? (
			<View class="flex-row items-center justify-center gap-2 px-4 py-6">
				<Spinner size={14} color={token("muted-foreground")} />
				<Text class="font-sans text-xs text-muted-foreground">
					{() => t("chat.readingModels")}
				</Text>
			</View>
		) : null;

	const emptyText = (message: string) => (
		<View class="px-3 py-6">
			<Text class="text-center font-sans text-xs text-muted-foreground">
				{message}
			</Text>
		</View>
	);

	const modelRow = (model: PiModel) => {
		const selected = () => piModelsMatch(model, props.selected());
		const isDefault = () =>
			identity(model.provider, model.id) === defaultValue();
		const showStar = view() === "scope" && props.onSaveScope !== undefined;
		const name = model.name || model.id;
		return (
			<GlideModelRow
				class="group relative flex-row items-center"
				disabled={props.disabled()}
			>
				<ModelMenuItem
					testID={`run-config-model:${model.provider}:${model.id}`}
					role="menuitemradio"
					checked={selected()}
					disabled={props.disabled()}
					indicatorClass="hidden"
					containerClass="min-w-0 flex-1"
					class={showStar ? "pr-9" : undefined}
					accessibilityLabel={`${name} · ${model.provider} · ${model.id}${isDefault() ? ` · ${t("chat.scopeDefaultModel")}` : ""}${selected() ? ` · ${t("chat.currentModel")}` : ""}`}
					onSelect={() => props.onSelect(model)}
				>
					<Text class="min-w-0 flex-1 truncate font-sans text-sm">{name}</Text>
					<Text class="max-w-28 shrink-0 truncate font-sans text-xs text-muted-foreground">
						{model.provider}
					</Text>
					<MenuCheck checked={selected} />
				</ModelMenuItem>
				{showStar ? (
					<Button
						testID={`run-config-default:${model.provider}:${model.id}`}
						variant="ghost"
						size="icon"
						class={classNames(
							"absolute right-1 size-7",
							!isDefault() &&
								"opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
						)}
						disabled={
							props.disabled() || !scopeReady() || props.saving() || busy()
						}
						accessibilityLabel={t("chat.scopeDefaultModelLabel", {
							model: name,
						})}
						onPress={() => toggleDefault(model)}
					>
						<Icon
							name="Star"
							size={14}
							fill={isDefault()}
							color={token("muted-foreground")}
						/>
					</Button>
				) : null}
			</GlideModelRow>
		);
	};

	const draftRow = (
		provider: string,
		modelId: string,
		name: string,
		available: boolean,
	) => {
		const checked = () => projectScopeDraftHasModel(draft(), provider, modelId);
		const detail = `${provider}${available ? "" : ` · ${t("chat.scopeUnavailable")}`}`;
		return (
			<GlideModelRow disabled={props.saving()}>
				<ModelMenuItem
					testID={`run-config-scope:${provider}:${modelId}`}
					checked={checked()}
					disabled={props.saving()}
					indicatorClass="size-4 shrink-0 items-center justify-center rounded-[4px] border border-input-border checked:border-primary checked:bg-primary"
					indicatorStyle={{ boxShadow: styleVar("pilo-shadow-xs"), opacity: 1 }}
					indicator={
						// Keep the indicator slot mounted; hide only the checkmark.
						<Icon
							name="Check"
							size={12}
							color={token("primary-foreground")}
							style={{ opacity: checked() ? 1 : 0 }}
						/>
					}
					accessibilityLabel={`${name || modelId} · ${provider} · ${modelId}${available ? "" : ` · ${t("chat.scopeUnavailable")}`}`}
					onSelect={() => toggle(provider, modelId)}
				>
					<Text class="min-w-0 flex-1 truncate font-sans text-sm">
						{name || modelId}
					</Text>
					<Text class="max-w-32 shrink-0 truncate font-sans text-xs text-muted-foreground">
						{detail}
					</Text>
				</ModelMenuItem>
			</GlideModelRow>
		);
	};

	const browsing = () => (
		<>
			<View class="flex-row items-center gap-2 p-1 pb-2">
				<Tabs
					orientation="horizontal"
					class="h-auto min-w-0 flex-1 gap-0.5 rounded-(--pilo-radius-md) bg-muted p-0.5"
					indicatorClass="inset-y-0.5 rounded-(--pilo-radius-sm) bg-popover"
					indicatorStyle={{ boxShadow: styleVar("pilo-shadow-xs") }}
				>
					{(["scope", "all"] as const).map((option) => (
						<Tab
							testID={`run-config-view:${option}`}
							class="h-7 min-w-0 flex-1 rounded-(--pilo-radius-sm) px-3 py-0"
							style={tactileTransition("color")}
							selected={view() === option}
							onPress={() => view.set(option)}
						>
							<Text
								class={classNames(
									"font-sans text-sm font-normal",
									view() === option
										? "text-popover-foreground"
										: "text-muted-foreground",
								)}
							>
								{() =>
									option === "scope"
										? t("chat.scopedModels")
										: t("chat.allModels")
								}
							</Text>
						</Tab>
					))}
				</Tabs>
				{refreshButton()}
			</View>
			{searchField()}
			{errorText}
			{loadingText}
			<Scroll
				class="max-h-56 min-h-0"
				bounces={false}
				scrollbar={scrollbarTheme({ vertical: scrollbarLook() })}
			>
				<RowGlide
					class="gap-1 pb-1"
					resetKey={() => `${view()}:${search()}:${visibleModels().length}`}
				>
					{() => (showModels() ? visibleModels().map(modelRow) : null)}
					{() =>
						!props.loading() &&
						!listError() &&
						(!showModels() || visibleModels().length === 0)
							? emptyText(
									!showModels()
										? t("chat.scopeNotResolved")
										: search()
											? t("chat.noModelMatches")
											: view() === "scope"
												? t("chat.emptyScope")
												: t("chat.noModels"),
								)
							: null
					}
				</RowGlide>
			</Scroll>
			{() =>
				view() === "scope" ? (
					<View class="flex-row flex-wrap items-center gap-x-2 gap-y-1 border-t border-border px-2 pt-1.5">
						<Text class="min-w-0 flex-1 truncate font-sans text-xs text-muted-foreground">
							{() => {
								const scope = props.scope();
								if (!scope) return t("chat.scopedModels");
								return `${t("chat.scopedModels")} · ${scope.models === null ? t("chat.scopeInherited") : t("chat.scopeCustom")}`;
							}}
						</Text>
						{props.onSaveScope ? (
							<Button
								testID="run-config-edit-scope"
								variant="ghost"
								size="sm"
								disabled={!scopeReady() || busy()}
								onPress={startEditing}
							>
								<Icon name="SlidersHorizontal" size={14} />
								<Text class="font-sans text-xs">
									{() => t("chat.editScope")}
								</Text>
							</Button>
						) : null}
					</View>
				) : null
			}
		</>
	);

	const editor = () => (
		<>
			<View class="flex-row items-center gap-2 p-1 pb-2">
				<View class="min-w-0 flex-1">
					<Text class="font-sans text-sm font-medium">
						{() => t("chat.editProjectScope")}
					</Text>
					<Text class="font-sans text-xs text-muted-foreground tabular-nums">
						{() =>
							t("chat.scopeSelectedCount", {
								count: draft()?.models.length ?? 0,
							})
						}
					</Text>
				</View>
				{refreshButton()}
			</View>
			{searchField()}
			<View class="flex-row flex-wrap items-center justify-between gap-1 px-1 pb-1">
				<Button
					variant="ghost"
					size="sm"
					disabled={props.saving()}
					onPress={selectSearchResults}
				>
					<Text class="font-sans text-xs">
						{() => t("chat.selectSearchResults")}
					</Text>
				</Button>
				<Button
					variant="ghost"
					size="sm"
					disabled={props.saving()}
					onPress={() => {
						const current = draft();
						if (current)
							draft.set({ ...current, inheritPi: false, models: [] });
					}}
				>
					<Text class="font-sans text-xs">
						{() => t("chat.clearScopeSelection")}
					</Text>
				</Button>
			</View>
			{errorText}
			{loadingText}
			<Scroll
				class="max-h-56 min-h-0"
				bounces={false}
				scrollbar={{ vertical: scrollbarLook() }}
			>
				<RowGlide
					class="gap-1 pb-1"
					resetKey={() =>
						`${search()}:${visibleModels().length}:${unavailable().length}`
					}
				>
					{() =>
						visibleModels().map((model) =>
							draftRow(model.provider, model.id, model.name, true),
						)
					}
					{() =>
						unavailable().map((entry) =>
							draftRow(entry.provider, entry.modelId, entry.modelId, false),
						)
					}
					{() =>
						visibleModels().length === 0 &&
						unavailable().length === 0 &&
						!props.loading() &&
						!listError()
							? emptyText(
									search() ? t("chat.noModelMatches") : t("chat.noModels"),
								)
							: null
					}
				</RowGlide>
			</Scroll>
			<View class="gap-1.5 border-t border-border px-1 pt-2">
				<View class="flex-row flex-wrap items-center justify-between gap-2">
					<Text class="font-sans text-xs text-muted-foreground">
						{() =>
							draft()?.inheritPi
								? t("chat.scopeInherited")
								: t("chat.scopeCustom")
						}
					</Text>
					<Button
						variant="ghost"
						size="sm"
						disabled={props.saving() || Boolean(draft()?.inheritPi)}
						onPress={stageRestorePiDefault}
					>
						<Text class="font-sans text-xs">
							{() => t("chat.restorePiScope")}
						</Text>
					</Button>
				</View>
				<View class="flex-row flex-wrap justify-end gap-2">
					<Button
						variant="outline"
						size="sm"
						disabled={props.saving()}
						onPress={() => {
							draft.set(null);
							saveError.set(null);
						}}
					>
						<Text class="font-sans text-xs">{() => t("common.cancel")}</Text>
					</Button>
					<Button
						testID="run-config-apply-scope"
						size="sm"
						disabled={props.saving() || !dirty()}
						onPress={() => {
							const current = draft();
							if (current) void save(current.inheritPi ? null : current.models);
						}}
					>
						{() => (props.saving() ? <Spinner size={14} /> : null)}
						<Text class="font-sans text-xs">
							{() => t("chat.applyProjectScope")}
						</Text>
					</Button>
				</View>
			</View>
		</>
	);

	return (
		<View class="w-68 max-w-full font-sans">
			{() => (editing() ? untracked(editor) : untracked(browsing))}
		</View>
	);
}
