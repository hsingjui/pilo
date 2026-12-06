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

export default defineConfig({
	root: webDir,
	tsconfig: path.resolve(webDir, "tsconfig.json"),
	base: "/",
	plugins: [react(), tailwindcss(), precompressAssetsPlugin()],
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
		rolldownOptions: {
			output: {
				codeSplitting: {
					groups: [
						{
							name: "react",
							test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
						},
						{
							name: "radix",
							test: /node_modules[\\/](@radix-ui|@floating-ui|react-remove-scroll|react-style-singleton|use-sidecar|use-callback-ref|aria-hidden)[\\/]/,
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
