import {
	type Accessor,
	cleanup,
	computed,
	platform,
	signal,
	Text,
	token,
	untracked,
	View,
} from "nsh";
import { Button as BaseButton, type PopoverProps } from "nsh/base";

import type { Project } from "@shared/api/projects-types";
import { ConversationColumnLayout } from "../chat/conversation-column";
import type { AppStore } from "../state/app-store";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { blurOnPointerPress, focusRingStyle } from "../ui/focus-ring-style";
import { Icon } from "../ui/icon";
import { chevronRotateStyle, tactileTransition } from "../ui/motion";
import { Skeleton } from "../ui/skeleton";
import { displayFontFamily } from "./appearance";
import { t } from "../state/i18n";
import { projectConnectionLabel, projectLabel } from "./landing-project-labels";
import { PiLogo } from "../ui/pi-logo";

/**
 * The new-session landing: Pi's hero with the project picker, like the WebUI
 * app's empty chat. Without projects it asks for one instead.
 */
export function SessionLanding(
	props:
		| { loading: true; touch?: boolean }
		| {
				store: AppStore;
				project: Accessor<Project | null>;
				onAddProject?: () => void;
				/** Uses 44px touch targets and an anchored popover instead of a bottom sheet. */
				touch?: boolean;
				/** Visible height when the host already accounts for the soft keyboard. */
				availableHeight?: () => number;
		  },
) {
	const loading = "loading" in props;
	const touch = Boolean(props.touch);
	const projects = computed(() =>
		"store" in props ? props.store.state().projects : [],
	);
	const layout = ConversationColumnLayout();
	return (
		<View
			testID={loading ? undefined : "landing"}
			class="w-full min-w-0 items-center justify-center gap-3 py-4"
		>
			<PiLogo
				size={64}
				color={token(loading ? "skeleton-line-strong" : "foreground")}
			/>
			<View class="relative max-w-full">
				<Text
					testID={loading ? undefined : "workspace-title"}
					accessible={!loading}
					accessibilityElementsHidden={loading}
					class={`text-center font-semibold tracking-tight text-foreground ${
						layout().narrow ? "text-2xl" : "text-3xl"
					}`}
					style={{
						...tactileTransition("opacity"),
						fontFamily: displayFontFamily(),
						opacity: loading ? 0 : 1,
					}}
				>
					{() => t("chat.todayPrompt")}
				</Text>
				{loading ? <Skeleton class="absolute inset-x-0 inset-y-1" /> : null}
			</View>
			{() =>
				"loading" in props ? (
					// The project picker's outline: name, connection and chevron.
					<View
						class={classNames(
							"flex-row items-center justify-center gap-1.5",
							touch ? "min-h-11 px-3" : "min-h-(--pilo-button-sm-height) px-2",
						)}
					>
						<Skeleton class="h-3.5 w-20" />
						<Skeleton class="h-3 w-12" />
						<Skeleton class="size-3.5" />
					</View>
				) : projects().length > 0 ? (
					<LandingProjectPicker
						projects={projects}
						project={props.project}
						touch={touch}
						availableHeight={props.availableHeight}
						onSelect={(projectId) => props.store.selectProject(projectId)}
					/>
				) : props.onAddProject ? (
					<>
						<Text class="font-sans text-center text-sm text-muted-foreground">
							{() => t("app.addProjectFirst")}
						</Text>
						<Button testID="landing-add-project" onPress={props.onAddProject}>
							<Text class="font-sans">{() => t("project.addProject")}</Text>
						</Button>
					</>
				) : (
					<Text class="font-sans text-center text-sm text-muted-foreground">
						{() => t("app.addProjectOnDesktop")}
					</Text>
				)
			}
		</View>
	);
}

/**
 * The WebUI landing's `DraftProjectPicker`: a borderless trigger with the
 * project and its connection, and a lazily loaded menu/popover of every project.
 */
export function LandingProjectPicker(props: {
	projects: Accessor<Project[]>;
	project: Accessor<Project | null>;
	onSelect: (projectId: string) => void;
	touch?: boolean;
	availableHeight?: () => number;
	onPosition?: PopoverProps["onPosition"];
}) {
	const touch = Boolean(props.touch);
	const useAnchoredPopover = touch || !platform.desktop;
	const accessibilityLabel = () => {
		const project = props.project();
		return project
			? `${t("app.selectProject")}: ${projectLabel(project)} · ${projectConnectionLabel(project)}`
			: t("app.selectProject");
	};
	const open = signal(false);
	const pointerBlur = blurOnPointerPress();
	const popoverModule = signal<
		typeof import("./landing-project-popover") | null
	>(null);
	const menuModule = signal<typeof import("./landing-project-menu") | null>(
		null,
	);
	let loadingPopup = false;
	let alive = true;
	cleanup(() => {
		alive = false;
	});
	const loadPopup = () => {
		if (useAnchoredPopover) {
			if (popoverModule() || loadingPopup) return;
			loadingPopup = true;
			void import("./landing-project-popover").then(
				(loaded) => {
					loadingPopup = false;
					if (alive) popoverModule.set(loaded);
				},
				() => {
					loadingPopup = false;
				},
			);
			return;
		}
		if (menuModule() || loadingPopup) return;
		loadingPopup = true;
		void import("./landing-project-menu").then(
			(loaded) => {
				loadingPopup = false;
				if (alive) menuModule.set(loaded);
			},
			() => {
				loadingPopup = false;
			},
		);
	};

	const renderTrigger = (onPress?: () => void) => (
		// A plain press target, as the WebUI trigger is: no `Button` press
		// scale, which would shrink the text while it is held.
		<BaseButton
			testID="landing-project-picker"
			ref={pointerBlur.ref}
			onMouseUp={pointerBlur.onMouseUp}
			onPress={onPress}
			class={classNames(
				"max-w-full flex-row items-center gap-1.5 hover:bg-hover focus-visible:outline-hidden",
				touch
					? "min-h-11 rounded-(--pilo-mobile-radius-md) px-3 active:bg-hover"
					: "min-h-(--pilo-button-sm-height) rounded-lg px-2",
				open() && "bg-hover",
			)}
			style={tactileTransition("background-color")}
			focusVisibleStyle={focusRingStyle(token("ring"))}
			accessibilityLabel={accessibilityLabel()}
		>
			{() => {
				const project = props.project();
				return (
					<>
						<Text
							class={classNames(
								"min-w-0 shrink truncate font-sans text-sm font-medium text-foreground",
								touch && "text-(length:--pilo-ui-text-sm) leading-tight",
							)}
						>
							{project ? projectLabel(project) : t("app.selectProject")}
						</Text>
						{project ? (
							<>
								<Text
									class={classNames(
										"shrink-0 font-sans text-sm text-muted-foreground",
										touch && "text-(length:--pilo-ui-text-sm) leading-tight",
									)}
								>
									·
								</Text>
								<Text
									class={classNames(
										"min-w-0 shrink truncate font-sans text-xs text-muted-foreground",
										touch && "text-(length:--pilo-ui-text-xs) leading-snug",
									)}
								>
									{projectConnectionLabel(project)}
								</Text>
							</>
						) : null}
					</>
				);
			}}
			<View
				class="shrink-0 items-center justify-center"
				style={chevronRotateStyle(open(), 0, 180)}
			>
				<Icon
					name="ChevronDown"
					size={touch ? 15 : 14}
					color={token("muted-foreground")}
				/>
			</View>
		</BaseButton>
	);

	// On phone/compact idioms `nsh/base`'s `Menu` turns into a bottom sheet
	// (leaving fixed-width pickers stranded at the bottom of the screen).
	// Anchor a Popover directly under the centered trigger instead.
	return () => {
		if (useAnchoredPopover) {
			const loaded = popoverModule();
			return untracked(() => {
				if (!loaded) {
					return renderTrigger(() => {
						open.set(true);
						loadPopup();
					});
				}
				const { LandingProjectPopover } = loaded;
				return (
					<LandingProjectPopover
						open={open}
						onOpenChange={(next) => open.set(next)}
						projects={props.projects}
						project={props.project}
						onSelect={props.onSelect}
						availableHeight={props.availableHeight}
						onPosition={props.onPosition}
						trigger={renderTrigger()}
					/>
				);
			});
		}
		const loaded = menuModule();
		return untracked(() => {
			if (!loaded) {
				return renderTrigger(() => {
					open.set(true);
					loadPopup();
				});
			}
			const { LandingProjectMenu } = loaded;
			return (
				<LandingProjectMenu
					open={open}
					onOpenChange={(next) => open.set(next)}
					projects={props.projects}
					project={props.project}
					onSelect={props.onSelect}
					trigger={renderTrigger()}
				/>
			);
		});
	};
}
