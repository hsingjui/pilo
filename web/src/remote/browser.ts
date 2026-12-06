import { describeDevice } from "@shared/device-name";
import {
	parseRemotePairResponse,
	parseRemotePairingInfo,
	type PairingStorage,
	type RemotePairingInfo,
} from "@shared/remote-pairing";

export const REMOTE_TOKEN_KEY = "pilo.remote.device-token.v1";

export class RemotePairingError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "RemotePairingError";
		this.status = status;
	}
}

function parseHttpUrl(value: string | null | undefined): URL | undefined {
	if (!value) return undefined;
	try {
		const parsed = new URL(value);
		if (parsed.protocol === "http:" || parsed.protocol === "https:") {
			return parsed;
		}
	} catch {
		// Ignore invalid addresses.
	}
	return undefined;
}

function currentUrl(): URL {
	return (
		parseHttpUrl(
			typeof window !== "undefined" ? window.location?.href : undefined,
		) ?? new URL("http://127.0.0.1:47653/")
	);
}

export function resolveCurrentPageUrl(): string {
	return currentUrl().href;
}

export function resolvePageOrigin(): string {
	return currentUrl().origin;
}

export function replaceHistoryUrl(url: string): void {
	try {
		if (typeof window !== "undefined" && window.history?.replaceState) {
			window.history.replaceState(null, "", url);
		}
	} catch {
		// Ignore restricted history mutations.
	}
}

export function navigateToUrl(
	url: string,
	options?: { replace?: boolean },
): void {
	if (typeof window === "undefined" || !window.location) return;
	if (options?.replace && typeof window.location.replace === "function") {
		window.location.replace(url);
		return;
	}
	if (typeof window.location.assign === "function") {
		window.location.assign(url);
	}
}

export function browserSessionStorage(): PairingStorage | undefined {
	try {
		return typeof window !== "undefined" ? window.sessionStorage : undefined;
	} catch {
		return undefined;
	}
}

export function browserRandomBytes(size: number): Uint8Array {
	if (typeof globalThis.crypto?.getRandomValues !== "function") {
		throw new Error("REMOTE_PAIRING_RANDOM_UNAVAILABLE");
	}
	const bytes = new Uint8Array(size);
	globalThis.crypto.getRandomValues(bytes);
	return bytes;
}

function readLocalStorage(key: string): string | null {
	try {
		return typeof window !== "undefined"
			? (window.localStorage?.getItem(key) ?? null)
			: null;
	} catch {
		return null;
	}
}

function writeLocalStorage(key: string, value: string): void {
	try {
		if (typeof window !== "undefined") {
			window.localStorage?.setItem(key, value);
		}
	} catch {
		// Ignore storage failures in private browsing contexts.
	}
}

function removeLocalStorage(key: string): void {
	try {
		if (typeof window !== "undefined") {
			window.localStorage?.removeItem(key);
		}
	} catch {
		// Ignore storage cleanup failures.
	}
}

export function readRemoteDeviceTokenSync(): string | null {
	try {
		const parsed = currentUrl();
		const params = new URLSearchParams(parsed.hash.slice(1));
		const hashToken = params.get("token")?.trim();
		if (hashToken) {
			params.delete("token");
			const remaining = params.toString();
			parsed.hash = remaining ? `#${remaining}` : "";
			replaceHistoryUrl(parsed.href);
			writeLocalStorage(REMOTE_TOKEN_KEY, hashToken);
			return hashToken;
		}
	} catch {
		// Fall back to stored credentials.
	}
	return readLocalStorage(REMOTE_TOKEN_KEY)?.trim() || null;
}

export async function loadRemoteDeviceToken(): Promise<string | null> {
	return readRemoteDeviceTokenSync();
}

export async function saveRemoteDeviceToken(token: string): Promise<void> {
	const trimmed = token.trim();
	if (!trimmed) return;
	writeLocalStorage(REMOTE_TOKEN_KEY, trimmed);
}

export async function clearRemoteDeviceToken(
	expectedToken?: string,
): Promise<void> {
	const current = readLocalStorage(REMOTE_TOKEN_KEY);
	if (!expectedToken || current === expectedToken) {
		removeLocalStorage(REMOTE_TOKEN_KEY);
	}
}

async function decodeError(response: Response): Promise<string> {
	try {
		const body = (await response.json()) as { error?: string };
		return body.error || response.statusText || `HTTP ${response.status}`;
	} catch {
		return response.statusText || `HTTP ${response.status}`;
	}
}

async function pairingRequest(
	path: string,
	body: object,
	origin = resolvePageOrigin(),
): Promise<unknown> {
	const response = await fetch(new URL(path, origin).href, {
		method: "POST",
		cache: "no-store",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!response.ok) {
		throw new RemotePairingError(response.status, await decodeError(response));
	}
	return response.json();
}

export async function getRemotePairingInfo(
	secret: string,
	origin = resolvePageOrigin(),
): Promise<RemotePairingInfo> {
	return parseRemotePairingInfo(
		await pairingRequest("/api/v1/auth/pairing", { secret }, origin),
	);
}

export async function pairRemote(
	secret: string,
	addressId: string,
	requestId: string,
	origin = resolvePageOrigin(),
): Promise<{ token: string; expiresAtMs: number }> {
	const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
	return parseRemotePairResponse(
		await pairingRequest(
			"/api/v1/auth/pair",
			{
				secret,
				addressId,
				requestId,
				deviceName: describeDevice(ua),
			},
			origin,
		),
	);
}

export async function verifyRemoteToken(
	token: string,
	origin = resolvePageOrigin(),
): Promise<void> {
	const response = await fetch(new URL("/api/v1/auth/device", origin).href, {
		cache: "no-store",
		headers: { authorization: `Bearer ${token}` },
	});
	if (response.status === 401) {
		await clearRemoteDeviceToken(token);
		throw new Error("REMOTE_AUTH_EXPIRED");
	}
	if (!response.ok) {
		throw new Error(await decodeError(response));
	}
}
