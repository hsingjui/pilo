import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const desktopOnly = ["app/shell/", "app/settings/", "app/hosts/"];
const commonLayers = [
	"app/chat",
	"app/client",
	"app/composer",
	"app/lib",
	"app/state",
	"app/ui",
];
const importPattern = /(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g;

function sourceFiles(dir) {
	return fs
		.readdirSync(path.join(root, dir), { recursive: true })
		.filter((file) => /\.tsx?$/.test(file))
		.map((file) => path.posix.join(dir, file.split(path.sep).join("/")));
}

function desktopOnlyImports(dirs) {
	const violations = [];
	for (const file of dirs.flatMap(sourceFiles)) {
		const source = fs.readFileSync(path.join(root, file), "utf8");
		for (const [, specifier] of source.matchAll(importPattern)) {
			const target = path.posix.join(path.posix.dirname(file), specifier);
			if (desktopOnly.some((prefix) => target.startsWith(prefix)))
				violations.push(`${file} -> ${target}`);
		}
	}
	return violations;
}

test("common app layers do not import the desktop shell, settings, or hosts", () => {
	assert.deepEqual(desktopOnlyImports(commonLayers), []);
});

test("the React WebUI does not import desktop-only app modules", () => {
	assert.deepEqual(desktopOnlyImports(["web/src"]), []);
});
