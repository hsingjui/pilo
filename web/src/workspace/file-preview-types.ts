import { languageForPath } from "@shared/code-languages";

export type WebFilePreviewKind =
	| "markdown"
	| "svg"
	| "csv"
	| "tsv"
	| "json"
	| "mermaid"
	| "html"
	| "code";

const BINARY_PREVIEW_EXTENSIONS = new Set([
	"png",
	"jpg",
	"jpeg",
	"gif",
	"webp",
	"bmp",
	"ico",
	"tif",
	"tiff",
	"avif",
	"heic",
	"heif",
	"icns",
	"pdf",
	"zip",
	"tar",
	"gz",
	"tgz",
	"bz2",
	"xz",
	"7z",
	"rar",
	"dmg",
	"pkg",
	"deb",
	"rpm",
	"exe",
	"dll",
	"so",
	"dylib",
	"bin",
	"wasm",
	"o",
	"a",
	"lib",
	"class",
	"pyc",
	"pyo",
	"mp3",
	"wav",
	"ogg",
	"flac",
	"aac",
	"m4a",
	"mp4",
	"mov",
	"avi",
	"mkv",
	"webm",
	"woff",
	"woff2",
	"ttf",
	"otf",
	"eot",
	"sqlite",
	"sqlite3",
	"db",
	"psd",
	"ai",
	"sketch",
	"fig",
	"doc",
	"docx",
	"xls",
	"xlsx",
	"ppt",
	"pptx",
	"lnk",
	"ds_store",
]);

const SPECIAL_SHIKI_FILENAMES: Readonly<Record<string, string>> = {
	dockerfile: "dockerfile",
	makefile: "makefile",
	gnumakefile: "makefile",
	justfile: "makefile",
	"cmakelists.txt": "cmake",
	gemfile: "ruby",
	rakefile: "ruby",
	podfile: "ruby",
	brewfile: "ruby",
	vagrantfile: "ruby",
	jenkinsfile: "groovy",
	".env": "dotenv",
	".bashrc": "shellscript",
	".zshrc": "shellscript",
	".profile": "shellscript",
	".zprofile": "shellscript",
	".gitignore": "ini",
	".gitattributes": "ini",
	".dockerignore": "ini",
	".editorconfig": "ini",
	".npmrc": "ini",
	".yarnrc": "ini",
	".prettierrc": "json",
	".eslintrc": "json",
	".babelrc": "json",
};

const SHIKI_LANGUAGE_BY_EXTENSION: Readonly<Record<string, string>> = {
	ts: "typescript",
	mts: "typescript",
	cts: "typescript",
	tsx: "tsx",
	js: "javascript",
	mjs: "javascript",
	cjs: "javascript",
	jsx: "jsx",
	json: "json",
	jsonc: "jsonc",
	json5: "json5",
	jsonl: "json",
	md: "markdown",
	markdown: "markdown",
	mdx: "mdx",
	html: "html",
	htm: "html",
	xml: "xml",
	svg: "xml",
	plist: "xml",
	csproj: "xml",
	xaml: "xml",
	css: "css",
	scss: "scss",
	sass: "sass",
	less: "less",
	styl: "stylus",
	vue: "vue",
	svelte: "svelte",
	astro: "astro",
	py: "python",
	pyi: "python",
	pyw: "python",
	rs: "rust",
	go: "go",
	c: "c",
	h: "c",
	cc: "cpp",
	cpp: "cpp",
	cxx: "cpp",
	hpp: "cpp",
	hh: "cpp",
	cs: "csharp",
	java: "java",
	kt: "kotlin",
	kts: "kotlin",
	swift: "swift",
	m: "objective-c",
	mm: "objective-cpp",
	rb: "ruby",
	php: "php",
	lua: "lua",
	zig: "zig",
	dart: "dart",
	ex: "elixir",
	exs: "elixir",
	erl: "erlang",
	hs: "haskell",
	ml: "ocaml",
	scala: "scala",
	r: "r",
	pl: "perl",
	sh: "bash",
	bash: "bash",
	zsh: "shellscript",
	fish: "fish",
	ps1: "powershell",
	psm1: "powershell",
	bat: "bat",
	cmd: "bat",
	sql: "sql",
	toml: "toml",
	yaml: "yaml",
	yml: "yaml",
	ini: "ini",
	conf: "ini",
	cfg: "ini",
	properties: "properties",
	env: "dotenv",
	proto: "proto",
	graphql: "graphql",
	gql: "graphql",
	prisma: "prisma",
	tf: "hcl",
	tfvars: "hcl",
	hcl: "hcl",
	nix: "nix",
	cmake: "cmake",
	gradle: "groovy",
	groovy: "groovy",
	diff: "diff",
	patch: "diff",
	tex: "latex",
	latex: "latex",
	wgsl: "wgsl",
	glsl: "glsl",
	http: "http",
	rest: "http",
	vim: "viml",
	awk: "awk",
	csv: "csv",
	tsv: "tsv",
	mmd: "mermaid",
	mermaid: "mermaid",
	dockerfile: "dockerfile",
	makefile: "makefile",
	ipynb: "json",
	lock: "toml",
};

function lowercaseBasename(path: string): string {
	return path.split(/[\\/]/).at(-1)?.trim().toLowerCase() ?? "";
}

function lowercaseExtension(name: string): string {
	const dot = name.lastIndexOf(".");
	return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1) : "";
}

/**
 * Classifies whether a file path can be previewed in the React WebUI text previewer
 * and selects its default rich/code preview kind.
 *
 * Unlike desktop `fileLinkPreviewKind` (which delegates HTML/CSV to system apps),
 * WebUI has no local system opener and previews text/HTML/CSV/SVG/Mermaid/JSON directly.
 * Known binary extensions return `null`; unknown non-binary files fall back to `"code"`
 * and rely on backend UTF-8 / NUL-byte / 1 MiB validation.
 */
export function webFilePreviewKind(path: string): WebFilePreviewKind | null {
	const name = lowercaseBasename(path);
	if (!name) return null;
	if (name === ".ds_store") return null;

	const ext = lowercaseExtension(name);
	if (ext && BINARY_PREVIEW_EXTENSIONS.has(ext)) {
		return null;
	}
	if (ext === "md" || ext === "markdown") return "markdown";
	if (ext === "svg") return "svg";
	if (ext === "csv") return "csv";
	if (ext === "tsv") return "tsv";
	if (ext === "json") return "json";
	if (ext === "mmd" || ext === "mermaid") return "mermaid";
	if (ext === "html" || ext === "htm") return "html";
	return "code";
}

export function hasRichPreviewMode(kind: WebFilePreviewKind): boolean {
	return kind !== "code";
}

/** Resolves a Shiki grammar id for React WebUI code highlighting. */
export function shikiLanguageForPath(path: string): string {
	const name = lowercaseBasename(path);
	if (!name) return "text";
	const special = SPECIAL_SHIKI_FILENAMES[name];
	if (special) return special;
	if (name.startsWith(".env.")) return "dotenv";
	if (name.startsWith("dockerfile.")) return "dockerfile";
	const ext = lowercaseExtension(name);
	if (ext && SHIKI_LANGUAGE_BY_EXTENSION[ext]) {
		return SHIKI_LANGUAGE_BY_EXTENSION[ext];
	}
	return languageForPath(name) ?? "text";
}

export interface ParsedDelimitedTable {
	headers: string[];
	rows: string[][];
	columnCount: number;
	truncated: boolean;
}

const DEFAULT_MAX_TABLE_ROWS = 1_000;

/**
 * Parses CSV/TSV text (RFC 4180 style with quoted fields and escaped quotes)
 * into a bounded table model for WebUI preview.
 */
export function parseDelimitedTable(
	content: string,
	delimiter: "," | "\t",
	maxRows = DEFAULT_MAX_TABLE_ROWS,
): ParsedDelimitedTable {
	const clean = content.charCodeAt(0) === 0xfeff ? content.slice(1) : content;
	const parsedRows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let inQuotes = false;
	let truncated = false;
	const maxRecords = maxRows + 1;

	const pushRow = () => {
		row.push(field);
		field = "";
		// Ignore a single trailing empty line at EOF.
		if (row.length === 1 && row[0] === "" && parsedRows.length > 0) {
			row = [];
			return false;
		}
		if (parsedRows.length >= maxRecords) {
			truncated = true;
			row = [];
			return true;
		}
		parsedRows.push(row);
		row = [];
		return false;
	};

	for (let i = 0; i < clean.length; i += 1) {
		const ch = clean[i];
		if (inQuotes) {
			if (ch === '"') {
				if (clean[i + 1] === '"') {
					field += '"';
					i += 1;
				} else {
					inQuotes = false;
				}
			} else {
				field += ch;
			}
			continue;
		}
		if (ch === '"' && field.length === 0) {
			inQuotes = true;
			continue;
		}
		if (ch === delimiter) {
			row.push(field);
			field = "";
			continue;
		}
		if (ch === "\r") {
			if (clean[i + 1] === "\n") i += 1;
			if (pushRow()) break;
			continue;
		}
		if (ch === "\n") {
			if (pushRow()) break;
			continue;
		}
		field += ch;
	}

	if (!truncated && (field.length > 0 || row.length > 0)) {
		pushRow();
	}

	if (parsedRows.length === 0) {
		return { headers: [], rows: [], columnCount: 0, truncated: false };
	}

	const headers = parsedRows[0] ?? [];
	const bodyRows = parsedRows.slice(1);
	let columnCount = headers.length;
	for (const r of bodyRows) {
		if (r.length > columnCount) columnCount = r.length;
	}

	return {
		headers,
		rows: bodyRows,
		columnCount,
		truncated,
	};
}

const DEFAULT_MAX_FORMAT_JSON_CHARS = 500_000;

export interface FormattedJsonResult {
	formatted: string;
	valid: boolean;
}

export function formatJsonPreview(
	content: string,
	maxChars = DEFAULT_MAX_FORMAT_JSON_CHARS,
): FormattedJsonResult {
	if (!content.trim() || content.length > maxChars) {
		return { formatted: content, valid: false };
	}
	try {
		const parsed: unknown = JSON.parse(content);
		return { formatted: JSON.stringify(parsed, null, 2), valid: true };
	} catch {
		return { formatted: content, valid: false };
	}
}
