import { token } from "nsh";
import { popupMotionStyles } from "./motion";
import { styleVar } from "./theme-style";

export const menuPopupClass =
	"min-w-55 rounded-(--pilo-menu-radius) bg-(--pilo-menu-background) text-foreground p-(--pilo-menu-padding) font-sans";

/** Keeps adjacent hovered, focused, or checked menu rows visually separated. */
export function menuListSpacing() {
	return { gap: Math.max(3, token("pilo-menu-item-gap")) };
}

export function menuPopupStyle() {
	return {
		...popupMotionStyles().popupStyle,
		boxShadow: styleVar("pilo-menu-shadow"),
		zIndex: token("z-popover"),
	};
}
