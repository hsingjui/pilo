import { CircleAlert, Info, TriangleAlert, X } from "lucide-react";
import type { ReactNode } from "react";

import type { ExtensionNotificationType } from "@shared/chat/extension-notifications";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import type { WebExtensionUiStore } from "../remote/web-extension-ui";

export interface ExtensionNotificationsPanelProps {
	extensionUi: WebExtensionUiStore;
	activeSessionKey: string | undefined;
}

function NotificationIcon({ type }: { type: ExtensionNotificationType }) {
	let icon: ReactNode;
	switch (type) {
		case "error":
			icon = <CircleAlert className="size-3.5 text-status-danger" />;
			break;
		case "warning":
			icon = <TriangleAlert className="size-3.5 text-status-warning" />;
			break;
		default:
			icon = <Info className="size-3.5 text-muted-foreground" />;
			break;
	}
	return (
		<span
			className="flex h-5 shrink-0 items-center justify-center"
			aria-hidden="true"
		>
			{icon}
		</span>
	);
}

export function ExtensionNotificationsPanel({
	extensionUi,
	activeSessionKey,
}: ExtensionNotificationsPanelProps) {
	useSignal(extensionUi.notificationItems);
	const notifications = extensionUi.notifications(activeSessionKey);

	if (notifications.length === 0) return null;

	return (
		<div
			data-testid="chat-extension-notifications"
			className="pilo-panel-enter mb-1.5"
		>
			<div className="overflow-hidden rounded-xl border border-border/60 bg-muted text-xs">
				{notifications.length > 1 ? (
					<div className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-1.5 text-2xs text-muted-foreground">
						<span className="font-medium">{t("chat.pluginNotifications")}</span>
						<span className="tabular-nums">{notifications.length}</span>
					</div>
				) : null}
				<div className="divide-y divide-border/30">
					{notifications.map((notification) => (
						<div
							key={notification.id}
							role={notification.type === "error" ? "alert" : "status"}
							className="flex min-w-0 items-center gap-2.5 py-2.5 pr-1.5 pl-3 sm:py-2"
						>
							<NotificationIcon type={notification.type} />
							<span className="min-w-0 flex-1 leading-5 [overflow-wrap:anywhere] text-foreground/85">
								{notification.message}
							</span>
							<button
								type="button"
								onClick={() => extensionUi.dismissNotification(notification.id)}
								aria-label={t("chat.closePluginNotifications")}
								title={t("chat.closePluginNotifications")}
								className="-my-2 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground sm:-my-1 sm:size-7"
							>
								<X className="size-3.5" />
							</button>
						</div>
					))}
				</div>
			</div>
		</div>
	);
}
