import assert from "node:assert/strict";
import { execFileSync, execSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";
import ts from "typescript";
import { verifyReactWebUi } from "../../scripts/verify-react-webui.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));

function staticModuleSpecifiers(code) {
	// Vite can put a long dynamic preload table before the static imports.
	const source = ts.createSourceFile("chunk.js", code, ts.ScriptTarget.Latest);
	return source.statements.flatMap((statement) => {
		if (
			!ts.isImportDeclaration(statement) &&
			!ts.isExportDeclaration(statement)
		) {
			return [];
		}
		const specifier = statement.moduleSpecifier;
		return specifier && ts.isStringLiteral(specifier) ? [specifier.text] : [];
	});
}

function webBuildSandbox(t) {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pilo-webui-build-"));
	t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
	const ignored = new Set([".nsh", "node_modules", "target"]);
	for (const entry of [
		"package.json",
		"scripts",
		"web",
		"app",
		"shared",
		"theme",
	]) {
		fs.cpSync(path.join(root, entry), path.join(cwd, entry), {
			recursive: true,
			filter: (source) => !ignored.has(path.basename(source)),
		});
	}
	fs.symlinkSync(
		path.join(root, "node_modules"),
		path.join(cwd, "node_modules"),
		"junction",
	);
	return cwd;
}

test("the dev launcher builds React before starting the desktop app", (t) => {
	const cwd = webBuildSandbox(t);
	const stopAtDesktopLaunch = `
		import childProcess from "node:child_process";
		import { syncBuiltinESMExports } from "node:module";
		const { spawn } = childProcess;
		childProcess.spawn = (command, args, options) => {
			if (command === "nsh" && args[0] === "dev") {
				console.log("Reached desktop launch");
				process.exit(0);
			}
			return spawn(command, args, options);
		};
		syncBuiltinESMExports();
	`;
	const preload = Buffer.from(stopAtDesktopLaunch).toString("base64");
	const output = execFileSync(
		process.execPath,
		[`--import=data:text/javascript;base64,${preload}`, "scripts/dev.mjs"],
		{
			cwd,
			encoding: "utf8",
			env: {
				...process.env,
				PILO_SERVER_BINARY: process.execPath,
				PILO_CLI_BINARY: process.execPath,
			},
			stdio: "pipe",
			timeout: 120_000,
		},
	);
	assert.match(output, /Reached desktop launch/);
	const dist = path.join(cwd, "dist");
	verifyReactWebUi(dist);
	assert.match(
		fs.readFileSync(path.join(dist, "index.html"), "utf8"),
		/src="\/pilo-dev-reload\.js\?build=[^"]+"/,
	);
	assert.ok(fs.statSync(path.join(dist, "pilo-dev-reload.js")).isFile());
});

test("the release WebUI job uses the React build command", () => {
	const workflow = fs.readFileSync(
		path.join(root, ".github/workflows/release.yml"),
		"utf8",
	);
	const job = workflow.match(
		/^ {2}webui:\r?\n([\s\S]*?)(?=^ {2}\S|(?![\s\S]))/m,
	)?.[1];
	assert.ok(job, "Expected the release WebUI job");
	assert.ok(
		/^\s*(?:run: )?pnpm build:web\s*$/m.test(job),
		"Expected the release WebUI job to run pnpm build:web",
	);
});

test("the release build produces the React WebUI bundle", (t) => {
	const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pilo-webui-build-"));
	t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
	const dist = path.join(cwd, "dist");
	const outDir =
		process.platform === "win32"
			? '"%PILO_WEBUI_TEST_DIST%"'
			: '"$PILO_WEBUI_TEST_DIST"';
	execSync(`pnpm build:web --outDir ${outDir}`, {
		cwd: root,
		env: { ...process.env, PILO_WEBUI_TEST_DIST: dist },
		stdio: "pipe",
		timeout: 120_000,
	});
	verifyReactWebUi(dist);

	const assetsDir = path.join(dist, "assets");
	const assetFiles = fs.readdirSync(assetsDir);
	const katexFonts = assetFiles.filter((name) => name.startsWith("KaTeX_"));
	assert.ok(
		katexFonts.length > 0 &&
			katexFonts.every((name) => name.endsWith(".woff2")),
		`Expected only .woff2 KaTeX fonts in dist/assets, got: ${katexFonts.join(", ")}`,
	);

	const jsFiles = assetFiles.filter((name) => name.endsWith(".js"));
	for (const name of jsFiles) {
		if (/^cpp-[^.]+\.js$/.test(name)) continue;
		const size = fs.statSync(path.join(assetsDir, name)).size;
		assert.ok(
			size < 500_000,
			`Expected non-grammar chunk ${name} to stay under 500 kB, got ${size} bytes`,
		);
	}

	const html = fs.readFileSync(path.join(dist, "index.html"), "utf8");
	const entryPath = html.match(
		/<script\b(?=[^>]*\btype="module")(?=[^>]*\bsrc="(\/assets\/[^"]+\.js)")[^>]*>/,
	)?.[1];
	assert.ok(entryPath, "Expected entry module script in index.html");
	const entryCode = fs.readFileSync(
		path.join(dist, entryPath.slice(1)),
		"utf8",
	);
	const entryImports = staticModuleSpecifiers(entryCode);
	for (const heavyPrefix of [
		"streamdown-",
		"markdown-html-",
		"katex-",
		"xterm-",
		"RemoteWorkspace-",
		"workspace-runtime-",
		"WorkspaceSidebar-",
	]) {
		assert.ok(
			!entryImports.some((specifier) =>
				specifier.startsWith(`./${heavyPrefix}`),
			),
			`Entry chunk ${entryPath} must not statically import ${heavyPrefix}*`,
		);
	}

	const zhChunkName = jsFiles.find((name) => /^zh-CN-[^.]+\.js$/.test(name));
	assert.ok(zhChunkName, "Expected lazy zh-CN locale chunk");
	const zhCode = fs.readFileSync(path.join(assetsDir, zhChunkName), "utf8");
	assert.ok(
		!staticModuleSpecifiers(zhCode).some((specifier) =>
			specifier.startsWith("./en-US-"),
		),
		"zh-CN locale chunk must stay decoupled from en-US at runtime",
	);

	const runtimeChunkName = jsFiles.find((name) =>
		/^workspace-runtime-[^.]+\.js$/.test(name),
	);
	assert.ok(runtimeChunkName, "Expected standalone workspace-runtime chunk");
	const runtimeImports = staticModuleSpecifiers(
		fs.readFileSync(path.join(assetsDir, runtimeChunkName), "utf8"),
	);
	for (const uiPrefix of ["react-", "radix-", "RemoteWorkspace-"]) {
		assert.ok(
			!runtimeImports.some((specifier) =>
				specifier.startsWith(`./${uiPrefix}`),
			),
			`workspace-runtime chunk must not statically import UI chunk ${uiPrefix}*`,
		);
	}

	const workspaceChunkName = jsFiles.find((name) =>
		/^RemoteWorkspace-[^.]+\.js$/.test(name),
	);
	assert.ok(workspaceChunkName, "Expected RemoteWorkspace chunk");
	const workspaceImports = staticModuleSpecifiers(
		fs.readFileSync(path.join(assetsDir, workspaceChunkName), "utf8"),
	);
	assert.ok(
		!workspaceImports.some((specifier) =>
			specifier.startsWith("./WorkspaceSidebar-"),
		),
		"RemoteWorkspace must keep WorkspaceSidebar lazy for mobile first load",
	);

	assert.match(
		html,
		/workspace-runtime-[^"']+\.js[\s\S]*RemoteWorkspace-[^"']+\.js[\s\S]*WorkspaceSidebar-[^"']+\.js[\s\S]*pilo\.web\.locale\.v1/,
		"Expected conditional Round-1 modulepreload script in index.html",
	);
});

test("release preflight validates the desktop lockfile", (t) => {
	const python = process.platform === "win32" ? "python" : "python3";
	if (spawnSync(python, ["-c", "import tomllib"]).status !== 0) {
		t.skip("Requires Python 3.11+ used by the release workflow");
		return;
	}
	const stdout = execFileSync(
		python,
		["scripts/release-version.py", "prepare"],
		{
			cwd: root,
			encoding: "utf8",
			env: {
				...process.env,
				GITHUB_REF_TYPE: "branch",
				GITHUB_REF_NAME: "refactor/pilo-design",
				GITHUB_OUTPUT: os.devNull,
				NIGHTLY: "false",
				NSH_UPDATE_PUBLIC_KEY: "",
			},
		},
	);
	assert.match(stdout, /^Building Pilo /);
});

test("the verifier rejects stale compressed entries served to browsers", (t) => {
	const dist = fs.mkdtempSync(path.join(os.tmpdir(), "pilo-webui-build-"));
	t.after(() => fs.rmSync(dist, { recursive: true, force: true }));
	const html =
		'<div id="root"></div><script type="module" src="/assets/index.js"></script>';
	fs.writeFileSync(path.join(dist, "index.html"), html);
	fs.mkdirSync(path.join(dist, "assets"));
	fs.writeFileSync(path.join(dist, "assets", "index.js"), "export {};");

	for (const [extension, compress] of [
		["br", brotliCompressSync],
		["gz", gzipSync],
	]) {
		const sidecar = path.join(dist, `index.html.${extension}`);
		fs.writeFileSync(sidecar, compress('<div id="nsh-app"></div>'));
		assert.throws(() => verifyReactWebUi(dist), {
			message: `Expected index.html.${extension} to match index.html`,
		});
		fs.writeFileSync(sidecar, compress(html));
		verifyReactWebUi(dist);
	}
});
