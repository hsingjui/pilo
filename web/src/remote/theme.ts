import { signal } from "@pilo-reactive";

import {
	DEFAULT_WEB_FONT_SCALE,
	parseWebFontScale,
	resolveWebFontMetrics,
	type WebFontScalePreset,
} from "@shared/web-font-scale";

export type ColorSchemePreference = "system" | "light" | "dark";

const COLOR_SCHEME_STORAGE_KEY = "pilo.web.colorScheme";
const FONT_SCALE_STORAGE_KEY = "pilo.web.fontScale";

function readStorage(key: string): string | null {
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null;
	}
}

function writeStorage(key: string, value: string): void {
	try {
		window.localStorage.setItem(key, value);
	} catch {
		// Ignore private browsing / storage quota errors.
	}
}

function parseColorScheme(raw: string | null): ColorSchemePreference {
	if (raw === "light" || raw === "dark" || raw === "system") return raw;
	return "system";
}

function systemPrefersDark(): boolean {
	if (typeof window === "undefined" || !window.matchMedia) return false;
	return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export const colorSchemePreference = signal<ColorSchemePreference>(
	typeof window === "undefined"
		? "system"
		: parseColorScheme(readStorage(COLOR_SCHEME_STORAGE_KEY)),
);

export const resolvedDarkMode = signal<boolean>(
	typeof window === "undefined"
		? false
		: colorSchemePreference() === "dark" ||
				(colorSchemePreference() === "system" && systemPrefersDark()),
);

export const fontScale = signal<WebFontScalePreset>(
	typeof window === "undefined"
		? DEFAULT_WEB_FONT_SCALE
		: (parseWebFontScale(readStorage(FONT_SCALE_STORAGE_KEY)) ??
				DEFAULT_WEB_FONT_SCALE),
);

function applyColorScheme(preference: ColorSchemePreference): void {
	const isDark =
		preference === "dark" || (preference === "system" && systemPrefersDark());
	resolvedDarkMode.set(isDark);
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	root.classList.toggle("dark", isDark);
	root.style.colorScheme = isDark ? "dark" : "light";
}

function applyFontScale(scale: WebFontScalePreset): void {
	if (typeof document === "undefined") return;
	const metrics = resolveWebFontMetrics(scale);
	document.documentElement.style.fontSize = `${Math.round(metrics.uiTextScale * 100)}%`;
	document.documentElement.dataset.fontScale = scale;
}

export function setColorSchemePreference(
	preference: ColorSchemePreference,
): void {
	colorSchemePreference.set(preference);
	writeStorage(COLOR_SCHEME_STORAGE_KEY, preference);
	applyColorScheme(preference);
}

export function cycleColorSchemePreference(): ColorSchemePreference {
	const current = colorSchemePreference();
	const next: ColorSchemePreference =
		current === "system" ? "light" : current === "light" ? "dark" : "system";
	setColorSchemePreference(next);
	return next;
}

export function setWebFontScale(scale: WebFontScalePreset): void {
	fontScale.set(scale);
	writeStorage(FONT_SCALE_STORAGE_KEY, scale);
	applyFontScale(scale);
}

export function cycleWebFontScale(): WebFontScalePreset {
	const current = fontScale();
	const next: WebFontScalePreset =
		current === "small" ? "default" : current === "default" ? "large" : "small";
	setWebFontScale(next);
	return next;
}

export function initWebThemeController(): () => void {
	applyColorScheme(colorSchemePreference());
	applyFontScale(fontScale());
	if (typeof window === "undefined" || !window.matchMedia) {
		return () => undefined;
	}
	const media = window.matchMedia("(prefers-color-scheme: dark)");
	const onChange = () => {
		if (colorSchemePreference() === "system") {
			applyColorScheme("system");
		}
	};
	media.addEventListener("change", onChange);
	return () => media.removeEventListener("change", onChange);
}
