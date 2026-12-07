import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const webDir = import.meta.dirname;
const repoRoot = path.resolve(webDir, "..");

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);
const PRECOMPRESS_MIN_BYTES = 1024;
const PRECOMPRESS_EXT = /\.(?:js|css|html|wasm|bin)$/;

function precompressAssetsPlugin(): Plugin {
	let resolvedOutDir = path.resolve(repoRoot, "dist");
	const isDevWatchBuild = process.env.PILO_WEB_DEV === "1";

	return {
		name: "pilo-precompress-assets",
		apply: "build",
		configResolved(config) {
			resolvedOutDir = path.resolve(config.root, config.build.outDir);
		},
		async closeBundle() {
			const targets: string[] = [];

			async function collect(dir: string) {
				const entries = await fs.readdir(dir, { withFileTypes: true });
				for (const entry of entries) {
					const fullPath = path.join(dir, entry.name);
					if (entry.isDirectory()) {
						await collect(fullPath);
						continue;
					}
					if (!entry.isFile() || !PRECOMPRESS_EXT.test(entry.name)) continue;
					const relPath = path.relative(resolvedOutDir, fullPath);
					if (isDevWatchBuild && relPath === "index.html") continue;
					targets.push(fullPath);
				}
			}

			await collect(resolvedOutDir);

			const brotliQuality = isDevWatchBuild ? 4 : 11;
			const gzipLevel = isDevWatchBuild ? 6 : 9;

			await Promise.all(
				targets.map(async (filePath) => {
					const raw = await fs.readFile(filePath);
					if (raw.byteLength < PRECOMPRESS_MIN_BYTES) return;
					const [br, gz] = await Promise.all([
						brotliCompressAsync(raw, {
							params: {
								[zlibConstants.BROTLI_PARAM_QUALITY]: brotliQuality,
								[zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.byteLength,
							},
						}),
						gzipAsync(raw, { level: gzipLevel }),
					]);
					const writes: Promise<void>[] = [];
					if (br.byteLength < raw.byteLength) {
						writes.push(fs.writeFile(`${filePath}.br`, br));
					}
					if (gz.byteLength < raw.byteLength) {
						writes.push(fs.writeFile(`${filePath}.gz`, gz));
					}
					await Promise.all(writes);
				}),
			);
		},
	};
}

function conditionalModulePreloadPlugin(): Plugin {
	return {
		name: "pilo-conditional-modulepreload",
		apply: "build",
		transformIndexHtml: {
			order: "post",
			handler(html, ctx) {
				const bundle = ctx.bundle;
				if (!bundle) return html;

				type ChunkLike = {
					type: "chunk";
					fileName: string;
					name: string;
					isEntry: boolean;
					imports: string[];
				};

				const chunks = new Map<string, ChunkLike>();
				for (const item of Object.values(bundle)) {
					if (item.type === "chunk") {
						chunks.set(item.fileName, item);
					}
				}

				const collectClosure = (
					roots: string[],
					exclude: ReadonlySet<string>,
				): string[] => {
					const visited = new Set<string>();
					const out: string[] = [];
					// Depth-first order ensures workspace-runtime and all of its own
					// dependencies finish downloading first so WS + bootstrap start a full
					// RTT earlier under HTTP/1.1 connection limits.
					const visit = (fileName: string) => {
						if (visited.has(fileName) || exclude.has(fileName)) return;
						visited.add(fileName);
						const chunk = chunks.get(fileName);
						if (!chunk) return;
						out.push(`/${chunk.fileName}`);
						for (const dep of chunk.imports) {
							visit(dep);
						}
					};
					for (const root of roots) visit(root);
					return out;
				};

				const entryRoots = [...chunks.values()]
					.filter((c) => c.isEntry)
					.map((c) => c.fileName);
				const entryClosure = new Set<string>();
				const markEntry = (fileName: string) => {
					if (entryClosure.has(fileName)) return;
					entryClosure.add(fileName);
					const chunk = chunks.get(fileName);
					if (!chunk) return;
					for (const dep of chunk.imports) markEntry(dep);
				};
				for (const root of entryRoots) markEntry(root);

				const findChunkByName = (name: string): string | undefined =>
					[...chunks.values()].find((c) => c.name === name)?.fileName;

				const zhChunk = findChunkByName("zh-CN");
				const enChunk = findChunkByName("en-US");
				const runtimeChunk = findChunkByName("workspace-runtime");
				const workspaceChunk = findChunkByName("RemoteWorkspace");
				const sidebarChunk = findChunkByName("WorkspaceSidebar");
				const authChunk = findChunkByName("RemoteAuthRequiredView");
				const pairingChunk = findChunkByName("RemotePairingPage");

				const workspaceFiles = collectClosure(
					[runtimeChunk, workspaceChunk].filter((x): x is string => Boolean(x)),
					entryClosure,
				);
				const workspaceSet = new Set([
					...entryClosure,
					...workspaceFiles.map((f) => f.slice(1)),
				]);

				const manifest = {
					locales: {
						"zh-CN": zhChunk ? collectClosure([zhChunk], entryClosure) : [],
						"en-US": enChunk ? collectClosure([enChunk], entryClosure) : [],
					},
					workspace: workspaceFiles,
					sidebar: sidebarChunk
						? collectClosure([sidebarChunk], workspaceSet)
						: [],
					auth: authChunk ? collectClosure([authChunk], entryClosure) : [],
					pairing: pairingChunk
						? collectClosure([pairingChunk], entryClosure)
						: [],
				};

				const scriptTag = `<script>(()=>{try{const m=${JSON.stringify(manifest)};const p=new Set();const add=(a)=>{if(!a)return;for(const h of a){if(p.has(h))continue;p.add(h);const l=document.createElement("link");l.rel="modulepreload";l.crossOrigin="";l.href=h;document.head.appendChild(l);}};const sl=localStorage.getItem("pilo.web.locale.v1");const loc=sl==="zh-CN"||sl==="en-US"?sl:/^zh/i.test(navigator.language||"")?"zh-CN":"en-US";add(m.locales[loc]);const hp=new URLSearchParams(location.hash.slice(1));const sp=new URLSearchParams(location.search);const isPair=/^\\/pair(?:\\/complete)?\\/?$/.test(location.pathname)||hp.has("pair")||sp.has("pair");if(isPair){add(m.pairing);}else{const tk=(hp.get("token")||localStorage.getItem("pilo.remote.device-token.v1")||"").trim();if(tk){add(m.workspace);if(window.innerWidth>=1024)add(m.sidebar);}else{add(m.auth);}}}catch{}})();</script>`;

				// Place right after Vite's entry modulepreloads and right before the
				// stylesheet so entry chunks keep HTTP/1.1 connection priority while
				// conditional preloads still execute without waiting for CSS.
				const cssIdx = html.indexOf('<link rel="stylesheet"');
				if (cssIdx !== -1) {
					return `${html.slice(0, cssIdx)}${scriptTag}\n\t\t${html.slice(cssIdx)}`;
				}
				return html.replace("</head>", `\t\t${scriptTag}\n\t</head>`);
			},
		},
	};
}

function katexWoff2OnlyPlugin(): Plugin {
	return {
		name: "pilo-katex-woff2-only",
		enforce: "pre",
		transform(code, id) {
			if (!/[\\/]katex[\\/]dist[\\/]katex(?:\.min)?\.css(?:$|\?)/.test(id)) {
				return null;
			}
			const next = code.replace(
				/,\s*url\([^)]+\.(?:woff|ttf)\)\s*format\([^)]+\)/g,
				"",
			);
			return next === code ? null : { code: next, map: null };
		},
	};
}

export default defineConfig({
	root: webDir,
	tsconfig: path.resolve(webDir, "tsconfig.json"),
	base: "/",
	plugins: [
		katexWoff2OnlyPlugin(),
		react(),
		tailwindcss(),
		conditionalModulePreloadPlugin(),
		precompressAssetsPlugin(),
	],
	resolve: {
		alias: [
			{
				find: "@shared",
				replacement: path.resolve(repoRoot, "shared"),
			},
			{
				find: "@pilo-i18n-catalog",
				replacement: path.resolve(
					repoRoot,
					"shared/i18n/locale-catalog-lazy.ts",
				),
			},
			{
				find: "@pilo-reactive",
				replacement: path.resolve(webDir, "src/reactive/index.ts"),
			},
		],
	},
	build: {
		outDir: path.resolve(repoRoot, "dist"),
		emptyOutDir: true,
		// Shiki's on-demand C++ TextMate grammar is a single ~800 kB regex table (~20 kB Brotli).
		// Non-grammar chunks stay strictly under 500 kB (enforced by tests/unit/webui-build.spec.mjs).
		chunkSizeWarningLimit: 850,
		rolldownOptions: {
			output: {
				codeSplitting: {
					includeDependenciesRecursively: false,
					groups: [
						{
							name: "react",
							priority: 40,
							test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
						},
						{
							name: "radix",
							priority: 30,
							test: /node_modules[\\/](@radix-ui|@floating-ui|react-remove-scroll|react-remove-scroll-bar|react-style-singleton|use-sidecar|use-callback-ref|aria-hidden|get-nonce|tslib)[\\/]/,
						},
						{
							name: "xterm",
							priority: 30,
							test: /node_modules[\\/]@xterm[\\/]/,
						},
						{
							name: "katex",
							priority: 30,
							test: /node_modules[\\/](katex|@streamdown[\\/]math|remark-math|rehype-katex|micromark-extension-math|mdast-util-math)[\\/]/,
						},
						{
							name: "markdown-html",
							priority: 25,
							test: /node_modules[\\/](parse5|entities|decode-named-character-reference)[\\/]/,
						},
						{
							name: "streamdown",
							priority: 20,
							test: /node_modules[\\/](streamdown|marked|remend|tailwind-merge|clsx|unified|remark-[^\\/]+|rehype-[^\\/]+|micromark[^\\/]*|mdast-[^\\/]+|hast-[^\\/]+|hastscript|unist-[^\\/]+|vfile[^\\/]*|property-information|html-url-attributes|html-void-elements|comma-separated-tokens|space-separated-tokens|ccount|zwitch|devlop|longest-streak|markdown-table|character-entities[^\\/]*|parse-entities|stringify-entities|web-namespaces|bail|trough|is-plain-obj|extend|trim-lines|escape-string-regexp|@ungap[\\/]structured-clone|estree-util-is-identifier-name|inline-style-parser|style-to-object)[\\/]/,
						},
					],
				},
			},
		},
	},
	clearScreen: false,
	server: {
		port: 1420,
		strictPort: false,
		fs: {
			allow: [repoRoot],
		},
		watch: {
			ignored: ["**/target/**"],
		},
	},
});
