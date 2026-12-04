import { useEffect, useState } from "react";
import { CheckCircle2, ExternalLink, ShieldCheck } from "lucide-react";

import { sortRemoteAddresses } from "@shared/remote-addresses";
import {
	capturePairingBootFromUrl,
	clearPairingContext,
	pairingReturnUrl,
	pairingTargetAddress,
	pairingTargetUrl,
	preparePairingRequest,
	refreshPairingContext,
	type PairingBoot,
	type PairingStorage,
	type RemotePairingInfo,
} from "@shared/remote-pairing";

import { t } from "../../../app/shell/i18n";
import { useSignal } from "../reactive/react";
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
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

type Failure =
	| "expired"
	| "used"
	| "storage"
	| "random"
	| "invalid"
	| "network";

function classifyFailure(error: unknown): Failure {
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

export interface RemotePairingPageProps {
	/** Called when the current origin is authorized and the user should enter `/`. */
	onPaired?: (token: string) => void;
	/** Called when the user presses "Open Pilo" to navigate to `/`. */
	onOpenApp?: () => void;
	/** Test overrides for pairing dependencies. */
	overrides?: {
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
	};
}

export function RemotePairingPage({
	onPaired,
	onOpenApp,
	overrides,
}: RemotePairingPageProps) {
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

	// Subscribe to reactive i18n updates so translations refresh when locale loads.
	const translate = useSignal(() => ({
		connecting: t("settings.remoteConnecting"),
		pageTitle: t("settings.remotePairingPageTitle"),
		pageHint: t("settings.remotePairingPageHint"),
		complete: t("settings.remotePairingComplete"),
		pairRequired: t("settings.remotePairRequired"),
		issued: t("settings.remotePairingIssued"),
		retry: t("common.retry"),
		continuePairing: t("settings.remotePairingContinue"),
		openPilo: t("settings.remoteOpenPilo"),
		errors: {
			expired: t("settings.remotePairingExpiredDescription"),
			used: t("settings.remotePairingAddressUsed"),
			storage: t("settings.remotePairingStorageUnavailable"),
			random: t("settings.remotePairingRandomUnavailable"),
			invalid: t("settings.remotePairingInvalidLink"),
			network: t("settings.remotePairingNetworkError"),
		},
	}));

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
	const [failure, setFailure] = useState<Failure | null>(() =>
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

	const errorMessage = failure ? translate.errors[failure] : null;
	const showCompactConnecting =
		!failure && (busy || authorized) && (!info || info.addresses.length === 1);

	const safeAreaPadding =
		"pt-[max(1.5rem,calc(env(safe-area-inset-top)+1rem))] pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+1rem))] pl-[max(1rem,calc(env(safe-area-inset-left)+1rem))] pr-[max(1rem,calc(env(safe-area-inset-right)+1rem))]";

	if (showCompactConnecting) {
		return (
			<main
				data-testid="remote-pairing-page"
				className={`flex min-h-dvh items-center justify-center bg-background text-foreground ${safeAreaPadding}`}
			>
				<output
					data-testid="remote-pairing-connecting"
					className="flex items-center gap-2 text-sm text-muted-foreground"
				>
					<Spinner className="size-4" />
					<span>{translate.connecting}</span>
				</output>
			</main>
		);
	}

	return (
		<main
			data-testid="remote-pairing-page"
			className={`flex min-h-dvh items-center justify-center bg-background text-foreground ${safeAreaPadding}`}
		>
			<section className="w-full max-w-lg space-y-5 rounded-2xl border border-border bg-card p-6 shadow-sm">
				<header className="space-y-2">
					<ShieldCheck
						aria-hidden="true"
						className="size-7 text-muted-foreground"
					/>
					<h1 className="text-lg leading-snug font-semibold text-foreground">
						{translate.pageTitle}
					</h1>
					<p className="text-sm leading-normal text-muted-foreground">
						{translate.pageHint}
					</p>
				</header>

				{busy ? (
					<output className="flex items-center gap-2 text-sm text-muted-foreground">
						<Spinner className="size-4" />
						<span>{translate.connecting}</span>
					</output>
				) : null}

				{authorized ? (
					<div data-testid="remote-pairing-complete" className="space-y-2">
						<output className="flex items-center gap-2 text-sm font-medium text-foreground">
							<CheckCircle2
								aria-hidden="true"
								className="size-5 shrink-0 text-status-success"
							/>
							<span>{translate.complete}</span>
						</output>
						<p className="break-all font-mono text-xs leading-snug text-muted-foreground">
							{origin}
						</p>
					</div>
				) : null}

				{errorMessage ? (
					<div
						data-testid="remote-pairing-error"
						role="alert"
						className="rounded-lg border border-border bg-muted/50 p-3 text-sm leading-normal text-foreground"
					>
						{errorMessage}
					</div>
				) : null}

				{!boot.context && !failure ? (
					<p className="text-sm leading-normal text-muted-foreground">
						{translate.pairRequired}
					</p>
				) : null}

				{!boot.target && info ? (
					<div data-testid="remote-pairing-addresses" className="space-y-3">
						{sortRemoteAddresses(info.addresses).map((address) => {
							const href =
								boot.context && entry
									? pairingTargetUrl(address, boot.context, entry.id)
									: address.baseUrl;
							return (
								<button
									key={address.id}
									type="button"
									data-testid={`remote-pairing-address:${address.id}`}
									onClick={() => navigate(href)}
									className="flex min-h-14 w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-border px-3 py-3 text-left transition-colors hover:bg-hover active:bg-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								>
									<span className="min-w-0 flex-1 space-y-1">
										<span className="block break-all text-sm leading-tight font-medium text-foreground">
											{address.baseUrl}
										</span>
										{address.issued ? (
											<span className="block text-xs leading-snug text-muted-foreground">
												{translate.issued}
											</span>
										) : null}
									</span>
									<ExternalLink
										aria-hidden="true"
										className="size-4 shrink-0 text-muted-foreground"
									/>
								</button>
							);
						})}
					</div>
				) : null}

				<div className="flex flex-wrap gap-2">
					{failure && boot.context ? (
						<Button
							data-testid="remote-pairing-retry"
							disabled={busy}
							onClick={() => setGeneration((n) => n + 1)}
						>
							{translate.retry}
						</Button>
					) : null}

					{boot.target && entry ? (
						<Button
							data-testid="remote-pairing-continue"
							variant="outline"
							onClick={() => navigate(pairingReturnUrl(entry))}
						>
							{translate.continuePairing}
						</Button>
					) : null}

					{authorized ? (
						<Button
							data-testid="remote-pairing-open"
							variant="default"
							onClick={() => openWorkspace()}
						>
							{translate.openPilo}
						</Button>
					) : null}
				</div>
			</section>
		</main>
	);
}
