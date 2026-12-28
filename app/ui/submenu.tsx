import { type Bounds, split, Text, token, View } from "nsh";
import {
	Submenu as BaseSubmenu,
	type SubmenuProps as BaseSubmenuProps,
} from "nsh/base";
import { Icon } from "./icon";
import { classNames } from "./class-names";
import { menuRowBaseClass, menuRowClass } from "./menu-row";
import { menuListSpacing } from "./menu-style";
import { tactileTransition } from "./motion";
import { RowGlide, RowGlideContext } from "./row-glide";

export interface SubmenuProps extends BaseSubmenuProps {
	label?: string;
	/** Slide a shared highlight pill across this submenu's own items (default true). */
	glide?: boolean;
}
export function Submenu(props: SubmenuProps) {
	const [local, rest] = split(props, [
		"label",
		"trigger",
		"glide",
		"children",
		"onLayout",
		"onMouseEnter",
		"onMouseLeave",
		"onFocusIn",
		"onFocusOut",
	]);
	const parentGlide = RowGlideContext();
	let bounds: Bounds | null = null;
	return (
		<BaseSubmenu
			offset={12}
			{...rest}
			onLayout={(event) => {
				bounds = event.bounds;
				local.onLayout?.(event);
			}}
			onMouseEnter={(event) => {
				if (!props.disabled) parentGlide?.show(bounds);
				local.onMouseEnter?.(event);
			}}
			onMouseLeave={(event) => {
				parentGlide?.leave();
				local.onMouseLeave?.(event);
			}}
			onFocusIn={() => {
				if (!props.disabled) parentGlide?.show(bounds);
				local.onFocusIn?.();
			}}
			onFocusOut={() => {
				parentGlide?.leave();
				local.onFocusOut?.();
			}}
			trigger={
				local.trigger ?? (
					<View
						class={classNames(
							parentGlide ? menuRowBaseClass : menuRowClass,
							"justify-between",
						)}
						style={tactileTransition("background-color, color")}
					>
						<Text class="font-sans">{local.label}</Text>
						<Icon
							name="ChevronRight"
							size={14}
							color={token("muted-foreground")}
						/>
					</View>
				)
			}
		>
			{local.glide === false ? (
				<RowGlideContext.Provider value={null}>
					{local.children}
				</RowGlideContext.Provider>
			) : (
				<RowGlide style={menuListSpacing()}>{local.children}</RowGlide>
			)}
		</BaseSubmenu>
	);
}
