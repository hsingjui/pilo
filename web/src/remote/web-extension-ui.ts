import { signal } from "@pilo-reactive";

import { parseChatSessionKey } from "@shared/api/chat-session-key";
import type { HostClient } from "@shared/api/host-client";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import { userErrorMessage } from "@shared/app-error";
import {
	ExtensionNotificationController,
	type ExtensionNotification,
} from "@shared/chat/extension-notifications";
import {
	isPiModelCatalogErrorTitle,
	isPiModelCatalogTitle,
	PI_MODEL_PROBE_SESSION_PREFIX,
} from "@shared/pi-model-catalog-extension";

import { t } from "../../../app/shell/i18n";
import type { WebAppToasts } from "../shell/toasts";

export type ExtensionUiRequest = Extract<
	PiloClientEvent,
	{ type: "extension_ui_request" }
>;

export type ExtensionUiResponse =
	| { value: string }
	| { confirmed: boolean }
	| { cancelled: true };

export interface PendingExtensionDialog {
	id: string;
	sessionKey: string;
	projectId: string;
	request: ExtensionUiRequest;
	expiresAtMs?: number;
	timer?: ReturnType<typeof setTimeout>;
}

export type { ExtensionNotification } from "@shared/chat/extension-notifications";

export interface WebExtensionUiStoreOptions {
	showPluginNotifications?: () => boolean;
}

export class WebExtensionUiStore {
	readonly pending = signal<readonly PendingExtensionDialog[]>([]);
	readonly responding = signal<ReadonlySet<string>>(new Set());
	readonly notificationItems = signal<readonly ExtensionNotification[]>([]);
	private readonly client: Pick<HostClient, "sendChatCommand">;
	private readonly toasts: WebAppToasts;
	private readonly showPluginNotifications: () => boolean;
	private readonly notificationController: ExtensionNotificationController;
	private disposed = false;

	constructor(
		client: Pick<HostClient, "sendChatCommand">,
		toasts: WebAppToasts,
		options?: WebExtensionUiStoreOptions,
	) {
		this.client = client;
		this.toasts = toasts;
		this.showPluginNotifications =
			options?.showPluginNotifications ?? (() => false);
		this.notificationController = new ExtensionNotificationController({
			isEnabled: this.showPluginNotifications,
			onChange: (items) => {
				this.notificationItems.set(items);
			},
		});
	}

	notifications(
		sessionKey: string | undefined,
	): readonly ExtensionNotification[] {
		if (!sessionKey || !this.showPluginNotifications()) return [];
		return this.notificationItems().filter(
			(item) => item.sessionKey === sessionKey,
		);
	}

	dismissNotification(id: string): void {
		this.notificationController.dismiss(id);
	}

	clearNotifications(): void {
		this.notificationController.clearAll();
	}

	activeDialog(sessionKey: string | undefined): PendingExtensionDialog | null {
		if (!sessionKey) return null;
		return (
			this.pending().find((dialog) => dialog.sessionKey === sessionKey) ?? null
		);
	}

	backgroundDialog(
		activeSessionKey: string | undefined,
	): PendingExtensionDialog | null {
		return (
			this.pending().find((dialog) => dialog.sessionKey !== activeSessionKey) ??
			null
		);
	}

	busy(id: string): boolean {
		return this.responding().has(id);
	}

	receive(
		event: PiloClientEvent,
		active: { sessionKey: string; projectId: string } | null,
		setComposerValue: (text: string) => void,
	): void {
		if (this.disposed || !event.sessionKey) return;
		this.notificationController.receive(event);
		if (event.type === "process_state" || event.type === "pi_reattached") {
			for (const dialog of this.pending()) {
				if (dialog.sessionKey !== event.sessionKey) continue;
				if (
					dialog.request.generation < event.generation ||
					(event.type === "process_state" && event.state === "starting") ||
					(dialog.request.generation === event.generation &&
						(event.type === "pi_reattached" ||
							event.state === "stopped" ||
							event.state === "failed"))
				) {
					this.remove(dialog);
				}
			}
			return;
		}
		if (event.type === "rpc_message") {
			const { message } = event;
			if (
				typeof message === "object" &&
				message !== null &&
				"type" in message &&
				message.type === "extension_ui_response" &&
				"id" in message &&
				typeof message.id === "string"
			) {
				const id = JSON.stringify([
					event.sessionKey,
					event.generation,
					message.id,
				]);
				const dialog = this.pending().find((d) => d.id === id);
				if (dialog) this.remove(dialog);
			}
			return;
		}
		if (event.type !== "extension_ui_request") return;
		if (
			event.method === "confirm" &&
			(isPiModelCatalogTitle(event.title) ||
				isPiModelCatalogErrorTitle(event.title)) &&
			parseChatSessionKey(event.sessionKey)?.[1].startsWith(
				PI_MODEL_PROBE_SESSION_PREFIX,
			)
		) {
			return;
		}
		if (event.method === "set_editor_text") {
			if (active?.sessionKey === event.sessionKey && event.text !== null) {
				setComposerValue(event.text);
			}
			return;
		}
		if (!["select", "confirm", "input", "editor"].includes(event.method)) {
			return;
		}
		const projectId =
			event.projectId ??
			(active?.sessionKey === event.sessionKey ? active.projectId : undefined);
		if (!projectId) return;
		const id = JSON.stringify([event.sessionKey, event.generation, event.id]);
		if (this.pending().some((d) => d.id === id)) return;

		const dialog: PendingExtensionDialog = {
			id,
			sessionKey: event.sessionKey,
			projectId,
			request: event,
			expiresAtMs:
				event.timeout !== null && event.timeout > 0
					? Date.now() + event.timeout
					: undefined,
		};
		if (event.timeout !== null && event.timeout > 0) {
			dialog.timer = setTimeout(() => {
				if (!this.busy(id)) this.remove(dialog);
			}, event.timeout);
		}
		this.pending.update((list) => [...list, dialog]);
	}

	async respond(
		dialog: PendingExtensionDialog,
		response: ExtensionUiResponse,
	): Promise<void> {
		if (this.busy(dialog.id) || !this.pending().includes(dialog)) return;
		this.responding.update((ids) => new Set(ids).add(dialog.id));
		try {
			await this.client.sendChatCommand(dialog.sessionKey, {
				type: "extension_ui_response",
				id: dialog.request.id,
				...response,
			});
			this.remove(dialog);
		} catch (error) {
			if (!this.pending().includes(dialog)) return;
			if (dialog.expiresAtMs && dialog.expiresAtMs <= Date.now()) {
				this.remove(dialog);
			}
			this.toasts.show({
				variant: "error",
				title: t("chat.respondExtensionFailed"),
				description: userErrorMessage(error),
			});
		} finally {
			this.responding.update((ids) => {
				const next = new Set(ids);
				next.delete(dialog.id);
				return next;
			});
		}
	}

	dispose(): void {
		this.disposed = true;
		this.notificationController.dispose();
		this.notificationItems.set([]);
		for (const dialog of this.pending()) this.remove(dialog);
	}

	private remove(dialog: PendingExtensionDialog): void {
		clearTimeout(dialog.timer);
		this.pending.update((list) => list.filter((item) => item !== dialog));
	}
}
