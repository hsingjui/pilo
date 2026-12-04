import "./index.css";

import {
	lazy,
	StrictMode,
	Suspense,
	useCallback,
	useEffect,
	useState,
} from "react";
import { createRoot } from "react-dom/client";

import { isRemotePairingUrl } from "@shared/remote-pairing";

import { initializeI18n, isAppLocaleReady } from "../../app/shell/i18n";
import { RemotePairingPage } from "./pairing/RemotePairingPage";
import { useSignal } from "./reactive/react";
import {
	clearRemoteDeviceToken,
	loadRemoteDeviceToken,
	resolveCurrentPageUrl,
	saveRemoteDeviceToken,
} from "./remote/browser";
import { RemoteAuthRequiredView } from "./remote/RemoteAuthRequiredView";
import { initWebThemeController } from "./remote/theme";
import { initWebViewportController } from "./remote/viewport";

const RemoteWorkspace = lazy(() =>
	import("./workspace/RemoteWorkspace").then((mod) => ({
		default: mod.RemoteWorkspace,
	})),
);

initializeI18n();

function App() {
	const [currentUrl, setCurrentUrl] = useState(resolveCurrentPageUrl);
	const [token, setToken] = useState<string | null>(null);
	const [tokenLoaded, setTokenLoaded] = useState(false);
	const [authExpired, setAuthExpired] = useState(false);
	const localeReady = useSignal(isAppLocaleReady);

	useEffect(() => {
		const disposeTheme = initWebThemeController();
		const disposeViewport = initWebViewportController();
		return () => {
			disposeTheme();
			disposeViewport();
		};
	}, []);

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
			if (!cancelled) {
				setToken(loaded);
				setTokenLoaded(true);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [isPairing]);

	const handleAuthExpired = useCallback(() => {
		setAuthExpired(true);
		setToken(null);
		void clearRemoteDeviceToken();
	}, []);

	const handleSignOut = useCallback(() => {
		setAuthExpired(false);
		setToken(null);
		void clearRemoteDeviceToken();
	}, []);

	const handleManualToken = useCallback((submitted: string) => {
		setAuthExpired(false);
		setToken(submitted);
		void saveRemoteDeviceToken(submitted);
	}, []);

	const openPairing = useCallback(() => {
		window.history.pushState(null, "", "/pair");
		setCurrentUrl(resolveCurrentPageUrl());
	}, []);

	if (!localeReady) {
		return <div className="min-h-dvh bg-background" />;
	}

	if (isPairing) {
		return (
			<RemotePairingPage
				onPaired={(pairedToken) => {
					setAuthExpired(false);
					setToken(pairedToken);
					setTokenLoaded(true);
					window.history.replaceState(null, "", "/");
					setCurrentUrl(new URL("/", resolveCurrentPageUrl()).href);
				}}
				onOpenApp={() => {
					window.history.replaceState(null, "", "/");
					setCurrentUrl(new URL("/", resolveCurrentPageUrl()).href);
				}}
			/>
		);
	}

	if (!tokenLoaded) {
		return <div className="min-h-dvh bg-background" />;
	}

	if (!token) {
		return (
			<RemoteAuthRequiredView
				expired={authExpired}
				onSubmitToken={handleManualToken}
				onOpenPairing={openPairing}
			/>
		);
	}

	return (
		<Suspense fallback={<div className="min-h-dvh bg-background" />}>
			<RemoteWorkspace
				token={token}
				onAuthExpired={handleAuthExpired}
				onSignOut={handleSignOut}
			/>
		</Suspense>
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
