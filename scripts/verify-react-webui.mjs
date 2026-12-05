import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { brotliDecompressSync, gunzipSync } from "node:zlib";

export function verifyReactWebUi(outDir) {
	const index = path.join(outDir, "index.html");
	const html = fs.readFileSync(index, "utf8");
	assert.ok(
		html.includes('<div id="root"></div>'),
		"Expected a React root in dist/index.html",
	);
	assert.ok(
		!html.includes('id="nsh-app"') && !html.includes('id="nsh-fetch"'),
		"Unexpected legacy nsh WebUI metadata in dist/index.html",
	);
	const entry = html.match(
		/<script\b(?=[^>]*\btype="module")(?=[^>]*\bsrc="(\/assets\/[^"]+\.js)")[^>]*>/,
	)?.[1];
	assert.ok(entry, "Expected a built WebUI module under /assets/");
	assert.ok(
		fs.statSync(path.join(outDir, entry.slice(1))).isFile(),
		`Expected the built WebUI module ${entry} to be a file`,
	);
	for (const [extension, decompress] of [
		["br", brotliDecompressSync],
		["gz", gunzipSync],
	]) {
		const sidecar = `${index}.${extension}`;
		if (fs.existsSync(sidecar)) {
			assert.ok(
				decompress(fs.readFileSync(sidecar)).toString("utf8") === html,
				`Expected index.html.${extension} to match index.html`,
			);
		}
	}
}

if (
	process.argv[1] &&
	path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
	verifyReactWebUi(fileURLToPath(new URL("../dist/", import.meta.url)));
}
