import { split } from "nsh";
import {
	Scrollbar as BaseScrollbar,
	type ScrollbarLook,
	type ScrollbarProps,
	type ScrollbarTheme,
} from "nsh/base";
import { classNames } from "./class-names";
import { MOTION, tactileTransition } from "./motion";

export type { ScrollbarProps, ScrollbarLook, ScrollbarTheme } from "nsh/base";

export function scrollbarLook(
	axis: ScrollbarProps["axis"] = "vertical",
): ScrollbarLook {
	return {
		class: classNames(
			"absolute p-px",
			axis === "vertical"
				? "top-0 right-0 h-full w-2.5 border-l border-l-transparent"
				: "bottom-0 left-0 w-full h-1.5 border-t border-t-transparent",
		),
		thumbClass:
			"rounded-full bg-scrollbar-thumb/50 hover:bg-scrollbar-thumb-hover/65 active:bg-scrollbar-thumb-active/75",
		thumbStyle: tactileTransition("background-color"),
	};
}

/** Built-in scrollbar theme helper with unified fade-in/out motion. */
export function scrollbarTheme(
	options?: Omit<ScrollbarTheme, "motion"> & {
		motion?: ScrollbarTheme["motion"];
	},
): ScrollbarTheme {
	return {
		motion: MOTION.scrollbar,
		vertical: scrollbarLook("vertical"),
		...options,
	};
}

/**
 * Always-visible scrollbar look whose thumb widens smoothly on track/thumb hover
 * or active drag (used by file preview tabs and built-in editor scrollbars).
 */
export function persistentScrollbarLook(
	axis: ScrollbarProps["axis"] = "vertical",
): ScrollbarLook {
	const vertical = axis === "vertical";
	return {
		class: classNames(
			"absolute p-0.5",
			vertical
				? "top-0 right-0 h-full w-3.5 border-l border-l-transparent"
				: "bottom-0 left-0 w-full h-3.5 border-t border-t-transparent",
		),
		thumbClass: classNames(
			"self-end rounded-full bg-scrollbar-thumb/50 group-hover:bg-scrollbar-thumb-hover/65 active:bg-scrollbar-thumb-active/75",
			vertical
				? "w-1.5 group-hover:w-2.5 active:w-2.5"
				: "h-1.5 group-hover:h-2.5 active:h-2.5",
		),
		thumbStyle: tactileTransition("all"),
	};
}

/** Always-visible scrollbar theme with hover-expanding thumbs on both axes. */
export function persistentScrollbarTheme(
	options?: Partial<ScrollbarTheme>,
): ScrollbarTheme {
	return {
		mode: "always",
		vertical: persistentScrollbarLook("vertical"),
		horizontal: persistentScrollbarLook("horizontal"),
		...options,
	};
}

/** Applies a theme to scroll views that use default built-in bars (e.g. `Editor`). */
export function setBuiltinScrollbarTheme(theme: ScrollbarTheme | null): void {
	BaseScrollbar.setTheme(theme);
}

export function Scrollbar(props: ScrollbarProps) {
	const [local, rest] = split(props, [
		"class",
		"thumbClass",
		"thumbStyle",
		"axis",
		"mode",
		"motion",
	]);
	const look = scrollbarLook(local.axis);
	return (
		<BaseScrollbar
			{...rest}
			axis={local.axis}
			mode={local.mode ?? "hover"}
			motion={local.motion ?? MOTION.scrollbar}
			class={classNames(look.class, local.class)}
			thumbClass={classNames(look.thumbClass, local.thumbClass)}
			thumbStyle={[look.thumbStyle, local.thumbStyle]}
		/>
	);
}
