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

import {
	appLocale,
	initializeI18n,
	isAppLocaleReady,
	t,
} from "../../app/shell/i18n";
import { RemotePairingPage } from "./pairing/RemotePairingPage";
import { useSignal } from "./reactive/react";
import {
	clearRemoteDeviceToken,
	readRemoteDeviceTokenSync,
	resolveCurrentPageUrl,
	saveRemoteDeviceToken,
	verifyRemoteToken,
} from "./remote/browser";
import { RemoteAuthRequiredView } from "./remote/RemoteAuthRequiredView";
import { initWebThemeController } from "./remote/theme";
import { initWebViewportController } from "./remote/viewport";
import { WorkspaceSkeleton } from "./workspace/WorkspaceSkeleton";

let workspaceModulePromise:
	| Promise<{
			default: typeof import("./workspace/RemoteWorkspace").RemoteWorkspace;
	  }>
	| undefined;

function loadRemoteWorkspace() {
	workspaceModulePromise ??= import("./workspace/RemoteWorkspace")
		.then((mod) => ({ default: mod.RemoteWorkspace }))
		.catch((error) => {
			workspaceModulePromise = undefined;
			throw error;
		});
	return workspaceModulePromise;
}

const RemoteWorkspace = lazy(loadRemoteWorkspace);

initializeI18n();

function fallbackHeroTitle(): string {
	return appLocale() === "zh-CN"
		? "今天要做点什么？"
		: "What would you like to work on today?";
}

function App() {
	const [currentUrl, setCurrentUrl] = useState(resolveCurrentPageUrl);
	const isPairing = isRemotePairingUrl(currentUrl);
	const [token, setToken] = useState<string | null>(() =>
		isPairing ? null : readRemoteDeviceTokenSync(),
	);
	const [authExpired, setAuthExpired] = useState(false);
	const [authError, setAuthError] = useState<string | null>(null);
	const [submittingToken, setSubmittingToken] = useState(false);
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

	useEffect(() => {
		if (isPairing) return;
		const loaded = readRemoteDeviceTokenSync();
		if (loaded) {
			setToken((prev) => (prev === loaded ? prev : loaded));
			void loadRemoteWorkspace().catch(() => {});
		}
	}, [isPairing, currentUrl]);

	const handleAuthExpired = useCallback(() => {
		setAuthExpired(true);
		setAuthError(null);
		setToken(null);
		void clearRemoteDeviceToken();
	}, []);

	const handleSignOut = useCallback(() => {
		setAuthExpired(false);
		setAuthError(null);
		setToken(null);
		void clearRemoteDeviceToken();
	}, []);

	const handleManualToken = useCallback((submitted: string) => {
		const trimmed = submitted.trim();
		if (!trimmed) return;
		setAuthError(null);
		setSubmittingToken(true);
		void (async () => {
			try {
				await verifyRemoteToken(trimmed);
				await saveRemoteDeviceToken(trimmed);
				setAuthExpired(false);
				setToken(trimmed);
			} catch (error) {
				setAuthError(
					error instanceof Error && error.message === "REMOTE_AUTH_EXPIRED"
						? t("settings.remoteManualTokenInvalid")
						: t("settings.remotePairingNetworkError"),
				);
			} finally {
				setSubmittingToken(false);
			}
		})();
	}, []);

	const openPairing = useCallback(() => {
		window.history.pushState(null, "", "/pair");
		setCurrentUrl(resolveCurrentPageUrl());
	}, []);

	if (isPairing) {
		if (!localeReady) {
			return <div className="h-full w-full bg-background" />;
		}
		return (
			<RemotePairingPage
				onPaired={(pairedToken) => {
					setAuthExpired(false);
					setToken(pairedToken);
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

	if (!token) {
		if (!localeReady) {
			return <div className="h-full w-full bg-background" />;
		}
		return (
			<RemoteAuthRequiredView
				expired={authExpired}
				authError={authError}
				submitting={submittingToken}
				onSubmitToken={handleManualToken}
				onOpenPairing={openPairing}
			/>
		);
	}

	const heroTitle = localeReady ? t("chat.todayPrompt") : fallbackHeroTitle();
	const loadingLabel = localeReady ? t("common.loading") : undefined;

	if (!localeReady) {
		return (
			<WorkspaceSkeleton label={loadingLabel} titlePlaceholder={heroTitle} />
		);
	}

	return (
		<Suspense
			fallback={
				<WorkspaceSkeleton label={loadingLabel} titlePlaceholder={heroTitle} />
			}
		>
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
