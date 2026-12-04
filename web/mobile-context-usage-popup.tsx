import {
	type Accessor,
	computed,
	type createAnimatedValue,
	type JSX,
	keyboardFrame,
	Scroll,
	Text,
	token,
	untracked,
	View,
	windowSize,
} from "nsh";

import {
	getComposerContextUsage,
	type ChatSessionRuntimeState,
} from "@shared/chat/session-stats";
import {
	finiteNumber,
	formatCompactTokens,
	formatCost,
} from "@shared/format-numbers";

import { t } from "../app/shell/i18n";
import { Button } from "../app/ui/button";
import { classNames } from "../app/ui/class-names";
import { Icon } from "../app/ui/icon";
import { Popover } from "../app/ui/popover";
import { Spinner } from "../app/ui/spinner";

function formatPercent(value: number | undefined) {
	if (value === undefined) return "—";
	if (value >= 100) return "100%";
	return `${Math.round(Math.max(0, value) * 10) / 10}%`;
}

const sectionTitle =
	"font-sans text-[11px] font-semibold uppercase leading-tight tracking-[0.6px] text-muted-foreground text-(length:--pilo-ui-text-2xs)";
const rowLabel =
	"font-sans text-xs text-muted-foreground text-(length:--pilo-ui-text-xs) leading-snug";
const rowValue =
	"font-mono text-[11px] tabular-nums text-popover-foreground text-(length:--pilo-ui-text-2xs) leading-tight";

function DetailRow(props: { label: string; value: string; class?: string }) {
	return (
		<View
			class={classNames(
				"flex-row items-center justify-between gap-3",
				props.class,
			)}
		>
			<Text class={rowLabel}>{props.label}</Text>
			<Text class={rowValue}>{props.value}</Text>
		</View>
	);
}

export function MobileContextUsagePopover(props: {
	open: Accessor<boolean>;
	onOpenChange: (open: boolean) => void;
	usage: () => ChatSessionRuntimeState | null;
	contextWindow: () => number | undefined;
	animatedRatio: ReturnType<typeof createAnimatedValue>;
	availableHeight?: () => number;
	onCompact?: () => void;
	compacting?: () => boolean;
	pendingCompact?: () => boolean;
	onCancelPendingCompact?: () => void;
	compactDisabled?: () => boolean;
	trigger: JSX.Element;
}) {
	const context = computed(() =>
		getComposerContextUsage(props.usage(), props.contextWindow()),
	);
	const stale = () => props.usage()?.contextStale === true;
	const percent = () => context().contextPercent;
	const usageTone = () => {
		const value = percent();
		if (value === undefined) return "normal" as const;
		if (value >= 90) return "danger" as const;
		if (value >= 75) return "warning" as const;
		return "normal" as const;
	};
	const barFillClass = () => {
		const tone = usageTone();
		if (tone === "danger") return "h-full w-full rounded-full bg-destructive";
		if (tone === "warning")
			return "h-full w-full rounded-full bg-(--status-warning)";
		return "h-full w-full rounded-full bg-foreground/70";
	};
	const breakdown = () => {
		const tokens = props.usage()?.tokens;
		return (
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
	};
	const cacheHitRate = () => {
		const tokens = props.usage()?.tokens;
		const input = finiteNumber(tokens?.input) ?? 0;
		const cacheRead = finiteNumber(tokens?.cacheRead) ?? 0;
		return input + cacheRead > 0
			? (cacheRead / (input + cacheRead)) * 100
			: undefined;
	};
	const cost = () => finiteNumber(props.usage()?.cost);
	const contextNote = computed(() =>
		percent() === undefined ? "unknown" : stale() ? "stale" : null,
	);
	const hasCost = computed(() => cost() !== undefined);
	const pendingCompact = computed(() => Boolean(props.pendingCompact?.()));
	const compacting = computed(() => Boolean(props.compacting?.()));
	const popupWidth = () =>
		Math.min(224, Math.max(200, windowSize().width - 16));
	const maxScrollHeight = () =>
		Math.max(
			160,
			Math.round(
				(props.availableHeight?.() ??
					windowSize().height - keyboardFrame().height) * 0.55,
			),
		);

	return (
		<Popover
			open={props.open()}
			onOpenChange={({ open }) => props.onOpenChange(open)}
			placement="top"
			align="end"
			offset={8}
			margin={8}
			popupClass="overflow-hidden rounded-(--pilo-mobile-context-details-radius) p-0"
			popupStyle={{ width: popupWidth() }}
			trigger={props.trigger}
		>
			<Scroll bounces={false} style={{ maxHeight: maxScrollHeight() }}>
				<View testID="composer-context-usage-details" class="w-full">
					<View class="w-full gap-2 px-2.5 py-2.5">
						<View class="flex-row flex-wrap items-center gap-x-2">
							<Text class={sectionTitle}>{() => t("chat.contextSection")}</Text>
							{() =>
								props.onCompact && !pendingCompact()
									? untracked(() => (
											<Button
												testID="composer-context-compact"
												variant="ghost"
												size="sm"
												class="ml-auto min-h-10 gap-1.5 px-1.5"
												disabled={compacting() || props.compactDisabled?.()}
												onPress={props.onCompact}
											>
												{() =>
													compacting() ? (
														<Spinner
															size={13}
															color={token("muted-foreground")}
														/>
													) : (
														<Icon
															name="Minimize2"
															size={13}
															color={token("muted-foreground")}
														/>
													)
												}
												<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
													{() =>
														compacting()
															? t("chat.compacting")
															: t("chat.compactContext")
													}
												</Text>
											</Button>
										))
									: null
							}
						</View>
						<View class="flex-row items-baseline justify-between gap-3">
							<Text class="font-sans text-sm text-(length:--pilo-ui-text-sm) leading-tight font-semibold tabular-nums text-popover-foreground">
								{() => formatPercent(percent())}
							</Text>
							<Text class="font-mono text-[11px] text-(length:--pilo-ui-text-2xs) leading-tight tabular-nums text-muted-foreground">
								{() => {
									const { contextTokens, contextWindow } = context();
									return `${formatCompactTokens(contextTokens)} / ${formatCompactTokens(contextWindow)}`;
								}}
							</Text>
						</View>
						<View class="h-1.5 w-full overflow-hidden rounded-full bg-muted">
							<View
								class={barFillClass()}
								style={{
									transformOrigin: "left center",
									transform: [{ scaleX: props.animatedRatio }],
								}}
							/>
						</View>
						<Text class="font-sans text-[11px] text-(length:--pilo-ui-text-2xs) leading-snug text-muted-foreground">
							{() => t("chat.contextUsageDescription")}
						</Text>
						{() => {
							const note = contextNote();
							if (note === "unknown") {
								return (
									<Text class="font-sans text-[11px] text-(length:--pilo-ui-text-2xs) leading-snug text-muted-foreground">
										{() => t("chat.contextUsageUnknown")}
									</Text>
								);
							}
							if (note === "stale") {
								return (
									<Text class="font-sans text-[11px] text-(length:--pilo-ui-text-2xs) leading-snug text-muted-foreground">
										{() => t("chat.contextUsageAfterCompaction")}
									</Text>
								);
							}
							return null;
						}}
						{() =>
							props.onCompact && pendingCompact()
								? untracked(() => (
										<Button
											testID="composer-context-cancel-compact"
											variant="ghost"
											size="sm"
											class="min-h-10 w-full justify-between px-1.5"
											accessibilityLabel={t("chat.cancelCompactPending")}
											onPress={props.onCancelPendingCompact}
										>
											<Text class="font-sans text-xs text-(length:--pilo-ui-text-xs) leading-snug text-muted-foreground">
												{() => t("chat.compactPending")}
											</Text>
											<Icon
												name="X"
												size={13}
												color={token("muted-foreground")}
											/>
										</Button>
									))
								: null
						}
					</View>
					{() =>
						breakdown().length > 0 ? (
							<View class="w-full gap-2 border-t border-border/60 px-2.5 py-2">
								<Text class={sectionTitle}>
									{() => t("chat.tokensSection")}
								</Text>
								<View class="gap-1.5">
									{breakdown().map(([label, value]) => (
										<DetailRow
											label={label}
											value={formatCompactTokens(value)}
										/>
									))}
								</View>
								{cacheHitRate() !== undefined ? (
									<DetailRow
										label={t("chat.cacheHitRate")}
										value={formatPercent(cacheHitRate())}
									/>
								) : null}
								<DetailRow
									class="border-t border-border/60 pt-1.5"
									label={t("chat.tokensTotal")}
									value={formatCompactTokens(
										breakdown().reduce((sum, [, value]) => sum + value, 0),
									)}
								/>
							</View>
						) : null
					}
					{() =>
						hasCost()
							? untracked(() => (
									<View class="w-full flex-row items-center justify-between gap-3 border-t border-border/60 bg-muted/45 px-2.5 py-2">
										<Text class={rowLabel}>{() => t("chat.totalCost")}</Text>
										<Text class="font-mono text-[11px] text-(length:--pilo-ui-text-2xs) leading-tight tabular-nums text-foreground">
											{() => formatCost(cost())}
										</Text>
									</View>
								))
							: null
					}
				</View>
			</Scroll>
		</Popover>
	);
}
