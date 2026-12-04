import type { BuiltinThemeFamily } from "@shared/theme-settings-types";
import type { ThemeCssVars } from "@shared/theme-tokens";

import claude from "../../theme/claude-theme.json";
import ember from "../../theme/ember-theme.json";
import grove from "../../theme/grove-theme.json";
import iris from "../../theme/iris-theme.json";
import ocean from "../../theme/ocean-theme.json";
import lody from "../../theme/theme.json";
import type { StyleVariables } from "../ui/theme-style";

export type GeneratedTheme = {
	cssVars: ThemeCssVars;
	styleVars: StyleVariables;
};

export const DEFAULT_THEME = lody;

export const BUILTIN_THEMES: Record<BuiltinThemeFamily, GeneratedTheme> = {
	lody,
	claude,
	grove,
	ocean,
	ember,
	iris,
};

export function getBuiltinTheme(
	family: BuiltinThemeFamily,
): GeneratedTheme | null {
	return BUILTIN_THEMES[family] ?? null;
}

export function loadBuiltinTheme(
	family: BuiltinThemeFamily,
): Promise<GeneratedTheme | null> {
	return Promise.resolve(BUILTIN_THEMES[family] ?? null);
}
