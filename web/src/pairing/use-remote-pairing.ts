import {
	capturePairingBootFromUrl,
	clearPairingContext,
	pairingTargetAddress,
	preparePairingRequest,
	refreshPairingContext,
	type PairingBoot,
	type PairingStorage,
	type RemotePairingInfo,
} from "@shared/remote-pairing";
import { useEffect, useState } from "react";

import {
	browserRandomBytes,
	browserSessionStorage,
	getRemotePairingInfo,
	loadRemoteDeviceToken,
	navigateToUrl,
	pairRemote,
	RemotePairingError,
	replaceHistoryUrl,
	resolveCurrentPageUrl,
	resolvePageOrigin,
	saveRemoteDeviceToken,
	verifyRemoteToken,
} from "../remote/browser";

export type PairingFailure =
	| "expired"
	| "used"
	| "storage"
	| "random"
	| "invalid"
	| "network";

export interface RemotePairingOverrides {
	url?: string;
	origin?: string;
	storage?: PairingStorage;
	randomBytes?: (size: number) => Uint8Array;
	getPairingInfo?: (secret: string) => Promise<RemotePairingInfo>;
	pair?: (
		secret: string,
		addressId: string,
		requestId: string,
	) => Promise<{ token: string; expiresAtMs: number }>;
	loadToken?: () => Promise<string | null>;
	saveToken?: (token: string) => Promise<void>;
	verifyToken?: (token: string) => Promise<void>;
	navigate?: (url: string, options?: { replace?: boolean }) => void;
	replaceUrl?: (url: string) => void;
}

function classifyFailure(error: unknown): PairingFailure {
	if (error instanceof RemotePairingError) {
		if (error.status === 401) return "expired";
		if (error.status === 409) return "used";
		if (error.status === 400) return "invalid";
	}
	if (error instanceof Error) {
		if (error.message === "REMOTE_PAIRING_EXPIRED") return "expired";
		if (
			error.message === "REMOTE_PAIRING_STORAGE_UNAVAILABLE" ||
			error.name === "SecurityError" ||
			error.name === "QuotaExceededError"
		) {
			return "storage";
		}
		if (error.message === "REMOTE_PAIRING_RANDOM_UNAVAILABLE") return "random";
		if (error.message.startsWith("REMOTE_PAIRING_INVALID")) return "invalid";
	}
	return "network";
}

export function useRemotePairing({
	onPaired,
	onOpenApp,
	overrides,
}: {
	onPaired?: (token: string) => void;
	onOpenApp?: () => void;
	overrides?: RemotePairingOverrides;
}) {
	const origin = overrides?.origin ?? resolvePageOrigin();
	const storage = overrides?.storage ?? browserSessionStorage();
	const randomBytes = overrides?.randomBytes ?? browserRandomBytes;
	const getInfo =
		overrides?.getPairingInfo ??
		((secret: string) => getRemotePairingInfo(secret, origin));
	const pair =
		overrides?.pair ??
		((secret: string, addressId: string, requestId: string) =>
			pairRemote(secret, addressId, requestId, origin));
	const loadToken = overrides?.loadToken ?? loadRemoteDeviceToken;
	const saveToken = overrides?.saveToken ?? saveRemoteDeviceToken;
	const verifyToken =
		overrides?.verifyToken ?? ((tok: string) => verifyRemoteToken(tok, origin));
	const navigate = overrides?.navigate ?? navigateToUrl;
	const replaceUrl = overrides?.replaceUrl ?? replaceHistoryUrl;

	const [boot, setBoot] = useState<PairingBoot>(() =>
		capturePairingBootFromUrl(
			overrides?.url ?? resolveCurrentPageUrl(),
			storage,
			(pathname) => {
				replaceUrl(new URL(pathname, origin).href);
			},
		),
	);
	const [info, setInfo] = useState<RemotePairingInfo | null>(null);
	const [busy, setBusy] = useState(() => Boolean(boot.context));
	const [failure, setFailure] = useState<PairingFailure | null>(() =>
		boot.error ? classifyFailure(new Error(boot.error)) : null,
	);
	const [authorized, setAuthorized] = useState(false);
	const [generation, setGeneration] = useState(0);

	const openWorkspace = (pairedToken?: string) => {
		if (pairedToken && onPaired) {
			replaceUrl(new URL("/", origin).href);
			onPaired(pairedToken);
			return;
		}
		if (onOpenApp) {
			replaceUrl(new URL("/", origin).href);
			onOpenApp();
			return;
		}
		navigate(new URL("/", origin).href, { replace: true });
	};

	useEffect(() => {
		const context = boot.context;
		if (!context) return;

		let cancelled = false;
		setBusy(true);
		setFailure(null);

		void (async () => {
			const nextInfo = await getInfo(context.secret);
			if (cancelled) return;
			const entry =
				nextInfo.addresses.find(
					(address) => address.id === context.entryAddressId,
				) ?? nextInfo.addresses.find((address) => address.baseUrl === origin);
			if (!entry || nextInfo.expiresAtMs <= Date.now()) {
				throw new RemotePairingError(401, "invalid or expired pairing link");
			}
			const target =
				pairingTargetAddress(
					nextInfo.addresses,
					context.addressId,
					boot.target,
					origin,
				) ?? nextInfo.addresses.find((address) => address.baseUrl === origin);
			const nextContext = refreshPairingContext(storage, {
				...context,
				addressId: target?.id ?? context.addressId,
				entryAddressId: entry.id,
				expiresAtMs: nextInfo.expiresAtMs,
			});
			setInfo(nextInfo);
			if (!target) return;

			const autoOpen = nextInfo.addresses.length === 1;
			const storedToken = await loadToken();
			if (storedToken) {
				try {
					await verifyToken(storedToken);
					if (!cancelled) {
						setAuthorized(true);
						if (autoOpen) openWorkspace(storedToken);
					}
					return;
				} catch (error) {
					if (
						!(error instanceof Error) ||
						error.message !== "REMOTE_AUTH_EXPIRED"
					) {
						throw error;
					}
					if (cancelled) return;
					setAuthorized(false);
				}
			}

			if (cancelled) return;
			const request = preparePairingRequest(storage, nextContext, randomBytes);
			const result = await pair(request.secret, target.id, request.requestId);
			if (cancelled) return;
			await saveToken(result.token);
			setInfo((current) =>
				current
					? {
							...current,
							addresses: current.addresses.map((address) =>
								address.id === target.id
									? { ...address, issued: true }
									: address,
							),
						}
					: current,
			);
			setAuthorized(true);
			if (autoOpen) openWorkspace(result.token);
		})()
			.catch((error: unknown) => {
				if (cancelled) return;
				const reason = classifyFailure(error);
				setFailure(reason);
				if (reason === "expired") {
					clearPairingContext(storage);
					setBoot((current) => ({ ...current, context: null }));
				}
			})
			.finally(() => {
				if (!cancelled) setBusy(false);
			});

		return () => {
			cancelled = true;
		};
	}, [boot, generation]);

	// Allow an already-paired device that scanned an expired link to return to Pilo.
	useEffect(() => {
		if (authorized || boot.context) return;
		let cancelled = false;
		void (async () => {
			const storedToken = await loadToken();
			if (!storedToken || cancelled) return;
			try {
				await verifyToken(storedToken);
				if (!cancelled) setAuthorized(true);
			} catch {
				// Keep unauthorized when the saved token is expired or unreachable.
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [authorized, boot.context]);

	// Expire the pairing session on the client once its deadline passes.
	const expiresAtMs = info?.expiresAtMs ?? boot.context?.expiresAtMs;
	useEffect(() => {
		if (!boot.context || expiresAtMs === undefined) return;
		const timer = setTimeout(
			() => {
				clearPairingContext(storage);
				setBoot((current) => ({ ...current, context: null }));
				setFailure("expired");
				setBusy(false);
			},
			Math.max(0, expiresAtMs - Date.now()),
		);
		return () => clearTimeout(timer);
	}, [boot.context, expiresAtMs]);

	// Capture a new pairing secret if the user navigates to `/pair#pair=...` in the same tab.
	useEffect(() => {
		if (overrides?.url) return;
		const handleUrlChange = () => {
			const nextUrl = resolveCurrentPageUrl();
			let parsed: URL;
			try {
				parsed = new URL(nextUrl);
			} catch {
				return;
			}
			const hasPairParam =
				new URLSearchParams(parsed.hash.slice(1)).has("pair") ||
				parsed.searchParams.has("pair");
			if (!hasPairParam) return;
			const nextBoot = capturePairingBootFromUrl(
				nextUrl,
				storage,
				(pathname) => {
					replaceUrl(new URL(pathname, origin).href);
				},
			);
			setInfo(null);
			setBoot(nextBoot);
			setBusy(Boolean(nextBoot.context));
			setFailure(
				nextBoot.error ? classifyFailure(new Error(nextBoot.error)) : null,
			);
			setGeneration((n) => n + 1);
		};
		window.addEventListener("hashchange", handleUrlChange);
		window.addEventListener("popstate", handleUrlChange);
		return () => {
			window.removeEventListener("hashchange", handleUrlChange);
			window.removeEventListener("popstate", handleUrlChange);
		};
	}, [origin, overrides?.url, replaceUrl, storage]);

	// Refresh pairing state when returning to foreground or coming back online.
	useEffect(() => {
		if (!boot.context) return;
		const handleOnline = () => {
			setGeneration((n) => n + 1);
		};
		const handleVisibility = () => {
			if (document.visibilityState === "visible") {
				setGeneration((n) => n + 1);
			}
		};
		window.addEventListener("online", handleOnline);
		document.addEventListener("visibilitychange", handleVisibility);
		return () => {
			window.removeEventListener("online", handleOnline);
			document.removeEventListener("visibilitychange", handleVisibility);
		};
	}, [boot.context]);

	const entry =
		info?.addresses.find(
			(address) => address.id === boot.context?.entryAddressId,
		) ?? info?.addresses.find((address) => address.baseUrl === origin);

	return {
		origin,
		boot,
		info,
		entry,
		busy,
		failure,
		authorized,
		navigate,
		openWorkspace,
		retry: () => setGeneration((n) => n + 1),
	};
}
