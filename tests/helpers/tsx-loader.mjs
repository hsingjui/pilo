// Resolves `@shared/*`, `@pilo-reactive`, and extensionless relative `.ts`/`.tsx` imports for Node's native test runner.
import { readFileSync, statSync } from "node:fs";
import { register } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isMainThread } from "node:worker_threads";
import ts from "typescript";

const ROOT = pathToFileURL(`${process.cwd()}/`);
const SHARED = pathToFileURL(`${process.cwd()}/shared/`);
const CANDIDATES = ["", ".ts", ".tsx", "/index.ts", "/index.tsx"];

const isFile = (path) => {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
};

export async function resolve(specifier, context, nextResolve) {
	let base;
	if (specifier === "@pilo-i18n-catalog") {
		base = new URL("i18n/locale-catalog.ts", SHARED);
	} else if (specifier === "@pilo-reactive") {
		base = new URL("web/src/reactive/index.ts", ROOT);
	} else if (specifier.startsWith("@shared/")) {
		base = new URL(specifier.slice("@shared/".length), SHARED);
	} else if (specifier.startsWith(".")) {
		base = new URL(specifier, context.parentURL);
	} else {
		return nextResolve(specifier, context);
	}
	for (const suffix of CANDIDATES) {
		const candidate = new URL(`${base.href}${suffix}`);
		if (isFile(fileURLToPath(candidate))) {
			return nextResolve(candidate.href, context);
		}
	}
	return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
	if (url.startsWith("file:") && url.endsWith(".tsx")) {
		const filename = fileURLToPath(url);
		const source = readFileSync(filename, "utf8");
		const transpiled = ts.transpileModule(source, {
			fileName: filename,
			compilerOptions: {
				module: ts.ModuleKind.ESNext,
				target: ts.ScriptTarget.ES2022,
				jsx: ts.JsxEmit.ReactJSX,
			},
		});
		return {
			format: "module",
			shortCircuit: true,
			source: transpiled.outputText,
		};
	}
	return nextLoad(url, context);
}

if (isMainThread) register(import.meta.url);
