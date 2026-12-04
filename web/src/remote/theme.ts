import { signal } from "@pilo-reactive";

import type { BuiltinThemeFamily } from "@shared/theme-settings-types";
import type { ThemeCssVars } from "@shared/theme-tokens";
import {
	DEFAULT_WEB_FONT_SCALE,
	parseWebFontScale,
	resolveWebFontMetrics,
	type WebFontScalePreset,
} from "@shared/web-font-scale";

import lodyTheme from "../../../theme/theme.json";

type ThemePalette = {
	cssVars: ThemeCssVars;
};

const loadedThemes: Partial<Record<BuiltinThemeFamily, ThemePalette>> = {
	lody: lodyTheme,
};

const themeLoaders: Record<
	Exclude<BuiltinThemeFamily, "lody">,
	() => Promise<{ default: ThemePalette }>
> = {
	claude: () => import("../../../theme/claude-theme.json"),
	grove: () => import("../../../theme/grove-theme.json"),
	ocean: () => import("../../../theme/ocean-theme.json"),
	ember: () => import("../../../theme/ember-theme.json"),
	iris: () => import("../../../theme/iris-theme.json"),
};

async function loadBuiltinTheme(
	family: BuiltinThemeFamily,
): Promise<ThemePalette | null> {
	const cached = loadedThemes[family];
	if (cached) return cached;
	if (family === "lody") return lodyTheme;
	try {
		const mod = await themeLoaders[family]();
		loadedThemes[family] = mod.default;
		return mod.default;
	} catch {
		return null;
	}
}

export type ColorSchemePreference = "system" | "light" | "dark";

export const BUILTIN_THEME_FAMILIES: readonly BuiltinThemeFamily[] = [
	"lody",
	"claude",
	"grove",
	"ocean",
	"ember",
	"iris",
];

const COLOR_SCHEME_STORAGE_KEY = "pilo.web.colorScheme";
const FONT_SCALE_STORAGE_KEY = "pilo.web.fontScale";
const THEME_FAMILY_STORAGE_KEY = "pilo.web.themeFamily";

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

function parseThemeFamily(raw: string | null): BuiltinThemeFamily {
	if (
		raw === "lody" ||
		raw === "claude" ||
		raw === "grove" ||
		raw === "ocean" ||
		raw === "ember" ||
		raw === "iris"
	) {
		return raw;
	}
	return "lody";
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

export const themeFamily = signal<BuiltinThemeFamily>(
	typeof window === "undefined"
		? "lody"
		: parseThemeFamily(readStorage(THEME_FAMILY_STORAGE_KEY)),
);

export const fontScale = signal<WebFontScalePreset>(
	typeof window === "undefined"
		? DEFAULT_WEB_FONT_SCALE
		: (parseWebFontScale(readStorage(FONT_SCALE_STORAGE_KEY)) ??
				DEFAULT_WEB_FONT_SCALE),
);

function applyThemeCssVars(theme: ThemePalette, isDark: boolean): void {
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	const vars = (isDark ? theme.cssVars.dark : theme.cssVars.light) ?? {};
	for (const [key, value] of Object.entries(vars)) {
		if (typeof value === "string") {
			root.style.setProperty(key, value);
		}
	}
}

function applyColorScheme(preference: ColorSchemePreference): void {
	const isDark =
		preference === "dark" || (preference === "system" && systemPrefersDark());
	resolvedDarkMode.set(isDark);
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	root.classList.toggle("dark", isDark);
	root.style.colorScheme = isDark ? "dark" : "light";
	applyThemeCssVars(loadedThemes[themeFamily()] ?? lodyTheme, isDark);
}

function applyFontScale(scale: WebFontScalePreset): void {
	if (typeof document === "undefined") return;
	const metrics = resolveWebFontMetrics(scale);
	document.documentElement.style.fontSize = `${Math.round(metrics.uiTextScale * 100)}%`;
	document.documentElement.dataset.fontScale = scale;
}

export function setThemeFamily(family: BuiltinThemeFamily): void {
	themeFamily.set(family);
	writeStorage(THEME_FAMILY_STORAGE_KEY, family);
	if (typeof document !== "undefined") {
		document.documentElement.dataset.themeFamily = family;
	}
	void loadBuiltinTheme(family).then((loaded) => {
		if (themeFamily() !== family) return;
		applyThemeCssVars(loaded ?? lodyTheme, resolvedDarkMode());
	});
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
	const initialFamily = themeFamily();
	applyColorScheme(colorSchemePreference());
	applyFontScale(fontScale());
	if (initialFamily !== "lody") {
		void loadBuiltinTheme(initialFamily).then((loaded) => {
			if (loaded && themeFamily() === initialFamily) {
				applyThemeCssVars(loaded, resolvedDarkMode());
			}
		});
	}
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
	return () => {
		media.removeEventListener("change", onChange);
	};
}
