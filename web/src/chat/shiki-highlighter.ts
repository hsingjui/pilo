import type { HighlighterCore, LanguageRegistration } from "shiki/core";

export type HighlightResult = {
	html: string;
};

type LanguageLoader = () => Promise<{
	default: LanguageRegistration | LanguageRegistration[];
}>;

const SHIKI_LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
	ts: "typescript",
	mts: "typescript",
	cts: "typescript",
	js: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	py: "python",
	rs: "rust",
	sh: "shellscript",
	bash: "shellscript",
	zsh: "shellscript",
	fish: "shellscript",
	shell: "shellscript",
	console: "shellscript",
	ps1: "powershell",
	pwsh: "powershell",
	yml: "yaml",
	md: "markdown",
	mdx: "markdown",
	rb: "ruby",
	cs: "csharp",
	"c#": "csharp",
	"c++": "cpp",
	cc: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	h: "c",
	kt: "kotlin",
	kts: "kotlin",
	tf: "hcl",
	tfvars: "hcl",
	terraform: "hcl",
	gql: "graphql",
	svg: "xml",
	htm: "html",
	less: "scss",
	sass: "scss",
	env: "dotenv",
	conf: "ini",
	cfg: "ini",
	properties: "ini",
	patch: "diff",
	docker: "dockerfile",
	make: "makefile",
	protobuf: "proto",
	jsonl: "json",
	json5: "jsonc",
};

const SHIKI_LANGUAGE_LOADERS: Readonly<Record<string, LanguageLoader>> = {
	c: () => import("shiki/langs/c.mjs"),
	cmake: () => import("shiki/langs/cmake.mjs"),
	cpp: () => import("shiki/langs/cpp.mjs"),
	csharp: () => import("shiki/langs/csharp.mjs"),
	css: () => import("shiki/langs/css.mjs"),
	diff: () => import("shiki/langs/diff.mjs"),
	dockerfile: () => import("shiki/langs/dockerfile.mjs"),
	dotenv: () => import("shiki/langs/dotenv.mjs"),
	go: () => import("shiki/langs/go.mjs"),
	graphql: () => import("shiki/langs/graphql.mjs"),
	hcl: () => import("shiki/langs/hcl.mjs"),
	html: () => import("shiki/langs/html.mjs"),
	ini: () => import("shiki/langs/ini.mjs"),
	java: () => import("shiki/langs/java.mjs"),
	javascript: () => import("shiki/langs/javascript.mjs"),
	json: () => import("shiki/langs/json.mjs"),
	jsonc: () => import("shiki/langs/jsonc.mjs"),
	jsx: () => import("shiki/langs/jsx.mjs"),
	kotlin: () => import("shiki/langs/kotlin.mjs"),
	lua: () => import("shiki/langs/lua.mjs"),
	makefile: () => import("shiki/langs/makefile.mjs"),
	markdown: () => import("shiki/langs/markdown.mjs"),
	php: () => import("shiki/langs/php.mjs"),
	powershell: () => import("shiki/langs/powershell.mjs"),
	prisma: () => import("shiki/langs/prisma.mjs"),
	proto: () => import("shiki/langs/proto.mjs"),
	python: () => import("shiki/langs/python.mjs"),
	ruby: () => import("shiki/langs/ruby.mjs"),
	rust: () => import("shiki/langs/rust.mjs"),
	scss: () => import("shiki/langs/scss.mjs"),
	shellscript: () => import("shiki/langs/shellscript.mjs"),
	sql: () => import("shiki/langs/sql.mjs"),
	swift: () => import("shiki/langs/swift.mjs"),
	toml: () => import("shiki/langs/toml.mjs"),
	tsx: () => import("shiki/langs/tsx.mjs"),
	typescript: () => import("shiki/langs/typescript.mjs"),
	vue: () => import("shiki/langs/vue.mjs"),
	xml: () => import("shiki/langs/xml.mjs"),
	yaml: () => import("shiki/langs/yaml.mjs"),
};

type ThemeName = "github-dark" | "github-light";

let highlighterPromise: Promise<HighlighterCore> | null = null;
const loadedThemes = new Set<ThemeName>();
const loadingThemes = new Map<ThemeName, Promise<void>>();
const loadedLangs = new Set<string>();
const loadingLangs = new Map<string, Promise<boolean>>();

function resolveLanguageId(rawLanguage: string): string | null {
	const normalized = rawLanguage.trim().toLowerCase();
	if (!normalized || normalized === "text" || normalized === "plaintext") {
		return null;
	}
	const canonical = SHIKI_LANGUAGE_ALIASES[normalized] ?? normalized;
	return Object.prototype.hasOwnProperty.call(SHIKI_LANGUAGE_LOADERS, canonical)
		? canonical
		: null;
}

function getHighlighter(): Promise<HighlighterCore> {
	if (!highlighterPromise) {
		highlighterPromise = Promise.all([
			import("shiki/core"),
			import("shiki/engine/javascript"),
		])
			.then(([{ createHighlighterCore }, { createJavaScriptRegexEngine }]) =>
				createHighlighterCore({
					themes: [],
					langs: [],
					engine: createJavaScriptRegexEngine({ forgiving: true }),
				}),
			)
			.catch((error) => {
				highlighterPromise = null;
				throw error;
			});
	}
	return highlighterPromise;
}

async function ensureTheme(
	highlighter: HighlighterCore,
	theme: ThemeName,
): Promise<void> {
	if (loadedThemes.has(theme)) return;
	let pending = loadingThemes.get(theme);
	if (!pending) {
		pending = (
			theme === "github-dark"
				? import("shiki/themes/github-dark.mjs")
				: import("shiki/themes/github-light.mjs")
		)
			.then(async (mod) => {
				await highlighter.loadTheme(mod.default);
				loadedThemes.add(theme);
			})
			.finally(() => {
				loadingThemes.delete(theme);
			});
		loadingThemes.set(theme, pending);
	}
	await pending;
}

async function ensureLanguage(
	highlighter: HighlighterCore,
	lang: string,
): Promise<boolean> {
	if (loadedLangs.has(lang)) return true;
	let pending = loadingLangs.get(lang);
	if (!pending) {
		const loader = SHIKI_LANGUAGE_LOADERS[lang];
		if (!loader) return false;
		pending = loader()
			.then(async (mod) => {
				await highlighter.loadLanguage(mod.default);
				loadedLangs.add(lang);
				return true;
			})
			.catch(() => false)
			.finally(() => {
				loadingLangs.delete(lang);
			});
		loadingLangs.set(lang, pending);
	}
	return pending;
}

const MAX_HIGHLIGHT_CACHE_ENTRIES = 256;
const MAX_CACHED_CODE_CHARS = 32_768;
const highlightHtmlCache = new Map<string, string>();

function makeHighlightCacheKey(
	theme: ThemeName,
	lang: string,
	code: string,
): string {
	return `${theme}\0${lang}\0${code}`;
}

function readCachedHighlightHtml(key: string): string | null {
	const cached = highlightHtmlCache.get(key);
	if (cached === undefined) return null;
	// Refresh insertion order for simple LRU eviction.
	highlightHtmlCache.delete(key);
	highlightHtmlCache.set(key, cached);
	return cached;
}

function writeCachedHighlightHtml(key: string, html: string): void {
	if (highlightHtmlCache.has(key)) {
		highlightHtmlCache.delete(key);
	} else if (highlightHtmlCache.size >= MAX_HIGHLIGHT_CACHE_ENTRIES) {
		const oldest = highlightHtmlCache.keys().next().value;
		if (oldest !== undefined) highlightHtmlCache.delete(oldest);
	}
	highlightHtmlCache.set(key, html);
}

export function getCachedHighlightHtml(
	code: string,
	language: string,
	dark: boolean,
): string | null {
	if (code.length > MAX_CACHED_CODE_CHARS) return null;
	const lang = resolveLanguageId(language);
	if (!lang) return null;
	const theme: ThemeName = dark ? "github-dark" : "github-light";
	return readCachedHighlightHtml(makeHighlightCacheKey(theme, lang, code));
}

export async function highlightCodeWithShiki(
	code: string,
	language: string,
	dark: boolean,
): Promise<HighlightResult | null> {
	const lang = resolveLanguageId(language);
	if (!lang) return null;
	const theme: ThemeName = dark ? "github-dark" : "github-light";
	const cacheKey =
		code.length <= MAX_CACHED_CODE_CHARS
			? makeHighlightCacheKey(theme, lang, code)
			: null;
	if (cacheKey) {
		const cached = readCachedHighlightHtml(cacheKey);
		if (cached !== null) {
			return { html: cached };
		}
	}
	try {
		const highlighter = await getHighlighter();
		const [, langLoaded] = await Promise.all([
			ensureTheme(highlighter, theme),
			ensureLanguage(highlighter, lang),
		]);
		if (!langLoaded) return null;
		const html = highlighter.codeToHtml(code, { lang, theme });
		if (cacheKey) {
			writeCachedHighlightHtml(cacheKey, html);
		}
		return { html };
	} catch {
		return null;
	}
}
