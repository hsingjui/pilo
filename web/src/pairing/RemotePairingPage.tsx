import { sortRemoteAddresses } from "@shared/remote-addresses";
import { pairingReturnUrl, pairingTargetUrl } from "@shared/remote-pairing";
import { CheckCircle2, ExternalLink, ShieldCheck } from "lucide-react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
	type RemotePairingOverrides,
	useRemotePairing,
} from "./use-remote-pairing";

export interface RemotePairingPageProps {
	/** Called when the current origin is authorized and the user should enter `/`. */
	onPaired?: (token: string) => void;
	/** Called when the user presses "Open Pilo" to navigate to `/`. */
	onOpenApp?: () => void;
	/** Test overrides for pairing dependencies. */
	overrides?: RemotePairingOverrides;
}

const SAFE_AREA_PADDING =
	"pt-[max(1.5rem,calc(env(safe-area-inset-top)+1rem))] pb-[max(1.5rem,calc(env(safe-area-inset-bottom)+1rem))] pl-[max(1rem,calc(env(safe-area-inset-left)+1rem))] pr-[max(1rem,calc(env(safe-area-inset-right)+1rem))]";

export function RemotePairingPage({
	onPaired,
	onOpenApp,
	overrides,
}: RemotePairingPageProps) {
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

	const {
		origin,
		boot,
		info,
		entry,
		busy,
		failure,
		authorized,
		navigate,
		openWorkspace,
		retry,
	} = useRemotePairing({ onPaired, onOpenApp, overrides });

	const errorMessage = failure ? translate.errors[failure] : null;
	const showAddressList = !boot.target && Boolean(info);
	const showCompactConnecting =
		!failure && (busy || authorized) && (!info || info.addresses.length === 1);

	if (showCompactConnecting) {
		return (
			<main
				data-testid="remote-pairing-page"
				className={`flex min-h-dvh items-center justify-center bg-background text-foreground ${SAFE_AREA_PADDING}`}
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
			className={`flex min-h-dvh flex-col overflow-y-auto bg-background text-foreground ${SAFE_AREA_PADDING}`}
		>
			<section className="pilo-hero-enter mx-auto my-auto w-full max-w-lg space-y-5 rounded-2xl border border-border bg-card p-6 shadow-sm">
				<header className="space-y-2">
					<ShieldCheck
						aria-hidden="true"
						className="size-7 text-muted-foreground"
					/>
					<h1 className="text-lg leading-snug font-semibold text-balance text-foreground">
						{translate.pageTitle}
					</h1>
					{showAddressList ? (
						<p className="text-sm leading-normal text-pretty text-muted-foreground">
							{translate.pageHint}
						</p>
					) : null}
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
							onClick={retry}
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
