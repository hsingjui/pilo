#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { optimizeWebBundle } from "./optimize-web-bundle.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const webDir = path.join(root, "web");
const outDir = path.join(root, "dist");
const dev = process.argv.includes("--dev");
const stagingDir = path.join(root, ".nsh", dev ? "web-dev-out" : "web-out");

fs.rmSync(stagingDir, { recursive: true, force: true });
fs.mkdirSync(stagingDir, { recursive: true });

const result = spawnSync(
	"nsh",
	["package", "--target", "web", "--out", stagingDir, "."],
	{
		cwd: webDir,
		stdio: "inherit",
	},
);

if (result.error) {
	console.error("[build-web] Failed to run nsh:", result.error);
	process.exit(1);
}
if (result.status !== 0) {
	process.exit(result.status ?? 1);
}

// `nsh package --target web` writes into `<stagingDir>/<appName>/` (e.g. `Pilo/`).
function findSiteRoot(dir) {
	if (fs.existsSync(path.join(dir, "index.html"))) return dir;
	for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		const candidate = path.join(dir, entry.name);
		if (fs.existsSync(path.join(candidate, "index.html"))) return candidate;
	}
	return null;
}

const sourceDir = findSiteRoot(stagingDir);
if (!sourceDir) {
	console.error(
		`[build-web] Expected index.html under ${stagingDir}, found:`,
		fs.readdirSync(stagingDir),
	);
	process.exit(1);
}

const optimized = optimizeWebBundle({ sourceDir, dev });
console.log(
	`[build-web] Optimized entry: ${optimized.modulePreloads.length} modulepreloads, ${optimized.prefetchedSideWasms.length} side WASMs prefetched`,
);

if (dev) {
	const reloadFile = "pilo-dev-reload.js";
	const html = fs.readFileSync(path.join(sourceDir, "index.html"), "utf8");
	const reloadTag = `<script src="/${reloadFile}?build=${randomUUID()}" defer></script>`;
	const indexFiles = new Set(["index.html", "index.html.br", "index.html.gz"]);

	// Keep old hashed assets available and publish the new entry only after its assets.
	fs.cpSync(sourceDir, outDir, {
		recursive: true,
		filter: (source) =>
			path.dirname(source) !== sourceDir ||
			!indexFiles.has(path.basename(source)),
	});
	fs.copyFileSync(
		path.join(root, "scripts", reloadFile),
		path.join(outDir, reloadFile),
	);
	for (const file of ["index.html.br", "index.html.gz", "sw.js"]) {
		fs.rmSync(path.join(outDir, file), { force: true });
	}
	const nextIndex = path.join(outDir, "index.html.tmp");
	fs.writeFileSync(nextIndex, html.replace("</body>", `${reloadTag}\n</body>`));
	fs.renameSync(nextIndex, path.join(outDir, "index.html"));
} else {
	fs.rmSync(outDir, { recursive: true, force: true });
	fs.cpSync(sourceDir, outDir, { recursive: true });
}
console.log(`[build-web] Built nsh Web bundle into ${outDir}`);
