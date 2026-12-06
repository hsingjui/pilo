import assert from "node:assert/strict";
import test from "node:test";

import {
	formatJsonPreview,
	hasRichPreviewMode,
	parseDelimitedTable,
	shikiLanguageForPath,
	webFilePreviewKind,
} from "../../web/src/workspace/file-preview-types.ts";
import {
	clampPreviewFontSize,
	DEFAULT_PREVIEW_FONT_SIZE,
	FILE_PREVIEW_FONT_SIZE_STORAGE_KEY,
	MAX_PREVIEW_FONT_SIZE,
	MIN_PREVIEW_FONT_SIZE,
	readStoredPreviewFontSize,
	touchPairDistance,
	writeStoredPreviewFontSize,
} from "../../web/src/workspace/use-pinch-font-zoom.ts";

test("webFilePreviewKind classifies rich, code, and binary file types", () => {
	assert.equal(webFilePreviewKind("docs/README.md"), "markdown");
	assert.equal(webFilePreviewKind("NOTES.MARKDOWN"), "markdown");
	assert.equal(webFilePreviewKind("assets/logo.svg"), "svg");
	assert.equal(webFilePreviewKind("data/metrics.csv"), "csv");
	assert.equal(webFilePreviewKind("data/metrics.tsv"), "tsv");
	assert.equal(webFilePreviewKind("package.json"), "json");
	assert.equal(webFilePreviewKind("diagrams/arch.mmd"), "mermaid");
	assert.equal(webFilePreviewKind("diagrams/flow.mermaid"), "mermaid");
	assert.equal(webFilePreviewKind("reports/out.html"), "html");
	assert.equal(webFilePreviewKind("reports/legacy.HTM"), "html");

	for (const path of [
		"src/index.ts",
		"Cargo.toml",
		"Dockerfile.dev",
		"Makefile",
		".env.local",
		"schema.prisma",
		"infra/main.tf",
		"changes.diff",
		"CODEOWNERS",
		"notes.customext",
	]) {
		assert.equal(webFilePreviewKind(path), "code", path);
	}

	for (const path of [
		"photo.png",
		"report.pdf",
		"archive.zip",
		"app.exe",
		"font.woff2",
		"data.sqlite3",
		".DS_Store",
		"",
	]) {
		assert.equal(webFilePreviewKind(path), null, path);
	}

	assert.equal(hasRichPreviewMode("markdown"), true);
	assert.equal(hasRichPreviewMode("html"), true);
	assert.equal(hasRichPreviewMode("csv"), true);
	assert.equal(hasRichPreviewMode("code"), false);
});

test("shikiLanguageForPath resolves extended languages and special filenames", () => {
	assert.equal(shikiLanguageForPath("Cargo.toml"), "toml");
	assert.equal(shikiLanguageForPath("query.sql"), "sql");
	assert.equal(shikiLanguageForPath("App.vue"), "vue");
	assert.equal(shikiLanguageForPath("icon.svg"), "xml");
	assert.equal(shikiLanguageForPath("Dockerfile.prod"), "dockerfile");
	assert.equal(shikiLanguageForPath("CMakeLists.txt"), "cmake");
	assert.equal(shikiLanguageForPath(".env.production"), "dotenv");
	assert.equal(shikiLanguageForPath("schema.prisma"), "prisma");
	assert.equal(shikiLanguageForPath("main.tf"), "hcl");
	assert.equal(shikiLanguageForPath("patch.diff"), "diff");
	assert.equal(shikiLanguageForPath("unknown.xyz"), "text");
});

test("parseDelimitedTable parses quoted CSV, TSV, BOM, and truncates safely", () => {
	const csv =
		'\uFEFFName,Role,"Bio, Notes"\r\nAlice,Dev,"Likes ""Rust""\nand TS"\nBob,PM,Simple\n';
	const parsed = parseDelimitedTable(csv, ",");
	assert.equal(parsed.truncated, false);
	assert.equal(parsed.columnCount, 3);
	assert.deepEqual(parsed.headers, ["Name", "Role", "Bio, Notes"]);
	assert.deepEqual(parsed.rows, [
		["Alice", "Dev", 'Likes "Rust"\nand TS'],
		["Bob", "PM", "Simple"],
	]);

	const tsv = parseDelimitedTable("a\tb\n1\t2\n3\t4", "\t", 1);
	assert.equal(tsv.truncated, true);
	assert.deepEqual(tsv.headers, ["a", "b"]);
	assert.deepEqual(tsv.rows, [["1", "2"]]);

	const empty = parseDelimitedTable("", ",");
	assert.equal(empty.columnCount, 0);
	assert.deepEqual(empty.rows, []);
});

test("formatJsonPreview formats valid JSON and gracefully degrades on invalid or huge text", () => {
	const ok = formatJsonPreview('{"a":1,"b":[2,3]}');
	assert.equal(ok.valid, true);
	assert.equal(ok.formatted, '{\n  "a": 1,\n  "b": [\n    2,\n    3\n  ]\n}');

	const invalid = formatJsonPreview("{not json");
	assert.equal(invalid.valid, false);
	assert.equal(invalid.formatted, "{not json");

	const tooBig = formatJsonPreview('{"a":1}', 3);
	assert.equal(tooBig.valid, false);
});

test("pinch font zoom clamps, persists to storage, and computes touch distance", () => {
	assert.equal(clampPreviewFontSize(4), MIN_PREVIEW_FONT_SIZE);
	assert.equal(clampPreviewFontSize(99), MAX_PREVIEW_FONT_SIZE);
	assert.equal(clampPreviewFontSize(14.3), 14.5);
	assert.equal(clampPreviewFontSize(Number.NaN), DEFAULT_PREVIEW_FONT_SIZE);

	const map = new Map<string, string>();
	const storage = {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => {
			map.set(key, value);
		},
		removeItem: (key: string) => {
			map.delete(key);
		},
	};

	assert.equal(readStoredPreviewFontSize(storage), null);
	writeStoredPreviewFontSize(18.2, storage);
	assert.equal(map.get(FILE_PREVIEW_FONT_SIZE_STORAGE_KEY), "18");
	assert.equal(readStoredPreviewFontSize(storage), 18);

	writeStoredPreviewFontSize(null, storage);
	assert.equal(readStoredPreviewFontSize(storage), null);

	assert.equal(
		touchPairDistance({ clientX: 0, clientY: 0 }, { clientX: 3, clientY: 4 }),
		5,
	);
});
