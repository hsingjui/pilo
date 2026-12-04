import "./index.css";

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import { isRemotePairingUrl } from "@shared/remote-pairing";

import { initializeI18n, isAppLocaleReady, t } from "../../app/shell/i18n";
import { RemotePairingPage } from "./pairing/RemotePairingPage";
import { useSignal } from "./reactive/react";
import { loadRemoteDeviceToken, resolveCurrentPageUrl } from "./remote/browser";
import { Button } from "./ui/button";

initializeI18n();

function App() {
	const [currentUrl, setCurrentUrl] = useState(resolveCurrentPageUrl);
	const [token, setToken] = useState<string | null>(null);
	const localeReady = useSignal(isAppLocaleReady);
	const copy = useSignal(() => ({
		pairingComplete: t("settings.remotePairingComplete"),
		pairRequired: t("settings.remotePairRequired"),
		pairingPageTitle: t("settings.remotePairingPageTitle"),
	}));

	useEffect(() => {
		const syncUrl = () => setCurrentUrl(resolveCurrentPageUrl());
		window.addEventListener("popstate", syncUrl);
		window.addEventListener("hashchange", syncUrl);
		return () => {
			window.removeEventListener("popstate", syncUrl);
			window.removeEventListener("hashchange", syncUrl);
		};
	}, []);

	const isPairing = isRemotePairingUrl(currentUrl);

	useEffect(() => {
		if (isPairing) return;
		let cancelled = false;
		void loadRemoteDeviceToken().then((loaded) => {
			if (!cancelled) setToken(loaded);
		});
		return () => {
			cancelled = true;
		};
	}, [isPairing]);

	if (!localeReady) {
		return <div className="min-h-dvh bg-background" />;
	}

	if (isPairing) {
		return (
			<RemotePairingPage
				onPaired={(pairedToken) => {
					setToken(pairedToken);
					setCurrentUrl(new URL("/", resolveCurrentPageUrl()).href);
				}}
				onOpenApp={() => {
					setCurrentUrl(new URL("/", resolveCurrentPageUrl()).href);
				}}
			/>
		);
	}

	return (
		<main className="flex min-h-dvh items-center justify-center bg-background p-6 text-foreground">
			<section className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-card p-6 shadow-sm">
				<h1 className="text-lg font-semibold">Pilo</h1>
				<p className="text-sm text-muted-foreground">
					{token ? copy.pairingComplete : copy.pairRequired}
				</p>
				{!token ? (
					<Button
						onClick={() => {
							window.history.pushState(null, "", "/pair");
							setCurrentUrl(resolveCurrentPageUrl());
						}}
					>
						{copy.pairingPageTitle}
					</Button>
				) : null}
			</section>
		</main>
	);
}

const rootElement = document.getElementById("root");
if (rootElement) {
	createRoot(rootElement).render(
		<StrictMode>
			<App />
		</StrictMode>,
	);
}
