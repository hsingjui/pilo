import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import vm from "node:vm";
import zlib from "node:zlib";

import { optimizeWebBundle } from "../../scripts/optimize-web-bundle.mjs";

function makeTempBundle() {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pilo-opt-web-"));
	fs.mkdirSync(path.join(dir, "browser.abcdef1234"), { recursive: true });
	for (const file of [
		"nsh.1111111111.wasm",
		"nsh.2222222222.js",
		"app.3333333333.js",
		"motion.4444444444.js",
		"mobile-remote-workspace.5555555555.js",
		"mobile-app-shell.6666666666.js",
		"mobile-chat-conversation.7777777777.js",
		"session-stats.8888888888.js",
		"en-US.9999999999.js",
		"zh-CN.1010101010.js",
		"claude-theme.1212121212.js",
		"grove-theme.1313131313.js",
		"nsh-overlays.aaaaaaaaaa.wasm",
		"nsh-menu.bbbbbbbbbb.wasm",
		"nsh-menu~overlays.cccccccccc.wasm",
		"nsh-text-view.dddddddddd.wasm",
		"browser.abcdef1234/runtime.js",
		"browser.abcdef1234/page.js",
		"browser.abcdef1234/realm.js",
		"browser.abcdef1234/loader.js",
		"browser.abcdef1234/bootstrap.js",
	]) {
		fs.writeFileSync(path.join(dir, file), `// ${file}`);
	}
	fs.writeFileSync(
		path.join(dir, "mobile-app-shell.6666666666.js"),
		'import { stats } from "./session-stats.js";\nexport const shell = stats;\n',
	);

	const appJson = {
		id: "app.hsingjui.pilo.web",
		wasm: "/nsh.1111111111.wasm",
		code: "/app.3333333333.js",
		runtime: "/nsh.2222222222.js",
		entryChunks: ["motion.js"],
		chunks: {
			"motion.js": "/motion.4444444444.js",
			"mobile-remote-workspace.js": "/mobile-remote-workspace.5555555555.js",
			"mobile-app-shell.js": "/mobile-app-shell.6666666666.js",
			"mobile-chat-conversation.js": "/mobile-chat-conversation.7777777777.js",
			"session-stats.js": "/session-stats.8888888888.js",
			"en-US.js": "/en-US.9999999999.js",
			"zh-CN.js": "/zh-CN.1010101010.js",
			"claude-theme.js": "/claude-theme.1212121212.js",
			"grove-theme.js": "/grove-theme.1313131313.js",
		},
		sides: {
			nsh_part_overlays: {
				url: "/nsh-overlays.aaaaaaaaaa.wasm",
				needs: ["nsh_shared_mo"],
				onDemand: true,
			},
			nsh_part_menu: {
				url: "/nsh-menu.bbbbbbbbbb.wasm",
				needs: ["nsh_shared_mo"],
				onDemand: true,
			},
			nsh_shared_mo: {
				url: "/nsh-menu~overlays.cccccccccc.wasm",
				needs: [],
				onDemand: true,
			},
			nsh_part_text_view: {
				url: "/nsh-text-view.dddddddddd.wasm",
				needs: [],
				onDemand: true,
			},
		},
		chunkSides: {
			"mobile-app-shell.js": ["nsh_part_overlays", "nsh_part_menu"],
			"mobile-chat-conversation.js": ["nsh_part_text_view"],
		},
	};

	const indexHtml = `<!doctype html>
<html>
<head>
<link rel="modulepreload" href="/nsh.2222222222.js">
<script type="application/json" id="nsh-fetch">["/nsh.1111111111.wasm","/app.3333333333.js"]</script>
<script src="/nsh-prefetch.0000000000.js"></script>
</head>
<body>
<div id="app"></div>
<script type="application/json" id="nsh-app">${JSON.stringify(appJson)}</script>
</body>
</html>`;
	fs.writeFileSync(path.join(dir, "index.html"), indexHtml, "utf8");
	return dir;
}

describe("optimizeWebBundle", () => {
	it("prefetches only mobile-app-shell side WASMs in dependency order, adds modulepreloads, boot assets, sw.js, and sidecars", () => {
		const dir = makeTempBundle();
		try {
			const result = optimizeWebBundle({ sourceDir: dir, dev: false });
			const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");

			// Side WASM prefetch: leaf dependency first, excludes deferred TextView WASM.
			const fetchList = JSON.parse(
				html.match(/id="nsh-fetch">([^<]+)</)?.[1] ?? "[]",
			);
			assert.deepEqual(fetchList, [
				"/nsh.1111111111.wasm",
				"/app.3333333333.js",
				"/nsh-menu~overlays.cccccccccc.wasm",
				"/nsh-overlays.aaaaaaaaaa.wasm",
				"/nsh-menu.bbbbbbbbbb.wasm",
			]);
			assert.ok(!fetchList.includes("/nsh-text-view.dddddddddd.wasm"));

			// Parallel modulepreload and bootstrap.js preload hints.
			assert.ok(
				html.includes(
					'<link rel="modulepreload" href="/browser.abcdef1234/runtime.js">',
				),
			);
			assert.ok(
				html.includes(
					'<link rel="modulepreload" href="/mobile-app-shell.6666666666.js">',
				),
			);
			assert.ok(
				html.includes(
					'<link rel="modulepreload" href="/session-stats.8888888888.js">',
				),
			);
			assert.ok(
				html.includes(
					'<link rel="preload" as="script" href="/browser.abcdef1234/bootstrap.js" crossorigin="anonymous">',
				),
			);
			assert.ok(!html.includes('mobile-chat-conversation.7777777777.js" rel'));
			assert.ok(
				!html.includes(
					'<link rel="modulepreload" href="/en-US.9999999999.js">',
				),
			);
			assert.ok(
				!html.includes(
					'<link rel="modulepreload" href="/zh-CN.1010101010.js">',
				),
			);

			// Boot chunks manifest exposes locale and non-default theme URLs for T=0 selective preload.
			const bootChunks = JSON.parse(
				html.match(/id="pilo-boot-chunks">([^<]+)</)?.[1] ?? "{}",
			);
			assert.deepEqual(bootChunks, {
				locales: {
					"en-US": "/en-US.9999999999.js",
					"zh-CN": "/zh-CN.1010101010.js",
				},
				themes: {
					claude: "/claude-theme.1212121212.js",
					grove: "/grove-theme.1313131313.js",
				},
			});

			// Fingerprinted boot assets & precompressed sidecars.
			assert.match(result.bootJsName, /^pilo-boot\.[0-9a-f]{10}\.js$/);
			assert.match(result.bootCssName, /^pilo-boot\.[0-9a-f]{10}\.css$/);
			for (const file of [
				"index.html",
				result.bootJsName,
				result.bootCssName,
			]) {
				const raw = fs.readFileSync(path.join(dir, file));
				const br = fs.readFileSync(path.join(dir, `${file}.br`));
				const gz = fs.readFileSync(path.join(dir, `${file}.gz`));
				assert.deepEqual(zlib.brotliDecompressSync(br), raw);
				assert.deepEqual(zlib.gunzipSync(gz), raw);
			}

			// Prod Service Worker stamped with build hash.
			assert.ok(html.includes('<meta name="pilo-sw" content="/sw.js">'));
			const sw = fs.readFileSync(path.join(dir, "sw.js"), "utf8");
			assert.ok(!sw.includes("__PILO_BUILD_ID__"));
			assert.match(sw, /const BUILD_ID = "[0-9a-f]{12}";/);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	it("disables Service Worker and sidecars in dev mode", () => {
		const dir = makeTempBundle();
		try {
			optimizeWebBundle({ sourceDir: dir, dev: true });
			const html = fs.readFileSync(path.join(dir, "index.html"), "utf8");
			assert.ok(html.includes('<meta name="pilo-sw" content="unregister">'));
			assert.equal(fs.existsSync(path.join(dir, "sw.js")), false);
			assert.equal(fs.existsSync(path.join(dir, "index.html.br")), false);
			assert.equal(fs.existsSync(path.join(dir, "index.html.gz")), false);
		} finally {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("pilo-web-boot.js", () => {
	const bootScript = fs.readFileSync(
		path.resolve("scripts/pilo-web-boot.js"),
		"utf8",
	);

	function runBootSandbox({
		pathname = "/",
		storage = {},
		language = "zh-CN",
		bootChunks = null,
	} = {}) {
		const store = new Map(Object.entries(storage));
		const cssProps = new Map();
		const createdSockets = [];
		const fetchCalls = [];
		const appendedHeadLinks = [];
		let appendedShell = null;
		let bootInput = null;

		const fakeTextarea = {
			value: "",
			selectionStart: 0,
			selectionEnd: 0,
			style: {},
			scrollHeight: 44,
			addEventListener() {},
		};
		const docEl = {
			dataset: {},
			style: {
				colorScheme: "",
				backgroundColor: "",
				setProperty(k, v) {
					cssProps.set(k, v);
				},
			},
		};

		class FakeWS {
			constructor(url, protocols) {
				this.url = url;
				this.protocols = protocols;
				this.readyState = 1;
				this.listeners = new Map();
				this.sent = [];
				this.closed = false;
				createdSockets.push(this);
			}
			addEventListener(type, fn) {
				if (!this.listeners.has(type)) this.listeners.set(type, new Set());
				this.listeners.get(type).add(fn);
			}
			removeEventListener(type, fn) {
				this.listeners.get(type)?.delete(fn);
			}
			send(data) {
				this.sent.push(data);
			}
			close() {
				this.closed = true;
				this.readyState = 3;
			}
			emit(type, event) {
				for (const fn of this.listeners.get(type) ?? []) fn(event);
			}
		}

		const windowObj = {
			isSecureContext: false,
			localStorage: {
				getItem: (k) => (store.has(k) ? store.get(k) : null),
				setItem: (k, v) => store.set(k, String(v)),
			},
			matchMedia: () => ({ matches: true }),
			addEventListener() {},
		};
		const documentObj = {
			documentElement: docEl,
			head: {
				querySelectorAll: () => [],
				appendChild(el) {
					appendedHeadLinks.push({ rel: el.rel, href: el.href });
				},
			},
			body: {
				appendChild(el) {
					appendedShell = el;
					bootInput = fakeTextarea;
				},
			},
			querySelector: () => null,
			getElementById: (id) =>
				id === "pilo-boot-chunks" && bootChunks
					? { textContent: JSON.stringify(bootChunks) }
					: null,
			createElement(tag) {
				if (tag === "link") return { rel: "", href: "" };
				return {
					id: "",
					innerHTML: "",
					classList: { add() {} },
					querySelector: () => fakeTextarea,
					remove() {
						appendedShell = null;
					},
				};
			},
			addEventListener() {},
		};

		const context = vm.createContext({
			window: windowObj,
			document: documentObj,
			location: {
				protocol: "http:",
				host: "192.168.1.5:47653",
				origin: "http://192.168.1.5:47653",
				pathname,
				search: "",
				hash: "",
			},
			navigator: { language },
			WebSocket: FakeWS,
			fetch: (url, init) => {
				fetchCalls.push({ url, init });
				return Promise.resolve({
					ok: true,
					status: 200,
					json: () => Promise.resolve({ ok: true, result: { projects: [] } }),
				});
			},
			MutationObserver: class {
				observe() {}
				disconnect() {}
			},
			setTimeout: () => 1,
			clearTimeout() {},
		});

		vm.runInContext(bootScript, context);
		return {
			handle: windowObj.piloEarlyBoot,
			docEl,
			cssProps,
			createdSockets,
			fetchCalls,
			appendedHeadLinks,
			fakeTextarea,
			hasShell: () => appendedShell !== null,
			bootInput: () => bootInput,
		};
	}

	it("opens early WS with persisted host cursor, fires host.bootstrap on hello, and transfers draft text", async () => {
		const env = runBootSandbox({
			storage: {
				"pilo.remote.device-token.v1": "tok-abc",
				"pilo.nsh.remote.host-id.v1": "host-1",
				"pilo.nsh.remote.sequence.v1@host-1": "42",
				"pilo.web.color-scheme.v1": "dark",
				"pilo.web.boot-palette.v1": JSON.stringify({
					dark: { bg: "#151515", fg: "#eeeeee" },
				}),
			},
		});

		assert.equal(env.docEl.dataset.piloBoot, "active");
		assert.equal(env.cssProps.get("--pilo-boot-bg"), "#151515");
		assert.equal(env.hasShell(), true);
		assert.equal(env.createdSockets.length, 1);
		assert.equal(
			env.createdSockets[0].url,
			"ws://192.168.1.5:47653/api/v2/events?after=42",
		);
		assert.deepEqual(Array.from(env.createdSockets[0].protocols), [
			"pilo",
			"pilo-token.tok-abc",
		]);

		// Simulate hello arriving while WASM is still compiling.
		env.createdSockets[0].emit("message", {
			data: JSON.stringify({
				type: "hello",
				hostId: "host-1",
				protocolVersion: "2.0",
				latestSequence: 42,
				capabilities: { methods: ["host.bootstrap"] },
			}),
		});
		assert.equal(env.fetchCalls.length, 1);
		assert.equal(
			env.fetchCalls[0].url,
			"http://192.168.1.5:47653/api/v2/call/host.bootstrap",
		);

		// Adopt socket and bootstrap response cleanly.
		const adopted = env.handle.adoptSocket(
			"ws://192.168.1.5:47653/api/v2/events?after=42",
			["pilo", "pilo-token.tok-abc"],
		);
		assert.ok(adopted);
		assert.equal(adopted.takeMessages().length, 1);
		assert.equal(
			env.handle.adoptSocket("ws://192.168.1.5:47653/api/v2/events?after=42", [
				"pilo",
				"pilo-token.tok-abc",
			]),
			null,
		);

		const bootPromise = env.handle.takeBootstrap(
			"http://192.168.1.5:47653/api/v2/call/host.bootstrap",
			"tok-abc",
			JSON.stringify({ includePreferences: true, includeUiState: true }),
		);
		assert.ok(bootPromise);
		assert.equal((await bootPromise).status, 200);

		// User typed before WASM mounted -> draft transfers once and clears.
		env.fakeTextarea.value = "hello before wasm";
		env.fakeTextarea.selectionStart = 17;
		env.fakeTextarea.selectionEnd = 17;
		assert.deepEqual(
			{ ...env.handle.consumeDraft() },
			{
				text: "hello before wasm",
				selectionStart: 17,
				selectionEnd: 17,
			},
		);
		assert.equal(env.handle.consumeDraft(), null);

		env.handle.dismissShell();
		assert.equal(env.docEl.dataset.piloBoot, undefined);
	});

	it("does not open early WS or mount instant shell on /pair", () => {
		const env = runBootSandbox({
			pathname: "/pair",
			storage: { "pilo.remote.device-token.v1": "tok-abc" },
		});
		assert.equal(env.createdSockets.length, 0);
		assert.equal(env.hasShell(), false);
		assert.equal(env.docEl.dataset.piloBoot, undefined);
	});

	it("preloads only the active locale chunk and non-default startup theme chunk at T=0", () => {
		const bootChunks = {
			locales: {
				"en-US": "/en-US.1111111111.js",
				"zh-CN": "/zh-CN.2222222222.js",
			},
			themes: {
				claude: "/claude-theme.3333333333.js",
				grove: "/grove-theme.4444444444.js",
			},
		};
		const zhClaude = runBootSandbox({
			language: "en-US",
			bootChunks,
			storage: {
				"pilo.web.locale.v1": "zh-CN",
				"pilo.startupTheme": JSON.stringify({
					theme: "dark",
					themeFamily: "claude",
				}),
			},
		});
		assert.deepEqual(zhClaude.appendedHeadLinks, [
			{ rel: "modulepreload", href: "/zh-CN.2222222222.js" },
			{ rel: "modulepreload", href: "/claude-theme.3333333333.js" },
		]);

		const enLody = runBootSandbox({
			language: "en-US",
			bootChunks,
			storage: {
				"pilo.startupTheme": JSON.stringify({
					theme: "light",
					themeFamily: "lody",
				}),
			},
		});
		assert.deepEqual(enLody.appendedHeadLinks, [
			{ rel: "modulepreload", href: "/en-US.1111111111.js" },
		]);
	});
});
