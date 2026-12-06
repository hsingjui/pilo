import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { PiloClientEvent } from "../../shared/api/pilo-client.ts";
import {
	AUTO_TITLE_FAILED_NOTIFICATION_ID,
	EXTENSION_NOTIFICATION_DEDUP_WINDOW_MS,
	ExtensionNotificationController,
	INFO_NOTIFICATION_DURATION_MS,
	WARNING_NOTIFICATION_DURATION_MS,
	type ExtensionNotification,
} from "../../shared/chat/extension-notifications.ts";
import { ExtensionNotificationsPanel } from "../../web/src/chat/ExtensionNotificationsPanel.tsx";
import { WebExtensionUiStore } from "../../web/src/remote/web-extension-ui.ts";
import { WebAppToasts } from "../../web/src/shell/toasts.tsx";

function notifyEvent(
	overrides: Partial<
		Extract<PiloClientEvent, { type: "extension_ui_request" }>
	> = {},
): Extract<PiloClientEvent, { type: "extension_ui_request" }> {
	return {
		type: "extension_ui_request",
		sequence: 1,
		sessionKey: "session-a",
		projectId: "proj-1",
		generation: 1,
		id: "notify-1",
		method: "notify",
		title: null,
		message: "Build succeeded",
		options: [],
		placeholder: null,
		prefill: null,
		timeout: null,
		notifyType: "info",
		statusKey: null,
		statusText: null,
		widgetKey: null,
		widgetLines: null,
		widgetPlacement: null,
		text: null,
		...overrides,
	};
}

function createFakeTimers() {
	let nowMs = 10_000;
	let nextId = 1;
	const scheduled = new Map<number, { runAt: number; callback: () => void }>();

	return {
		now: () => nowMs,
		setTimer: (callback: () => void, delayMs: number) => {
			const id = nextId++;
			scheduled.set(id, { runAt: nowMs + delayMs, callback });
			return id;
		},
		clearTimer: (handle: unknown) => {
			if (typeof handle === "number") scheduled.delete(handle);
		},
		advance: (ms: number) => {
			nowMs += ms;
			while (true) {
				let nextDue: [number, { runAt: number; callback: () => void }] | null =
					null;
				for (const entry of scheduled.entries()) {
					if (entry[1].runAt <= nowMs) {
						if (!nextDue || entry[1].runAt < nextDue[1].runAt) {
							nextDue = entry;
						}
					}
				}
				if (!nextDue) break;
				scheduled.delete(nextDue[0]);
				nextDue[1].callback();
			}
		},
		pendingCount: () => scheduled.size,
	};
}

test("ignores plugin notifications when showPluginNotifications is disabled", () => {
	const timers = createFakeTimers();
	let enabled = false;
	let latest: readonly ExtensionNotification[] = [];
	const controller = new ExtensionNotificationController({
		isEnabled: () => enabled,
		onChange: (items) => {
			latest = items;
		},
		now: timers.now,
		setTimer: timers.setTimer,
		clearTimer: timers.clearTimer,
	});

	controller.receive(notifyEvent({ id: "n1", message: "Hidden while off" }));
	assert.equal(latest.length, 0);
	assert.equal(timers.pendingCount(), 0);

	enabled = true;
	controller.receive(notifyEvent({ id: "n2", message: "Visible when on" }));
	assert.equal(latest.length, 1);
	assert.equal(latest[0]?.message, "Visible when on");
	assert.equal(timers.pendingCount(), 1);

	enabled = false;
	controller.receive(notifyEvent({ id: "n3", message: "Dropped again" }));
	assert.equal(latest.length, 0);
	assert.equal(timers.pendingCount(), 0);
});

test("excludes pilo-auto-title-failed from plugin notifications", () => {
	const timers = createFakeTimers();
	let latest: readonly ExtensionNotification[] = [];
	const controller = new ExtensionNotificationController({
		isEnabled: () => true,
		onChange: (items) => {
			latest = items;
		},
		now: timers.now,
		setTimer: timers.setTimer,
		clearTimer: timers.clearTimer,
	});

	controller.receive(
		notifyEvent({
			id: AUTO_TITLE_FAILED_NOTIFICATION_ID,
			notifyType: "error",
			message: "Title failed",
		}),
	);
	assert.equal(latest.length, 0);
});

test("auto-dismisses info after 5s and warning after 10s while keeping errors until dismissed", () => {
	const timers = createFakeTimers();
	let latest: readonly ExtensionNotification[] = [];
	const controller = new ExtensionNotificationController({
		isEnabled: () => true,
		onChange: (items) => {
			latest = items;
		},
		now: timers.now,
		setTimer: timers.setTimer,
		clearTimer: timers.clearTimer,
	});

	controller.receive(
		notifyEvent({ id: "info-1", notifyType: "info", message: "Info msg" }),
	);
	controller.receive(
		notifyEvent({ id: "warn-1", notifyType: "warning", message: "Warn msg" }),
	);
	controller.receive(
		notifyEvent({ id: "err-1", notifyType: "error", message: "Error msg" }),
	);

	assert.equal(latest.length, 3);

	timers.advance(INFO_NOTIFICATION_DURATION_MS - 1);
	assert.equal(latest.length, 3);

	timers.advance(1);
	assert.deepEqual(
		latest.map((item) => item.message),
		["Warn msg", "Error msg"],
	);

	timers.advance(
		WARNING_NOTIFICATION_DURATION_MS - INFO_NOTIFICATION_DURATION_MS,
	);
	assert.deepEqual(
		latest.map((item) => item.message),
		["Error msg"],
	);

	timers.advance(60_000);
	assert.deepEqual(
		latest.map((item) => item.message),
		["Error msg"],
	);

	controller.dismiss(latest[0]!.id);
	assert.equal(latest.length, 0);
});

test("deduplicates repeated notifications within window and caps each session to 3 items", () => {
	const timers = createFakeTimers();
	let latest: readonly ExtensionNotification[] = [];
	const controller = new ExtensionNotificationController({
		isEnabled: () => true,
		onChange: (items) => {
			latest = items;
		},
		now: timers.now,
		setTimer: timers.setTimer,
		clearTimer: timers.clearTimer,
	});

	controller.receive(
		notifyEvent({ id: "e1", notifyType: "error", message: "Same error" }),
	);
	timers.advance(EXTENSION_NOTIFICATION_DEDUP_WINDOW_MS + 1_000);
	// Persistent error still on screen must not stack duplicates.
	controller.receive(
		notifyEvent({ id: "e2", notifyType: "error", message: "Same error" }),
	);
	assert.equal(latest.length, 1);

	// Burst within dedup window refreshes timestamp and suppresses repeats.
	controller.receive(
		notifyEvent({ id: "i1", notifyType: "info", message: "Burst" }),
	);
	timers.advance(INFO_NOTIFICATION_DURATION_MS);
	assert.equal(
		latest.some((item) => item.message === "Burst"),
		false,
	);
	controller.receive(
		notifyEvent({ id: "i2", notifyType: "info", message: "Burst" }),
	);
	assert.equal(
		latest.some((item) => item.message === "Burst"),
		false,
	);

	// Cap per session to latest 3 while preserving other sessions.
	controller.receive(
		notifyEvent({ sessionKey: "session-b", id: "b1", message: "Other chat" }),
	);
	controller.receive(notifyEvent({ id: "m2", message: "Second" }));
	controller.receive(notifyEvent({ id: "m3", message: "Third" }));
	controller.receive(notifyEvent({ id: "m4", message: "Fourth" }));

	assert.deepEqual(
		latest
			.filter((item) => item.sessionKey === "session-a")
			.map((item) => item.message),
		["Second", "Third", "Fourth"],
	);
	assert.deepEqual(
		latest
			.filter((item) => item.sessionKey === "session-b")
			.map((item) => item.message),
		["Other chat"],
	);
});

test("clears stale notifications on process restart or stop for the affected session only", () => {
	const timers = createFakeTimers();
	let latest: readonly ExtensionNotification[] = [];
	const controller = new ExtensionNotificationController({
		isEnabled: () => true,
		onChange: (items) => {
			latest = items;
		},
		now: timers.now,
		setTimer: timers.setTimer,
		clearTimer: timers.clearTimer,
	});

	controller.receive(
		notifyEvent({
			sessionKey: "session-a",
			generation: 1,
			id: "a1",
			notifyType: "error",
			message: "Session A error",
		}),
	);
	controller.receive(
		notifyEvent({
			sessionKey: "session-b",
			generation: 1,
			id: "b1",
			notifyType: "error",
			message: "Session B error",
		}),
	);

	controller.receive({
		type: "process_state",
		sequence: 2,
		sessionKey: "session-a",
		projectId: "proj-1",
		generation: 1,
		state: "stopped",
	});

	assert.deepEqual(
		latest.map((item) => item.sessionKey),
		["session-b"],
	);
});

test("WebExtensionUiStore + ExtensionNotificationsPanel respect preference toggle and render above composer", () => {
	let enabled = false;
	const toasts = new WebAppToasts();
	const ui = new WebExtensionUiStore(
		{ sendChatCommand: async () => ({}) },
		toasts,
		{ showPluginNotifications: () => enabled },
	);

	ui.receive(
		notifyEvent({ id: "off-1", notifyType: "warning", message: "Ignored" }),
		{ sessionKey: "session-a", projectId: "proj-1" },
		() => undefined,
	);
	assert.equal(toasts.items().length, 0);
	assert.equal(
		renderToStaticMarkup(
			React.createElement(ExtensionNotificationsPanel, {
				extensionUi: ui,
				activeSessionKey: "session-a",
			}),
		),
		"",
	);

	enabled = true;
	ui.receive(
		notifyEvent({ id: "on-1", notifyType: "warning", message: "Plugin warn" }),
		{ sessionKey: "session-a", projectId: "proj-1" },
		() => undefined,
	);
	ui.receive(
		notifyEvent({ id: "on-2", notifyType: "error", message: "Plugin fail" }),
		{ sessionKey: "session-a", projectId: "proj-1" },
		() => undefined,
	);

	// Never routed to floating toasts.
	assert.equal(toasts.items().length, 0);

	const html = renderToStaticMarkup(
		React.createElement(ExtensionNotificationsPanel, {
			extensionUi: ui,
			activeSessionKey: "session-a",
		}),
	);
	assert.match(html, /data-testid="chat-extension-notifications"/);
	assert.match(html, /Plugin warn/);
	assert.match(html, /Plugin fail/);
	assert.match(html, /role="status"/);
	assert.match(html, /role="alert"/);

	// Different session sees nothing.
	assert.equal(
		renderToStaticMarkup(
			React.createElement(ExtensionNotificationsPanel, {
				extensionUi: ui,
				activeSessionKey: "session-b",
			}),
		),
		"",
	);

	// Turning the switch off hides notifications immediately.
	enabled = false;
	ui.clearNotifications();
	assert.equal(
		renderToStaticMarkup(
			React.createElement(ExtensionNotificationsPanel, {
				extensionUi: ui,
				activeSessionKey: "session-a",
			}),
		),
		"",
	);

	ui.dispose();
	toasts.dispose();
});
