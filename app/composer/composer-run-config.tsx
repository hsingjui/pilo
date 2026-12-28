import {
	computed,
	type JSX,
	Overlay,
	platform,
	Scroll,
	signal,
	split,
	Text,
	token,
	untracked,
	View,
	type Bounds,
} from "nsh";

import type { PiModel, PiThinkingLevel } from "@shared/api/pi-runtime-types";
import { userErrorMessage } from "@shared/app-error";
import {
	getProjectScopeModelThinkingLevel,
	piModelsMatch,
	piThinkingLevelLabel,
	toggleProjectScopeModelThinkingLevel,
} from "@shared/pi-model-selection";
import type {
	ProjectModelScope,
	ProjectScopedModel,
} from "@shared/project-model-scope";

import { t } from "../state/i18n";
import { AppToaster, showToast } from "../ui/app-toasts";
import { PiLogo } from "../ui/pi-logo";
import { chatPx } from "../chat/layout";
import type { ChatRunConfigState } from "../state/chat-run-config";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { classNames } from "../ui/class-names";
import {
	Menu,
	menuListSpacing,
	menuPopupClass,
	menuPopupStyle,
} from "../ui/menu";
import { MenuCheck } from "../ui/menu-check";
import { MenuItem } from "../ui/menu-item";
import { menuRowBaseClass, menuRowClass } from "../ui/menu-row";
import { RowGlide, RowGlideContext } from "../ui/row-glide";
import { Skeleton } from "../ui/skeleton";
import { scrollbarLook, scrollbarTheme } from "../ui/scrollbar";
import { Submenu, type SubmenuProps } from "../ui/submenu";
import { composerRunConfigStyle } from "./composer-layout";
import { ComposerModelPicker } from "./composer-model-picker";

const triggerTextStyle = { fontSize: chatPx(12), lineHeight: chatPx(15) };

export interface ComposerRunConfigProps {
	/** The open chat's run configuration; `null` while it opens. */
	config: () => ChatRunConfigState | null;
	/** Every model of the project's catalog. */
	models: () => readonly PiModel[];
	/** The project Scope's effective models, empty until the catalog resolves it. */
	scopeModels: () => readonly PiModel[];
	/** The project's saved Scope; `null` until it is read. */
	scope: () => ProjectModelScope | null;
	/** The catalog resolved every model's Scope membership. */
	scopeReady: () => boolean;
	/** The catalog is still loading. */
	loading: () => boolean;
	/** The last catalog refresh's failure. */
	error: () => string | null;
	/** A Scope save is under way. */
	savingScope: () => boolean;
	onModel: (model: PiModel) => void;
	onThinking: (level: PiThinkingLevel) => void;
	onRefresh?: () => void;
	/** Saves the project Scope; without it the picker cannot edit it. */
	onSaveScope?: (models: ProjectScopedModel[] | null) => Promise<void>;
	/** The session is read-only here, so its model cannot be changed. */
	readOnly?: () => boolean;
}

function GlideThinkingRow(props: {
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

/** A submenu trigger row: its label and the current value, dimmed. */
function SubTrigger(props: { label: () => string; value: () => string }) {
	const glide = RowGlideContext();
	return (
		<View class={classNames(glide ? menuRowBaseClass : menuRowClass, "pr-1.5")}>
			<Text class="min-w-0 flex-1 truncate font-sans">{props.label}</Text>
			<Text class="ml-4 max-w-40 truncate font-sans text-xs text-muted-foreground">
				{props.value}
			</Text>
			<Icon name="ChevronRight" size={14} color={token("muted-foreground")} />
		</View>
	);
}

const useSidePopup = platform.idiom !== "terminal";

function RunConfigSubmenu(
	props: SubmenuProps & { anchor: () => Bounds | null; sidePopup?: boolean },
) {
	const [local, rest] = split(props, ["anchor", "sidePopup", "children"]);
	return (
		<Submenu {...rest} glide={false} offset={0}>
			{local.sidePopup ? (
				// Keep the native submenu's navigation and use the main card's bottom edge for placement.
				<Overlay
					anchor={local.anchor()}
					placement="right"
					align="end"
					offset={2}
					class={classNames(menuPopupClass, "max-h-full max-w-full")}
					style={menuPopupStyle()}
				>
					<Scroll
						class="min-h-0 shrink"
						bounces={false}
						scrollbar={scrollbarTheme({ vertical: scrollbarLook() })}
					>
						{local.children}
					</Scroll>
				</Overlay>
			) : (
				local.children
			)}
		</Submenu>
	);
}

/**
 * The composer toolbar's model · thinking trigger and its menu, as the React
 * composer's `ComposerRunConfig`: Pi's mark, the model's name and the thinking
 * level, a skeleton while they are not known yet.
 */
export function ComposerRunConfig(
	props: ComposerRunConfigProps & {
		toolbarWidth: () => number;
	},
) {
	const toasts = AppToaster();
	const menuOpen = signal(false);
	const menuBounds = signal<Bounds | null>(null);
	const sidePopup = useSidePopup;
	const selected = () => props.config()?.model ?? null;
	const modelLabel = () => selected()?.name || selected()?.id || "—";
	const thinking = () => props.config()?.thinkingLevel ?? null;
	const thinkingLevels = computed(() => props.config()?.thinkingLevels ?? [], {
		equals: (previous, next) =>
			previous.length === next.length &&
			previous.every((level, index) => level === next[index]),
	});
	const hasReasoning = computed(() => thinkingLevels().length > 0);
	const thinkingLabel = () => piThinkingLevelLabel(thinking());
	const modelPending = computed(
		() => !selected() && (props.loading() || !props.config()?.ready),
	);
	const thinkingPending = computed(
		() => modelPending() || (!thinking() && !props.config()?.ready),
	);
	const showThinkingInTrigger = computed(
		() => thinkingPending() || (hasReasoning() && thinking() !== null),
	);
	const canStarThinking = () => {
		const model = selected();
		return (
			props.onSaveScope !== undefined &&
			props.scope() !== null &&
			props.scopeReady() &&
			model !== null &&
			props.scopeModels().some((candidate) => piModelsMatch(candidate, model))
		);
	};
	const modelDefaultThinking = () =>
		getProjectScopeModelThinkingLevel(
			props.scope(),
			selected(),
			props.models(),
		);
	const toggleDefaultThinking = (level: PiThinkingLevel) => {
		const scope = props.scope();
		const model = selected();
		if (
			!scope ||
			!model ||
			!props.onSaveScope ||
			!props.scopeReady() ||
			props.savingScope() ||
			props.loading()
		) {
			return;
		}
		const next = toggleProjectScopeModelThinkingLevel(
			props.scopeModels(),
			scope,
			model,
			level,
		);
		if (!next) return;
		void props.onSaveScope(next).catch((error: unknown) => {
			showToast(toasts, {
				variant: "error",
				title: t("settings.preferencesSaveFailed"),
				description: userErrorMessage(error),
			});
		});
	};
	const triggerStyle = () => composerRunConfigStyle(props.toolbarWidth());
	return (
		<Menu
			glide={false}
			open={menuOpen()}
			onOpenChange={({ open }) => menuOpen.set(open)}
			placement="top"
			align="start"
			offset={8}
			popupClass={sidePopup ? undefined : "min-w-56"}
			// These styles also reach the native submenu shell, which has no in-flow content.
			popupStyle={sidePopup ? { minWidth: 0, padding: 0 } : undefined}
			onPosition={({ bounds }) => menuBounds.set(bounds)}
			onClose={() => menuBounds.set(null)}
			trigger={
				<Button
					testID="run-config-trigger"
					variant="ghost"
					size="sm"
					class="min-w-0 shrink font-normal"
					style={triggerStyle()}
					activeStyle={{ scale: 1 }}
					disabled={!props.config()?.ready || !!props.readOnly?.()}
					accessibilityLabel={
						showThinkingInTrigger()
							? t("chat.runConfigLabel", {
									model: modelPending()
										? t("chat.loadingModels")
										: modelLabel(),
									thinking: thinkingPending()
										? t("chat.readingReasoning")
										: thinkingLabel(),
								})
							: modelPending()
								? t("chat.loadingModels")
								: modelLabel()
					}
				>
					<PiLogo size={chatPx(16)} />
					{() =>
						modelPending()
							? untracked(() => (
									<Skeleton
										class="shrink-0 rounded-full"
										style={{ width: chatPx(80), height: chatPx(10) }}
									/>
								))
							: untracked(() => (
									<>
										<Text
											class="min-w-0 shrink truncate font-sans text-muted-foreground"
											style={triggerTextStyle}
										>
											{modelLabel}
										</Text>
										{() =>
											showThinkingInTrigger()
												? untracked(() => (
														<>
															<Text
																accessible={false}
																accessibilityElementsHidden
																class="shrink-0 font-sans text-muted-foreground/60"
																style={triggerTextStyle}
															>
																·
															</Text>
															{() =>
																thinkingPending()
																	? untracked(() => (
																			<Skeleton
																				class="shrink-0 rounded-full"
																				style={{
																					width: chatPx(32),
																					height: chatPx(10),
																				}}
																			/>
																		))
																	: untracked(() => (
																			<Text
																				class="shrink-0 font-sans text-muted-foreground"
																				style={triggerTextStyle}
																			>
																				{thinkingLabel}
																			</Text>
																		))
															}
														</>
													))
												: null
										}
									</>
								))
					}
				</Button>
			}
		>
			<View class={classNames(sidePopup && "min-w-56 p-(--pilo-menu-padding)")}>
				<RowGlide class="gap-1">
					<RunConfigSubmenu
						anchor={menuBounds}
						sidePopup={sidePopup}
						trigger={
							<SubTrigger
								label={() => t("chat.model")}
								value={() =>
									props.loading() ? t("chat.loadingModels") : modelLabel()
								}
							/>
						}
					>
						<ComposerModelPicker
							models={props.models}
							scopeModels={props.scopeModels}
							scope={props.scope}
							scopeReady={props.scopeReady}
							selected={selected}
							loading={props.loading}
							error={props.error}
							saving={props.savingScope}
							disabled={() => !props.config()?.ready}
							onSelect={(model) => {
								props.onModel(model);
								menuOpen.set(false);
							}}
							onRefresh={props.onRefresh}
							onSaveScope={props.onSaveScope}
						/>
					</RunConfigSubmenu>
					<RunConfigSubmenu
						anchor={menuBounds}
						sidePopup={sidePopup}
						trigger={
							<SubTrigger
								label={() => t("chat.reasoning")}
								value={thinkingLabel}
							/>
						}
					>
						<RowGlide style={menuListSpacing()}>
							{() => {
								const levels = thinkingLevels();
								const showStar = canStarThinking();
								return untracked(() =>
									levels.map((level) => {
										const isDefault = () => modelDefaultThinking() === level;
										const label = piThinkingLevelLabel(level);
										return (
											<GlideThinkingRow
												class="group relative flex-row items-center"
												disabled={props.savingScope()}
											>
												<MenuItem
													testID={`run-config-thinking:${level}`}
													role="menuitemradio"
													glide={false}
													checked={thinking() === level}
													disabled={props.savingScope()}
													indicatorClass="hidden"
													class={classNames(
														"min-w-44 flex-1 justify-between",
														showStar && "pr-9",
													)}
													onSelect={() => props.onThinking(level)}
												>
													<Text class="font-sans">{label}</Text>
													<MenuCheck checked={() => thinking() === level} />
												</MenuItem>
												{showStar ? (
													<Button
														testID={`run-config-thinking-default:${level}`}
														variant="ghost"
														size="icon"
														class={classNames(
															"absolute right-1 size-7",
															!isDefault() &&
																"opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
														)}
														disabled={
															props.savingScope() ||
															props.loading() ||
															!props.config()?.ready
														}
														accessibilityLabel={t(
															"chat.scopeDefaultThinkingLabel",
															{ level: label },
														)}
														onPress={() => toggleDefaultThinking(level)}
													>
														<Icon
															name="Star"
															size={14}
															fill={isDefault()}
															color={token("muted-foreground")}
														/>
													</Button>
												) : null}
											</GlideThinkingRow>
										);
									}),
								);
							}}
							{() =>
								!hasReasoning()
									? untracked(() => (
											<MenuItem disabled>
												<Text class="font-sans text-muted-foreground">
													{() =>
														props.config()?.ready
															? t("chat.noReasoning")
															: t("chat.readingReasoning")
													}
												</Text>
											</MenuItem>
										))
									: null
							}
						</RowGlide>
					</RunConfigSubmenu>
				</RowGlide>
			</View>
		</Menu>
	);
}
