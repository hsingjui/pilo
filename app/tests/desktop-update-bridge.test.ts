import type { AppUpdate } from "nsh/updater";
import { expect, test } from "nsh/test";

import type { NativeHostBackend } from "../client/native-transport";
import { createDesktopUpdate } from "../shell/desktop-update";
import { serveDesktopUpdate } from "../shell/desktop-update-bridge";

type FakeRequest = {
	id: number;
	action: "check" | "install";
	noRestart?: boolean;
	expiresInMs: number;
};

type CompletedReceipt = {
	id: number;
	result: unknown | null;
	errorCode: string | null;
	errorMessage: string | null;
};

function createFakeBridge(requests: FakeRequest[], current = () => true) {
	const queue = [...requests];
	const receipts: CompletedReceipt[] = [];
	const events: string[] = [];

	const backend = {
		nextUpdateRequest: async () => queue.shift() ?? null,
		updateRequestCurrent: async () => current(),
		completeUpdateRequest: async (
			id: number,
			result: unknown | null,
			errorCode: string | null,
			errorMessage: string | null,
		) => {
			events.push(`complete:${id}`);
			receipts.push({ id, result, errorCode, errorMessage });
		},
	} as unknown as NativeHostBackend;

	return { backend, receipts, events };
}

test("update check returns stripped release notes without opening the dialog, and install replies before restarting", async () => {
	const bridge = createFakeBridge([
		{ id: 1, action: "check", expiresInMs: 60_000 },
		{ id: 2, action: "install", noRestart: false, expiresInMs: 60_000 },
	]);
	const scheduled: Array<() => void> = [];

	const update = createDesktopUpdate({
		autoCheck: false,
		isDev: false,
		currentVersion: "0.6.2",
		// Even with active work, CLI install restarts immediately after replying.
		hasActiveWork: () => true,
		updater: {
			checkForUpdate: async () =>
				({
					version: "0.6.3",
					notes: "Manifest note",
					url: "https://github.com/hsingjui/pilo/releases/tag/v0.6.3",
					canInstall: true,
					shell: false,
				}) satisfies AppUpdate,
			downloadUpdate: async (onProgress) => {
				bridge.events.push("download");
				onProgress?.({ received: 5_000_000, total: 5_000_000 });
			},
			installOnQuit: async () => {
				bridge.events.push("stage");
			},
			installAndRestart: async () => {
				bridge.events.push("restart");
			},
		},
		fetchReleaseNotes: async () =>
			"## Highlights\n\n- CLI updates\n\n---\n### 下载安装\n\nManual footer",
	});

	await serveDesktopUpdate(bridge.backend, update, {
		restartDelayMs: 10,
		scheduleRestart: (fn) => {
			bridge.events.push("schedule-restart");
			scheduled.push(fn);
		},
	});

	expect(update.dialogOpen()).toBe(false);
	expect(bridge.receipts).toHaveLength(2);
	expect(bridge.receipts[0]).toEqual({
		id: 1,
		result: {
			currentVersion: "0.6.2",
			status: "available",
			available: true,
			channel: "stable",
			version: "0.6.3",
			canInstall: true,
			releaseNotes: "## Highlights\n\n- CLI updates",
			releaseUrl: "https://github.com/hsingjui/pilo/releases/tag/v0.6.3",
		},
		errorCode: null,
		errorMessage: null,
	});
	expect(bridge.receipts[1]).toEqual({
		id: 2,
		result: {
			currentVersion: "0.6.2",
			status: "restarting",
			channel: "stable",
			version: "0.6.3",
		},
		errorCode: null,
		errorMessage: null,
	});
	expect(bridge.events).toEqual([
		"complete:1",
		"download",
		"stage",
		"complete:2",
		"schedule-restart",
	]);

	expect(scheduled).toHaveLength(1);
	scheduled[0]();
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(bridge.events).toEqual([
		"complete:1",
		"download",
		"stage",
		"complete:2",
		"schedule-restart",
		"restart",
	]);
	update.dispose();
});

test("install --no-restart stages without restarting and a follow-up install restarts without re-downloading", async () => {
	const bridge = createFakeBridge([
		{ id: 1, action: "install", noRestart: true, expiresInMs: 60_000 },
		{ id: 2, action: "install", noRestart: false, expiresInMs: 60_000 },
	]);
	let downloads = 0;
	let restarts = 0;
	const scheduled: Array<() => void> = [];

	const update = createDesktopUpdate({
		autoCheck: false,
		isDev: false,
		currentVersion: "0.6.2",
		updater: {
			checkForUpdate: async () =>
				({
					version: "0.6.3",
					notes: null,
					url: "https://github.com/hsingjui/pilo/releases/tag/v0.6.3",
					canInstall: true,
					shell: false,
				}) satisfies AppUpdate,
			downloadUpdate: async () => {
				downloads += 1;
			},
			installOnQuit: async () => {},
			installAndRestart: async () => {
				restarts += 1;
			},
		},
	});

	await serveDesktopUpdate(bridge.backend, update, {
		scheduleRestart: (fn) => scheduled.push(fn),
	});

	expect(downloads).toBe(1);
	expect(bridge.receipts[0]?.result).toEqual({
		currentVersion: "0.6.2",
		status: "ready_to_restart",
		channel: "stable",
		version: "0.6.3",
	});
	expect(bridge.receipts[1]?.result).toEqual({
		currentVersion: "0.6.2",
		status: "restarting",
		channel: "stable",
		version: "0.6.3",
	});
	expect(scheduled).toHaveLength(1);
	scheduled[0]();
	await new Promise((resolve) => setTimeout(resolve, 0));
	expect(restarts).toBe(1);
	update.dispose();
});

test("non-installable updates return conflict with the release URL", async () => {
	const bridge = createFakeBridge([
		{ id: 1, action: "install", noRestart: false, expiresInMs: 60_000 },
	]);
	let downloaded = false;

	const update = createDesktopUpdate({
		autoCheck: false,
		isDev: false,
		currentVersion: "0.6.2",
		updater: {
			checkForUpdate: async () =>
				({
					version: "0.6.3",
					notes: null,
					url: "https://github.com/hsingjui/pilo/releases/tag/v0.6.3",
					canInstall: false,
					shell: false,
				}) satisfies AppUpdate,
			downloadUpdate: async () => {
				downloaded = true;
			},
		},
	});

	await serveDesktopUpdate(bridge.backend, update);

	expect(downloaded).toBe(false);
	expect(bridge.receipts[0]?.errorCode).toBe("conflict");
	expect(bridge.receipts[0]?.errorMessage).toContain(
		"https://github.com/hsingjui/pilo/releases/tag/v0.6.3",
	);
	update.dispose();
});

test("caller disconnect during download skips staging and never restarts", async () => {
	let stillCurrent = true;
	const bridge = createFakeBridge(
		[{ id: 1, action: "install", noRestart: false, expiresInMs: 60_000 }],
		() => stillCurrent,
	);
	let staged = false;
	let restarted = false;

	const update = createDesktopUpdate({
		autoCheck: false,
		isDev: false,
		currentVersion: "0.6.2",
		updater: {
			checkForUpdate: async () =>
				({
					version: "0.6.3",
					notes: null,
					url: "https://github.com/hsingjui/pilo/releases/tag/v0.6.3",
					canInstall: true,
					shell: false,
				}) satisfies AppUpdate,
			downloadUpdate: async () => {
				stillCurrent = false;
			},
			installOnQuit: async () => {
				staged = true;
			},
			installAndRestart: async () => {
				restarted = true;
			},
		},
	});

	await serveDesktopUpdate(bridge.backend, update, {
		scheduleRestart: (fn) => fn(),
	});

	expect(staged).toBe(false);
	expect(restarted).toBe(false);
	expect(update.status()).toBe("available");
	expect(bridge.receipts[0]?.errorCode).toBe("unavailable");
	update.dispose();
});
