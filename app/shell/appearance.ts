import {
	type Accessor,
	computed,
	effect,
	setColorScheme,
	setTheme,
	signal,
	Storage,
	untracked,
} from "nsh";

import {
	DEFAULT_CODE_FONT_FAMILY,
	DEFAULT_PAGE_FONT_FAMILY,
	DEFAULT_UI_FONT_SIZE,
	getMonospaceFontFamilyStack,
	getPageFontFamilyStack,
} from "@shared/font-settings";
import {
	type BuiltinThemeFamily,
	isBuiltinThemeFamily,
	isThemeFamily,
	type Theme,
	type ThemeSettings,
} from "@shared/theme-settings-types";
import {
	createThemeTokenCatalog,
	resolveCustomTheme,
	type ThemeCssVars,
	validateCustomThemeTokens,
} from "@shared/theme-tokens";
import {
	BUILTIN_THEMES,
	DEFAULT_THEME,
	getBuiltinTheme,
	loadBuiltinTheme,
	type GeneratedTheme,
} from "@pilo-builtin-themes";
import type { AppState } from "../state/app-state";
import { setStyleTheme } from "../ui/theme-style";
import { appLocale, setAppLocale } from "../state/i18n";

// nsh omits system-ui fonts from the generated tokens, but themes can set them at runtime.
declare module "nsh" {
	interface Tokens {
		"font-sans"?: string;
		"font-display"?: string;
	}
}

export { BUILTIN_THEMES, type GeneratedTheme };

function readThemeColor(
	cssVars: ThemeCssVars,
	scheme: "light" | "dark",
	tokenName: string,
): string {
	const value =
		(scheme === "dark" ? cssVars.dark?.[tokenName] : undefined) ??
		cssVars.light?.[tokenName] ??
		cssVars.theme?.[tokenName];
	return typeof value === "string" ? value : "";
}

/** Preview colors for the appearance picker, derived from the theme JSON. */
export function themePreviewColors(
	family: BuiltinThemeFamily,
	scheme: "light" | "dark",
): { canvas: string; accent: string } {
	const { cssVars } = BUILTIN_THEMES[family];
	return {
		canvas: readThemeColor(cssVars, scheme, "background"),
		accent: readThemeColor(cssVars, scheme, "primary"),
	};
}

const catalog = createThemeTokenCatalog(DEFAULT_THEME.cssVars);
export const MIN_UI_FONT_SIZE = 14;
export const MAX_UI_FONT_SIZE = 20;
const uiTextTokens = Object.entries(DEFAULT_THEME.cssVars.theme)
	.filter(([name]) => name.startsWith("pilo-ui-text-"))
	.map(([name, size]) => [name, Number.parseFloat(size)] as const);

function desktopUiTextScale(size: number) {
	return (
		Math.min(MAX_UI_FONT_SIZE, Math.max(MIN_UI_FONT_SIZE, size)) /
		DEFAULT_UI_FONT_SIZE
	);
}

/** Scale the app's named UI text sizes without changing nsh's OS fontScale. */
function uiTextSizes(scale: number) {
	return Object.fromEntries(
		uiTextTokens.map(([name, base]) => [
			name,
			`${(base * scale).toFixed(3)}px`,
		]),
	);
}

// nsh 0.6.1 keeps only the first family when parsing font tokens.
export const displayFontFamily = signal<string>(
	DEFAULT_THEME.cssVars.theme["font-display"],
);

/** What the first frame needs of the theme, before the Host answers. */
export type StartupTheme = Pick<
	ThemeSettings,
	"theme" | "themeFamily" | "themeCustomTokens"
>;
const STARTUP_THEME_KEY = "pilo.startupTheme";

function readBrowserStartupThemeSync(): string | null {
	try {
		const storage = (
			globalThis as {
				localStorage?: { getItem(key: string): string | null };
			}
		).localStorage;
		return storage?.getItem(STARTUP_THEME_KEY) ?? null;
	} catch {
		return null;
	}
}

function writeBrowserStartupThemeSync(value: string): void {
	try {
		const storage = (
			globalThis as {
				localStorage?: { setItem(key: string, value: string): void };
			}
		).localStorage;
		storage?.setItem(STARTUP_THEME_KEY, value);
	} catch {
		// Ignore storage write failures in private/sandboxed browsing contexts.
	}
}

function applyStartupThemeValue(
	saved: StartupTheme | null,
	options?: {
		schemeOverride?: Theme;
		uiTextScale?: number;
		codeFontSize?: number;
	},
): StartupTheme | null {
	const override = options?.schemeOverride;
	const uiScale =
		options?.uiTextScale ?? desktopUiTextScale(DEFAULT_UI_FONT_SIZE);
	if (saved) {
		showTheme(
			override ? { ...saved, theme: override } : saved,
			getPageFontFamilyStack(DEFAULT_PAGE_FONT_FAMILY),
			getMonospaceFontFamilyStack(DEFAULT_CODE_FONT_FAMILY),
			options?.codeFontSize,
			uiScale,
		);
	} else if (
		options?.uiTextScale !== undefined ||
		options?.codeFontSize !== undefined
	) {
		showTheme(
			override ? { theme: override, themeFamily: "lody" } : null,
			getPageFontFamilyStack(DEFAULT_PAGE_FONT_FAMILY),
			getMonospaceFontFamilyStack(DEFAULT_CODE_FONT_FAMILY),
			options?.codeFontSize,
			uiScale,
		);
	} else if (override) {
		setColorScheme(override);
	}
	return saved;
}

/**
 * Synchronously applies the last saved startup theme from browser `localStorage`
 * when available, avoiding an async WASM Storage round-trip on Web cold start.
 */
export function showStartupThemeSync(options?: {
	schemeOverride?: Theme;
	uiTextScale?: number;
	codeFontSize?: number;
}): StartupTheme | null {
	const saved = parseStartupTheme(readBrowserStartupThemeSync());
	return applyStartupThemeValue(saved, options);
}

/**
 * Shows the theme the last run saved, so a launch or reload does not flash
 * the default theme before the Host's settings arrive.
 */
export async function showStartupTheme(options?: {
	schemeOverride?: Theme;
	uiTextScale?: number;
	codeFontSize?: number;
}): Promise<StartupTheme | null> {
	const syncRaw = readBrowserStartupThemeSync();
	const raw =
		syncRaw ?? (await Storage.getItem(STARTUP_THEME_KEY).catch(() => null));
	if (syncRaw === null && raw) writeBrowserStartupThemeSync(raw);
	return applyStartupThemeValue(parseStartupTheme(raw), options);
}

function parseStartupTheme(stored: string | null): StartupTheme | null {
	if (!stored) return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(stored);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const { theme, themeFamily, themeCustomTokens } = parsed as Record<
		string,
		unknown
	>;
	if (theme !== "dark" && theme !== "light" && theme !== "system") {
		return null;
	}
	if (!isThemeFamily(themeFamily)) {
		return null;
	}
	// showTheme validates custom tokens before using them.
	return {
		theme,
		themeFamily,
		themeCustomTokens:
			typeof themeCustomTokens === "object" && themeCustomTokens !== null
				? (themeCustomTokens as StartupTheme["themeCustomTokens"])
				: undefined,
	};
}

/** Follow saved appearance, using platform fonts until preferences load. */
export function followSavedAppearance(
	state: Accessor<AppState>,
	options?: {
		schemeOverride?: Accessor<Theme>;
		uiTextScale?: Accessor<number>;
		codeFontSizeOverride?: Accessor<number>;
	},
) {
	const locale = computed(() => state().preferences?.values.locale);
	const pageSans = computed(() =>
		getPageFontFamilyStack(
			state().preferences?.values.pageFontFamily ?? DEFAULT_PAGE_FONT_FAMILY,
		),
	);
	const codeMono = computed(() =>
		getMonospaceFontFamilyStack(
			state().preferences?.values.codeFontFamily ?? DEFAULT_CODE_FONT_FAMILY,
		),
	);
	const codeFontSize = computed(
		() =>
			options?.codeFontSizeOverride?.() ??
			state().preferences?.values.codeFontSize,
	);
	const uiTextScale = computed(
		() =>
			options?.uiTextScale?.() ??
			desktopUiTextScale(
				state().preferences?.values.uiFontSize ?? DEFAULT_UI_FONT_SIZE,
			),
	);
	const theme = computed(() => state().themeSettings);
	const schemeOverride = options?.schemeOverride;
	const effectiveTheme = computed<StartupTheme | null>(() => {
		const settings = theme();
		const override = schemeOverride?.();
		if (!override) return settings;
		if (!settings) {
			return { theme: override, themeFamily: "lody" };
		}
		return { ...settings, theme: override };
	});
	const startupTheme = computed(() => {
		const settings = theme();
		if (!settings) return null;
		const { theme: scheme, themeFamily, themeCustomTokens } = settings;
		return JSON.stringify({ theme: scheme, themeFamily, themeCustomTokens });
	});
	effect(() => {
		const saved = startupTheme();
		if (!saved) return;
		writeBrowserStartupThemeSync(saved);
		void Storage.setItem(STARTUP_THEME_KEY, saved).catch((error: unknown) => {
			console.warn("Failed to save the startup theme", error);
		});
	});
	effect(() => {
		const savedLocale = locale();
		if (savedLocale && savedLocale !== untracked(appLocale))
			setAppLocale(savedLocale);
	});
	const themeInputs = computed(
		() =>
			[
				effectiveTheme(),
				pageSans(),
				codeMono(),
				codeFontSize(),
				uiTextScale(),
			] as const,
	);
	// Effects run after rendering; set the theme before building the first layout.
	let applied = untracked(themeInputs);
	showTheme(...applied);
	effect(() => {
		const next = themeInputs();
		if (next === applied) return;
		showTheme(...next);
		applied = next;
	});
}

let lastThemeKey: string | null = null;
let themeRequestSeq = 0;

function showTheme(
	settings: StartupTheme | null,
	pageSans: string,
	codeMono: string,
	codeSize: number | undefined,
	uiScale: number,
) {
	const family = settings?.themeFamily ?? "lody";
	const builtIn = isBuiltinThemeFamily(family) ? getBuiltinTheme(family) : null;
	const pendingBuiltin = isBuiltinThemeFamily(family) && builtIn === null;
	const key = JSON.stringify([
		settings?.theme ?? "system",
		family,
		pendingBuiltin ? "pending" : "ready",
		settings?.themeFamily === "custom"
			? (settings.themeCustomTokens ?? null)
			: null,
		pageSans,
		codeMono,
		codeSize ?? null,
		uiScale,
	]);
	if (key === lastThemeKey) return;
	lastThemeKey = key;
	const seq = ++themeRequestSeq;
	setColorScheme(settings?.theme ?? "system");
	if (pendingBuiltin && isBuiltinThemeFamily(family)) {
		void loadBuiltinTheme(family).then((loaded) => {
			if (!loaded || seq !== themeRequestSeq) return;
			showTheme(settings, pageSans, codeMono, codeSize, uiScale);
		});
	}
	setStyleTheme(builtIn && family !== "lody" ? builtIn.styleVars : null);
	const vars = builtIn
		? builtinTheme(builtIn, pageSans)
		: lodyTheme(settings, pageSans);
	const display = vars.theme?.["font-display"];
	displayFontFamily.set(typeof display === "string" ? display : pageSans);
	setTheme({
		cssVars: {
			...vars,
			theme: {
				...vars.theme,
				...uiTextSizes(uiScale),
				"font-sans": pageSans,
				"font-mono": codeMono,
				...(codeSize === undefined
					? {}
					: { "pilo-code-font-size": `${codeSize}px` }),
			},
		},
	});
}

function builtinTheme(theme: GeneratedTheme, pageSans: string): ThemeCssVars {
	const hasCustomDisplay =
		typeof theme.cssVars.theme?.["font-display"] === "string" &&
		theme.cssVars.theme["font-display"] !== theme.cssVars.theme["font-sans"];
	if (hasCustomDisplay) return theme.cssVars;
	return {
		...theme.cssVars,
		theme: { ...theme.cssVars.theme, "font-display": pageSans },
	};
}

/** Lody uses the page font for display unless a custom theme overrides it. */
function lodyTheme(
	settings: StartupTheme | null,
	pageSans: string,
): ThemeCssVars {
	const base = {
		...DEFAULT_THEME.cssVars,
		theme: { ...DEFAULT_THEME.cssVars.theme, "font-display": pageSans },
	};
	if (settings?.themeFamily !== "custom") return base;
	const custom = validateCustomThemeTokens(
		settings.themeCustomTokens ?? {},
		catalog,
	);
	return custom.ok ? resolveCustomTheme(base, custom.tokens) : base;
}
