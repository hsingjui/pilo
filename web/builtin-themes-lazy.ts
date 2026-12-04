import type { BuiltinThemeFamily } from "@shared/theme-settings-types";
import type { ThemeCssVars } from "@shared/theme-tokens";

import lody from "../theme/theme.json";
import type { StyleVariables } from "../app/ui/theme-style";

export type GeneratedTheme = {
	cssVars: ThemeCssVars;
	styleVars: StyleVariables;
};

export const DEFAULT_THEME = lody;

const loaded: Partial<Record<BuiltinThemeFamily, GeneratedTheme>> = {
	lody,
};

const inflight: Partial<
	Record<BuiltinThemeFamily, Promise<GeneratedTheme | null>>
> = {};

const loaders: Record<
	Exclude<BuiltinThemeFamily, "lody">,
	() => Promise<{ default: GeneratedTheme }>
> = {
	claude: () => import("../theme/claude-theme.json"),
	grove: () => import("../theme/grove-theme.json"),
	ocean: () => import("../theme/ocean-theme.json"),
	ember: () => import("../theme/ember-theme.json"),
	iris: () => import("../theme/iris-theme.json"),
};

/**
 * Web-only lazy proxy for `BUILTIN_THEMES`: keeps only default `lody` eager,
 * falling back to `lody` if accessed synchronously before a non-default theme
 * finishes loading.
 */
export const BUILTIN_THEMES: Record<BuiltinThemeFamily, GeneratedTheme> = {
	get lody() {
		return lody;
	},
	get claude() {
		return loaded.claude ?? lody;
	},
	get grove() {
		return loaded.grove ?? lody;
	},
	get ocean() {
		return loaded.ocean ?? lody;
	},
	get ember() {
		return loaded.ember ?? lody;
	},
	get iris() {
		return loaded.iris ?? lody;
	},
};

export function getBuiltinTheme(
	family: BuiltinThemeFamily,
): GeneratedTheme | null {
	return loaded[family] ?? null;
}

export function loadBuiltinTheme(
	family: BuiltinThemeFamily,
): Promise<GeneratedTheme | null> {
	const existing = loaded[family];
	if (existing) return Promise.resolve(existing);
	if (family === "lody") return Promise.resolve(lody);
	const pending = inflight[family];
	if (pending) return pending;
	const promise = loaders[family]()
		.then(
			(mod) => {
				loaded[family] = mod.default;
				return mod.default;
			},
			() => null,
		)
		.finally(() => {
			if (inflight[family] === promise) delete inflight[family];
		});
	inflight[family] = promise;
	return promise;
}
