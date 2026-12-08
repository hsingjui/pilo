import {
	Canvas,
	computed,
	createAnimatedValue,
	effect,
	reduceMotion,
	Text,
	token,
	untracked,
	View,
} from "nsh";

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

import { t } from "../state/i18n";
import { chatPx } from "../chat/layout";
import { Button } from "../ui/button";
import { classNames } from "../ui/class-names";
import { Foreground } from "../ui/foreground";
import { HoverCard } from "../ui/hover-card";
import { Icon } from "../ui/icon";
import { MOTION, tactileTransition } from "../ui/motion";
import { Spinner } from "../ui/spinner";
import { composerToolbarGap } from "./composer-layout";

/** The usage ring: a faint track and the used arc from the top, driven natively. */
function ContextRing(props: {
	percent: () => number;
	animatedRatio: ReturnType<typeof createAnimatedValue>;
}) {
	const color = Foreground();
	const size = chatPx(16);
	const endAngle = props.animatedRatio.mul(Math.PI * 2).add(-Math.PI / 2);
	return (
		<Canvas
			style={{ width: size, height: size }}
			accessible={false}
			draw={(cx, canvasSize) => {
				cx.scale(canvasSize.width / 24, canvasSize.height / 24);
				cx.strokeStyle = color();
				cx.lineWidth = 2;
				cx.lineCap = "round";
				cx.globalAlpha = 0.25;
				cx.beginPath();
				cx.arc(12, 12, 10, 0, Math.PI * 2);
				cx.stroke();
				if (props.percent() <= 0) return;
				cx.globalAlpha = 0.7;
				cx.beginPath();
				cx.arc(12, 12, 10, -Math.PI / 2, endAngle);
				cx.stroke();
			}}
		/>
	);
}

const sectionTitle =
	"font-sans text-[11px] font-medium uppercase leading-none tracking-[0.6px] text-muted-foreground";
const rowLabel = "font-sans text-xs text-muted-foreground";
const rowValue = "font-mono text-[11px] tabular-nums text-popover-foreground";

function DetailRow(props: {
	label: string;
	value: string;
	class?: string;
	valueClass?: string;
}) {
	return (
		<View
			class={classNames(
				"flex-row items-center justify-between gap-3",
				props.class,
			)}
		>
			<Text class={rowLabel}>{props.label}</Text>
			<Text class={classNames(rowValue, props.valueClass)}>{props.value}</Text>
		</View>
	);
}

/**
 * The composer's context usage: the percent and a ring, its details (the
 * context, the session's tokens and cost) in a card on hover.
 */
export function ComposerContextUsage(props: {
	usage: () => ChatSessionRuntimeState | null;
	/** The selected model's window. */
	contextWindow: () => number | undefined;
	onCompact?: () => void;
	compacting?: () => boolean;
	pendingCompact?: () => boolean;
	onCancelPendingCompact?: () => void;
	compactDisabled?: () => boolean;
}) {
	const context = computed(() =>
		getComposerContextUsage(props.usage(), props.contextWindow()),
	);
	const stale = () => props.usage()?.contextStale === true;
	const percent = () => context().contextPercent;
	const ringPercent = () => Math.min(100, Math.max(0, percent() ?? 0));
	const usageTone = () => {
		const value = percent();
		if (value === undefined) return "normal" as const;
		if (value >= 90) return "danger" as const;
		if (value >= 75) return "warning" as const;
		return "normal" as const;
	};
	const animatedRatio = createAnimatedValue(ringPercent() / 100);
	effect(() => {
		const target = ringPercent() / 100;
		if (reduceMotion()) {
			animatedRatio.set(target);
		} else {
			void animatedRatio.timing(target, {
				duration: MOTION.duration.calm,
				easing: MOTION.easing.standardTuple,
			});
		}
	});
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
	// Cache hits over all input: how much of the input the cache served.
	const cacheHitRate = () => {
		const tokens = props.usage()?.tokens;
		const input = finiteNumber(tokens?.input) ?? 0;
		const cacheRead = finiteNumber(tokens?.cacheRead) ?? 0;
		return input + cacheRead > 0
			? (cacheRead / (input + cacheRead)) * 100
			: undefined;
	};
	const cost = () => finiteNumber(props.usage()?.cost);
	const summary = () =>
		percent() === undefined
			? t("chat.contextUsagePending")
			: stale()
				? t("chat.contextUsageKnownPending")
				: t("chat.contextUsage", { percent: formatPercent(percent()) });
	const triggerColor = () => {
		const tone = usageTone();
		if (tone === "danger") return token("destructive");
		if (tone === "warning") return token("status-warning");
		return token("muted-foreground");
	};
	const triggerTextClass = () => {
		const tone = usageTone();
		if (tone === "danger")
			return "font-sans font-semibold tabular-nums text-destructive";
		if (tone === "warning")
			return "font-sans font-semibold tabular-nums text-(--status-warning)";
		return "font-sans font-medium tabular-nums text-muted-foreground";
	};
	const barFillClass = () => {
		const tone = usageTone();
		if (tone === "danger") return "h-full w-full rounded-full bg-destructive";
		if (tone === "warning")
			return "h-full w-full rounded-full bg-(--status-warning)";
		return "h-full w-full rounded-full bg-foreground/70";
	};
	const hasPercent = computed(() => percent() !== undefined);
	const contextNote = computed(() =>
		percent() === undefined ? "unknown" : stale() ? "stale" : null,
	);
	const hasCost = computed(() => cost() !== undefined);
	const pendingCompact = computed(() => Boolean(props.pendingCompact?.()));
	const compacting = computed(() => Boolean(props.compacting?.()));
	const triggerContent = () =>
		hasPercent()
			? untracked(() => (
					<>
						<Text
							class={triggerTextClass()}
							style={{ fontSize: chatPx(12), lineHeight: chatPx(12) }}
						>
							{() => formatPercent(percent())}
						</Text>
						<ContextRing percent={ringPercent} animatedRatio={animatedRatio} />
					</>
				))
			: untracked(() => <Icon name="CircleDashed" size={chatPx(16)} />);
	const trigger = (
		<Foreground.Provider value={triggerColor}>
			<View
				testID="composer-context-usage"
				role="button"
				accessibilityLabel={summary()}
				class="relative shrink-0 flex-row items-center rounded-(--pilo-radius-md) hover:bg-hover active:bg-hover"
				style={{
					...tactileTransition("background-color, opacity"),
					height: chatPx(28),
					left: chatPx(4),
					marginLeft: -composerToolbarGap(),
					paddingLeft: chatPx(4),
					gap: chatPx(4),
					opacity: stale() ? 0.6 : 1,
				}}
			>
				{triggerContent}
			</View>
		</Foreground.Provider>
	);
	const details = (
		<View testID="composer-context-usage-details" class="w-full">
			<View class="w-full gap-2.5 px-3 py-2.5">
				<View class="flex-row flex-wrap items-center gap-x-2">
					<Text class={sectionTitle}>{() => t("chat.contextSection")}</Text>
					{() =>
						props.onCompact && !pendingCompact()
							? untracked(() => (
									<Button
										testID="composer-context-compact"
										variant="ghost"
										size="sm"
										class="ml-auto -mr-1.5 -my-1 h-6 gap-1 px-1.5"
										disabled={compacting() || props.compactDisabled?.()}
										onPress={props.onCompact}
									>
										{() =>
											compacting() ? (
												<Spinner size={12} color={token("muted-foreground")} />
											) : (
												<Icon
													name="Minimize2"
													size={12}
													color={token("muted-foreground")}
												/>
											)
										}
										<Text class="font-sans text-[11px] text-muted-foreground">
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
				<View class="gap-1.5">
					<View class="flex-row items-baseline justify-between gap-2">
						<Text class="font-sans text-base font-semibold leading-none tracking-tight tabular-nums text-popover-foreground">
							{() => formatPercent(percent())}
						</Text>
						<Text class="font-mono text-[11px] leading-none tabular-nums text-muted-foreground">
							{() => {
								const { contextTokens, contextWindow } = context();
								return `${formatCompactTokens(contextTokens)} / ${formatCompactTokens(contextWindow)}`;
							}}
						</Text>
					</View>
					<View class="h-1 w-full overflow-hidden rounded-full bg-muted">
						<View
							class={barFillClass()}
							style={{
								transformOrigin: "left center",
								transform: [{ scaleX: animatedRatio }],
							}}
						/>
					</View>
				</View>
				{() => {
					const note = contextNote();
					if (note === "unknown") {
						return (
							<Text class="font-sans text-[11px] leading-4 text-muted-foreground">
								{() => t("chat.contextUsageUnknown")}
							</Text>
						);
					}
					if (note === "stale") {
						return (
							<Text class="font-sans text-[11px] leading-4 text-muted-foreground">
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
									class="h-7 w-full justify-between bg-muted/60 px-2 hover:bg-hover"
									accessibilityLabel={t("chat.cancelCompactPending")}
									onPress={props.onCancelPendingCompact}
								>
									<Text class="font-sans text-[11px] text-foreground">
										{() => t("chat.compactPending")}
									</Text>
									<Icon name="X" size={12} color={token("muted-foreground")} />
								</Button>
							))
						: null
				}
			</View>
			{() =>
				breakdown().length > 0 ? (
					<View class="w-full gap-1.5 border-t border-border/50 px-3 py-2.5">
						<Text class={sectionTitle}>{() => t("chat.tokensSection")}</Text>
						<View class="gap-1">
							{breakdown().map(([label, value]) => (
								<DetailRow label={label} value={formatCompactTokens(value)} />
							))}
							{cacheHitRate() !== undefined ? (
								<DetailRow
									label={t("chat.cacheHitRate")}
									value={formatPercent(cacheHitRate())}
								/>
							) : null}
						</View>
						<DetailRow
							class="mt-0.5 border-t border-border/50 pt-1.5"
							valueClass="font-medium text-foreground"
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
							<View class="w-full flex-row items-center justify-between gap-3 border-t border-border/50 bg-muted/45 px-3 py-2">
								<Text class={rowLabel}>{() => t("chat.totalCost")}</Text>
								<Text class="font-mono text-[11px] font-medium tabular-nums text-foreground">
									{() => formatCost(cost())}
								</Text>
							</View>
						))
					: null
			}
		</View>
	);
	return (
		<HoverCard
			openDelay={0}
			closeDelay={150}
			placement="top"
			align="end"
			offset={8}
			popupClass="w-60 overflow-hidden rounded-(--pilo-context-details-radius) p-0"
			trigger={trigger}
		>
			{details}
		</HoverCard>
	);
}
