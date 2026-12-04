import {
	effect,
	keyboardFrame,
	Scroll,
	signal,
	Text,
	token,
	View,
	windowSize,
} from "nsh";
import { Popover as BasePopover, Toggle, ToggleGroup } from "nsh/base";

import type { ComposerSendMode } from "@shared/chat/send-mode";

import { t } from "../app/shell/i18n";
import { Button } from "../app/ui/button";
import { classNames } from "../app/ui/class-names";
import { Icon, type IconName } from "../app/ui/icon";
import { menuPopupStyle } from "../app/ui/menu-style";

const SEND_MODE_OPTIONS = [
	{
		mode: "steer",
		icon: "CornerDownRight",
		label: "chat.sendModeSteer",
		detail: "chat.sendModeSteerDetail",
	},
	{
		mode: "follow_up",
		icon: "ListPlus",
		label: "chat.sendModeFollowUp",
		detail: "chat.sendModeFollowUpDetail",
	},
	{
		mode: "send_now",
		icon: "Zap",
		label: "chat.sendModeNow",
		detail: "chat.sendModeNowDetail",
	},
] as const satisfies readonly {
	mode: ComposerSendMode;
	icon: IconName;
	label: string;
	detail: string;
}[];

export function MobileSendModePicker(props: {
	sendMode: () => ComposerSendMode;
	onSendModeChange: (mode: ComposerSendMode) => void;
	blocked: () => boolean;
	availableHeight?: () => number;
}) {
	const menuOpen = signal(false);
	effect(() => {
		if (props.blocked()) menuOpen.set(false);
	});
	const option = () =>
		SEND_MODE_OPTIONS.find((entry) => entry.mode === props.sendMode()) ??
		SEND_MODE_OPTIONS[0];
	const modeLabel = () =>
		t("chat.sendModeCurrent", { mode: t(option().label) });
	const iconColor = () =>
		token(option().mode === "send_now" ? "destructive" : "foreground");

	return (
		<BasePopover
			open={menuOpen()}
			onOpenChange={({ open }) => {
				if (open && props.blocked()) return;
				menuOpen.set(open);
			}}
			placement="top"
			align="end"
			offset={8}
			margin={8}
			popupClass="overflow-hidden rounded-(--pilo-mobile-menu-radius) bg-(--pilo-menu-background) p-(--pilo-mobile-menu-padding) font-sans text-foreground"
			popupStyle={[
				menuPopupStyle(),
				{ width: Math.min(240, Math.max(204, windowSize().width - 16)) },
			]}
			trigger={
				<Button
					testID="chat-composer-send-mode"
					variant="ghost"
					size="sm"
					class="rounded-(--pilo-mobile-radius-md)"
					style={{
						height: 40,
						minWidth: 40,
						gap: 4,
						paddingHorizontal: 8,
						paddingVertical: 0,
					}}
					disabled={props.blocked()}
					accessibilityLabel={modeLabel()}
				>
					{() => <Icon name={option().icon} size={15} color={iconColor()} />}
					<Icon name="ChevronDown" size={13} color={iconColor()} />
				</Button>
			}
		>
			<Scroll
				bounces={false}
				style={{
					maxHeight: Math.max(
						160,
						Math.round(
							(props.availableHeight?.() ??
								windowSize().height - keyboardFrame().height) * 0.55,
						),
					),
				}}
			>
				<View testID="chat-composer-send-mode-popup" class="w-full">
					<Text class="px-2.5 pt-1.5 pb-1 font-sans text-xs text-(length:--pilo-ui-text-2xs) leading-tight font-semibold uppercase tracking-[0.6px] text-muted-foreground">
						{() => t("chat.sendMode")}
					</Text>
					<ToggleGroup class="gap-0.5">
						{SEND_MODE_OPTIONS.map((entry) => {
							const active = () => props.sendMode() === entry.mode;
							const destructive = entry.mode === "send_now";
							return (
								<>
									{destructive ? (
										<View class="my-0.5 h-px bg-(--pilo-menu-edge)" />
									) : null}
									<Toggle
										testID={`chat-composer-send-mode:${entry.mode}`}
										pressed={active()}
										accessibilityLabel={t(entry.label)}
										class={classNames(
											"min-h-11 w-full flex-row items-center gap-2.5 rounded-(--pilo-mobile-menu-item-radius) px-2.5 py-1.5 text-left",
											destructive
												? "hover:bg-destructive/10 active:bg-destructive/10"
												: "hover:bg-hover active:bg-hover",
											active() &&
												(destructive ? "bg-destructive/10" : "bg-muted/70"),
										)}
										onChange={() => {
											props.onSendModeChange(entry.mode);
											menuOpen.set(false);
										}}
									>
										<Icon
											name={entry.icon}
											size={16}
											color={token(
												destructive
													? "destructive"
													: active()
														? "foreground"
														: "muted-foreground",
											)}
										/>
										<View class="min-w-0 flex-1 gap-0.5">
											<Text
												class={classNames(
													"font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight",
													destructive
														? "font-medium text-destructive"
														: active()
															? "font-semibold text-foreground"
															: "font-medium text-foreground",
												)}
											>
												{() => t(entry.label)}
											</Text>
											<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
												{() => t(entry.detail)}
											</Text>
										</View>
										<View class="size-4 shrink-0 items-center justify-center">
											{() =>
												active() ? (
													<Icon
														name="Check"
														size={15}
														color={token(
															destructive ? "destructive" : "primary",
														)}
													/>
												) : null
											}
										</View>
									</Toggle>
								</>
							);
						})}
					</ToggleGroup>
				</View>
			</Scroll>
		</BasePopover>
	);
}
