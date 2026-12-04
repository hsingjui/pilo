import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

const scriptsDir = fileURLToPath(new URL("./", import.meta.url));

const LOCALE_CHUNK_KEYS = {
	"en-US": "en-US.js",
	"zh-CN": "zh-CN.js",
};

const NON_DEFAULT_THEME_CHUNK_KEYS = {
	claude: "claude-theme.js",
	grove: "grove-theme.js",
	ocean: "ocean-theme.js",
	ember: "ember-theme.js",
	iris: "iris-theme.js",
};

function contentHash(buffer, length = 10) {
	return createHash("sha256").update(buffer).digest("hex").slice(0, length);
}

function writePrecompressed(filePath, content) {
	const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
	fs.writeFileSync(filePath, buf);
	fs.writeFileSync(
		`${filePath}.br`,
		zlib.brotliCompressSync(buf, {
			params: {
				[zlib.constants.BROTLI_PARAM_QUALITY]: 6,
				[zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
			},
		}),
	);
	fs.writeFileSync(
		`${filePath}.gz`,
		zlib.gzipSync(buf, { level: zlib.constants.Z_BEST_COMPRESSION }),
	);
}

function assetExists(sourceDir, urlPath) {
	if (typeof urlPath !== "string" || !urlPath.startsWith("/")) return false;
	return fs.existsSync(path.join(sourceDir, urlPath.slice(1)));
}

function collectTransitiveStaticChunks(sourceDir, app, rootChunkNames) {
	const chunks = app?.chunks;
	if (!chunks || typeof chunks !== "object") return [];
	const visited = new Set();
	const ordered = [];
	const visit = (chunkName) => {
		if (!chunkName || visited.has(chunkName)) return;
		const urlPath = chunks[chunkName];
		if (!assetExists(sourceDir, urlPath)) return;
		visited.add(chunkName);
		ordered.push(chunkName);
		const source = fs.readFileSync(
			path.join(sourceDir, urlPath.slice(1)),
			"utf8",
		);
		for (const match of source.matchAll(/\bfrom\s*["']\.\/([^"']+\.js)["']/g)) {
			const dep = match[1];
			if (dep && Object.hasOwn(chunks, dep)) {
				visit(dep);
			}
		}
	};
	for (const name of rootChunkNames) visit(name);
	return ordered;
}

function collectTransitiveSideUrls(app, chunkNames) {
	const sides = app?.sides;
	if (!sides || typeof sides !== "object") return [];
	const visited = new Set();
	const urls = [];
	const visit = (id) => {
		if (visited.has(id)) return;
		visited.add(id);
		const side = sides[id];
		if (!side || typeof side !== "object") return;
		if (Array.isArray(side.needs)) {
			for (const dep of side.needs) visit(dep);
		}
		if (typeof side.url === "string" && !urls.includes(side.url)) {
			urls.push(side.url);
		}
	};
	for (const chunkName of chunkNames) {
		const roots = app?.chunkSides?.[chunkName];
		if (!Array.isArray(roots)) continue;
		for (const id of roots) visit(id);
	}
	return urls;
}

function collectMappedChunks(sourceDir, app, keyMap) {
	const out = {};
	for (const [key, chunkName] of Object.entries(keyMap)) {
		const urlPath = app?.chunks?.[chunkName];
		if (assetExists(sourceDir, urlPath)) {
			out[key] = urlPath;
		}
	}
	return out;
}

function findBrowserRuntimeDir(sourceDir) {
	for (const entry of fs.readdirSync(sourceDir, { withFileTypes: true })) {
		if (entry.isDirectory() && entry.name.startsWith("browser.")) {
			return entry.name;
		}
	}
	return null;
}

/**
 * Post-processes an `nsh package --target web` site directory to eliminate
 * serial startup waterfalls, enable early pre-WASM WS/bootstrap + instant
 * themed shell, preload only the active locale/theme chunks at T=0, and
 * generate a prod Service Worker with matching sidecars.
 */
export function optimizeWebBundle({
	sourceDir,
	dev = false,
	bootJsPath = path.join(scriptsDir, "pilo-web-boot.js"),
	bootCssPath = path.join(scriptsDir, "pilo-web-boot.css"),
	swTemplatePath = path.join(scriptsDir, "pilo-web-sw.js"),
}) {
	const indexPath = path.join(sourceDir, "index.html");
	let html = fs.readFileSync(indexPath, "utf8");

	const fetchMatch = html.match(
		/(<script\s+type="application\/json"\s+id="nsh-fetch">)([\s\S]*?)(<\/script>)/,
	);
	const appMatch = html.match(
		/<script\s+type="application\/json"\s+id="nsh-app">([\s\S]*?)<\/script>/,
	);
	if (!fetchMatch || !appMatch) {
		throw new Error(
			`[optimize-web] Expected #nsh-fetch and #nsh-app in ${indexPath}`,
		);
	}

	const fetchList = JSON.parse(fetchMatch[2]);
	const app = JSON.parse(appMatch[1]);
	const browserDir = findBrowserRuntimeDir(sourceDir);

	// 1. Discover the full static boot chunk graph for workspace + shell, and
	// expand #nsh-fetch with any critical side WASMs (leaves first) they need.
	const criticalChunks = collectTransitiveStaticChunks(sourceDir, app, [
		...(app.entryChunks ?? []),
		"mobile-remote-workspace.js",
		"mobile-app-shell.js",
	]);
	const shellSides = collectTransitiveSideUrls(app, criticalChunks);
	const nextFetchList = [...fetchList];
	for (const sideUrl of shellSides) {
		if (assetExists(sourceDir, sideUrl) && !nextFetchList.includes(sideUrl)) {
			nextFetchList.push(sideUrl);
		}
	}
	html = html.replace(
		fetchMatch[0],
		`${fetchMatch[1]}${JSON.stringify(nextFetchList)}${fetchMatch[3]}`,
	);

	// 2. Write fingerprinted pilo-boot.<hash>.js and pilo-boot.<hash>.css (+ .br / .gz).
	const bootJs = fs.readFileSync(bootJsPath);
	const bootCss = fs.readFileSync(bootCssPath);
	const bootJsName = `pilo-boot.${contentHash(bootJs)}.js`;
	const bootCssName = `pilo-boot.${contentHash(bootCss)}.css`;
	if (dev) {
		fs.writeFileSync(path.join(sourceDir, bootJsName), bootJs);
		fs.writeFileSync(path.join(sourceDir, bootCssName), bootCss);
	} else {
		writePrecompressed(path.join(sourceDir, bootJsName), bootJs);
		writePrecompressed(path.join(sourceDir, bootCssName), bootCss);
	}

	// 3. Collect parallel modulepreload + script preload hints for the full boot graph.
	const existingPreloads = new Set(
		[...html.matchAll(/<link\s+rel="modulepreload"\s+href="([^"]+)"/g)].map(
			(match) => match[1],
		),
	);
	const modulePreloads = [];
	const addModulePreload = (urlPath) => {
		if (
			!urlPath ||
			existingPreloads.has(urlPath) ||
			modulePreloads.includes(urlPath) ||
			!assetExists(sourceDir, urlPath)
		) {
			return;
		}
		modulePreloads.push(urlPath);
	};

	if (browserDir) {
		addModulePreload(`/${browserDir}/runtime.js`);
		addModulePreload(`/${browserDir}/page.js`);
		addModulePreload(`/${browserDir}/realm.js`);
		addModulePreload(`/${browserDir}/loader.js`);
	}
	addModulePreload(app.code);
	for (const chunkId of criticalChunks) {
		addModulePreload(app.chunks?.[chunkId]);
	}

	const bootChunks = {
		locales: collectMappedChunks(sourceDir, app, LOCALE_CHUNK_KEYS),
		themes: collectMappedChunks(sourceDir, app, NON_DEFAULT_THEME_CHUNK_KEYS),
	};

	const headLines = [
		`<meta name="pilo-sw" content="${dev ? "unregister" : "/sw.js"}">`,
		...modulePreloads.map(
			(href) => `<link rel="modulepreload" href="${href}">`,
		),
	];
	if (browserDir && assetExists(sourceDir, `/${browserDir}/bootstrap.js`)) {
		headLines.push(
			`<link rel="preload" as="script" href="/${browserDir}/bootstrap.js" crossorigin="anonymous">`,
		);
	}
	headLines.push(
		`<link rel="stylesheet" href="/${bootCssName}">`,
		`<script type="application/json" id="pilo-boot-chunks">${JSON.stringify(bootChunks)}</script>`,
		`<script src="/${bootJsName}"></script>`,
	);

	if (!html.includes("</head>")) {
		throw new Error(`[optimize-web] Missing </head> in ${indexPath}`);
	}
	html = html.replace("</head>", `${headLines.join("\n")}\n</head>`);

	if (dev) {
		fs.writeFileSync(indexPath, html, "utf8");
		for (const sidecar of ["index.html.br", "index.html.gz", "sw.js"]) {
			fs.rmSync(path.join(sourceDir, sidecar), { force: true });
		}
	} else {
		writePrecompressed(indexPath, html);
		const buildId = contentHash(Buffer.from(html, "utf8"), 12);
		const swSource = fs
			.readFileSync(swTemplatePath, "utf8")
			.replace("__PILO_BUILD_ID__", buildId);
		fs.writeFileSync(path.join(sourceDir, "sw.js"), swSource, "utf8");
	}

	return {
		bootJsName,
		bootCssName,
		bootChunks,
		modulePreloads,
		prefetchedSideWasms: shellSides.filter((u) => assetExists(sourceDir, u)),
	};
}
