(() => {
	const TOKEN_KEY = "pilo.remote.device-token.v1";
	const HOST_ID_KEY = "pilo.nsh.remote.host-id.v1";
	const SEQUENCE_KEY = "pilo.nsh.remote.sequence.v1";
	const COLOR_SCHEME_KEY = "pilo.web.color-scheme.v1";
	const BOOT_PALETTE_KEY = "pilo.web.boot-palette.v1";
	const LOCALE_KEY = "pilo.web.locale.v1";
	const STARTUP_THEME_KEY = "pilo.startupTheme";
	const WS_OPEN = 1;
	const MAX_EARLY_MESSAGES = 512;
	const EARLY_SOCKET_IDLE_MS = 20_000;
	const BOOT_SHELL_SAFETY_MS = 15_000;

	function readStorage(key) {
		try {
			return window.localStorage ? window.localStorage.getItem(key) : null;
		} catch {
			return null;
		}
	}

	function resolveScheme() {
		const saved = readStorage(COLOR_SCHEME_KEY);
		if (saved === "dark") return { pref: "dark", dark: true };
		if (saved === "light") return { pref: "light", dark: false };
		const dark = Boolean(
			window.matchMedia &&
			window.matchMedia("(prefers-color-scheme: dark)").matches,
		);
		return { pref: "system", dark };
	}

	function applyBootPalette() {
		const { pref, dark } = resolveScheme();
		const root = document.documentElement;
		root.dataset.piloScheme = dark ? "dark" : "light";
		const colorScheme =
			pref === "dark" ? "dark" : pref === "light" ? "only light" : "light dark";
		root.style.colorScheme = colorScheme;

		let palette = null;
		const raw = readStorage(BOOT_PALETTE_KEY);
		if (raw) {
			try {
				const parsed = JSON.parse(raw);
				const candidate = parsed && parsed[dark ? "dark" : "light"];
				if (candidate && typeof candidate === "object") {
					palette = candidate;
				}
			} catch {
				palette = null;
			}
		}

		const bg =
			palette && typeof palette.bg === "string"
				? palette.bg
				: dark
					? "#101010"
					: "#ffffff";
		root.style.setProperty("--pilo-boot-bg", bg);
		root.style.backgroundColor = bg;
		if (palette) {
			for (const name of [
				"fg",
				"muted",
				"composer-bg",
				"composer-border",
				"composer-radius",
				"skeleton",
				"skeleton-strong",
			]) {
				const value = palette[name];
				if (typeof value === "string") {
					root.style.setProperty(`--pilo-boot-${name}`, value);
				}
			}
		}
		const metas = document.head
			? document.head.querySelectorAll('meta[name="theme-color"]')
			: [];
		for (let i = 0; i < metas.length; i += 1) {
			metas[i].setAttribute("content", bg);
		}
	}

	function isPairingOrTokenUrl() {
		const pathname = location.pathname || "/";
		if (pathname === "/pair" || pathname.startsWith("/pair/")) return true;
		const queryAndHash = `${location.search || ""}&${location.hash || ""}`;
		return /(?:[?&#])(pair|token)=/i.test(queryAndHash);
	}

	function readSavedCursor(hostId) {
		if (!hostId) return 0;
		const scoped = readStorage(`${SEQUENCE_KEY}@${hostId}`);
		const raw =
			scoped !== null
				? scoped
				: hostId === "local"
					? readStorage(SEQUENCE_KEY)
					: null;
		const num = Number(raw);
		return Number.isSafeInteger(num) && num > 0 ? num : 0;
	}

	function manageServiceWorker() {
		if (!("serviceWorker" in navigator)) return;
		const meta = document.querySelector('meta[name="pilo-sw"]');
		const target = meta ? meta.getAttribute("content") : null;
		if (!target) return;
		if (target === "unregister") {
			navigator.serviceWorker
				.getRegistrations()
				.then((regs) => {
					for (const reg of regs) reg.unregister().catch(() => {});
				})
				.catch(() => {});
			return;
		}
		if (!window.isSecureContext) return;
		window.addEventListener(
			"load",
			() => {
				navigator.serviceWorker
					.register(target, { scope: "/" })
					.catch(() => {});
			},
			{ once: true },
		);
	}

	function resolveLocale() {
		const saved = readStorage(LOCALE_KEY);
		if (saved === "zh-CN" || saved === "en-US") return saved;
		return (navigator.language || "").toLowerCase().startsWith("zh")
			? "zh-CN"
			: "en-US";
	}

	function resolveStartupThemeFamily() {
		const raw = readStorage(STARTUP_THEME_KEY);
		if (!raw) return null;
		try {
			const parsed = JSON.parse(raw);
			return parsed && typeof parsed.themeFamily === "string"
				? parsed.themeFamily
				: null;
		} catch {
			return null;
		}
	}

	function appendModulePreload(href) {
		if (!document.head || typeof href !== "string" || !href) return;
		const link = document.createElement("link");
		link.rel = "modulepreload";
		link.href = href;
		document.head.appendChild(link);
	}

	function preloadUserChunks() {
		if (!document.head) return;
		const el = document.getElementById("pilo-boot-chunks");
		if (!el || !el.textContent) return;
		let manifest;
		try {
			manifest = JSON.parse(el.textContent);
		} catch {
			return;
		}
		if (!manifest || typeof manifest !== "object") return;
		const locale = resolveLocale();
		if (manifest.locales && typeof manifest.locales === "object") {
			appendModulePreload(manifest.locales[locale]);
		}
		const themeFamily = resolveStartupThemeFamily();
		if (themeFamily && manifest.themes && typeof manifest.themes === "object") {
			appendModulePreload(manifest.themes[themeFamily]);
		}
	}

	applyBootPalette();
	preloadUserChunks();
	manageServiceWorker();

	const token = isPairingOrTokenUrl()
		? null
		: (readStorage(TOKEN_KEY) || "").trim() || null;

	let earlySocket = null;
	let shellEl = null;
	let inputEl = null;
	let dismissed = false;
	let draftConsumed = false;

	function startEarlyNetwork(authToken) {
		if (typeof WebSocket !== "function") return;
		const savedHostId = (readStorage(HOST_ID_KEY) || "").trim() || null;
		const after = readSavedCursor(savedHostId);
		const wsProtocol = location.protocol === "https:" ? "wss:" : "ws:";
		const wsUrl = `${wsProtocol}//${location.host}/api/v2/events?after=${after}`;
		const protocols = ["pilo", `pilo-token.${authToken}`];

		let ws;
		try {
			ws = new WebSocket(wsUrl, protocols);
		} catch {
			return;
		}

		const messages = [];
		let closed = false;
		let adopted = false;
		let firstMessageSeen = false;
		let liveOnMessage = null;
		let liveOnClose = null;
		let earlyBootstrap = null;
		const isOpen = () => !closed && ws.readyState === WS_OPEN;

		const cleanupEarly = () => {
			if (!adopted && !closed) {
				closed = true;
				try {
					ws.close();
				} catch {
					// Ignore close errors.
				}
			}
		};

		const idleTimer = setTimeout(cleanupEarly, EARLY_SOCKET_IDLE_MS);
		window.addEventListener("pagehide", cleanupEarly, { once: true });

		const onMessage = (event) => {
			if (adopted) {
				if (liveOnMessage) liveOnMessage({ data: event.data });
				return;
			}
			if (messages.length >= MAX_EARLY_MESSAGES) {
				clearTimeout(idleTimer);
				cleanupEarly();
				return;
			}
			messages.push(event.data);

			if (!firstMessageSeen) {
				firstMessageSeen = true;
				try {
					const parsed = JSON.parse(String(event.data));
					if (
						parsed &&
						parsed.type === "hello" &&
						typeof parsed.protocolVersion === "string" &&
						parsed.protocolVersion.trim().startsWith("2.") &&
						parsed.capabilities &&
						Array.isArray(parsed.capabilities.methods) &&
						parsed.capabilities.methods.includes("host.bootstrap")
					) {
						const incomingHostId =
							typeof parsed.hostId === "string" && parsed.hostId.length > 0
								? parsed.hostId
								: savedHostId;
						const expectedCursor = readSavedCursor(incomingHostId);
						if (expectedCursor === after) {
							const bootstrapUrl = `${location.origin}/api/v2/call/host.bootstrap`;
							const bootstrapBody = JSON.stringify({
								includePreferences: true,
								includeUiState: true,
							});
							const promise = fetch(bootstrapUrl, {
								method: "POST",
								headers: {
									authorization: `Bearer ${authToken}`,
									"content-type": "application/json",
								},
								body: bootstrapBody,
								cache: "no-store",
							}).then((response) => {
								// A reconnect must not use the previous socket's snapshot.
								if (!isOpen()) throw new Error("Early WebSocket closed");
								return response;
							});
							promise.catch(() => {});
							earlyBootstrap = {
								url: bootstrapUrl,
								body: bootstrapBody,
								promise,
								used: false,
							};
						}
					}
				} catch {
					// Ignore malformed early frames; HttpTransport handles protocol errors.
				}
			}
		};

		const onClose = (event) => {
			closed = true;
			clearTimeout(idleTimer);
			if (adopted && liveOnClose) liveOnClose(event);
		};

		ws.addEventListener("message", onMessage);
		ws.addEventListener("close", onClose);

		earlySocket = {
			url: wsUrl,
			protocols,
			adopt() {
				if (adopted || closed || ws.readyState > WS_OPEN) return null;
				adopted = true;
				clearTimeout(idleTimer);
				return {
					url: wsUrl,
					protocols,
					get readyState() {
						return ws.readyState;
					},
					get closed() {
						return closed;
					},
					takeMessages() {
						return messages.splice(0);
					},
					attach(onMsg, onCls) {
						liveOnMessage = onMsg;
						liveOnClose = onCls;
						return () => {
							if (liveOnMessage === onMsg) liveOnMessage = null;
							if (liveOnClose === onCls) liveOnClose = null;
						};
					},
					send(data) {
						ws.send(data);
					},
					close(code, reason) {
						closed = true;
						ws.removeEventListener("message", onMessage);
						ws.removeEventListener("close", onClose);
						liveOnMessage = null;
						liveOnClose = null;
						ws.close(code, reason);
					},
				};
			},
			takeBootstrap(url, requestToken, body) {
				if (
					!adopted ||
					!isOpen() ||
					!earlyBootstrap ||
					earlyBootstrap.used ||
					earlyBootstrap.url !== url ||
					authToken !== requestToken ||
					earlyBootstrap.body !== body
				) {
					return null;
				}
				earlyBootstrap.used = true;
				return earlyBootstrap.promise;
			},
		};
	}

	function dismissShell() {
		if (dismissed) return;
		dismissed = true;
		delete document.documentElement.dataset.piloBoot;
		if (!shellEl) return;
		const el = shellEl;
		shellEl = null;
		el.classList.add("pilo-boot-leaving");
		setTimeout(() => {
			el.remove();
		}, 150);
	}

	function mountInstantShell() {
		if (dismissed || !document.body) return;
		const isZh = resolveLocale() === "zh-CN";
		const inputLabel = isZh ? "输入消息" : "Message Pilo";
		const title = isZh
			? "今天要做点什么？"
			: "What would you like to work on today?";

		// Mirror MobileAppShell's loading header, SessionLanding and MobileComposerSkeleton.
		const shell = document.createElement("div");
		shell.id = "pilo-boot-shell";
		shell.innerHTML = `
			<div class="pilo-boot-header" aria-hidden="true">
				<svg viewBox="0 0 24 24"><path d="M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM9 3v18"/></svg>
				<div class="pilo-boot-header-actions">
					<svg viewBox="0 0 24 24"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>
					<svg viewBox="0 0 24 24"><path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7M18.375 2.625a1 1 0 0 1 3 3l-9.013 9.014a2 2 0 0 1-.853.505l-2.873.84a.5.5 0 0 1-.62-.62l.84-2.873a2 2 0 0 1 .506-.852z"/></svg>
					<svg viewBox="0 0 24 24"><path d="M14 3h2m0 16h-2M2 12v-2m0 6v5.286a.71.71 0 0 0 1.212.502l1.149-1.149M20 19a2 2 0 0 0 2-2v-1m0-6v2m0-6V5a2 2 0 0 0-2-2M4 3a2 2 0 0 0-2 2v1m6 13h2M8 3h2"/></svg>
				</div>
			</div>
			<div class="pilo-boot-center" aria-hidden="true">
				<svg class="pilo-boot-logo" width="64" height="64" viewBox="0 0 800 800" fill="currentColor" fill-rule="evenodd">
					<path d="M165.29 165.29H517.36V400H400V517.36H282.65V634.72H165.29ZM282.65 282.65V400H400V282.65ZM517.36 400H634.72V634.72H517.36Z"/>
				</svg>
				<div class="pilo-boot-title"><span>${title}</span><div class="pilo-boot-placeholder"></div></div>
				<div class="pilo-boot-project">
					<span class="pilo-boot-placeholder"></span><span class="pilo-boot-placeholder"></span><span class="pilo-boot-placeholder"></span>
				</div>
			</div>
			<div class="pilo-boot-composer-wrap pilo-boot-column">
				<div class="pilo-boot-composer">
					<div class="pilo-boot-field">
						<textarea id="pilo-boot-input" rows="2" placeholder=" " aria-label="${inputLabel}"></textarea>
						<span class="pilo-boot-placeholder" aria-hidden="true"></span>
					</div>
					<div class="pilo-boot-composer-footer" aria-hidden="true">
						<div class="pilo-boot-attach"><span class="pilo-boot-placeholder"></span></div>
						<div class="pilo-boot-model"><span class="pilo-boot-placeholder"></span><span class="pilo-boot-placeholder"></span></div>
						<div class="pilo-boot-mode"><span class="pilo-boot-placeholder"></span><span class="pilo-boot-placeholder"></span></div>
						<div class="pilo-boot-send"><span class="pilo-boot-placeholder"></span></div>
					</div>
				</div>
			</div>`;

		document.body.appendChild(shell);
		shellEl = shell;
		inputEl = shell.querySelector("#pilo-boot-input");
		if (inputEl) {
			inputEl.addEventListener("input", () => {
				inputEl.style.height = "auto";
				inputEl.style.height = `${Math.min(140, Math.max(48, inputEl.scrollHeight))}px`;
			});
		}

		const statusEl = document.getElementById("status");
		if (statusEl) {
			if (statusEl.classList.contains("failed")) {
				dismissShell();
				return;
			}
			const observer = new MutationObserver(() => {
				if (statusEl.classList.contains("failed")) {
					observer.disconnect();
					dismissShell();
				}
			});
			observer.observe(statusEl, {
				attributes: true,
				attributeFilter: ["class"],
			});
		}

		setTimeout(() => {
			if (dismissed) return;
			const appEl = document.getElementById("app");
			if (appEl && appEl.childElementCount > 0) {
				dismissShell();
			}
		}, BOOT_SHELL_SAFETY_MS);
	}

	if (token) {
		document.documentElement.dataset.piloBoot = "active";
		startEarlyNetwork(token);
		if (document.body) {
			mountInstantShell();
		} else {
			document.addEventListener("DOMContentLoaded", mountInstantShell, {
				once: true,
			});
		}
	}

	window.piloEarlyBoot = {
		adoptSocket(url, protocols) {
			if (!earlySocket) return null;
			if (earlySocket.url !== url) return null;
			const expected = earlySocket.protocols;
			if (
				!Array.isArray(protocols) ||
				protocols.length !== expected.length ||
				!expected.every((value, index) => protocols[index] === value)
			) {
				return null;
			}
			return earlySocket.adopt();
		},
		takeBootstrap(url, authToken, body) {
			return earlySocket?.takeBootstrap(url, authToken, body) ?? null;
		},
		consumeDraft() {
			if (draftConsumed || !inputEl) return null;
			draftConsumed = true;
			const text = inputEl.value;
			if (!text) return null;
			const draft = {
				text,
				selectionStart:
					typeof inputEl.selectionStart === "number"
						? inputEl.selectionStart
						: null,
				selectionEnd:
					typeof inputEl.selectionEnd === "number"
						? inputEl.selectionEnd
						: null,
			};
			inputEl.value = "";
			return draft;
		},
		dismissShell,
	};
})();
