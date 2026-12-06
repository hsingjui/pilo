import { useCallback, useEffect, useRef, useState } from "react";

export const FILE_PREVIEW_FONT_SIZE_STORAGE_KEY =
	"pilo.web.filePreviewFontSize";
export const MIN_PREVIEW_FONT_SIZE = 10;
export const MAX_PREVIEW_FONT_SIZE = 28;
export const DEFAULT_PREVIEW_FONT_SIZE = 13;

export function clampPreviewFontSize(value: number): number {
	if (!Number.isFinite(value)) return DEFAULT_PREVIEW_FONT_SIZE;
	const clamped = Math.min(
		MAX_PREVIEW_FONT_SIZE,
		Math.max(MIN_PREVIEW_FONT_SIZE, value),
	);
	return Math.round(clamped * 2) / 2;
}

export function readStoredPreviewFontSize(
	storage?: Pick<Storage, "getItem"> | null,
): number | null {
	try {
		const target =
			storage ??
			(typeof window !== "undefined" ? window.localStorage : undefined);
		const raw = target?.getItem(FILE_PREVIEW_FONT_SIZE_STORAGE_KEY);
		if (!raw) return null;
		const parsed = Number(raw);
		if (!Number.isFinite(parsed) || parsed <= 0) return null;
		return clampPreviewFontSize(parsed);
	} catch {
		return null;
	}
}

export function writeStoredPreviewFontSize(
	size: number | null,
	storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): void {
	try {
		const target =
			storage ??
			(typeof window !== "undefined" ? window.localStorage : undefined);
		if (!target) return;
		if (size === null) {
			target.removeItem(FILE_PREVIEW_FONT_SIZE_STORAGE_KEY);
		} else {
			target.setItem(
				FILE_PREVIEW_FONT_SIZE_STORAGE_KEY,
				String(clampPreviewFontSize(size)),
			);
		}
	} catch {
		// Ignore storage failures in restricted browsing contexts.
	}
}

export function readDefaultCodeFontSize(): number {
	if (typeof window === "undefined") return DEFAULT_PREVIEW_FONT_SIZE;
	const raw = window
		.getComputedStyle(document.documentElement)
		.getPropertyValue("--pilo-code-font-size")
		.trim();
	const parsed = Number.parseFloat(raw);
	if (Number.isFinite(parsed) && parsed > 0) {
		return clampPreviewFontSize(parsed);
	}
	return DEFAULT_PREVIEW_FONT_SIZE;
}

export function touchPairDistance(
	a: { clientX: number; clientY: number },
	b: { clientX: number; clientY: number },
): number {
	return Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
}

export interface UsePinchFontZoomOptions {
	container: HTMLElement | null;
	enabled?: boolean;
}

export interface UsePinchFontZoomResult {
	/** Custom font size stored by user, or null when following theme default. */
	customFontSize: number | null;
	/** Effective pixel font size currently applied. */
	effectiveFontSize: number;
	/** Live displayed pixel size while pinching/zooming (for floating badge). */
	badgeFontSize: number;
	/** Whether the transient zoom badge should be visible. */
	badgeVisible: boolean;
	/** Resets custom font size back to the theme default and clears localStorage. */
	resetFontSize: () => void;
	/** Steps font size by delta px (e.g. +1 / -1) and persists it. */
	stepFontSize: (delta: number) => void;
}

/**
 * Enables smooth two-finger pinch-to-zoom (touch + iOS Safari gesture + trackpad Ctrl/Meta+wheel)
 * for text font size inside a scrollable preview container, updating a CSS variable directly
 * during gestures so large code files zoom at 60fps without re-rendering every line.
 */
export function usePinchFontZoom({
	container,
	enabled = true,
}: UsePinchFontZoomOptions): UsePinchFontZoomResult {
	const [defaultFontSize, setDefaultFontSize] = useState<number>(() =>
		readDefaultCodeFontSize(),
	);
	const [customFontSize, setCustomFontSize] = useState<number | null>(() =>
		readStoredPreviewFontSize(),
	);
	const effectiveFontSize = customFontSize ?? defaultFontSize;
	const [badgeFontSize, setBadgeFontSize] = useState<number>(effectiveFontSize);
	const [badgeVisible, setBadgeVisible] = useState(false);

	const containerRef = useRef<HTMLElement | null>(container);
	containerRef.current = container;

	const liveSizeRef = useRef<number>(effectiveFontSize);
	const badgeTimerRef = useRef<number | null>(null);
	const wheelCommitTimerRef = useRef<number | null>(null);

	useEffect(() => {
		setDefaultFontSize(readDefaultCodeFontSize());
	}, []);

	const syncContainerVars = useCallback(
		(el: HTMLElement | null, size: number, isCustom: boolean) => {
			if (!el) return;
			el.style.setProperty("--pilo-preview-font-size", `${size}px`);
			if (isCustom) {
				el.style.setProperty("--pilo-reading-font-size", `${size}px`);
			} else {
				el.style.removeProperty("--pilo-reading-font-size");
			}
		},
		[],
	);

	useEffect(() => {
		liveSizeRef.current = effectiveFontSize;
		setBadgeFontSize(effectiveFontSize);
		syncContainerVars(container, effectiveFontSize, customFontSize !== null);
	}, [container, effectiveFontSize, customFontSize, syncContainerVars]);

	const scheduleHideBadge = useCallback(() => {
		if (badgeTimerRef.current !== null) {
			window.clearTimeout(badgeTimerRef.current);
		}
		badgeTimerRef.current = window.setTimeout(() => {
			badgeTimerRef.current = null;
			setBadgeVisible(false);
		}, 1600);
	}, []);

	const applyLiveSize = useCallback(
		(next: number) => {
			const clamped = clampPreviewFontSize(next);
			if (clamped === liveSizeRef.current) return clamped;
			liveSizeRef.current = clamped;
			syncContainerVars(containerRef.current, clamped, true);
			setBadgeFontSize(clamped);
			setBadgeVisible(true);
			scheduleHideBadge();
			return clamped;
		},
		[scheduleHideBadge, syncContainerVars],
	);

	const commitSize = useCallback((size: number) => {
		const clamped = clampPreviewFontSize(size);
		liveSizeRef.current = clamped;
		setCustomFontSize(clamped);
		writeStoredPreviewFontSize(clamped);
	}, []);

	const resetFontSize = useCallback(() => {
		const base = readDefaultCodeFontSize();
		setDefaultFontSize(base);
		setCustomFontSize(null);
		writeStoredPreviewFontSize(null);
		liveSizeRef.current = base;
		syncContainerVars(containerRef.current, base, false);
		setBadgeFontSize(base);
		setBadgeVisible(true);
		scheduleHideBadge();
	}, [scheduleHideBadge, syncContainerVars]);

	const stepFontSize = useCallback(
		(delta: number) => {
			const next = applyLiveSize(liveSizeRef.current + delta);
			commitSize(next);
		},
		[applyLiveSize, commitSize],
	);

	useEffect(() => {
		return () => {
			if (badgeTimerRef.current !== null) {
				window.clearTimeout(badgeTimerRef.current);
			}
			if (wheelCommitTimerRef.current !== null) {
				window.clearTimeout(wheelCommitTimerRef.current);
			}
		};
	}, []);

	useEffect(() => {
		if (!enabled || !container) return;
		const el = container;

		let pinching = false;
		let startDistance = 0;
		let startFontSize = liveSizeRef.current;
		let anchorRatioY = 0;
		let anchorOffsetY = 0;

		const anchorScroll = (baseSize: number, nextSize: number) => {
			if (baseSize <= 0 || nextSize === baseSize) return;
			const scale = nextSize / baseSize;
			const targetTop = anchorRatioY * scale - anchorOffsetY;
			if (Number.isFinite(targetTop) && targetTop >= 0) {
				el.scrollTop = targetTop;
			}
		};

		const onTouchStart = (event: TouchEvent) => {
			if (event.touches.length !== 2) return;
			const t0 = event.touches[0];
			const t1 = event.touches[1];
			if (!t0 || !t1) return;
			const dist = touchPairDistance(t0, t1);
			if (dist < 10) return;
			pinching = true;
			startDistance = dist;
			startFontSize = liveSizeRef.current;
			const rect = el.getBoundingClientRect();
			const midY = (t0.clientY + t1.clientY) / 2 - rect.top;
			anchorOffsetY = midY;
			anchorRatioY = el.scrollTop + midY;
		};

		const onTouchMove = (event: TouchEvent) => {
			if (!pinching || event.touches.length !== 2) return;
			const t0 = event.touches[0];
			const t1 = event.touches[1];
			if (!t0 || !t1) return;
			event.preventDefault();
			const dist = touchPairDistance(t0, t1);
			if (startDistance <= 0) return;
			const prev = liveSizeRef.current;
			const next = applyLiveSize(startFontSize * (dist / startDistance));
			if (next !== prev) {
				anchorScroll(startFontSize, next);
			}
		};

		const endPinch = () => {
			if (!pinching) return;
			pinching = false;
			commitSize(liveSizeRef.current);
		};

		const preventSafariGesture = (event: Event) => {
			event.preventDefault();
		};

		const onWheel = (event: WheelEvent) => {
			if (!event.ctrlKey && !event.metaKey) return;
			event.preventDefault();
			const clampedDelta = Math.max(-40, Math.min(40, event.deltaY));
			const factor = Math.exp(-clampedDelta * 0.005);
			const next = applyLiveSize(liveSizeRef.current * factor);
			if (wheelCommitTimerRef.current !== null) {
				window.clearTimeout(wheelCommitTimerRef.current);
			}
			wheelCommitTimerRef.current = window.setTimeout(() => {
				wheelCommitTimerRef.current = null;
				commitSize(next);
			}, 160);
		};

		el.addEventListener("touchstart", onTouchStart, { passive: true });
		el.addEventListener("touchmove", onTouchMove, { passive: false });
		el.addEventListener("touchend", endPinch, { passive: true });
		el.addEventListener("touchcancel", endPinch, { passive: true });
		el.addEventListener("gesturestart", preventSafariGesture, {
			passive: false,
		});
		el.addEventListener("gesturechange", preventSafariGesture, {
			passive: false,
		});
		el.addEventListener("wheel", onWheel, { passive: false });

		return () => {
			el.removeEventListener("touchstart", onTouchStart);
			el.removeEventListener("touchmove", onTouchMove);
			el.removeEventListener("touchend", endPinch);
			el.removeEventListener("touchcancel", endPinch);
			el.removeEventListener("gesturestart", preventSafariGesture);
			el.removeEventListener("gesturechange", preventSafariGesture);
			el.removeEventListener("wheel", onWheel);
		};
	}, [container, enabled, applyLiveSize, commitSize]);

	return {
		customFontSize,
		effectiveFontSize,
		badgeFontSize,
		badgeVisible,
		resetFontSize,
		stepFontSize,
	};
}
