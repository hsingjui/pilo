import { signal, type Accessor } from "@pilo-reactive";
import { HostClient } from "@shared/api/host-client";
import {
	HttpTransport,
	type CursorStore,
	type HostTransportConnectionState,
	type NetworkSignals,
} from "@shared/api/host-transport";

const EVENT_CURSOR_PREFIX = "pilo.web.eventCursor:";
const HOST_ID_STORAGE_KEY = "pilo.web.hostId";
const LEGACY_HOST_ID_KEY = "pilo.nsh.remote.host-id.v1";

function readSavedHostId(): string | undefined {
	try {
		const raw =
			window.localStorage.getItem(HOST_ID_STORAGE_KEY) ??
			window.localStorage.getItem(LEGACY_HOST_ID_KEY);
		const trimmed = raw?.trim();
		return trimmed || undefined;
	} catch {
		return undefined;
	}
}

function writeSavedHostId(hostId: string): void {
	const trimmed = hostId.trim();
	if (!trimmed) return;
	try {
		window.localStorage.setItem(HOST_ID_STORAGE_KEY, trimmed);
	} catch {
		// Ignore storage failures.
	}
}

function createWebCursorStore(): CursorStore {
	return {
		getCursor(hostId: string): number {
			try {
				const raw = window.localStorage.getItem(
					`${EVENT_CURSOR_PREFIX}${hostId}`,
				);
				if (!raw) return 0;
				const parsed = Number(raw);
				return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
			} catch {
				return 0;
			}
		},
		setCursor(hostId: string, sequence: number): void {
			try {
				window.localStorage.setItem(
					`${EVENT_CURSOR_PREFIX}${hostId}`,
					String(sequence),
				);
			} catch {
				// Ignore storage failures.
			}
		},
	};
}

function createBrowserNetworkSignals(): NetworkSignals {
	return {
		isOnline: () =>
			typeof navigator === "undefined" ? true : navigator.onLine !== false,
		onOnline: (listener) => {
			window.addEventListener("online", listener);
			return () => window.removeEventListener("online", listener);
		},
		onOffline: (listener) => {
			window.addEventListener("offline", listener);
			return () => window.removeEventListener("offline", listener);
		},
		onForeground: (listener) => {
			const onVisibility = () => {
				if (!document.hidden) listener();
			};
			document.addEventListener("visibilitychange", onVisibility);
			window.addEventListener("pageshow", listener);
			return () => {
				document.removeEventListener("visibilitychange", onVisibility);
				window.removeEventListener("pageshow", listener);
			};
		},
		onBackground: (listener) => {
			const onVisibility = () => {
				if (document.hidden) listener();
			};
			document.addEventListener("visibilitychange", onVisibility);
			window.addEventListener("pagehide", listener);
			return () => {
				document.removeEventListener("visibilitychange", onVisibility);
				window.removeEventListener("pagehide", listener);
			};
		},
	};
}

export interface WebHostConnection {
	transport: HttpTransport;
	client: HostClient;
	connectionState: Accessor<HostTransportConnectionState>;
	hostId: Accessor<string | undefined>;
	disposeConnectionListeners: () => void;
}

export function createWebHostClient(
	token: string,
	onAuthExpired: () => void,
): WebHostConnection {
	const savedHostId = readSavedHostId();
	const hostIdSignal = signal<string | undefined>(savedHostId);
	const connectionStateSignal = signal<HostTransportConnectionState>(
		typeof navigator !== "undefined" && navigator.onLine === false
			? "offline"
			: "connecting",
	);

	const transport = new HttpTransport({
		origin: window.location.origin,
		hostId: savedHostId,
		tokens: {
			getToken: () => token,
		},
		cursors: createWebCursorStore(),
		network: createBrowserNetworkSignals(),
		foregroundProbeMinHiddenMs: 1_500,
		probeTimeoutMs: 5_000,
		onUnauthorized: onAuthExpired,
	});

	const unsubConnection = transport.events().onConnectionState?.((state) => {
		connectionStateSignal.set(state);
	});
	const unsubHello = transport.events().onHello?.((hello) => {
		if (hello.hostId) {
			hostIdSignal.set(hello.hostId);
			writeSavedHostId(hello.hostId);
		}
	});

	const client = new HostClient(transport, { includeBootstrapUiState: true });

	return {
		transport,
		client,
		connectionState: connectionStateSignal,
		hostId: hostIdSignal,
		disposeConnectionListeners: () => {
			unsubConnection?.();
			unsubHello?.();
		},
	};
}
