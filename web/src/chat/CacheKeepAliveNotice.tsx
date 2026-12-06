import {
	cacheKeepAliveNoticeDelay,
	cacheKeepAliveStatusMessage,
	cacheKeepAliveUsage,
	type CacheKeepAliveStatus,
} from "@shared/cache-keep-alive";
import { Timer, X } from "lucide-react";
import { useEffect, useState } from "react";

import { appLocale, t } from "../../../app/state/i18n";

export interface CacheKeepAliveNoticeProps {
	status: CacheKeepAliveStatus | null;
	onPause?: () => void;
	touch?: boolean;
}

/**
 * Quiet prompt-cache keep-alive notice above the composer, aligned with
 * `app/chat/cache-keep-alive-notice.tsx`.
 */
export function CacheKeepAliveNotice({
	status,
	onPause,
	touch = false,
}: CacheKeepAliveNoticeProps) {
	const [dismissed, setDismissed] = useState(false);
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		if (!status) {
			setDismissed(false);
			setVisible(false);
			return;
		}
		if (dismissed) {
			setVisible(false);
			return;
		}
		const delay = cacheKeepAliveNoticeDelay(status, Date.now());
		if (delay === null) {
			setVisible(false);
			return;
		}
		if (delay === 0) {
			setVisible(true);
			return;
		}
		setVisible(false);
		const timer = window.setTimeout(() => setVisible(true), delay);
		return () => window.clearTimeout(timer);
	}, [status, dismissed]);

	if (!status || dismissed || !visible) return null;

	const activeKeepAlive =
		status.status === "scheduled" || status.status === "warming";
	const message = t(cacheKeepAliveStatusMessage(status), {
		time: status.nextWarmAtMs
			? new Date(status.nextWarmAtMs).toLocaleTimeString()
			: "—",
	});

	return (
		<div
			data-testid="chat-cache-keep-alive-notice"
			className="pilo-panel-enter mb-1.5 flex min-w-0 items-center gap-2.5 rounded-xl border border-border/60 bg-muted py-2 pr-1.5 pl-3 text-xs text-muted-foreground"
		>
			<span
				className="flex h-5 shrink-0 items-center justify-center"
				aria-hidden="true"
			>
				<Timer
					className={`size-3.5 ${
						status.status === "unavailable"
							? "text-status-warning"
							: "text-muted-foreground"
					}`}
				/>
			</span>
			<div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5 leading-5">
				<span className="min-w-0">{message}</span>
				{status.requestCount > 0 ? (
					<span className="min-w-0 tabular-nums">
						{t(
							"settings.cacheKeepAliveUsage",
							cacheKeepAliveUsage(status, appLocale()),
						)}
					</span>
				) : null}
			</div>
			{activeKeepAlive && onPause ? (
				<button
					type="button"
					data-testid="chat-cache-keep-alive-pause"
					onClick={onPause}
					className={`shrink-0 cursor-pointer rounded-md text-xs font-medium text-foreground/80 transition-colors hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground ${
						touch ? "-my-1.5 min-h-8 px-2.5" : "-my-0.5 h-6 px-2"
					}`}
				>
					{t("settings.cacheKeepAlivePauseAction")}
				</button>
			) : null}
			<button
				type="button"
				data-testid="chat-cache-keep-alive-hide"
				aria-label={
					activeKeepAlive
						? t("settings.cacheKeepAliveHideHint")
						: t("common.close")
				}
				title={
					activeKeepAlive
						? t("settings.cacheKeepAliveHideHint")
						: t("common.close")
				}
				onClick={() => setDismissed(true)}
				className={`inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground ${
					touch ? "-my-2 size-9" : "-my-1 size-7"
				}`}
			>
				<X className="size-3.5" />
			</button>
		</div>
	);
}
