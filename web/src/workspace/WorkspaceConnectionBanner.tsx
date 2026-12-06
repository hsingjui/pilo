import type { HostTransportConnectionState } from "@shared/api/host-transport";
import { CircleCheck, Loader2, LogOut, RefreshCw, WifiOff } from "lucide-react";

import { t } from "../../../app/shell/i18n";
import type { WebRecoveryState } from "./workspace-runtime";

export function WorkspaceConnectionBanner({
	connState,
	recoveryState,
	onReconnect,
	onSignOut,
}: {
	connState: HostTransportConnectionState;
	recoveryState: WebRecoveryState;
	onReconnect: () => void;
	onSignOut: () => void;
}) {
	const isRecovered =
		connState === "connected" && recoveryState === "recovered";
	const hasDescription = !isRecovered && connState !== "incompatible";
	const hasAction = connState === "incompatible" || connState !== "connected";

	return (
		<div
			data-testid="mobile-connection-banner"
			role="alert"
			className={`pilo-panel-enter mb-1.5 flex min-w-0 ${
				hasDescription ? "items-start" : "items-center"
			} gap-2.5 rounded-xl border border-border/60 bg-muted py-2 ${
				hasAction ? "pr-1.5 pl-3" : "px-3"
			} text-xs`}
		>
			<span
				className="flex h-5 shrink-0 items-center justify-center"
				aria-hidden="true"
			>
				{isRecovered ? (
					<CircleCheck className="size-3.5 text-status-success" />
				) : connState === "offline" || connState === "incompatible" ? (
					<WifiOff className="size-3.5 text-status-warning" />
				) : (
					<Loader2 className="size-3.5 animate-spin text-muted-foreground" />
				)}
			</span>
			<div className="min-w-0 flex-1">
				<p className="leading-5 font-medium text-foreground/85">
					{isRecovered
						? t("settings.remoteConnected")
						: connState === "incompatible"
							? t("settings.remoteProtocolIncompatible")
							: connState === "offline"
								? t("settings.remoteOffline")
								: t("settings.remoteConnectionLost")}
				</p>
				{hasDescription ? (
					<p className="mt-0.5 leading-4.5 text-muted-foreground">
						{connState === "offline"
							? t("settings.remoteOfflineDescription")
							: t("settings.remoteReconnecting")}
					</p>
				) : null}
			</div>
			{connState === "incompatible" ? (
				<button
					type="button"
					onClick={onSignOut}
					className="-my-1.5 inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground"
				>
					<LogOut className="size-3.5" />
					<span>{t("settings.remoteSignOut")}</span>
				</button>
			) : connState !== "connected" ? (
				<button
					type="button"
					data-testid="mobile-reconnect-button"
					onClick={onReconnect}
					className="inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 self-center rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground"
				>
					<RefreshCw className="size-3.5" />
					<span>{t("common.retry")}</span>
				</button>
			) : null}
		</div>
	);
}

export function WorkspaceStartupErrorBanner({
	onReconnect,
}: {
	onReconnect: () => void;
}) {
	return (
		<div className="pilo-panel-enter mx-auto w-full max-w-[var(--conversation-max-width)] px-3 pt-1 sm:px-4">
			<div
				role="alert"
				className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-muted py-2 pr-1.5 pl-3 text-xs"
			>
				<span
					className="flex h-5 shrink-0 items-center justify-center"
					aria-hidden="true"
				>
					<WifiOff className="size-3.5 text-status-warning" />
				</span>
				<span className="min-w-0 flex-1 leading-5 font-medium text-foreground/85">
					{t("settings.remoteConnectionLost")}
				</span>
				<button
					type="button"
					onClick={onReconnect}
					className="-my-1.5 inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground"
				>
					<RefreshCw className="size-3.5" />
					<span>{t("common.retry")}</span>
				</button>
			</div>
		</div>
	);
}
