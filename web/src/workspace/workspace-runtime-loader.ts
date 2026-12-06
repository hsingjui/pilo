import type { WorkspaceRuntime } from "./workspace-runtime";

type WorkspaceRuntimeModule = typeof import("./workspace-runtime");

let runtimeModulePromise: Promise<WorkspaceRuntimeModule> | undefined;

function loadWorkspaceRuntimeModule(): Promise<WorkspaceRuntimeModule> {
	runtimeModulePromise ??= import("./workspace-runtime").catch((error) => {
		runtimeModulePromise = undefined;
		throw error;
	});
	return runtimeModulePromise;
}

interface PrewarmedRuntimeSlot {
	token: string;
	promise: Promise<WorkspaceRuntime>;
	authExpiredHandler: (() => void) | null;
	authExpiredPending: boolean;
	discarded: boolean;
}

let prewarmedSlot: PrewarmedRuntimeSlot | null = null;

function disposeSlot(slot: PrewarmedRuntimeSlot): void {
	slot.discarded = true;
	slot.authExpiredHandler = null;
	void slot.promise
		.then((runtime) => {
			runtime.dispose();
		})
		.catch(() => {});
}

/**
 * Starts loading the pure workspace-runtime chunk and opens the Host WebSocket +
 * bootstrap sequence in parallel with the UI bundle so data is already in flight
 * (or ready) by the time `RemoteWorkspace` mounts.
 */
export function prewarmWorkspaceRuntime(token: string): void {
	const trimmed = token.trim();
	if (!trimmed) return;
	if (prewarmedSlot?.token === trimmed && !prewarmedSlot.discarded) return;
	if (prewarmedSlot) {
		disposeSlot(prewarmedSlot);
		prewarmedSlot = null;
	}
	const slot: PrewarmedRuntimeSlot = {
		token: trimmed,
		authExpiredHandler: null,
		authExpiredPending: false,
		discarded: false,
		promise: loadWorkspaceRuntimeModule().then((mod) => {
			if (slot.discarded) throw new Error("Workspace prewarm discarded");
			return mod.createWorkspaceRuntime(trimmed, () => {
				if (slot.discarded) return;
				if (slot.authExpiredHandler) {
					slot.authExpiredHandler();
				} else {
					slot.authExpiredPending = true;
				}
			});
		}),
	};
	slot.promise.catch(() => {
		if (prewarmedSlot === slot) {
			prewarmedSlot = null;
		}
	});
	prewarmedSlot = slot;
}

/**
 * Claims a matching prewarmed runtime (once) or creates a fresh runtime if none
 * is available (e.g. after signing in without a page reload or changing tokens).
 */
export function claimWorkspaceRuntime(
	token: string,
	onAuthExpired: () => void,
): Promise<WorkspaceRuntime> {
	const trimmed = token.trim();
	const slot = prewarmedSlot;
	if (slot && !slot.discarded && slot.token === trimmed) {
		prewarmedSlot = null;
		slot.authExpiredHandler = onAuthExpired;
		if (slot.authExpiredPending) {
			slot.authExpiredPending = false;
			queueMicrotask(onAuthExpired);
		}
		return slot.promise;
	}
	if (slot) {
		prewarmedSlot = null;
		disposeSlot(slot);
	}
	return loadWorkspaceRuntimeModule().then((mod) =>
		mod.createWorkspaceRuntime(trimmed, onAuthExpired),
	);
}

/** Discards any unclaimed prewarmed runtime (e.g. when signing out or pairing). */
export function discardPrewarmedWorkspaceRuntime(): void {
	if (!prewarmedSlot) return;
	const slot = prewarmedSlot;
	prewarmedSlot = null;
	disposeSlot(slot);
}
