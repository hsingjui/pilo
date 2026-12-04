import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import type { PairingStorage, RemotePairingInfo } from "@shared/remote-pairing";
import { initializeI18n } from "../../app/shell/i18n.ts";
import { RemotePairingPage } from "../../web/src/pairing/RemotePairingPage.tsx";
import { RemotePairingError } from "../../web/src/remote/browser.ts";

const VALID_SECRET = "A".repeat(43);

function createMemoryStorage(): PairingStorage {
	const store = new Map<string, string>();
	return {
		getItem: (key) => store.get(key) ?? null,
		setItem: (key, value) => {
			store.set(key, value);
		},
		removeItem: (key) => {
			store.delete(key);
		},
	};
}

function deterministicBytes(size: number): Uint8Array {
	const bytes = new Uint8Array(size);
	for (let i = 0; i < size; i += 1) bytes[i] = i + 1;
	return bytes;
}

async function flushAsync(turns = 6): Promise<void> {
	if (turns <= 0) return;
	await new Promise((resolve) => setTimeout(resolve, 0));
	return flushAsync(turns - 1);
}

async function withDom(
	fn: (env: {
		container: HTMLElement;
		root: ReturnType<typeof createRoot>;
		document: Document;
		window: Window & typeof globalThis;
	}) => Promise<void>,
): Promise<void> {
	const dom = new JSDOM(
		"<!doctype html><html><body><div id='root'></div></body></html>",
		{ url: "https://mac.local/pair" },
	);
	const prevWindow = globalThis.window;
	const prevDocument = globalThis.document;
	const prevAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean })
		.IS_REACT_ACT_ENVIRONMENT;

	Object.assign(globalThis, {
		window: dom.window,
		document: dom.window.document,
		IS_REACT_ACT_ENVIRONMENT: true,
	});

	initializeI18n("en-US");
	const container = dom.window.document.getElementById("root")!;
	const root = createRoot(container);

	try {
		await fn({
			container,
			root,
			document: dom.window.document,
			window: dom.window as unknown as Window & typeof globalThis,
		});
	} finally {
		await act(async () => {
			root.unmount();
		});
		Object.assign(globalThis, {
			window: prevWindow,
			document: prevDocument,
			IS_REACT_ACT_ENVIRONMENT: prevAct,
		});
		dom.window.close();
	}
}

test("single-address pairing scrubs URL, exchanges token, saves it, and calls onPaired", async () => {
	await withDom(async ({ root }) => {
		const storage = createMemoryStorage();
		const replacedUrls: string[] = [];
		const savedTokens: string[] = [];
		const pairedTokens: string[] = [];

		const info: RemotePairingInfo = {
			expiresAtMs: Date.now() + 60_000,
			remainingUses: 1,
			addresses: [
				{
					id: "lan-1",
					baseUrl: "https://mac.local",
					name: "LAN",
					issued: false,
				},
			],
		};

		await act(async () => {
			root.render(
				React.createElement(RemotePairingPage, {
					onPaired: (tok) => pairedTokens.push(tok),
					overrides: {
						url: `https://mac.local/pair#pair=${VALID_SECRET}`,
						origin: "https://mac.local",
						storage,
						randomBytes: deterministicBytes,
						replaceUrl: (url) => replacedUrls.push(url),
						getPairingInfo: async (secret) => {
							assert.equal(secret, VALID_SECRET);
							return info;
						},
						pair: async (secret, addressId, requestId) => {
							assert.equal(secret, VALID_SECRET);
							assert.equal(addressId, "lan-1");
							assert.ok(requestId.length > 0);
							return { token: "tok-abc", expiresAtMs: Date.now() + 3600_000 };
						},
						loadToken: async () => null,
						saveToken: async (tok) => {
							savedTokens.push(tok);
						},
						verifyToken: async () => undefined,
					},
				}),
			);
			await flushAsync();
		});

		assert.equal(replacedUrls[0], "https://mac.local/pair");
		assert.deepEqual(savedTokens, ["tok-abc"]);
		assert.deepEqual(pairedTokens, ["tok-abc"]);
	});
});

test("multi-address pairing renders address list, marks issued address, and opens workspace on click", async () => {
	await withDom(async ({ container, root }) => {
		const storage = createMemoryStorage();
		const navigated: string[] = [];
		let openAppCount = 0;

		const info: RemotePairingInfo = {
			expiresAtMs: Date.now() + 60_000,
			remainingUses: 2,
			addresses: [
				{
					id: "ts-1",
					baseUrl: "https://mac.tailnet.ts.net",
					name: "Tailscale",
					issued: false,
				},
				{
					id: "lan-1",
					baseUrl: "http://192.168.1.5:47653",
					name: "LAN",
					issued: false,
				},
			],
		};

		await act(async () => {
			root.render(
				React.createElement(RemotePairingPage, {
					onOpenApp: () => {
						openAppCount += 1;
					},
					overrides: {
						url: `http://192.168.1.5:47653/pair#pair=${VALID_SECRET}`,
						origin: "http://192.168.1.5:47653",
						storage,
						randomBytes: deterministicBytes,
						replaceUrl: () => undefined,
						navigate: (url) => navigated.push(url),
						getPairingInfo: async () => info,
						pair: async () => ({
							token: "tok-lan",
							expiresAtMs: Date.now() + 3600_000,
						}),
						loadToken: async () => null,
						saveToken: async () => undefined,
						verifyToken: async () => undefined,
					},
				}),
			);
			await flushAsync();
		});

		assert.ok(
			container.querySelector('[data-testid="remote-pairing-complete"]'),
		);
		assert.ok(
			container.querySelector('[data-testid="remote-pairing-addresses"]'),
		);

		const tsButton = container.querySelector<HTMLButtonElement>(
			'[data-testid="remote-pairing-address:ts-1"]',
		);
		assert.ok(tsButton);
		await act(async () => {
			tsButton.click();
		});
		assert.equal(navigated.length, 1);
		assert.ok(
			navigated[0]?.startsWith("https://mac.tailnet.ts.net/pair/complete#"),
		);

		const openButton = container.querySelector<HTMLButtonElement>(
			'[data-testid="remote-pairing-open"]',
		);
		assert.ok(openButton);
		await act(async () => {
			openButton.click();
		});
		assert.equal(openAppCount, 1);
	});
});

test("already-paired device scanning an expired link still exposes Open Pilo", async () => {
	await withDom(async ({ container, root }) => {
		const storage = createMemoryStorage();

		await act(async () => {
			root.render(
				React.createElement(RemotePairingPage, {
					overrides: {
						url: `https://mac.local/pair#pair=${VALID_SECRET}`,
						origin: "https://mac.local",
						storage,
						randomBytes: deterministicBytes,
						replaceUrl: () => undefined,
						getPairingInfo: async () => {
							throw new RemotePairingError(401, "expired");
						},
						loadToken: async () => "existing-valid-token",
						verifyToken: async (tok) => {
							assert.equal(tok, "existing-valid-token");
						},
					},
				}),
			);
			await flushAsync();
		});

		const errorEl = container.querySelector(
			'[data-testid="remote-pairing-error"]',
		);
		assert.ok(errorEl);
		assert.equal(errorEl.getAttribute("role"), "alert");
		assert.ok(container.querySelector('[data-testid="remote-pairing-open"]'));
	});
});

test("network failure shows alert and retry button re-runs pairing", async () => {
	await withDom(async ({ container, root }) => {
		const storage = createMemoryStorage();
		let attempts = 0;
		const pairedTokens: string[] = [];

		const info: RemotePairingInfo = {
			expiresAtMs: Date.now() + 60_000,
			remainingUses: 1,
			addresses: [
				{
					id: "lan-1",
					baseUrl: "https://mac.local",
					name: "LAN",
					issued: false,
				},
			],
		};

		await act(async () => {
			root.render(
				React.createElement(RemotePairingPage, {
					onPaired: (tok) => pairedTokens.push(tok),
					overrides: {
						url: `https://mac.local/pair#pair=${VALID_SECRET}`,
						origin: "https://mac.local",
						storage,
						randomBytes: deterministicBytes,
						replaceUrl: () => undefined,
						getPairingInfo: async () => {
							attempts += 1;
							if (attempts === 1) throw new Error("network down");
							return info;
						},
						pair: async () => ({
							token: "tok-after-retry",
							expiresAtMs: Date.now() + 3600_000,
						}),
						loadToken: async () => null,
						saveToken: async () => undefined,
						verifyToken: async () => undefined,
					},
				}),
			);
			await flushAsync();
		});

		assert.ok(container.querySelector('[data-testid="remote-pairing-error"]'));
		const retryButton = container.querySelector<HTMLButtonElement>(
			'[data-testid="remote-pairing-retry"]',
		);
		assert.ok(retryButton);

		await act(async () => {
			retryButton.click();
			await flushAsync();
		});

		assert.equal(attempts, 2);
		assert.deepEqual(pairedTokens, ["tok-after-retry"]);
	});
});

test("expired stored token falls through to pair and target page shows Continue button", async () => {
	await withDom(async ({ container, root }) => {
		const storage = createMemoryStorage();
		const navigated: string[] = [];
		const savedTokens: string[] = [];
		let pairCalls = 0;

		const info: RemotePairingInfo = {
			expiresAtMs: Date.now() + 60_000,
			remainingUses: 2,
			addresses: [
				{
					id: "entry-1",
					baseUrl: "http://192.168.1.5:47653",
					name: "LAN",
					issued: true,
				},
				{
					id: "ts-1",
					baseUrl: "https://mac.tailnet.ts.net",
					name: "Tailscale",
					issued: false,
				},
			],
		};

		await act(async () => {
			root.render(
				React.createElement(RemotePairingPage, {
					overrides: {
						url: `https://mac.tailnet.ts.net/pair/complete#pair=${VALID_SECRET}&address=ts-1&entry=entry-1`,
						origin: "https://mac.tailnet.ts.net",
						storage,
						randomBytes: deterministicBytes,
						replaceUrl: () => undefined,
						navigate: (url) => navigated.push(url),
						getPairingInfo: async () => info,
						loadToken: async () => "stale-token",
						verifyToken: async () => {
							throw new Error("REMOTE_AUTH_EXPIRED");
						},
						pair: async () => {
							pairCalls += 1;
							return {
								token: "fresh-ts-token",
								expiresAtMs: Date.now() + 3600_000,
							};
						},
						saveToken: async (tok) => {
							savedTokens.push(tok);
						},
					},
				}),
			);
			await flushAsync();
		});

		assert.equal(pairCalls, 1);
		assert.deepEqual(savedTokens, ["fresh-ts-token"]);
		assert.ok(
			container.querySelector('[data-testid="remote-pairing-complete"]'),
		);

		const continueBtn = container.querySelector<HTMLButtonElement>(
			'[data-testid="remote-pairing-continue"]',
		);
		assert.ok(continueBtn);
		await act(async () => {
			continueBtn.click();
		});
		assert.equal(navigated[0], "http://192.168.1.5:47653/pair");
	});
});

test("same-tab hashchange on mounted /pair scrubs secret and completes pairing", async () => {
	await withDom(async ({ root, window }) => {
		const storage = createMemoryStorage();
		const replacedUrls: string[] = [];
		const pairedTokens: string[] = [];

		const info: RemotePairingInfo = {
			expiresAtMs: Date.now() + 60_000,
			remainingUses: 1,
			addresses: [
				{
					id: "lan-1",
					baseUrl: "https://mac.local",
					name: "LAN",
					issued: false,
				},
			],
		};

		await act(async () => {
			root.render(
				React.createElement(RemotePairingPage, {
					onPaired: (tok) => pairedTokens.push(tok),
					overrides: {
						origin: "https://mac.local",
						storage,
						randomBytes: deterministicBytes,
						replaceUrl: (url) => {
							replacedUrls.push(url);
							window.history.replaceState(null, "", url);
						},
						getPairingInfo: async () => info,
						pair: async () => ({
							token: "tok-hashchange",
							expiresAtMs: Date.now() + 3600_000,
						}),
						loadToken: async () => null,
						saveToken: async () => undefined,
						verifyToken: async () => undefined,
					},
				}),
			);
			await flushAsync();
		});

		assert.deepEqual(pairedTokens, []);

		await act(async () => {
			window.location.hash = `#pair=${VALID_SECRET}`;
			window.dispatchEvent(new window.HashChangeEvent("hashchange"));
			await flushAsync();
		});

		assert.equal(replacedUrls[0], "https://mac.local/pair");
		assert.deepEqual(pairedTokens, ["tok-hashchange"]);
	});
});
