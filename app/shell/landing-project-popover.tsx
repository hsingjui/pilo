import {
	type Accessor,
	type JSX,
	keyboardFrame,
	Scroll,
	Text,
	token,
	View,
	windowSize,
} from "nsh";
import {
	Button as BaseButton,
	Popover as BasePopover,
	type PopoverProps,
} from "nsh/base";

import type { Project } from "@shared/api/projects-types";
import { classNames } from "../ui/class-names";
import { Icon } from "../ui/icon";
import { menuPopupStyle } from "../ui/menu-style";
import { popupMotionStyles, tactileTransition } from "../ui/motion";
import { projectConnectionLabel, projectLabel } from "./landing-project-labels";

export function LandingProjectPopover(props: {
	open: Accessor<boolean>;
	onOpenChange: (open: boolean) => void;
	projects: Accessor<Project[]>;
	project: Accessor<Project | null>;
	onSelect: (projectId: string) => void;
	availableHeight?: () => number;
	onPosition?: PopoverProps["onPosition"];
	trigger: JSX.Element;
}) {
	const motion = () => popupMotionStyles();
	const popupWidth = () => {
		const max = Math.max(200, windowSize().width - 32);
		return {
			minWidth: Math.min(220, max),
			maxWidth: Math.min(340, max),
		};
	};
	const maxListHeight = () => {
		const available =
			props.availableHeight?.() ??
			Math.max(0, windowSize().height - keyboardFrame().height);
		return Math.min(288, Math.max(160, Math.round(available * 0.4)));
	};
	return (
		<BasePopover
			open={props.open()}
			onOpenChange={(event) => props.onOpenChange(event.open)}
			onPosition={props.onPosition}
			placement="bottom"
			align="center"
			offset={6}
			margin={16}
			popupClass="overflow-hidden rounded-(--pilo-mobile-menu-radius) bg-(--pilo-menu-background) p-(--pilo-mobile-menu-padding) font-sans text-foreground"
			popupStyle={[menuPopupStyle(), popupWidth()]}
			popupStartingStyle={motion().popupStartingStyle}
			popupEndingStyle={motion().popupEndingStyle}
			trigger={props.trigger}
		>
			<Scroll bounces={false} style={{ maxHeight: maxListHeight() }}>
				<View
					testID="landing-project-picker-popup"
					role="menu"
					class="w-full gap-0.5"
				>
					{props.projects().map((candidate) => {
						const selected = () => props.project()?.id === candidate.id;
						const label = projectLabel(candidate);
						const connection = projectConnectionLabel(candidate);
						return (
							<BaseButton
								testID={`landing-project:${candidate.id}`}
								role="menuitemradio"
								accessibilityState={{ checked: selected() }}
								accessibilityLabel={`${label} · ${connection}`}
								class={classNames(
									"min-h-11 w-full flex-row items-center gap-2.5 rounded-(--pilo-mobile-menu-item-radius) px-2.5 py-1.5 text-left hover:bg-hover active:bg-hover",
									selected() && "bg-muted/70",
								)}
								style={tactileTransition("background-color, color")}
								onPress={() => {
									props.onSelect(candidate.id);
									props.onOpenChange(false);
								}}
							>
								<Icon
									name="Folder"
									size={15}
									color={token(selected() ? "foreground" : "muted-foreground")}
								/>
								<Text
									class={classNames(
										"min-w-0 flex-1 truncate font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight text-foreground",
										selected() ? "font-semibold" : "font-medium",
									)}
								>
									{label}
								</Text>
								<Text class="min-w-0 max-w-[42%] shrink truncate font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
									{connection}
								</Text>
								<View class="size-4 shrink-0 items-center justify-center">
									{() =>
										selected() ? (
											<Icon name="Check" size={14} color={token("primary")} />
										) : null
									}
								</View>
							</BaseButton>
						);
					})}
				</View>
			</Scroll>
		</BasePopover>
	);
}
