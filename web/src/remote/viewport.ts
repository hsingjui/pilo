import { batch, signal } from "@pilo-reactive";
import {
	computeMobileViewportLayout,
	resolveKeyboardBaselineHeight,
} from "@shared/mobile-viewport";

const DESKTOP_BREAKPOINT_PX = 1024;
const BLUR_SHRINK_HOLD_MS = 400;
const KEYBOARD_MOTION_CLEAR_MS = 240;

export const isDesktopViewport = signal<boolean>(
	typeof window !== "undefined"
		? window.innerWidth >= DESKTOP_BREAKPOINT_PX
		: true,
);

export const isTouchViewport = signal<boolean>(
	typeof window !== "undefined" && window.matchMedia
		? window.matchMedia("(hover: none) and (pointer: coarse)").matches ||
				window.innerWidth < DESKTOP_BREAKPOINT_PX
		: false,
);

export const keyboardOpen = signal<boolean>(false);
export const keyboardInsetPx = signal<number>(0);
export const availableHeightPx = signal<number>(
	typeof window !== "undefined" ? window.innerHeight : 800,
);

function isEditableElement(el: Element | null): boolean {
	if (!el) return false;
	const tag = el.tagName.toLowerCase();
	return (
		tag === "textarea" ||
		tag === "input" ||
		(el as HTMLElement).isContentEditable === true
	);
}

/**
 * Synchronizes the React WebUI root with `window.visualViewport` using Pilo's
 * shared mobile-viewport geometry helpers so iOS Safari, WKWebView, and Android
 * WebView keep the composer cleanly pinned above the soft keyboard without
 * double-lifting or stale scroll offsets.
 */
export function initWebViewportController(): () => void {
	if (typeof window === "undefined") return () => undefined;

	let lastWidth = window.innerWidth;
	let keyboardBaselineHeight = window.innerHeight;
	let lastHeight = window.innerHeight;
	let blurHoldUntil = 0;
	let blurHoldTimer: ReturnType<typeof setTimeout> | null = null;
	let keyboardMotionTimer: ReturnType<typeof setTimeout> | null = null;
	let composerHadSoftKeyboard = false;
	let composerKeyboardActive = false;
	let hasSynced = false;
	let rafId = 0;

	const clearKeyboardMotion = () => {
		if (keyboardMotionTimer) {
			clearTimeout(keyboardMotionTimer);
			keyboardMotionTimer = null;
		}
		delete document.documentElement.dataset.keyboardMotion;
	};

	const triggerKeyboardMotion = (opening: boolean) => {
		if (
			window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ??
			false
		) {
			return;
		}
		clearKeyboardMotion();
		document.documentElement.dataset.keyboardMotion = opening
			? "open"
			: "close";
		keyboardMotionTimer = setTimeout(() => {
			keyboardMotionTimer = null;
			delete document.documentElement.dataset.keyboardMotion;
		}, KEYBOARD_MOTION_CLEAR_MS);
	};

	const sync = () => {
		const width = window.innerWidth;
		const innerHeight = window.innerHeight;
		const desktop = width >= DESKTOP_BREAKPOINT_PX;
		isDesktopViewport.set(desktop);
		const coarse =
			window.matchMedia?.("(hover: none) and (pointer: coarse)").matches ??
			false;
		isTouchViewport.set(coarse || !desktop);

		const vv = window.visualViewport;
		const viewportHeight = vv ? vv.height : innerHeight;
		const offsetTop = vv ? vv.offsetTop : 0;
		const scale = vv ? vv.scale : 1;
		const editableFocused = isEditableElement(document.activeElement);
		const widthChanged = Math.abs(width - lastWidth) > 1;
		lastWidth = width;
		const prevKeyboardOpen = keyboardOpen();

		keyboardBaselineHeight = resolveKeyboardBaselineHeight({
			previousBaseline: keyboardBaselineHeight,
			innerHeight,
			viewportHeight,
			widthChanged,
			editableFocused,
			keyboardWasOpen: prevKeyboardOpen,
		});

		const layout = computeMobileViewportLayout({
			innerHeight,
			keyboardBaselineHeight,
			viewportHeight,
			offsetTop,
			scale,
			scrollY: window.scrollY,
		});

		// Prevent transient Android IME collapse dips immediately after blur.
		const now = Date.now();
		let effectiveHeight = layout.override ? layout.height : innerHeight;
		if (
			!editableFocused &&
			now < blurHoldUntil &&
			effectiveHeight < lastHeight
		) {
			effectiveHeight = lastHeight;
		}
		lastHeight = effectiveHeight;

		const inset = Math.max(
			0,
			Math.round(keyboardBaselineHeight - effectiveHeight),
		);
		const composerEditableFocused =
			editableFocused &&
			Boolean(document.activeElement?.closest("[data-chat-composer-region]"));
		if (layout.keyboardOpen && editableFocused) {
			composerKeyboardActive = composerEditableFocused;
			if (composerEditableFocused) {
				composerHadSoftKeyboard = true;
			}
		}
		batch(() => {
			keyboardOpen.set(layout.keyboardOpen);
			keyboardInsetPx.set(layout.keyboardOpen ? inset : 0);
			availableHeightPx.set(effectiveHeight);
		});

		const rootStyle = document.documentElement.style;
		// Fixed overlays only need the gap that the layout viewport has not already absorbed.
		rootStyle.setProperty(
			"--pilo-viewport-bottom-offset",
			`${Math.max(0, innerHeight - layout.top - effectiveHeight)}px`,
		);
		rootStyle.setProperty("--pilo-viewport-height", `${effectiveHeight}px`);
		rootStyle.setProperty(
			"--pilo-composer-bottom-padding",
			layout.keyboardOpen
				? "0.5rem"
				: "max(0.75rem, calc(env(safe-area-inset-bottom, 0px) + 0.5rem))",
		);

		const appRoot = document.getElementById("root");
		if (appRoot) {
			if (!desktop && layout.override) {
				appRoot.style.position = "fixed";
				appRoot.style.left = "0";
				appRoot.style.right = "0";
				appRoot.style.top = `${layout.top}px`;
				appRoot.style.height = `${effectiveHeight}px`;
			} else {
				appRoot.style.position = "";
				appRoot.style.left = "";
				appRoot.style.right = "";
				appRoot.style.top = "";
				appRoot.style.height = "";
			}
		}

		if (
			hasSynced &&
			!desktop &&
			!widthChanged &&
			prevKeyboardOpen !== layout.keyboardOpen
		) {
			if (layout.keyboardOpen) {
				composerKeyboardActive = composerEditableFocused;
				if (composerKeyboardActive) {
					triggerKeyboardMotion(true);
				}
			} else if (composerKeyboardActive) {
				composerKeyboardActive = false;
				triggerKeyboardMotion(false);
			}
		} else if (!layout.keyboardOpen) {
			composerKeyboardActive = false;
		}
		hasSynced = true;

		if (layout.shouldResetScroll) {
			window.scrollTo(0, 0);
		}
	};

	const scheduleSync = () => {
		if (rafId) cancelAnimationFrame(rafId);
		rafId = requestAnimationFrame(() => {
			rafId = 0;
			sync();
		});
	};

	const onFocusOut = () => {
		composerHadSoftKeyboard = false;
		blurHoldUntil = Date.now() + BLUR_SHRINK_HOLD_MS;
		if (blurHoldTimer) clearTimeout(blurHoldTimer);
		blurHoldTimer = setTimeout(() => {
			blurHoldTimer = null;
			scheduleSync();
		}, BLUR_SHRINK_HOLD_MS + 16);
		scheduleSync();
	};

	const onComposerTouch = (event: PointerEvent) => {
		if (!event.cancelable || event.pointerType === "mouse") return;
		const target = event.target instanceof Element ? event.target : null;
		if (!target) return;
		const active = document.activeElement;
		const editable =
			active instanceof HTMLElement && isEditableElement(active)
				? active
				: null;
		if (target.closest('[data-testid="chat-scroll-latest"]')) {
			if (composerHadSoftKeyboard && !keyboardOpen() && lastHeight > 0) {
				editable?.blur();
			}
			event.preventDefault();
			return;
		}
		if (editable && target.closest("[data-keep-keyboard]")) {
			event.preventDefault();
		}
	};

	sync();
	window.addEventListener("resize", scheduleSync);
	window.addEventListener("orientationchange", scheduleSync);
	window.visualViewport?.addEventListener("resize", scheduleSync);
	window.visualViewport?.addEventListener("scroll", scheduleSync);
	document.addEventListener("focusin", scheduleSync);
	document.addEventListener("focusout", onFocusOut);
	document.addEventListener("pointerdown", onComposerTouch, {
		capture: true,
		passive: false,
	});

	return () => {
		if (rafId) cancelAnimationFrame(rafId);
		if (blurHoldTimer) clearTimeout(blurHoldTimer);
		clearKeyboardMotion();
		window.removeEventListener("resize", scheduleSync);
		window.removeEventListener("orientationchange", scheduleSync);
		window.visualViewport?.removeEventListener("resize", scheduleSync);
		window.visualViewport?.removeEventListener("scroll", scheduleSync);
		document.removeEventListener("focusin", scheduleSync);
		document.removeEventListener("focusout", onFocusOut);
		document.removeEventListener("pointerdown", onComposerTouch, {
			capture: true,
		});
	};
}
