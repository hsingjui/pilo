import type { PiloClientEvent } from "@shared/api/pilo-client";

export const AUTO_TITLE_FAILED_NOTIFICATION_ID = "pilo-auto-title-failed";
export const MAX_EXTENSION_NOTIFICATIONS = 3;
export const INFO_NOTIFICATION_DURATION_MS = 5_000;
export const WARNING_NOTIFICATION_DURATION_MS = 10_000;
export const EXTENSION_NOTIFICATION_DEDUP_WINDOW_MS = 10_000;
export const DEFAULT_EXTENSION_NOTIFICATION_MESSAGE =
	"Pi extension notification";

export type ExtensionNotificationType = "info" | "warning" | "error";

export interface ExtensionNotification {
	readonly id: string;
	readonly sessionKey: string;
	readonly generation: number;
	readonly message: string;
	readonly type: ExtensionNotificationType;
}

export type ExtensionNotifyEvent = Extract<
	PiloClientEvent,
	{ type: "extension_ui_request" }
>;

export function isAutoTitleFailedNotifyEvent(
	event: PiloClientEvent,
): event is ExtensionNotifyEvent {
	return (
		event.type === "extension_ui_request" &&
		event.method === "notify" &&
		event.id === AUTO_TITLE_FAILED_NOTIFICATION_ID
	);
}

export function normalizeExtensionNotificationType(
	notifyType: string | null | undefined,
): ExtensionNotificationType {
	if (notifyType === "warning" || notifyType === "error") return notifyType;
	return "info";
}

export function extensionNotificationDurationMs(
	type: ExtensionNotificationType,
): number | null {
	if (type === "error") return null;
	return type === "warning"
		? WARNING_NOTIFICATION_DURATION_MS
		: INFO_NOTIFICATION_DURATION_MS;
}

function dedupKey(
	sessionKey: string,
	type: ExtensionNotificationType,
	message: string,
): string {
	return `${sessionKey}\0${type}\0${message}`;
}

export interface ExtensionNotificationControllerOptions {
	isEnabled: () => boolean;
	onChange: (items: readonly ExtensionNotification[]) => void;
	now?: () => number;
	setTimer?: (callback: () => void, delayMs: number) => unknown;
	clearTimer?: (handle: unknown) => void;
}

/**
 * Shared state machine for Pi extension `ctx.ui.notify` messages.
 *
 * Enforces the `showPluginNotifications` preference, isolates notifications per
 * session, deduplicates bursts, caps each session to the latest 3 items, and
 * auto-dismisses info/warning entries while keeping errors until dismissed.
 */
export class ExtensionNotificationController {
	private items: ExtensionNotification[] = [];
	private readonly timers = new Map<string, unknown>();
	private readonly lastSeen = new Map<string, number>();
	private disposed = false;

	private readonly isEnabled: () => boolean;
	private readonly onChange: (items: readonly ExtensionNotification[]) => void;
	private readonly now: () => number;
	private readonly setTimer: (callback: () => void, delayMs: number) => unknown;
	private readonly clearTimer: (handle: unknown) => void;

	constructor(options: ExtensionNotificationControllerOptions) {
		this.isEnabled = options.isEnabled;
		this.onChange = options.onChange;
		this.now = options.now ?? (() => Date.now());
		this.setTimer =
			options.setTimer ??
			((callback, delayMs) => setTimeout(callback, delayMs));
		this.clearTimer =
			options.clearTimer ??
			((handle) => clearTimeout(handle as number | undefined));
	}

	snapshot(): readonly ExtensionNotification[] {
		return this.items;
	}

	receive(event: PiloClientEvent): void {
		if (this.disposed || !event.sessionKey) return;

		if (event.type === "process_state" || event.type === "pi_reattached") {
			this.clearStaleForSession(event);
			return;
		}

		if (event.type !== "extension_ui_request" || event.method !== "notify") {
			return;
		}
		if (event.id === AUTO_TITLE_FAILED_NOTIFICATION_ID) return;

		if (!this.isEnabled()) {
			this.clearAll();
			return;
		}

		const type = normalizeExtensionNotificationType(event.notifyType);
		const message =
			event.message?.trim() ||
			event.title?.trim() ||
			DEFAULT_EXTENSION_NOTIFICATION_MESSAGE;
		const id = JSON.stringify([event.sessionKey, event.generation, event.id]);
		const key = dedupKey(event.sessionKey, type, message);
		const now = this.now();

		for (const [seenKey, seenAt] of this.lastSeen) {
			if (now - seenAt >= EXTENSION_NOTIFICATION_DEDUP_WINDOW_MS) {
				this.lastSeen.delete(seenKey);
			}
		}
		const lastSeenAt = this.lastSeen.get(key);
		// Dropped repeats refresh the timestamp too, so a continuous burst of
		// identical notifications only ever shows the first one.
		this.lastSeen.set(key, now);
		if (
			lastSeenAt !== undefined &&
			now - lastSeenAt < EXTENSION_NOTIFICATION_DEDUP_WINDOW_MS
		) {
			return;
		}

		// Error notifications stay on screen until dismissed, so an identical
		// repeat outside the dedup window must not stack either.
		if (
			this.items.some(
				(item) => dedupKey(item.sessionKey, item.type, item.message) === key,
			)
		) {
			return;
		}

		const notification: ExtensionNotification = {
			id,
			sessionKey: event.sessionKey,
			generation: event.generation,
			message,
			type,
		};

		const existingTimer = this.timers.get(id);
		if (existingTimer !== undefined) {
			this.clearTimer(existingTimer);
			this.timers.delete(id);
		}

		const next = [...this.items.filter((item) => item.id !== id), notification];

		let sessionCount = 0;
		for (const item of next) {
			if (item.sessionKey === event.sessionKey) sessionCount += 1;
		}
		while (sessionCount > MAX_EXTENSION_NOTIFICATIONS) {
			const oldestIndex = next.findIndex(
				(item) => item.sessionKey === event.sessionKey,
			);
			if (oldestIndex < 0) break;
			const [removed] = next.splice(oldestIndex, 1);
			if (removed) this.cancelTimer(removed.id);
			sessionCount -= 1;
		}

		this.items = next;
		this.scheduleAutoDismiss(notification);
		this.onChange(this.items);
	}

	dismiss(id: string): void {
		if (this.disposed) return;
		this.cancelTimer(id);
		const next = this.items.filter((item) => item.id !== id);
		if (next.length === this.items.length) return;
		this.items = next;
		this.onChange(this.items);
	}

	clearAll(): void {
		if (this.disposed) return;
		for (const handle of this.timers.values()) {
			this.clearTimer(handle);
		}
		this.timers.clear();
		this.lastSeen.clear();
		if (this.items.length === 0) return;
		this.items = [];
		this.onChange(this.items);
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		for (const handle of this.timers.values()) {
			this.clearTimer(handle);
		}
		this.timers.clear();
		this.lastSeen.clear();
		this.items = [];
	}

	private clearStaleForSession(
		event: Extract<
			PiloClientEvent,
			{ type: "process_state" | "pi_reattached" }
		>,
	): void {
		let changed = false;
		const remaining: ExtensionNotification[] = [];
		for (const item of this.items) {
			if (item.sessionKey !== event.sessionKey) {
				remaining.push(item);
				continue;
			}
			const stale =
				item.generation < event.generation ||
				(event.type === "process_state" && event.state === "starting") ||
				(item.generation === event.generation &&
					(event.type === "pi_reattached" ||
						event.state === "stopped" ||
						event.state === "failed"));
			if (stale) {
				this.cancelTimer(item.id);
				changed = true;
			} else {
				remaining.push(item);
			}
		}
		if (!changed) return;
		this.items = remaining;
		this.onChange(this.items);
	}

	private scheduleAutoDismiss(notification: ExtensionNotification): void {
		const duration = extensionNotificationDurationMs(notification.type);
		if (duration === null) return;
		this.cancelTimer(notification.id);
		const handle = this.setTimer(() => {
			this.timers.delete(notification.id);
			this.dismiss(notification.id);
		}, duration);
		this.timers.set(notification.id, handle);
	}

	private cancelTimer(id: string): void {
		const handle = this.timers.get(id);
		if (handle === undefined) return;
		this.clearTimer(handle);
		this.timers.delete(id);
	}
}
