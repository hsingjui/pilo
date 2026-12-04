import { split, View } from "nsh";
import { Menu as BaseMenu, type MenuProps } from "nsh/base";
import { classNames } from "./class-names";
import { menuListSpacing, menuPopupClass, menuPopupStyle } from "./menu-style";
import { popupMotionStyles } from "./motion";

export type { MenuProps } from "nsh/base";
export { menuListSpacing, menuPopupClass, menuPopupStyle } from "./menu-style";

export function Menu(props: MenuProps) {
	const [local, rest] = split(props, [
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
			{/* BaseMenu wraps children in an internal Scroll, so gap must sit on the inner View. */}
			<View style={menuListSpacing()}>{local.children}</View>
		</BaseMenu>
	);
}
