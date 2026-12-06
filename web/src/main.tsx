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
} from "../../app/state/i18n";
import { useSignal } from "./reactive/react";
import {
	clearRemoteDeviceToken,
	readRemoteDeviceTokenSync,
	resolveCurrentPageUrl,
} from "./remote/browser";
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

let pairingModulePromise:
	| Promise<{
			default: typeof import("./pairing/RemotePairingPage").RemotePairingPage;
	  }>
	| undefined;

function loadRemotePairingPage() {
	pairingModulePromise ??= import("./pairing/RemotePairingPage")
		.then((mod) => ({ default: mod.RemotePairingPage }))
		.catch((error) => {
			pairingModulePromise = undefined;
			throw error;
		});
	return pairingModulePromise;
}

let authViewModulePromise:
	| Promise<{
			default: typeof import("./remote/RemoteAuthRequiredView").RemoteAuthRequiredView;
	  }>
	| undefined;

function loadRemoteAuthRequiredView() {
	authViewModulePromise ??= import("./remote/RemoteAuthRequiredView")
		.then((mod) => ({ default: mod.RemoteAuthRequiredView }))
		.catch((error) => {
			authViewModulePromise = undefined;
			throw error;
		});
	return authViewModulePromise;
}

const RemoteWorkspace = lazy(loadRemoteWorkspace);
const RemotePairingPage = lazy(loadRemotePairingPage);
const RemoteAuthRequiredView = lazy(loadRemoteAuthRequiredView);

initializeI18n();

// Start loading the matching route chunk immediately at module evaluation time
// in parallel with the locale catalog instead of waiting for React mount.
const initialUrl = resolveCurrentPageUrl();
if (isRemotePairingUrl(initialUrl)) {
	void loadRemotePairingPage().catch(() => {});
} else if (readRemoteDeviceTokenSync()) {
	void loadRemoteWorkspace().catch(() => {});
} else {
	void loadRemoteAuthRequiredView().catch(() => {});
}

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
		setToken(null);
		void clearRemoteDeviceToken();
	}, []);

	const handleSignOut = useCallback(() => {
		setAuthExpired(false);
		setToken(null);
		void clearRemoteDeviceToken();
	}, []);

	if (isPairing) {
		if (!localeReady) {
			return <div className="h-full w-full bg-background" />;
		}
		return (
			<Suspense fallback={<div className="h-full w-full bg-background" />}>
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
			</Suspense>
		);
	}

	if (!token) {
		if (!localeReady) {
			return <div className="h-full w-full bg-background" />;
		}
		return (
			<Suspense fallback={<div className="h-full w-full bg-background" />}>
				<RemoteAuthRequiredView expired={authExpired} />
			</Suspense>
		);
	}

	const heroTitle = localeReady ? t("chat.todayPrompt") : fallbackHeroTitle();
	const loadingLabel = localeReady ? t("common.loading") : undefined;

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
