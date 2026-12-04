const BUILD_ID = "__PILO_BUILD_ID__";
const SHELL_CACHE = `pilo-web-shell-${BUILD_ID}`;
const SHELL_CACHE_PREFIX = "pilo-web-shell-";
const ASSET_CACHE = "pilo-web-assets-v1";
const MAX_CACHED_ASSETS = 120;

function hasContentHash(pathname) {
	return pathname
		.split("/")
		.some((segment) =>
			segment
				.split(".")
				.some((part) => part.length >= 8 && /^[0-9a-f]+$/i.test(part)),
		);
}

function isImmutableAsset(pathname) {
	if (pathname.startsWith("/api/") || pathname.startsWith("/pair")) {
		return false;
	}
	return (
		pathname.startsWith("/assets/") ||
		pathname.startsWith("/icons/") ||
		pathname.startsWith("/browser.") ||
		hasContentHash(pathname)
	);
}

function isAppNavigation(request, url) {
	if (request.mode !== "navigate") return false;
	const p = url.pathname;
	if (p.startsWith("/api/") || p === "/pair" || p.startsWith("/pair/")) {
		return false;
	}
	return !p.split("/").pop().includes(".");
}

async function trimAssetCache(cache) {
	const keys = await cache.keys();
	if (keys.length <= MAX_CACHED_ASSETS) return;
	const excess = keys.length - MAX_CACHED_ASSETS;
	await Promise.all(keys.slice(0, excess).map((key) => cache.delete(key)));
}

self.addEventListener("install", (event) => {
	event.waitUntil(
		caches
			.open(SHELL_CACHE)
			.then((cache) =>
				fetch("/", { cache: "no-cache" }).then((response) => {
					if (response.ok && response.type === "basic") {
						return cache.put("/", response);
					}
				}),
			)
			.catch(() => {})
			.then(() => self.skipWaiting()),
	);
});

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys
						.filter(
							(key) =>
								key.startsWith(SHELL_CACHE_PREFIX) && key !== SHELL_CACHE,
						)
						.map((key) => caches.delete(key)),
				),
			)
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("fetch", (event) => {
	const { request } = event;
	if (request.method !== "GET") return;
	const url = new URL(request.url);
	if (url.origin !== self.location.origin) return;
	if (url.pathname.startsWith("/api/") || url.pathname === "/sw.js") return;

	if (isImmutableAsset(url.pathname)) {
		event.respondWith(
			caches.open(ASSET_CACHE).then((cache) =>
				cache.match(request).then((cached) => {
					if (cached) return cached;
					return fetch(request).then((response) => {
						if (response.ok && response.type === "basic") {
							cache
								.put(request, response.clone())
								.then(() => trimAssetCache(cache))
								.catch(() => {});
						}
						return response;
					});
				}),
			),
		);
		return;
	}

	if (isAppNavigation(request, url)) {
		event.respondWith(
			fetch("/", { cache: "no-cache" })
				.then((response) => {
					if (response.ok && response.type === "basic") {
						const copy = response.clone();
						event.waitUntil(
							caches
								.open(SHELL_CACHE)
								.then((cache) => cache.put("/", copy))
								.catch(() => {}),
						);
					}
					return response;
				})
				.catch(async (error) => {
					const cache = await caches.open(SHELL_CACHE);
					const cached = await cache.match("/");
					if (cached) return cached;
					throw error;
				}),
		);
	}
});
