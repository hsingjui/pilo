import type { CSSProperties } from "react";

/** Shared layout contracts reused by live workspace components and their skeletons to prevent layout drift. */

export const DESKTOP_SIDEBAR_WRAPPER_CLASS = "h-full w-[292px] shrink-0";

export const SIDEBAR_SOFT_BUTTON_STYLE: CSSProperties = {
	backgroundColor:
		"color-mix(in srgb, hsl(var(--sidebar-foreground)) 7%, transparent)",
};

export function sidebarRowHeightClass(isDesktop: boolean): string {
	return isDesktop ? "min-h-8" : "min-h-11";
}

export function sidebarRowRadiusClass(isDesktop: boolean): string {
	return isDesktop ? "rounded-md" : "rounded-(--pilo-mobile-radius-md)";
}

export function sidebarRowActionSlotClass(isDesktop: boolean): string {
	return isDesktop ? "size-7" : "size-11";
}

export const WORKSPACE_MAIN_SAFE_AREA_STYLE: CSSProperties = {
	paddingTop: "env(safe-area-inset-top, 0px)",
	paddingLeft: "env(safe-area-inset-left, 0px)",
	paddingRight: "env(safe-area-inset-right, 0px)",
};

export const WORKSPACE_HEADER_BASE_CLASS =
	"mt-0.5 flex h-11 shrink-0 items-center justify-between gap-1 bg-background px-1.5 sm:px-2.5 lg:mt-2 lg:h-12";

export const WORKSPACE_HEADER_OVERLAY_STYLE: CSSProperties = {
	top: "env(safe-area-inset-top, 0px)",
};

export function workspaceHeaderControlSlotClass(isDesktop: boolean): string {
	return isDesktop
		? "inline-flex size-8 shrink-0 items-center justify-center rounded-md"
		: "inline-flex size-11 shrink-0 items-center justify-center rounded-(--pilo-mobile-radius-md)";
}

/**
 * `-mt-4` lifts the composer region 16px over the bottom of the scroll viewport so
 * scrolling messages tuck behind the opaque rounded composer card instead of clipping
 * above it, while keeping the clip edge inside the card radius so nothing peeks below.
 */
export const COMPOSER_DOCK_CLASS = "relative z-20 -mt-4 w-full shrink-0";

export const COMPOSER_DOCK_INNER_CLASS = "px-3 sm:px-4";

export const COMPOSER_DOCK_STYLE: CSSProperties = {
	paddingBottom:
		"var(--pilo-composer-bottom-padding, max(0.75rem, calc(env(safe-area-inset-bottom, 0px) + 0.5rem)))",
};

export const COMPOSER_SURFACE_BASE_CLASS =
	"flex w-full flex-col rounded-composer border shadow-composer";
