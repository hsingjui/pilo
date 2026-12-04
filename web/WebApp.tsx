import {
	cleanup,
	computed,
	mount,
	setTheme,
	signal,
	UrlScheme,
	View,
} from "nsh";
import { Head } from "nsh/web";

import { isRemotePairingUrl } from "@shared/remote-pairing";
import { resolveWebFontMetrics } from "@shared/web-font-scale";

import {
	BUILTIN_THEMES,
	showStartupTheme,
	showStartupThemeSync,
} from "../app/shell/appearance";
import {
	appLocale,
	initializeI18n,
	isAppLocaleReady,
	t,
} from "../app/shell/i18n";
import { Spinner } from "../app/ui/spinner";
import { ErrorState } from "../app/ui/state-view";
import { MobileAuthRequiredView } from "./mobile-auth-required-view";
import type {
	MobileRemoteWorkspaceProps,
	MobileShellLoadState,
} from "./mobile-remote-workspace";
import { installMobileViewportSync, MobileViewport } from "./mobile-viewport";
import { RemotePairingPage } from "./pairing-page";
import { createWebColorScheme, WebColorScheme } from "./web-color-scheme";
import { dismissEarlyBootShell } from "./web-early-boot";
import { createWebFontScale, WebFontScale } from "./web-font-scale";
import {
	clearRemoteDeviceToken,
	loadRemoteDeviceToken,
	readRemoteDeviceTokenSync,
	reloadRemotePage,
	resolveCurrentPageUrl,
	saveRemoteDeviceToken,
	verifyRemoteToken,
} from "./web-remote-browser";

initializeI18n();

let workspaceModulePromise:
	| Promise<typeof import("./mobile-remote-workspace")>
	| undefined;
let shellModulePromise:
	| Promise<typeof import("./mobile-app-shell")>
	| undefined;

function loadWorkspaceModule() {
	workspaceModulePromise ??= import("./mobile-remote-workspace").catch(
		(error) => {
			workspaceModulePromise = undefined;
			throw error;
		},
	);
	return workspaceModulePromise;
}

function loadShellModule() {
	shellModulePromise ??= import("./mobile-app-shell").catch((error) => {
		shellModulePromise = undefined;
		throw error;
	});
	return shellModulePromise;
}

function LazyMobileRemoteWorkspace(
	props: Omit<MobileRemoteWorkspaceProps, "shellModule">,
) {
	const shellModule = signal<MobileShellLoadState>(null);
	const workspace = signal<
		typeof import("./mobile-remote-workspace") | "error" | null
	>(null);
	let alive = true;
	cleanup(() => {
		alive = false;
	});

	void loadWorkspaceModule().then(
		(module) => {
			if (alive) workspace.set(module);
		},
		() => {
			if (alive) {
				dismissEarlyBootShell();
				workspace.set("error");
			}
		},
	);
	// Let the Host connection and chat UI WASM start without waiting on each other.
	void loadShellModule().then(
		(module) => {
			if (alive) shellModule.set(module);
		},
		() => {
			if (alive) {
				dismissEarlyBootShell();
				shellModule.set("error");
			}
		},
	);

	return () => {
		const loaded = workspace();
		if (loaded === "error") {
			return (
				<ErrorState
					class="flex-1"
					title={() => t("common.loadFailed")}
					retryLabel={() => t("common.retry")}
					onRetry={reloadRemotePage}
				/>
			);
		}
		if (!loaded) {
			return (
				<View class="flex-1 items-center justify-center">
					<Spinner accessibilityLabel={t("common.loading")} />
				</View>
			);
		}
		const { MobileRemoteWorkspace } = loaded;
		return (
			<MobileRemoteWorkspace
				shellModule={shellModule}
				token={props.token}
				onAuthExpired={props.onAuthExpired}
				onSignOut={props.onSignOut}
			/>
		);
	};
}

function WebAppRoot() {
	const mobileViewport = installMobileViewportSync();
	const webColorScheme = createWebColorScheme();
	const webFontScale = createWebFontScale();
	const currentUrl = signal(resolveCurrentPageUrl());
	const isPairingRoute = computed(() => isRemotePairingUrl(currentUrl()));
	const syncToken = isPairingRoute() ? null : readRemoteDeviceTokenSync();
	const token = signal<string | null>(syncToken);
	const ready = signal(syncToken !== null);
	const authError = signal<string | null>(null);
	const tokens = computed(() => {
		const value = token();
		return value ? [value] : [];
	});

	if (syncToken) {
		const metrics = resolveWebFontMetrics(webFontScale.preference());
		showStartupThemeSync({
			schemeOverride: webColorScheme.preference(),
			uiTextScale: metrics.uiTextScale,
			codeFontSize: metrics.codeFontSize,
		});
		// Kick off both workspace and shell chunks immediately in parallel on frame 0.
		void loadWorkspaceModule().catch(() => {});
		void loadShellModule().catch(() => {});
	}

	const stopUrlWatch = UrlScheme.on("change", ({ url }) => {
		currentUrl.set(url);
	});
	cleanup(stopUrlWatch);

	void Promise.all([
		Promise.all([webColorScheme.ready, webFontScale.ready]).then(
			([schemeOverride, fontScale]) => {
				const metrics = resolveWebFontMetrics(fontScale);
				return showStartupTheme({
					schemeOverride,
					uiTextScale: metrics.uiTextScale,
					codeFontSize: metrics.codeFontSize,
				});
			},
		),
		loadRemoteDeviceToken().then((loadedToken) => {
			if (loadedToken && !isPairingRoute()) {
				void loadWorkspaceModule().catch(() => {});
				void loadShellModule().catch(() => {});
			}
			return loadedToken;
		}),
	])
		.then(([, loadedToken]) => {
			if (loadedToken !== token()) token.set(loadedToken);
			if (!loadedToken || isPairingRoute()) dismissEarlyBootShell();
		})
		.finally(() => {
			ready.set(true);
		});

	const handleAuthExpired = () => {
		token.set(null);
		authError.set(t("settings.remoteAuthorizationExpired"));
	};

	const handleSignOut = () => {
		void clearRemoteDeviceToken().finally(() => {
			authError.set(null);
			token.set(null);
		});
	};

	let tokenSubmitVersion = 0;
	const handleSubmitToken = (value: string) => {
		const trimmed = value.trim();
		if (!trimmed) return;
		const version = ++tokenSubmitVersion;
		authError.set(null);
		void (async () => {
			try {
				await verifyRemoteToken(trimmed);
				await saveRemoteDeviceToken(trimmed);
				if (version === tokenSubmitVersion) token.set(trimmed);
			} catch (error) {
				if (version !== tokenSubmitVersion) return;
				authError.set(
					error instanceof Error && error.message === "REMOTE_AUTH_EXPIRED"
						? t("settings.remoteManualTokenInvalid")
						: t("settings.remotePairingNetworkError"),
				);
			}
		})();
	};

	const enterWorkspace = (pairedToken?: string) => {
		authError.set(null);
		if (pairedToken) {
			token.set(pairedToken);
		} else {
			void loadRemoteDeviceToken().then((loaded) => {
				token.set(loaded);
			});
		}
		currentUrl.set(new URL("/", resolveCurrentPageUrl()).href);
	};

	return (
		<WebColorScheme.Provider value={webColorScheme}>
			<WebFontScale.Provider value={webFontScale}>
				<MobileViewport.Provider value={mobileViewport}>
					<View class="flex-1 bg-background">
						<Head
							title="Pilo"
							lang={appLocale()}
							meta={[
								{ name: "apple-mobile-web-app-capable", content: "yes" },
								{
									name: "apple-mobile-web-app-status-bar-style",
									content: "black-translucent",
								},
								{ name: "apple-mobile-web-app-title", content: "Pilo" },
							]}
						/>
						{() => {
							if (isPairingRoute()) {
								if (!isAppLocaleReady()) {
									return <View class="flex-1 bg-background" />;
								}
								dismissEarlyBootShell();
								return (
									<RemotePairingPage
										onPaired={(pairedToken) => enterWorkspace(pairedToken)}
										onOpenApp={() => enterWorkspace()}
									/>
								);
							}
							if (!ready()) return <View class="flex-1 bg-background" />;
							if (!token()) {
								if (!isAppLocaleReady()) {
									return <View class="flex-1 bg-background" />;
								}
								dismissEarlyBootShell();
								return (
									<MobileAuthRequiredView
										error={authError}
										onSubmitToken={handleSubmitToken}
									/>
								);
							}
							return (
								<Each of={tokens()} key={(value) => value}>
									{(value) => (
										<LazyMobileRemoteWorkspace
											token={value()}
											onAuthExpired={handleAuthExpired}
											onSignOut={handleSignOut}
										/>
									)}
								</Each>
							);
						}}
					</View>
				</MobileViewport.Provider>
			</WebFontScale.Provider>
		</WebColorScheme.Provider>
	);
}

// nsh 0.8.0 Web bundles can omit the manifest theme; /pair renders before Storage resolves.
setTheme({ cssVars: BUILTIN_THEMES.lody.cssVars });
mount(WebAppRoot);
