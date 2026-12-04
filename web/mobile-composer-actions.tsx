import {
	cleanup,
	computed,
	effect,
	type JSX,
	signal,
	token,
	untracked,
	View,
} from "nsh";

import type { ComposerSendMode } from "@shared/chat/send-mode";

import { composerActionsGap } from "../app/composer/composer-layout";
import { t } from "../app/shell/i18n";
import { Button } from "../app/ui/button";
import { classNames } from "../app/ui/class-names";
import { Icon } from "../app/ui/icon";
import { springTransition, tactileTransition } from "../app/ui/motion";

const SEND_MODE_LABELS: Record<
	ComposerSendMode,
	"chat.sendModeSteer" | "chat.sendModeFollowUp" | "chat.sendModeNow"
> = {
	steer: "chat.sendModeSteer",
	follow_up: "chat.sendModeFollowUp",
	send_now: "chat.sendModeNow",
};

/**
 * Touch-only composer actions (send / stop / dedicated stop + lazily loaded send-mode picker).
 * Keeps `Menu`, `Tooltip`, and `Popover` side WASMs out of the initial mobile bundle.
 */
export function MobileComposerActions(props: {
	toolbarWidth: () => number;
	beforeSendMode?: () => JSX.Element;
	sendMode: () => ComposerSendMode;
	onSendModeChange: (mode: ComposerSendMode) => void;
	running: () => boolean;
	hasContent: () => boolean;
	blocked: () => boolean;
	sending: () => boolean;
	availableHeight?: () => number;
	onSend: () => void;
	onStop: () => void;
}) {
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
				? t(SEND_MODE_LABELS[props.sendMode()])
				: t("chat.send");

	const pickerModule = signal<
		typeof import("./mobile-send-mode-picker") | null
	>(null);
	let loadingPicker = false;
	let alive = true;
	cleanup(() => {
		alive = false;
	});
	effect(() => {
		if (!showSendMode() || pickerModule() || loadingPicker) return;
		loadingPicker = true;
		void import("./mobile-send-mode-picker").then(
			(loaded) => {
				loadingPicker = false;
				if (alive) pickerModule.set(loaded);
			},
			() => {
				loadingPicker = false;
			},
		);
	});

	const touchSendCircleAppearance = () => {
		if (primaryDisabled()) return "bg-muted-foreground";
		if (primaryIsStop()) return "bg-muted group-hover:bg-hover";
		return isInterruptMode()
			? "bg-destructive group-hover:bg-destructive/90"
			: "bg-primary group-hover:bg-button-hover";
	};

	const dedicatedStopButton = () => (
		<View class="size-10 shrink-0 items-center justify-center">
			<Button
				testID="chat-composer-stop"
				variant="outline"
				size="icon"
				class="rounded-full border-border/80 bg-muted hover:border-destructive/40 hover:bg-destructive/10"
				style={{ width: 32, height: 32 }}
				accessibilityLabel={t("chat.stop")}
				onPress={props.onStop}
			>
				<Icon name="Square" size={11} fill color={token("foreground")} />
			</Button>
		</View>
	);

	const sendButton = (
		<Button
			testID="chat-composer-send"
			variant="ghost"
			size="icon"
			class="group shrink-0 rounded-full hover:bg-transparent disabled:opacity-100"
			style={{ width: 44, height: 44 }}
			accessibilityLabel={actionLabel()}
			disabled={primaryDisabled()}
			onPress={() => (primaryIsStop() ? props.onStop() : props.onSend())}
		>
			<View
				class={classNames(
					"relative size-8 items-center justify-center rounded-full",
					touchSendCircleAppearance(),
				)}
				style={tactileTransition("background-color")}
			>
				<View
					class="absolute inset-0 items-center justify-center"
					style={[
						springTransition("opacity, transform", "crisp"),
						primaryIsStop()
							? { opacity: 1, transform: [{ scale: 1 }] }
							: { opacity: 0, transform: [{ scale: 0.65 }] },
					]}
				>
					<Icon name="Square" size={12} fill color={token("foreground")} />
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
								size={15}
								color={token("destructive-foreground")}
							/>
						) : (
							<Icon
								name="ArrowUp"
								size={16}
								color={token("primary-foreground")}
							/>
						)
					}
				</View>
			</View>
		</Button>
	);

	return (
		<View
			testID="chat-composer-actions"
			class="ml-auto shrink-0 flex-row items-center"
			style={{ gap: composerActionsGap(props.toolbarWidth()) }}
		>
			{props.beforeSendMode}
			{() => {
				if (!showSendMode()) return null;
				const loaded = pickerModule();
				if (!loaded) return null;
				const { MobileSendModePicker } = loaded;
				return untracked(() => (
					<MobileSendModePicker
						sendMode={props.sendMode}
						onSendModeChange={props.onSendModeChange}
						blocked={props.blocked}
						availableHeight={props.availableHeight}
					/>
				));
			}}
			{() => (showDedicatedStop() ? untracked(dedicatedStopButton) : null)}
			{sendButton}
		</View>
	);
}
