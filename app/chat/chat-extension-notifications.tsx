import { type Accessor, Text, token, View } from "nsh";

import type {
	ExtensionNotification,
	ExtensionNotificationType,
} from "@shared/chat/extension-notifications";
import { t } from "../shell/i18n";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { Icon, type IconName } from "../ui/icon";
import { textTooltip } from "../ui/tooltip";
import type { ChatExtensionUi } from "./chat-extension-ui";

const NOTIFICATION_STYLE: Record<
	ExtensionNotificationType,
	{
		icon: IconName;
		color: "muted-foreground" | "status-warning" | "status-danger";
	}
> = {
	info: { icon: "Info", color: "muted-foreground" },
	warning: { icon: "TriangleAlert", color: "status-warning" },
	error: { icon: "CircleAlert", color: "status-danger" },
};

export function ChatExtensionNotifications(props: {
	ui: ChatExtensionUi;
	sessionKey: Accessor<string | null>;
	touch?: boolean;
}) {
	const items = () => props.ui.notifications(props.sessionKey() ?? undefined);

	return (
		<>
			{() => {
				const list = items();
				if (list.length === 0) return null;
				return (
					<View
						testID="chat-extension-notifications"
						class="mb-1 w-full min-w-0 shrink-0 overflow-hidden rounded-xl border border-border/60 bg-muted"
					>
						{list.length > 1 ? (
							<View class="min-w-0 flex-row items-center justify-between gap-2 border-b border-border/40 px-3 py-1.5">
								<Text class="font-sans text-xs font-medium text-muted-foreground">
									{() => t("chat.pluginNotifications")}
								</Text>
								<Text class="font-sans text-xs tabular-nums text-muted-foreground">
									{String(list.length)}
								</Text>
							</View>
						) : null}
						{list.map((notification, index) => (
							<ExtensionNotificationRow
								notification={notification}
								bordered={index > 0}
								touch={props.touch}
								onDismiss={() => props.ui.dismissNotification(notification.id)}
							/>
						))}
					</View>
				);
			}}
		</>
	);
}

function ExtensionNotificationRow(props: {
	notification: ExtensionNotification;
	bordered: boolean;
	touch?: boolean;
	onDismiss: () => void;
}) {
	const style = NOTIFICATION_STYLE[props.notification.type];
	return (
		<View
			testID="chat-extension-notification-row"
			role={props.notification.type === "error" ? "alert" : undefined}
			class={classNames(
				"min-w-0 flex-row items-start gap-2.5 py-2 pl-3 pr-1.5",
				props.bordered && "border-t border-border/30",
			)}
		>
			<View class="pt-0.5">
				<Icon name={style.icon} size={14} color={token(style.color)} />
			</View>
			<Text
				class="min-w-0 flex-1 font-sans text-xs leading-5 text-foreground/85"
				style={{ numberOfLines: 0 }}
			>
				{props.notification.message}
			</Text>
			<Button
				testID="chat-extension-notification-dismiss"
				variant="ghost"
				size="icon"
				class={
					props.touch ? "-my-1.5 h-9 w-9 shrink-0" : "-my-1 size-7 shrink-0"
				}
				accessibilityLabel={t("chat.closePluginNotifications")}
				tooltip={
					props.touch
						? undefined
						: textTooltip(() => t("chat.closePluginNotifications"))
				}
				onPress={props.onDismiss}
			>
				<Icon name="X" size={14} color={token("muted-foreground")} />
			</Button>
		</View>
	);
}
