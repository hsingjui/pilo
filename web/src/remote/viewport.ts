import { signal } from "@pilo-reactive";

const DESKTOP_BREAKPOINT_PX = 900;

export const isDesktopViewport = signal<boolean>(
	typeof window !== "undefined"
		? window.innerWidth >= DESKTOP_BREAKPOINT_PX
		: true,
);

export const keyboardInsetPx = signal<number>(0);

/**
 * Tracks responsive breakpoint and visualViewport keyboard inset so mobile
 * Safari/Chrome keeps the composer pinned above the soft keyboard.
 */
export function initWebViewportController(): () => void {
	if (typeof window === "undefined") return () => undefined;

	const sync = () => {
		isDesktopViewport.set(window.innerWidth >= DESKTOP_BREAKPOINT_PX);
		const vv = window.visualViewport;
		if (!vv) {
			keyboardInsetPx.set(0);
			document.documentElement.style.setProperty(
				"--pilo-keyboard-inset",
				"0px",
			);
			return;
		}
		const shrink = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
		const inset = shrink > 80 ? Math.round(shrink) : 0;
		keyboardInsetPx.set(inset);
		document.documentElement.style.setProperty(
			"--pilo-keyboard-inset",
			`${inset}px`,
		);
	};

	sync();
	window.addEventListener("resize", sync);
	window.visualViewport?.addEventListener("resize", sync);
	window.visualViewport?.addEventListener("scroll", sync);

	return () => {
		window.removeEventListener("resize", sync);
		window.visualViewport?.removeEventListener("resize", sync);
		window.visualViewport?.removeEventListener("scroll", sync);
	};
}
