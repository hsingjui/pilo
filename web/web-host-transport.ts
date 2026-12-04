import { cleanup, effect, lifecycle, untracked } from "nsh";

import type { HostClient } from "@shared/api/host-client";
import type { HostApiMethodName } from "@shared/api/host-methods";
import {
	HttpTransport,
	type CursorStore,
	type HostTransportConnectionState,
	type NetworkSignals,
} from "@shared/api/host-transport";
import {
	defaultCreateWebSocket,
	defaultFetch,
} from "@shared/api/host-transport-support";
import { hostStorageKey, LOCAL_HOST_ID } from "@shared/host-id";
import {
	createEarlyBootFetch,
	createEarlyBootWebSocketFactory,
} from "@shared/remote-early-boot";
import { readEarlyBootHandle } from "./web-early-boot";
import {
	browserGlobal,
	clearRemoteDeviceToken,
	isBrowserOnline,
	readBrowserLocalStorage,
	resolvePageOrigin,
	writeBrowserLocalStorage,
} from "./web-remote-browser";

export const REMOTE_SEQUENCE_KEY = "pilo.nsh.remote.sequence.v1";
export const REMOTE_HOST_ID_KEY = "pilo.nsh.remote.host-id.v1";

function readSavedRemoteHostId(): string | undefined {
	const value = readBrowserLocalStorage(REMOTE_HOST_ID_KEY)?.trim();
	return value || undefined;
}

function writeSavedRemoteHostId(hostId: string): void {
	const trimmed = hostId.trim();
	if (!trimmed) return;
	writeBrowserLocalStorage(REMOTE_HOST_ID_KEY, trimmed);
}

export type WebRemoteConnectionState = HostTransportConnectionState;
export type WebRemoteRecoveryState = "idle" | "reconnecting" | "recovered";

export function canUseWebWorkspace(
	client: Pick<HostClient, "hasMethod">,
	...methods: HostApiMethodName[]
) {
	return methods.every((method) => client.hasMethod(method));
}

export const webCursorStore: CursorStore = {
	getCursor(hostId) {
		const key = hostStorageKey(hostId, REMOTE_SEQUENCE_KEY);
		const legacy = hostId === LOCAL_HOST_ID ? [REMOTE_SEQUENCE_KEY] : [];
		const sequence = Number(readBrowserLocalStorage(key, ...legacy));
		return Number.isSafeInteger(sequence) && sequence > 0 ? sequence : 0;
	},
	setCursor(hostId, sequence) {
		writeBrowserLocalStorage(
			hostStorageKey(hostId, REMOTE_SEQUENCE_KEY),
			String(sequence),
		);
	},
};

function browserNetworkSignals(): NetworkSignals {
	const win = browserGlobal();
	const subscribe = (type: string, listener: () => void) => {
		win.addEventListener?.(type, listener);
		return () => win.removeEventListener?.(type, listener);
	};
	const foreground = new Set<() => void>();
	const background = new Set<() => void>();
	const add = (listeners: Set<() => void>, listener: () => void) => {
		listeners.add(listener);
		return () => {
			listeners.delete(listener);
		};
	};
	let previous = untracked(lifecycle);
	effect(() => {
		const current = lifecycle();
		if (current === previous) return;
		previous = current;
		const listeners =
			current === "active"
				? foreground
				: current === "background"
					? background
					: [];
		untracked(() => {
			for (const listener of listeners) listener();
		});
	});
	return {
		isOnline: isBrowserOnline,
		onOnline: (listener) => subscribe("online", listener),
		onOffline: (listener) => subscribe("offline", listener),
		onForeground: (listener) => add(foreground, listener),
		onBackground: (listener) => {
			const remove = add(background, listener);
			const removePageHide = subscribe("pagehide", listener);
			return () => {
				remove();
				removePageHide();
			};
		},
	};
}

export function createWebHostTransport(
	token: string,
	onUnauthorized: () => void,
) {
	const transport = new HttpTransport({
		origin: resolvePageOrigin(),
		hostId: readSavedRemoteHostId(),
		tokens: { getToken: () => token },
		cursors: webCursorStore,
		network: browserNetworkSignals(),
		fetch: createEarlyBootFetch(readEarlyBootHandle, defaultFetch()),
		createWebSocket: createEarlyBootWebSocketFactory(
			readEarlyBootHandle,
			defaultCreateWebSocket(),
		),
		foregroundProbeMinHiddenMs: 1_500,
		probeTimeoutMs: 5_000,
		onUnauthorized: () => {
			void clearRemoteDeviceToken(token);
			onUnauthorized();
		},
	});
	const disconnectHello = transport.events().onHello?.((hello) => {
		if (hello.hostId) writeSavedRemoteHostId(hello.hostId);
	});
	cleanup(() => {
		disconnectHello?.();
		transport.dispose();
	});
	return transport;
}
