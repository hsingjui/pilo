import type {
	CodeFontSize,
	MonospaceFontFamily,
	PageFontFamily,
	ReadingFontSize,
	TerminalFontSize,
	UiFontSize,
} from "./font-settings-types";

export type { PageFontFamily } from "./font-settings-types";

export type FontOption = {
	value: string;
	label: string;
	/** 系统默认项的可翻译标签 key。 */
	labelKey?: "settings.systemDefault" | "settings.systemMonospace";
	/** 下拉预览用的 CSS family；省略表示用应用默认字体渲染。 */
	family?: string;
};

export const PAGE_FONT_BUILTIN_OPTIONS: ReadonlyArray<FontOption> = [
	{ value: "system-sans", label: "", labelKey: "settings.systemDefault" },
];

export const MONOSPACE_FONT_BUILTIN_OPTIONS: ReadonlyArray<FontOption> = [
	{ value: "system-mono", label: "", labelKey: "settings.systemMonospace" },
];

/** 宿主枚举出的系统字体族及其原生等宽判定。 */
export type SystemFontFamily = {
	family: string;
	monospace: boolean;
};

/**
 * 符号/图标字体（选中后文字会变成不可读字形），不进入页面字体候选；
 * 等宽候选已由原生等宽判定过滤。
 */
const SYMBOL_FONT_FAMILY_PATTERN =
	/\b(?:wingdings|webdings|marlett|dingbat|emoji|fluent icons|mdl\d|symbol)/i;

function systemFontOptions(families: Iterable<string>): FontOption[] {
	return [...families].map((family) => ({
		value: family,
		label: family,
		family,
	}));
}

/**
 * 系统字体的页面与等宽候选：去空白、大小写不敏感去重并按名称排序，
 * 页面候选再去掉符号字体。
 */
export function systemFontOptionGroups(families: readonly SystemFontFamily[]): {
	page: FontOption[];
	monospace: FontOption[];
} {
	const seen = new Set<string>();
	const unique: SystemFontFamily[] = [];
	for (const item of families) {
		const family = item.family.trim();
		const key = family.toLowerCase();
		if (!key || seen.has(key)) continue;
		seen.add(key);
		unique.push({ family, monospace: item.monospace });
	}
	// The nsh engine has no `Intl.Collator`: compare case-insensitively by hand.
	unique.sort((a, b) => {
		const left = a.family.toLowerCase();
		const right = b.family.toLowerCase();
		return left < right ? -1 : left > right ? 1 : 0;
	});
	return {
		page: systemFontOptions(
			unique
				.map((item) => item.family)
				.filter((family) => !SYMBOL_FONT_FAMILY_PATTERN.test(family)),
		),
		monospace: systemFontOptions(
			unique.filter((item) => item.monospace).map((item) => item.family),
		),
	};
}

export const DEFAULT_UI_FONT_SIZE: UiFontSize = 15;

export const DEFAULT_PAGE_FONT_FAMILY: PageFontFamily = "system-sans";
export const DEFAULT_READING_FONT_SIZE: ReadingFontSize = 16;
export const DEFAULT_READING_FONT_FAMILY: PageFontFamily =
	DEFAULT_PAGE_FONT_FAMILY;
export const DEFAULT_MATH_FONT_SCALE = 120;
export const MATH_FONT_SCALES = [100, DEFAULT_MATH_FONT_SCALE, 144, 173];
export const DEFAULT_CODE_FONT_FAMILY: MonospaceFontFamily = "system-mono";
export const DEFAULT_CODE_FONT_SIZE: CodeFontSize = 14;
export const DEFAULT_TERMINAL_FONT_FAMILY: MonospaceFontFamily = "system-mono";
export const DEFAULT_TERMINAL_FONT_SIZE: TerminalFontSize = 14;

export {
	getMonospaceFontFamilyStack,
	getPageFontFamilyStack,
} from "./font-stacks";
