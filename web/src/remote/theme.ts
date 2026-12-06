import { signal } from "@pilo-reactive";

import {
	DEFAULT_CODE_FONT_FAMILY,
	DEFAULT_PAGE_FONT_FAMILY,
	getMonospaceFontFamilyStack,
	getPageFontFamilyStack,
} from "@shared/font-settings";
import type { HostPreferenceValues } from "@shared/host-preferences-types";
import {
	isBuiltinThemeFamily,
	type BuiltinThemeFamily,
	type ThemeSettings,
} from "@shared/theme-settings-types";
import type { CustomThemeTokens } from "@shared/theme-tokens";
import {
	DEFAULT_WEB_FONT_SCALE,
	parseWebFontScale,
	resolveWebFontMetrics,
	type WebFontScalePreset,
} from "@shared/web-font-scale";

import { appLocale, setAppLocale } from "../../../app/state/i18n";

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
const LEGACY_COLOR_SCHEME_STORAGE_KEY = "pilo.web.color-scheme.v1";
const FONT_SCALE_STORAGE_KEY = "pilo.web.fontScale";
const LEGACY_FONT_SCALE_STORAGE_KEY = "pilo.web.font-scale.v1";
const THEME_FAMILY_STORAGE_KEY = "pilo.web.themeFamily";
const CUSTOM_THEME_STYLE_ID = "pilo-custom-theme-overrides";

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
	if (raw && isBuiltinThemeFamily(raw)) {
		return raw;
	}
	return "lody";
}

function systemPrefersDark(): boolean {
	if (typeof window === "undefined" || !window.matchMedia) return false;
	return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function isCoarseTouch(): boolean {
	if (typeof window === "undefined" || !window.matchMedia) return false;
	return window.matchMedia("(hover: none) and (pointer: coarse)").matches;
}

export const colorSchemePreference = signal<ColorSchemePreference>(
	typeof window === "undefined"
		? "system"
		: parseColorScheme(
				readStorage(COLOR_SCHEME_STORAGE_KEY) ??
					readStorage(LEGACY_COLOR_SCHEME_STORAGE_KEY),
			),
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
		: (parseWebFontScale(
				readStorage(FONT_SCALE_STORAGE_KEY) ??
					readStorage(LEGACY_FONT_SCALE_STORAGE_KEY),
			) ?? DEFAULT_WEB_FONT_SCALE),
);

function withoutTransitions(fn: () => void): void {
	if (typeof document === "undefined") {
		fn();
		return;
	}
	const root = document.documentElement;
	root.classList.add("pilo-theme-switch");
	fn();
	// Force style flush then drop the transition suppression on next frame.
	void root.offsetHeight;
	requestAnimationFrame(() => {
		root.classList.remove("pilo-theme-switch");
	});
}

function syncDocumentThemeMeta(
	preference: ColorSchemePreference,
	isDark: boolean,
): void {
	if (typeof document === "undefined") return;
	const metaScheme = document.querySelector('meta[name="color-scheme"]');
	if (metaScheme) {
		metaScheme.setAttribute(
			"content",
			preference === "light"
				? "only light"
				: preference === "dark"
					? "dark"
					: "light dark",
		);
	}
	const metaTheme = document.querySelector('meta[name="theme-color"]');
	if (metaTheme) {
		const computedBg =
			typeof window !== "undefined" && window.getComputedStyle
				? window.getComputedStyle(document.body).backgroundColor
				: "";
		metaTheme.setAttribute(
			"content",
			computedBg && computedBg !== "rgba(0, 0, 0, 0)"
				? computedBg
				: isDark
					? "#101010"
					: "#ffffff",
		);
	}
}

function applyThemeState(
	family: BuiltinThemeFamily,
	preference: ColorSchemePreference,
	suppressTransition = false,
): void {
	const isDark =
		preference === "dark" || (preference === "system" && systemPrefersDark());
	resolvedDarkMode.set(isDark);
	if (typeof document === "undefined") return;

	const commit = () => {
		const root = document.documentElement;
		root.dataset.remoteWebui = "";
		root.dataset.themeFamily = family;
		root.classList.toggle("dark", isDark);
		root.style.colorScheme = isDark ? "dark" : "light";
		syncDocumentThemeMeta(preference, isDark);
	};

	if (suppressTransition) {
		withoutTransitions(commit);
	} else {
		commit();
	}
}

function formatScaledPx(basePx: number, scale: number): string {
	return `${(basePx * scale).toFixed(3)}px`;
}

function applyFontScale(scale: WebFontScalePreset): void {
	if (typeof document === "undefined") return;
	const metrics = resolveWebFontMetrics(scale);
	const root = document.documentElement;
	root.dataset.fontScale = scale;
	root.style.setProperty(
		"--pilo-reading-font-size",
		`${metrics.readingFontSize}px`,
	);
	root.style.setProperty("--pilo-code-font-size", `${metrics.codeFontSize}px`);
	root.style.setProperty(
		"--pilo-ui-text-2xs",
		formatScaledPx(11, metrics.uiTextScale),
	);
	root.style.setProperty(
		"--pilo-ui-text-xs",
		formatScaledPx(12, metrics.uiTextScale),
	);
	root.style.setProperty(
		"--pilo-ui-text-sm",
		formatScaledPx(14, metrics.uiTextScale),
	);
	root.style.setProperty(
		"--pilo-ui-text-base",
		formatScaledPx(16, metrics.uiTextScale),
	);
	root.style.setProperty(
		"--pilo-ui-text-lg",
		formatScaledPx(18, metrics.uiTextScale),
	);
	root.style.setProperty(
		"--pilo-ui-text-xl",
		formatScaledPx(20, metrics.uiTextScale),
	);
}

/** Converts a hex color (`#rgb` or `#rrggbb`) to CSS HSL channel triplets (`H S% L%`). */
function hexToHslChannels(value: string): string | null {
	const raw = value.trim();
	const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(raw);
	if (!match?.[1]) return null;
	const hex = match[1];
	const full =
		hex.length === 3
			? `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}`
			: hex;
	const r = Number.parseInt(full.slice(0, 2), 16) / 255;
	const g = Number.parseInt(full.slice(2, 4), 16) / 255;
	const b = Number.parseInt(full.slice(4, 6), 16) / 255;
	const max = Math.max(r, g, b);
	const min = Math.min(r, g, b);
	const l = (max + min) / 2;
	let h = 0;
	let s = 0;
	if (max !== min) {
		const d = max - min;
		s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
		switch (max) {
			case r:
				h = (g - b) / d + (g < b ? 6 : 0);
				break;
			case g:
				h = (b - r) / d + 2;
				break;
			default:
				h = (r - g) / d + 4;
				break;
		}
		h *= 60;
	}
	return `${Math.round(h * 10) / 10} ${Math.round(s * 1000) / 10}% ${Math.round(l * 1000) / 10}%`;
}

function toCssTokenValue(name: string, value: string): string {
	// Non-`--pilo-*` color tokens in theme CSS store raw HSL channels (`H S% L%`).
	if (name.startsWith("pilo-") || name.startsWith("font-")) {
		return value;
	}
	const trimmed = value.trim();
	const hslMatch = /^hsl\(\s*([^)/]+?)\s*\)$/i.exec(trimmed);
	if (hslMatch?.[1]) {
		return hslMatch[1].replace(/,/g, " ").replace(/\s+/g, " ").trim();
	}
	const fromHex = hexToHslChannels(trimmed);
	return fromHex ?? trimmed;
}

function buildCustomThemeCss(tokens: CustomThemeTokens): string {
	const formatDecls = (entries?: Record<string, string>) => {
		if (!entries) return "";
		return Object.entries(entries)
			.filter(([k]) => /^[a-z0-9-]+$/i.test(k))
			.map(([k, v]) => `  --${k}: ${toCssTokenValue(k, v)};`)
			.join("\n");
	};
	const rootDecls = [formatDecls(tokens.theme), formatDecls(tokens.light)]
		.filter(Boolean)
		.join("\n");
	const darkDecls = formatDecls(tokens.dark);
	const blocks: string[] = [];
	if (rootDecls) {
		blocks.push(`:root[data-remote-webui] {\n${rootDecls}\n}`);
	}
	if (darkDecls) {
		blocks.push(`:root[data-remote-webui].dark {\n${darkDecls}\n}`);
	}
	return blocks.join("\n");
}

function syncCustomThemeStyle(tokens: CustomThemeTokens | null): void {
	if (typeof document === "undefined") return;
	const existing = document.getElementById(CUSTOM_THEME_STYLE_ID);
	const css = tokens ? buildCustomThemeCss(tokens) : "";
	if (!css) {
		existing?.remove();
		return;
	}
	const styleEl =
		existing instanceof HTMLStyleElement
			? existing
			: document.createElement("style");
	styleEl.id = CUSTOM_THEME_STYLE_ID;
	styleEl.textContent = css;
	if (!existing) {
		document.head.appendChild(styleEl);
	}
}

/** Follows the desktop Host's theme family (and custom theme tokens) without overriding local dark/light preference. */
export function applyDesktopThemeSettings(
	settings: ThemeSettings | null,
): void {
	if (!settings) return;
	const nextFamily: BuiltinThemeFamily = isBuiltinThemeFamily(
		settings.themeFamily,
	)
		? settings.themeFamily
		: "lody";
	const changed = themeFamily() !== nextFamily;
	themeFamily.set(nextFamily);
	writeStorage(THEME_FAMILY_STORAGE_KEY, nextFamily);
	syncCustomThemeStyle(
		settings.themeFamily === "custom"
			? (settings.themeCustomTokens ?? null)
			: null,
	);
	applyThemeState(nextFamily, colorSchemePreference(), changed);
}

/** Syncs desktop Host locale and font families to the WebUI document. */
export function applyDesktopPreferences(
	values: HostPreferenceValues | null | undefined,
): void {
	if (!values) return;
	if (values.locale && values.locale !== appLocale()) {
		setAppLocale(values.locale);
	}
	if (typeof document === "undefined") return;
	const root = document.documentElement;
	root.lang = values.locale ?? appLocale();
	if (values.pageFontFamily) {
		root.style.setProperty(
			"--pilo-page-font-family",
			getPageFontFamilyStack(values.pageFontFamily ?? DEFAULT_PAGE_FONT_FAMILY),
		);
	}
	if (values.readingFontFamily || values.pageFontFamily) {
		root.style.setProperty(
			"--pilo-reading-font-family",
			getPageFontFamilyStack(
				values.readingFontFamily ??
					values.pageFontFamily ??
					DEFAULT_PAGE_FONT_FAMILY,
			),
		);
	}
	if (values.codeFontFamily) {
		root.style.setProperty(
			"--pilo-code-font-family",
			getMonospaceFontFamilyStack(
				values.codeFontFamily ?? DEFAULT_CODE_FONT_FAMILY,
			),
		);
	}
}

export function setThemeFamily(family: BuiltinThemeFamily): void {
	themeFamily.set(family);
	writeStorage(THEME_FAMILY_STORAGE_KEY, family);
	applyThemeState(family, colorSchemePreference(), true);
}

export function setColorSchemePreference(
	preference: ColorSchemePreference,
): void {
	colorSchemePreference.set(preference);
	writeStorage(COLOR_SCHEME_STORAGE_KEY, preference);
	applyThemeState(themeFamily(), preference, true);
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
	applyThemeState(themeFamily(), colorSchemePreference(), false);
	applyFontScale(fontScale());

	if (typeof document !== "undefined") {
		document.documentElement.lang = appLocale();
		if (isCoarseTouch()) {
			document.documentElement.dataset.touchReveal = "";
		} else {
			delete document.documentElement.dataset.touchReveal;
		}
	}

	if (typeof window === "undefined" || !window.matchMedia) {
		return () => undefined;
	}

	const darkMedia = window.matchMedia("(prefers-color-scheme: dark)");
	const touchMedia = window.matchMedia("(hover: none) and (pointer: coarse)");

	const onDarkChange = () => {
		if (colorSchemePreference() === "system") {
			applyThemeState(themeFamily(), "system", true);
		}
	};
	const onTouchChange = () => {
		if (touchMedia.matches) {
			document.documentElement.dataset.touchReveal = "";
		} else {
			delete document.documentElement.dataset.touchReveal;
		}
	};

	darkMedia.addEventListener("change", onDarkChange);
	touchMedia.addEventListener("change", onTouchChange);
	return () => {
		darkMedia.removeEventListener("change", onDarkChange);
		touchMedia.removeEventListener("change", onTouchChange);
	};
}
