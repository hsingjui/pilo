import { Popover, PopoverContent, PopoverTrigger } from "../ui";
import { CircleDashed, Loader2, Minimize2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
	getComposerContextUsage,
	type ChatSessionRuntimeState,
} from "@shared/chat/session-stats";
import {
	finiteNumber,
	formatCompactTokens,
	formatCost,
	formatPercent,
} from "@shared/format-numbers";

import { t } from "../../../app/state/i18n";

export interface ComposerContextUsageProps {
	usage: ChatSessionRuntimeState | null;
	contextWindow: number | undefined;
	onCompact?: () => Promise<void> | void;
	compactDisabled?: boolean;
	compacting?: boolean;
	pendingCompact?: boolean;
	onCancelPendingCompact?: () => void;
}

const compactActionSize =
	"min-h-10 px-2 text-xs pointer-coarse:min-h-11 lg:pointer-fine:h-6 lg:pointer-fine:min-h-0 lg:pointer-fine:-mr-1.5 lg:pointer-fine:-my-1 lg:pointer-fine:px-1.5 lg:pointer-fine:text-2xs";

function ContextRing({
	percent,
	spinning,
}: {
	percent: number;
	spinning: boolean;
}) {
	const r = 9;
	const circumference = 2 * Math.PI * r;
	const clamped = Math.min(100, Math.max(0, percent));
	const dashOffset = circumference * (1 - clamped / 100);

	return (
		<svg
			viewBox="0 0 24 24"
			aria-hidden="true"
			className={`size-4 shrink-0 max-[360px]:hidden ${spinning ? "context-usage-update-spin" : ""}`}
		>
			<circle
				cx="12"
				cy="12"
				r={r}
				fill="none"
				stroke="currentColor"
				strokeWidth="2.2"
				opacity="0.22"
			/>
			{clamped > 0 ? (
				<circle
					cx="12"
					cy="12"
					r={r}
					fill="none"
					stroke="currentColor"
					strokeWidth="2.2"
					strokeLinecap="round"
					strokeDasharray={circumference}
					strokeDashoffset={dashOffset}
					transform="rotate(-90 12 12)"
					opacity="0.85"
					className="transition-[stroke-dashoffset] duration-300 ease-[var(--ease-spring)]"
				/>
			) : null}
		</svg>
	);
}

export function ComposerContextUsage({
	usage,
	contextWindow,
	onCompact,
	compactDisabled = false,
	compacting: externalCompacting = false,
	pendingCompact = false,
	onCancelPendingCompact,
}: ComposerContextUsageProps) {
	const [open, setOpen] = useState(false);
	const [submittingCompact, setSubmittingCompact] = useState(false);
	const [spinning, setSpinning] = useState(false);
	const prevPercentRef = useRef<number | undefined>(undefined);
	const compacting = externalCompacting || submittingCompact;

	const context = getComposerContextUsage(usage, contextWindow);
	const percent = context.contextPercent;
	const stale = usage?.contextStale === true;

	useEffect(() => {
		if (
			percent !== undefined &&
			prevPercentRef.current !== undefined &&
			Math.abs(percent - prevPercentRef.current) >= 0.5
		) {
			setSpinning(true);
			const timer = window.setTimeout(() => setSpinning(false), 620);
			prevPercentRef.current = percent;
			return () => window.clearTimeout(timer);
		}
		prevPercentRef.current = percent;
		return undefined;
	}, [percent]);

	const tone: "normal" | "warning" | "danger" =
		percent === undefined
			? "normal"
			: percent >= 90
				? "danger"
				: percent >= 75
					? "warning"
					: "normal";

	const toneTextClass =
		tone === "danger"
			? "font-semibold text-destructive"
			: tone === "warning"
				? "font-semibold text-status-warning"
				: "font-medium text-muted-foreground";

	const barFillClass =
		tone === "danger"
			? "bg-destructive"
			: tone === "warning"
				? "bg-status-warning"
				: "bg-foreground/70";

	const tokens = usage?.tokens;
	const breakdown = (
		[
			[t("chat.input"), finiteNumber(tokens?.input)],
			[t("chat.output"), finiteNumber(tokens?.output)],
			[t("chat.cacheRead"), finiteNumber(tokens?.cacheRead)],
			[t("chat.cacheWrite"), finiteNumber(tokens?.cacheWrite)],
		] as Array<[string, number | undefined]>
	).filter(
		(entry): entry is [string, number] =>
			entry[1] !== undefined && entry[1] > 0,
	);

	const inputCount = finiteNumber(tokens?.input) ?? 0;
	const cacheReadCount = finiteNumber(tokens?.cacheRead) ?? 0;
	const cacheHitRate =
		inputCount + cacheReadCount > 0
			? (cacheReadCount / (inputCount + cacheReadCount)) * 100
			: undefined;
	const cost = finiteNumber(usage?.cost);

	const handleCompact = async () => {
		if (!onCompact || compacting || compactDisabled) return;
		setSubmittingCompact(true);
		try {
			await onCompact();
			setOpen(false);
		} finally {
			setSubmittingCompact(false);
		}
	};

	const label =
		percent === undefined
			? t("chat.contextUsagePending")
			: stale
				? t("chat.contextUsageKnownPending")
				: t(
						context.estimated
							? "chat.contextUsageEstimated"
							: "chat.contextUsage",
						{ percent: context.displayPercent },
					);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type="button"
					onPointerDown={(e) => e.preventDefault()}
					translate="no"
					aria-label={label}
					title={label}
					className={`notranslate inline-flex h-(--pilo-ui-composer-control-size) min-w-10 shrink-0 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 text-xs leading-snug tabular-nums transition-colors hover:bg-hover active:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 max-[360px]:px-0.5 lg:min-w-7 ${toneTextClass} ${
						stale ? "opacity-60" : ""
					}`}
				>
					{percent !== undefined ? (
						<>
							<span>{context.displayPercent}</span>
							<ContextRing percent={percent} spinning={spinning} />
						</>
					) : (
						<CircleDashed className="size-4" />
					)}
				</button>
			</PopoverTrigger>

			<PopoverContent
				side="top"
				align="end"
				sideOffset={8}
				onOpenAutoFocus={(e) => e.preventDefault()}
				className="scrollbar-none max-h-(--radix-popover-content-available-height) w-60 max-w-[calc(100vw-1rem)] overflow-y-auto rounded-(--pilo-ui-context-details-radius) p-0 text-xs"
			>
				<div className="space-y-2.5 px-3 py-2.5">
					<div className="flex items-center justify-between gap-2">
						<span className="text-2xs font-medium uppercase leading-none tracking-[0.06em] text-muted-foreground">
							{t("chat.contextSection")}
						</span>
						{pendingCompact && onCancelPendingCompact ? (
							<button
								type="button"
								data-testid="composer-context-cancel-compact"
								onClick={onCancelPendingCompact}
								className={`inline-flex cursor-pointer items-center gap-1 rounded-md bg-muted/60 text-foreground transition-colors hover:bg-hover ${compactActionSize}`}
							>
								<span className="truncate">{t("chat.compactPending")}</span>
								<X className="size-3 shrink-0" />
							</button>
						) : onCompact ? (
							<button
								type="button"
								disabled={compacting || compactDisabled}
								onClick={() => void handleCompact()}
								className={`inline-flex cursor-pointer items-center gap-1 rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:pointer-events-none disabled:opacity-45 ${compactActionSize}`}
							>
								{compacting ? (
									<Loader2 className="size-3 animate-spin" />
								) : (
									<Minimize2 className="size-3" />
								)}
								<span>
									{compacting ? t("chat.compacting") : t("chat.compactContext")}
								</span>
							</button>
						) : null}
					</div>

					<div className="space-y-1.5">
						<div className="flex items-baseline justify-between gap-2">
							<span className="text-base font-semibold leading-none tracking-tight tabular-nums text-popover-foreground">
								{context.displayPercent}
							</span>
							<span className="font-mono text-2xs leading-none tabular-nums text-muted-foreground">
								{formatCompactTokens(context.contextTokens)} /{" "}
								{formatCompactTokens(context.contextWindow)}
							</span>
						</div>

						<div className="h-1 w-full overflow-hidden rounded-full bg-muted">
							<div
								className={`h-full rounded-full transition-[width] duration-[var(--dur-2)] ease-[var(--ease)] ${barFillClass}`}
								style={{
									width: `${Math.min(100, Math.max(0, percent ?? 0))}%`,
								}}
							/>
						</div>
					</div>

					{percent === undefined ? (
						<p className="text-2xs leading-snug text-muted-foreground">
							{t("chat.contextUsageUnknown")}
						</p>
					) : stale ? (
						<p className="text-2xs leading-snug text-muted-foreground">
							{t("chat.contextUsageAfterCompaction")}
						</p>
					) : context.estimated ? (
						<p className="text-2xs leading-snug text-muted-foreground">
							{t("chat.contextUsageEstimateNote")}
						</p>
					) : null}
				</div>

				{breakdown.length > 0 ? (
					<div className="space-y-1.5 border-t border-border/50 px-3 py-2.5">
						<div className="text-2xs font-medium uppercase leading-none tracking-[0.06em] text-muted-foreground">
							{t("chat.tokensSection")}
						</div>
						<div className="space-y-1">
							{breakdown.map(([rowLabel, value]) => (
								<div
									key={rowLabel}
									className="flex items-center justify-between gap-3"
								>
									<span className="text-muted-foreground">{rowLabel}</span>
									<span className="font-mono text-2xs tabular-nums text-popover-foreground">
										{formatCompactTokens(value)}
									</span>
								</div>
							))}
							{cacheHitRate !== undefined ? (
								<div className="flex items-center justify-between gap-3">
									<span className="text-muted-foreground">
										{t("chat.cacheHitRate")}
									</span>
									<span className="font-mono text-2xs tabular-nums text-popover-foreground">
										{formatPercent(cacheHitRate)}
									</span>
								</div>
							) : null}
						</div>
						<div className="mt-0.5 flex items-center justify-between gap-3 border-t border-border/50 pt-1.5">
							<span className="text-muted-foreground">
								{t("chat.tokensTotal")}
							</span>
							<span className="font-mono text-2xs font-medium tabular-nums text-foreground">
								{formatCompactTokens(
									breakdown.reduce((sum, [, val]) => sum + val, 0),
								)}
							</span>
						</div>
					</div>
				) : null}

				{cost !== undefined ? (
					<div className="flex items-center justify-between gap-3 border-t border-border/50 bg-muted/45 px-3 py-2">
						<span className="text-muted-foreground">{t("chat.totalCost")}</span>
						<span className="font-mono text-2xs font-medium tabular-nums text-foreground">
							{formatCost(cost)}
						</span>
					</div>
				) : null}
			</PopoverContent>
		</Popover>
	);
}
