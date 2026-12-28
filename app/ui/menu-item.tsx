import { type Bounds, split, token, Text, type JSX } from "nsh";
import {
	MenuItem as BaseMenuItem,
	type MenuItemProps as BaseMenuItemProps,
} from "nsh/base";
import { Foreground } from "./foreground";
import { Icon } from "./icon";
import { classNames } from "./class-names";
import { menuRowBaseClass, menuRowClass } from "./menu-row";
import { tactileTransition } from "./motion";
import { RowGlideContext } from "./row-glide";

export interface MenuItemProps extends BaseMenuItemProps {
	icon?: JSX.Element;
	shortcut?: string;
	variant?: "default" | "destructive";
	/** Opt out of registering with an enclosing `RowGlide` (when an outer wrapper drives it). */
	glide?: boolean;
}

export function MenuItem(props: MenuItemProps) {
	const [local, rest] = split(props, [
		"class",
		"style",
		"children",
		"icon",
		"shortcut",
		"variant",
		"glide",
		"indicator",
		"indicatorClass",
		"indicatorStyle",
		"onLayout",
		"onMouseEnter",
		"onMouseLeave",
		"onFocusIn",
		"onFocusOut",
		"onSelect",
	]);
	const glide = local.glide === false ? null : RowGlideContext();
	let bounds: Bounds | null = null;
	const tone = () =>
		local.variant === "destructive" ? "destructive" : "default";
	const foreground = () =>
		token(local.variant === "destructive" ? "destructive" : "foreground");
	// Leading icons are muted, as React's menu icon slot; destructive stays red.
	const iconForeground = () =>
		token(local.variant === "destructive" ? "destructive" : "muted-foreground");
	return (
		<Foreground.Provider value={foreground}>
			<BaseMenuItem
				{...rest}
				class={classNames(
					glide ? menuRowBaseClass : menuRowClass,
					"checked:bg-(--pilo-menu-checked-background)",
					local.variant === "destructive" &&
						(glide
							? "text-destructive hover:text-destructive focus:text-destructive"
							: "text-destructive hover:text-destructive focus:text-destructive hover:bg-destructive/10 focus:bg-destructive/10"),
					local.class,
				)}
				style={[tactileTransition("background-color, color"), local.style]}
				indicatorClass={classNames(
					"size-3.5 opacity-0 checked:opacity-100",
					local.indicatorClass,
				)}
				indicatorStyle={[tactileTransition("opacity"), local.indicatorStyle]}
				indicator={local.indicator ?? <Icon name="Check" size={14} />}
				onLayout={(event) => {
					bounds = event.bounds;
					local.onLayout?.(event);
				}}
				onMouseEnter={(event) => {
					if (!props.disabled) glide?.show(bounds, tone());
					local.onMouseEnter?.(event);
				}}
				onMouseLeave={(event) => {
					glide?.leave();
					local.onMouseLeave?.(event);
				}}
				onFocusIn={() => {
					if (!props.disabled) glide?.show(bounds, tone());
					local.onFocusIn?.();
				}}
				onFocusOut={() => {
					glide?.leave();
					local.onFocusOut?.();
				}}
				onSelect={() => {
					if (props.closeOnSelect !== false) glide?.dismiss();
					local.onSelect?.();
				}}
			>
				{local.icon ? (
					<Foreground.Provider value={iconForeground}>
						{local.icon}
					</Foreground.Provider>
				) : null}
				{local.children}
				{local.shortcut ? (
					<Text class="ml-auto pl-4 font-mono text-xs text-muted-foreground">
						{local.shortcut}
					</Text>
				) : null}
			</BaseMenuItem>
		</Foreground.Provider>
	);
}
