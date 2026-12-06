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
	sh: "bash",
	zsh: "shellscript",
	shell: "shellscript",
	console: "shellscript",
	ps1: "powershell",
	pwsh: "powershell",
	cmd: "bat",
	yml: "yaml",
	md: "markdown",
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
	objc: "objective-c",
	"obj-c": "objective-c",
	ex: "elixir",
	exs: "elixir",
	erl: "erlang",
	hs: "haskell",
	ml: "ocaml",
	pl: "perl",
	tf: "hcl",
	tfvars: "hcl",
	terraform: "hcl",
	gql: "graphql",
	svg: "xml",
	htm: "html",
	env: "dotenv",
	conf: "ini",
	cfg: "ini",
	patch: "diff",
	tex: "latex",
	vim: "viml",
	docker: "dockerfile",
	make: "makefile",
	protobuf: "proto",
	jsonl: "json",
	jsonc: "jsonc",
};

const SHIKI_LANGUAGE_LOADERS: Readonly<Record<string, LanguageLoader>> = {
	astro: () => import("shiki/langs/astro.mjs"),
	awk: () => import("shiki/langs/awk.mjs"),
	bash: () => import("shiki/langs/bash.mjs"),
	bat: () => import("shiki/langs/bat.mjs"),
	c: () => import("shiki/langs/c.mjs"),
	cmake: () => import("shiki/langs/cmake.mjs"),
	cpp: () => import("shiki/langs/cpp.mjs"),
	csharp: () => import("shiki/langs/csharp.mjs"),
	css: () => import("shiki/langs/css.mjs"),
	csv: () => import("shiki/langs/csv.mjs"),
	dart: () => import("shiki/langs/dart.mjs"),
	diff: () => import("shiki/langs/diff.mjs"),
	dockerfile: () => import("shiki/langs/dockerfile.mjs"),
	dotenv: () => import("shiki/langs/dotenv.mjs"),
	elixir: () => import("shiki/langs/elixir.mjs"),
	erlang: () => import("shiki/langs/erlang.mjs"),
	fish: () => import("shiki/langs/fish.mjs"),
	glsl: () => import("shiki/langs/glsl.mjs"),
	go: () => import("shiki/langs/go.mjs"),
	graphql: () => import("shiki/langs/graphql.mjs"),
	groovy: () => import("shiki/langs/groovy.mjs"),
	haskell: () => import("shiki/langs/haskell.mjs"),
	hcl: () => import("shiki/langs/hcl.mjs"),
	html: () => import("shiki/langs/html.mjs"),
	http: () => import("shiki/langs/http.mjs"),
	ini: () => import("shiki/langs/ini.mjs"),
	java: () => import("shiki/langs/java.mjs"),
	javascript: () => import("shiki/langs/javascript.mjs"),
	json: () => import("shiki/langs/json.mjs"),
	json5: () => import("shiki/langs/json5.mjs"),
	jsonc: () => import("shiki/langs/jsonc.mjs"),
	jsx: () => import("shiki/langs/jsx.mjs"),
	kotlin: () => import("shiki/langs/kotlin.mjs"),
	latex: () => import("shiki/langs/latex.mjs"),
	less: () => import("shiki/langs/less.mjs"),
	lua: () => import("shiki/langs/lua.mjs"),
	makefile: () => import("shiki/langs/makefile.mjs"),
	markdown: () => import("shiki/langs/markdown.mjs"),
	mdx: () => import("shiki/langs/mdx.mjs"),
	nginx: () => import("shiki/langs/nginx.mjs"),
	nix: () => import("shiki/langs/nix.mjs"),
	"objective-c": () => import("shiki/langs/objective-c.mjs"),
	ocaml: () => import("shiki/langs/ocaml.mjs"),
	perl: () => import("shiki/langs/perl.mjs"),
	php: () => import("shiki/langs/php.mjs"),
	powershell: () => import("shiki/langs/powershell.mjs"),
	prisma: () => import("shiki/langs/prisma.mjs"),
	properties: () => import("shiki/langs/properties.mjs"),
	proto: () => import("shiki/langs/proto.mjs"),
	python: () => import("shiki/langs/python.mjs"),
	r: () => import("shiki/langs/r.mjs"),
	regex: () => import("shiki/langs/regex.mjs"),
	ruby: () => import("shiki/langs/ruby.mjs"),
	rust: () => import("shiki/langs/rust.mjs"),
	sass: () => import("shiki/langs/sass.mjs"),
	scala: () => import("shiki/langs/scala.mjs"),
	scss: () => import("shiki/langs/scss.mjs"),
	shellscript: () => import("shiki/langs/shellscript.mjs"),
	sql: () => import("shiki/langs/sql.mjs"),
	svelte: () => import("shiki/langs/svelte.mjs"),
	swift: () => import("shiki/langs/swift.mjs"),
	toml: () => import("shiki/langs/toml.mjs"),
	tsv: () => import("shiki/langs/tsv.mjs"),
	tsx: () => import("shiki/langs/tsx.mjs"),
	typescript: () => import("shiki/langs/typescript.mjs"),
	viml: () => import("shiki/langs/viml.mjs"),
	vue: () => import("shiki/langs/vue.mjs"),
	wgsl: () => import("shiki/langs/wgsl.mjs"),
	xml: () => import("shiki/langs/xml.mjs"),
	yaml: () => import("shiki/langs/yaml.mjs"),
	zig: () => import("shiki/langs/zig.mjs"),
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

export async function highlightCodeWithShiki(
	code: string,
	language: string,
	dark: boolean,
): Promise<HighlightResult | null> {
	const lang = resolveLanguageId(language);
	if (!lang) return null;
	try {
		const theme: ThemeName = dark ? "github-dark" : "github-light";
		const highlighter = await getHighlighter();
		const [, langLoaded] = await Promise.all([
			ensureTheme(highlighter, theme),
			ensureLanguage(highlighter, lang),
		]);
		if (!langLoaded) return null;
		const html = highlighter.codeToHtml(code, { lang, theme });
		return { html };
	} catch {
		return null;
	}
}
