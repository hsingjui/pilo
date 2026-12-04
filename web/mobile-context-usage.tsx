import {
	Canvas,
	cleanup,
	computed,
	createAnimatedValue,
	effect,
	reduceMotion,
	signal,
	Text,
	token,
	untracked,
} from "nsh";
import { Button as BaseButton } from "nsh/base";

import {
	getComposerContextUsage,
	type ChatSessionRuntimeState,
} from "@shared/chat/session-stats";

import { t } from "../app/shell/i18n";
import { classNames } from "../app/ui/class-names";
import { Foreground } from "../app/ui/foreground";
import { Icon } from "../app/ui/icon";
import { MOTION, tactileTransition } from "../app/ui/motion";

function formatPercent(value: number | undefined) {
	if (value === undefined) return "—";
	if (value >= 100) return "100%";
	return `${Math.round(Math.max(0, value) * 10) / 10}%`;
}

function ContextRing(props: {
	percent: () => number;
	animatedRatio: ReturnType<typeof createAnimatedValue>;
}) {
	const color = Foreground();
	const endAngle = props.animatedRatio.mul(Math.PI * 2).add(-Math.PI / 2);
	return (
		<Canvas
			style={{ width: 16, height: 16 }}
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

/**
 * Touch context-usage indicator for the mobile composer.
 * Keeps `nsh/base`'s `Popover` (overlay side WASM) out of initial load until tapped.
 */
export function MobileContextUsage(props: {
	usage: () => ChatSessionRuntimeState | null;
	contextWindow: () => number | undefined;
	availableHeight?: () => number;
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
	const hasPercent = computed(() => percent() !== undefined);
	const open = signal(false);
	const popupModule = signal<
		typeof import("./mobile-context-usage-popup") | null
	>(null);
	let loadingPopup = false;
	let alive = true;
	cleanup(() => {
		alive = false;
	});
	const loadPopup = () => {
		if (popupModule() || loadingPopup) return;
		loadingPopup = true;
		void import("./mobile-context-usage-popup").then(
			(loaded) => {
				loadingPopup = false;
				if (alive) popupModule.set(loaded);
			},
			() => {
				loadingPopup = false;
			},
		);
	};

	const renderTrigger = (onPress?: () => void) => (
		<Foreground.Provider value={triggerColor}>
			<BaseButton
				testID="composer-context-usage"
				accessibilityLabel={summary()}
				onPress={onPress}
				class="relative shrink-0 flex-row items-center justify-center rounded-(--pilo-mobile-radius-md) hover:bg-hover active:bg-hover"
				style={{
					...tactileTransition("background-color, opacity"),
					height: 40,
					minWidth: 40,
					paddingHorizontal: 6,
					gap: 4,
					opacity: stale() ? 0.6 : 1,
				}}
			>
				{() =>
					hasPercent()
						? untracked(() => (
								<>
									<Text
										class={classNames(
											triggerTextClass(),
											"text-xs text-(length:--pilo-ui-text-xs) leading-snug",
										)}
									>
										{() => formatPercent(percent())}
									</Text>
									<ContextRing
										percent={ringPercent}
										animatedRatio={animatedRatio}
									/>
								</>
							))
						: untracked(() => <Icon name="CircleDashed" size={16} />)
				}
			</BaseButton>
		</Foreground.Provider>
	);

	return () => {
		const loaded = popupModule();
		return untracked(() => {
			if (!loaded) {
				return renderTrigger(() => {
					open.set(true);
					loadPopup();
				});
			}
			const { MobileContextUsagePopover } = loaded;
			return (
				<MobileContextUsagePopover
					open={open}
					onOpenChange={(next) => open.set(next)}
					usage={props.usage}
					contextWindow={props.contextWindow}
					animatedRatio={animatedRatio}
					availableHeight={props.availableHeight}
					onCompact={props.onCompact}
					compacting={props.compacting}
					pendingCompact={props.pendingCompact}
					onCancelPendingCompact={props.onCancelPendingCompact}
					compactDisabled={props.compactDisabled}
					trigger={renderTrigger()}
				/>
			);
		});
	};
}
