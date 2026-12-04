import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const webDir = import.meta.dirname;
const repoRoot = path.resolve(webDir, "..");

export default defineConfig({
	root: webDir,
	tsconfig: path.resolve(webDir, "tsconfig.json"),
	base: "/",
	plugins: [react(), tailwindcss()],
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
