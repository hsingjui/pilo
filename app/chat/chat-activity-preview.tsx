import {
	computed,
	effect,
	type JSX,
	platform,
	Scroll,
	signal,
	Text,
	View,
	windowSize,
} from "nsh";

import { HoverCard } from "../ui/hover-card";
import { scrollbarTheme } from "../ui/scrollbar";
import { tooltipStyle } from "../ui/tooltip";

export function ChatActivityPreview(props: {
	text: () => string | null;
	class?: string;
	monospace?: boolean;
	trigger: JSX.Element;
}) {
	// On touch screens, the row's press should still only run its own action.
	if (!platform.desktop) return props.trigger;

	const open = signal(false);
	const hasText = computed(() => Boolean(props.text()));
	effect(() => {
		if (!hasText()) open.set(false);
	});

	return (
		<HoverCard
			class={props.class}
			open={open()}
			onOpenChange={({ open: next }) => open.set(next && hasText())}
			openDelay={hasText() ? 600 : Infinity}
			closeDelay={200}
			placement="top"
			margin={16}
			popupClass="w-80 overflow-hidden rounded-(--pilo-radius-md) border-(--pilo-tooltip-border) text-xs"
			popupStyle={[
				tooltipStyle(),
				{ maxWidth: Math.max(0, windowSize().width - 32) },
			]}
			trigger={props.trigger}
		>
			<Scroll
				bounces={false}
				style={{ maxHeight: Math.min(320, windowSize().height * 0.45) }}
				scrollbar={scrollbarTheme({ mode: "always" })}
			>
				<View class="py-1.5 pl-3 pr-4">
					<Text class={props.monospace ? "font-mono" : "font-sans"}>
						{() => props.text() ?? ""}
					</Text>
				</View>
			</Scroll>
		</HoverCard>
	);
}
