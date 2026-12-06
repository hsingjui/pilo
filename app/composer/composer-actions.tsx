import { computed, type JSX, Text, token, untracked, View } from "nsh";

import type { ComposerSendMode } from "@shared/chat/send-mode";

import { t } from "../state/i18n";
import { chatPx } from "../chat/layout";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { Icon, type IconName } from "../ui/icon";
import { Menu } from "../ui/menu";
import { MenuItem } from "../ui/menu-item";
import { MenuSeparator } from "../ui/menu-separator";
import { springTransition } from "../ui/motion";
import { Tooltip } from "../ui/tooltip";
import {
	composerActionsGap,
	composerSendModeStyle,
	composerSendSize,
} from "./composer-layout";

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

/**
 * The composer toolbar's right end: how a message sent during a turn goes
 * (steer, queue, interrupt), then the round send button, which stops the turn
 * while the draft is empty and stops a send that is still on its way.
 */
export function ComposerActions(props: {
	toolbarWidth: () => number;
	beforeSendMode?: () => JSX.Element;
	sendMode: () => ComposerSendMode;
	onSendModeChange: (mode: ComposerSendMode) => void;
	running: () => boolean;
	/** The draft has text or attachments. */
	hasContent: () => boolean;
	/** A send is in flight or the chat cannot take one now. */
	blocked: () => boolean;
	sending: () => boolean;
	sendShortcut: () => "enter" | "mod-enter";
	onSend: () => void;
	onStop: () => void;
}) {
	const option = () =>
		SEND_MODE_OPTIONS.find((entry) => entry.mode === props.sendMode()) ??
		SEND_MODE_OPTIONS[0];
	const modeLabel = () =>
		t("chat.sendModeCurrent", { mode: t(option().label) });
	const showSendMode = computed(() => props.running());
	const isInterruptMode = () =>
		showSendMode() && props.sendMode() === "send_now";
	const primaryIsStop = () =>
		props.sending() || (showSendMode() && !props.hasContent());
	const primaryDisabled = () =>
		!primaryIsStop() && (!props.hasContent() || props.blocked());
	const showDedicatedStop = computed(
		() => showSendMode() && !props.sending() && props.hasContent(),
	);
	const actionLabel = () =>
		primaryIsStop()
			? t("chat.stop")
			: showSendMode()
				? t(option().label)
				: t("chat.send");
	const shortcutHint = () =>
		props.sendShortcut() === "enter" ? " · Enter" : " · Ctrl/⌘ Enter";
	const dedicatedStopButton = () => (
		<Button
			testID="chat-composer-stop"
			variant="outline"
			size="icon"
			class="rounded-full border-border/80 bg-muted hover:border-destructive/40 hover:bg-destructive/10"
			style={composerSendSize()}
			accessibilityLabel={t("chat.stop")}
			tooltip={
				<Tooltip>
					<Text class="font-sans">{() => t("chat.stop")}</Text>
				</Tooltip>
			}
			onPress={props.onStop}
		>
			<Icon name="Square" size={chatPx(11)} fill color={token("foreground")} />
		</Button>
	);
	const sendButtonAppearance = () =>
		!primaryIsStop() && isInterruptMode()
			? "bg-destructive hover:bg-destructive/90"
			: "bg-foreground hover:bg-foreground/85";
	const sendButton = (
		<Button
			testID="chat-composer-send"
			variant="ghost"
			size="icon"
			class={classNames(
				"rounded-full disabled:bg-muted-foreground disabled:opacity-100",
				sendButtonAppearance(),
			)}
			style={composerSendSize()}
			accessibilityLabel={actionLabel()}
			disabled={primaryDisabled()}
			tooltip={
				<Tooltip>
					<Text class="font-sans">
						{() => actionLabel() + (primaryIsStop() ? "" : shortcutHint())}
					</Text>
				</Tooltip>
			}
			onPress={() => (primaryIsStop() ? props.onStop() : props.onSend())}
		>
			<View class="relative size-4 items-center justify-center">
				<View
					class="absolute inset-0 items-center justify-center"
					style={[
						springTransition("opacity, transform", "crisp"),
						primaryIsStop()
							? { opacity: 1, transform: [{ scale: 1 }] }
							: { opacity: 0, transform: [{ scale: 0.65 }] },
					]}
				>
					<Icon
						name="Square"
						size={chatPx(12)}
						fill
						color={token("background")}
					/>
				</View>
				<View
					class="absolute inset-0 items-center justify-center"
					style={[
						springTransition("opacity, transform", "crisp"),
						primaryIsStop()
							? { opacity: 0, transform: [{ scale: 0.65 }] }
							: { opacity: 1, transform: [{ scale: 1 }] },
					]}
				>
					{() =>
						isInterruptMode() ? (
							<Icon
								name="Zap"
								size={chatPx(15)}
								color={token("destructive-foreground")}
							/>
						) : (
							<Icon
								name="ArrowUp"
								size={chatPx(16)}
								color={token("background")}
							/>
						)
					}
				</View>
			</View>
		</Button>
	);
	const sendModeIconColor = () =>
		token(option().mode === "send_now" ? "destructive" : "muted-foreground");
	const sendModeTrigger = () => (
		<Button
			testID="chat-composer-send-mode"
			variant="ghost"
			size="sm"
			style={composerSendModeStyle()}
			disabled={props.blocked()}
			accessibilityLabel={modeLabel()}
			tooltip={
				<Tooltip>
					<Text class="font-sans">{modeLabel}</Text>
				</Tooltip>
			}
		>
			{() => (
				<Icon
					name={option().icon}
					size={chatPx(14)}
					color={sendModeIconColor()}
				/>
			)}
			<Icon name="ChevronDown" size={chatPx(12)} color={sendModeIconColor()} />
		</Button>
	);
	const sendModePicker = () => (
		<Menu
			placement="top"
			align="end"
			offset={8}
			popupStyle={{ minWidth: 184, maxWidth: 232 }}
			trigger={sendModeTrigger()}
		>
			<Text class="px-2.5 pt-1.5 pb-0.5 font-sans text-[11px] font-semibold uppercase leading-tight tracking-[0.6px] text-muted-foreground">
				{() => t("chat.sendMode")}
			</Text>
			{SEND_MODE_OPTIONS.map((entry) => {
				const destructive = entry.mode === "send_now";
				return (
					<>
						{destructive ? <MenuSeparator /> : null}
						<MenuItem
							testID={`chat-composer-send-mode:${entry.mode}`}
							role="menuitemradio"
							variant={destructive ? "destructive" : undefined}
							checked={props.sendMode() === entry.mode}
							accessibilityLabel={t(entry.label)}
							class="gap-2.5 px-2.5 py-1.5"
							icon={<Icon name={entry.icon} size={14} />}
							onSelect={() => props.onSendModeChange(entry.mode)}
						>
							<View class="min-w-0 flex-1 gap-0.5">
								<Text
									class={classNames(
										"font-sans text-sm text-(length:--pilo-ui-text-sm) font-medium leading-tight",
										destructive && "text-destructive",
									)}
								>
									{() => t(entry.label)}
								</Text>
								<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-tight text-muted-foreground">
									{() => t(entry.detail)}
								</Text>
							</View>
						</MenuItem>
					</>
				);
			})}
		</Menu>
	);
	return (
		<View
			testID="chat-composer-actions"
			class="ml-auto shrink-0 flex-row items-center"
			style={{ gap: composerActionsGap(props.toolbarWidth()) }}
		>
			{props.beforeSendMode}
			{() => (showSendMode() ? untracked(sendModePicker) : null)}
			{() => (showDedicatedStop() ? untracked(dedicatedStopButton) : null)}
			{sendButton}
		</View>
	);
}
