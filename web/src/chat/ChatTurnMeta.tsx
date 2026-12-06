import type { TokenUsage } from "@shared/api/token-usage";
import { formatLocalDateTime } from "@shared/format-date-time";
import { formatCompactTokens, formatCost } from "@shared/format-numbers";
import { Coins } from "lucide-react";
import { useMemo } from "react";

import { t } from "../../../app/state/i18n";
import { CopyButton, Popover, PopoverContent, PopoverTrigger } from "../ui";

export function ChatCopyButton({
	text,
	isDesktop = false,
	className = "",
}: {
	text: string;
	isDesktop?: boolean;
	className?: string;
}) {
	return (
		<CopyButton
			text={text}
			copyLabel={t("chat.copy")}
			copiedLabel={t("chat.copied")}
			className={`touch-reveal inline-flex cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-[color,background-color,opacity] duration-[var(--dur-1)] hover:bg-hover hover:text-foreground group-hover:opacity-100 focus-visible:opacity-100 ${
				isDesktop ? "size-6" : "h-10 min-w-8 px-1.5"
			} ${className}`}
		/>
	);
}

export function ReplyTimeLabel({
	time,
	endedAtMs,
	isDesktop = false,
}: {
	time: string;
	endedAtMs?: number;
	isDesktop?: boolean;
}) {
	const detail = useMemo(() => formatLocalDateTime(endedAtMs), [endedAtMs]);
	if (!detail) {
		return (
			<span className="font-sans text-[12px] leading-[18px] tabular-nums text-muted-foreground">
				{time}
			</span>
		);
	}
	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					title={detail}
					aria-label={detail}
					className={`inline-flex shrink-0 cursor-pointer items-center rounded-sm font-sans text-[12px] leading-[18px] tabular-nums text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 ${
						isDesktop ? "h-6" : "h-10 px-1"
					}`}
				>
					{time}
				</button>
			</PopoverTrigger>
			<PopoverContent
				side="top"
				sideOffset={4}
				className="px-2.5 py-1 text-[12px] tabular-nums text-popover-foreground"
			>
				{detail}
			</PopoverContent>
		</Popover>
	);
}

export function TurnUsagePopover({
	usage,
	isDesktop = false,
}: {
	usage: TokenUsage;
	isDesktop?: boolean;
}) {
	const total = formatCompactTokens(usage.total);
	const breakdown = [
		[t("chat.input"), formatCompactTokens(usage.input)],
		[t("chat.output"), formatCompactTokens(usage.output)],
		[t("chat.cacheRead"), formatCompactTokens(usage.cacheRead)],
		[t("chat.cacheWrite"), formatCompactTokens(usage.cacheWrite)],
	] as const;

	return (
		<Popover>
			<PopoverTrigger asChild>
				<button
					type="button"
					translate="no"
					aria-label={`${t("chat.turnTokens")}: ${total}`}
					className={`notranslate inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 ${
						isDesktop ? "h-6" : "h-10 px-1"
					}`}
				>
					<Coins className="size-3 shrink-0 opacity-70" />
					<span className="font-mono text-[12px] leading-[18px] tabular-nums">
						{total}
					</span>
				</button>
			</PopoverTrigger>
			<PopoverContent
				side="top"
				sideOffset={8}
				className="w-auto p-2.5 text-[12px] leading-[18px]"
			>
				<div className="pb-1 font-sans text-[11px] font-semibold tracking-[0.05em] uppercase text-muted-foreground">
					{t("chat.turnTokens")}
				</div>
				<div className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5">
					{breakdown.map(([label, value]) => (
						<div key={label} className="contents">
							<span className="text-muted-foreground">{label}</span>
							<span className="text-right font-mono tabular-nums text-popover-foreground">
								{value}
							</span>
						</div>
					))}
					<span className="mt-0.5 border-t border-border/60 pt-1 text-muted-foreground">
						{t("chat.tokensTotal")}
					</span>
					<span className="mt-0.5 border-t border-border/60 pt-1 text-right font-mono tabular-nums text-popover-foreground">
						{total}
					</span>
					{(usage.cost ?? 0) > 0 ? (
						<>
							<span className="text-muted-foreground">
								{t("chat.turnCost")}
							</span>
							<span className="text-right font-mono tabular-nums text-popover-foreground">
								{formatCost(usage.cost)}
							</span>
						</>
					) : null}
				</div>
			</PopoverContent>
		</Popover>
	);
}
