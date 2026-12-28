import { split, View } from "nsh";
import { Menu as BaseMenu, type MenuProps as BaseMenuProps } from "nsh/base";
import { classNames } from "./class-names";
import { menuListSpacing, menuPopupClass, menuPopupStyle } from "./menu-style";
import { popupMotionStyles } from "./motion";
import { RowGlide } from "./row-glide";

export interface MenuProps extends BaseMenuProps {
	/** Slide a shared highlight pill across menu items (default true). */
	glide?: boolean;
}
export { menuListSpacing, menuPopupClass, menuPopupStyle } from "./menu-style";

export function Menu(props: MenuProps) {
	const [local, rest] = split(props, [
		"glide",
		"popupClass",
		"popupStyle",
		"popupStartingStyle",
		"popupEndingStyle",
		"children",
	]);
	const motion = () => popupMotionStyles();
	return (
		<BaseMenu
			{...rest}
			popupClass={classNames(menuPopupClass, local.popupClass)}
			popupStyle={[menuPopupStyle(), local.popupStyle]}
			popupStartingStyle={[
				motion().popupStartingStyle,
				local.popupStartingStyle,
			]}
			popupEndingStyle={[motion().popupEndingStyle, local.popupEndingStyle]}
		>
			{/* BaseMenu wraps children in an internal Scroll, so gap must sit on the inner container. */}
			{local.glide === false ? (
				<View style={menuListSpacing()}>{local.children}</View>
			) : (
				<RowGlide style={menuListSpacing()}>{local.children}</RowGlide>
			)}
		</BaseMenu>
	);
}
