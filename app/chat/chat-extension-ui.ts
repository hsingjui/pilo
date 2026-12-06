import { signal } from "@pilo-reactive";

import { parseChatSessionKey } from "@shared/api/chat-session-key";
import { userErrorMessage } from "@shared/app-error";
import type { HostClient } from "@shared/api/host-client";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import {
	ExtensionNotificationController,
	type ExtensionNotification,
} from "@shared/chat/extension-notifications";
import {
	isPiModelCatalogErrorTitle,
	isPiModelCatalogTitle,
	PI_MODEL_PROBE_SESSION_PREFIX,
} from "@shared/pi-model-catalog-extension";
import type { ComposerStore, ComposerTarget } from "../composer/composer-store";
import type { AppToasts } from "../shell/app-toasts";
import { t } from "../shell/i18n";

export type ExtensionUiRequest = Extract<
	PiloClientEvent,
	{ type: "extension_ui_request" }
>;
export type ExtensionUiResponse =
	| { value: string }
	| { confirmed: boolean }
	| { cancelled: true };
export type PendingDialog = {
	id: string;
	target: ComposerTarget;
	request: ExtensionUiRequest;
	expiresAtMs?: number;
	timer?: ReturnType<typeof setTimeout>;
};

export type { ExtensionNotification } from "@shared/chat/extension-notifications";

export interface ChatExtensionUiOptions {
	showPluginNotifications?: () => boolean;
}

export class ChatExtensionUi {
	private readonly pending = signal<readonly PendingDialog[]>([]);
	private readonly responding = signal<ReadonlySet<string>>(new Set());
	private readonly notificationItems = signal<readonly ExtensionNotification[]>(
		[],
	);
	private readonly showPluginNotifications: () => boolean;
	private readonly notificationController: ExtensionNotificationController;
	private disposed = false;

	constructor(
		private readonly client: Pick<HostClient, "sendChatCommand">,
		private readonly toasts: AppToasts,
		options?: ChatExtensionUiOptions,
	) {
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

	dismissNotification(id: string) {
		this.notificationController.dismiss(id);
	}

	clearNotifications() {
		this.notificationController.clearAll();
	}

	dialog(sessionKey: string | undefined) {
		return this.pending()
			.filter((dialog) => dialog.target.sessionKey === sessionKey)
			.slice(0, 1);
	}

	hasPending(sessionKey: string) {
		return this.pending().some(
			(dialog) => dialog.target.sessionKey === sessionKey,
		);
	}

	/** Only the accepted event can notify; replays of the same pending dialog cannot. */
	isPendingRequest(request: ExtensionUiRequest) {
		return this.pending().some((dialog) => dialog.request === request);
	}

	backgroundDialog(activeSessionKey: string | undefined): PendingDialog | null {
		return (
			this.pending().find(
				(dialog) => dialog.target.sessionKey !== activeSessionKey,
			) ?? null
		);
	}

	busy(id: string) {
		return this.responding().has(id);
	}

	receive(event: PiloClientEvent, composer: ComposerStore) {
		if (this.disposed || !event.sessionKey) return;
		this.notificationController.receive(event);
		if (event.type === "process_state" || event.type === "pi_reattached") {
			for (const dialog of this.pending()) {
				if (dialog.target.sessionKey !== event.sessionKey) continue;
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
				const dialog = this.pending().find((dialog) => dialog.id === id);
				if (dialog) this.remove(dialog);
			}
			return;
		}
		if (event.type !== "extension_ui_request") return;
		// The model probe answers these confirmations itself; they are not chat prompts.
		if (
			event.method === "confirm" &&
			(isPiModelCatalogTitle(event.title) ||
				isPiModelCatalogErrorTitle(event.title)) &&
			parseChatSessionKey(event.sessionKey)?.[1].startsWith(
				PI_MODEL_PROBE_SESSION_PREFIX,
			)
		)
			return;
		const active = composer.target();
		if (event.method === "set_editor_text") {
			if (active?.sessionKey === event.sessionKey && event.text !== null)
				composer.setValue(event.text);
			return;
		}
		if (!["select", "confirm", "input", "editor"].includes(event.method))
			return;
		// Keep background prompts for their own chat, never answer through the active chat.
		const projectId =
			event.projectId ??
			(active?.sessionKey === event.sessionKey ? active.projectId : undefined);
		if (!projectId) return;
		const id = JSON.stringify([event.sessionKey, event.generation, event.id]);
		if (this.pending().some((dialog) => dialog.id === id)) return;

		const dialog: PendingDialog = {
			id,
			target: { sessionKey: event.sessionKey, projectId },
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
		this.pending.update((pending) => [...pending, dialog]);
	}

	async respond(dialog: PendingDialog, response: ExtensionUiResponse) {
		if (this.busy(dialog.id) || !this.pending().includes(dialog)) return;
		this.responding.update((ids) => new Set(ids).add(dialog.id));
		const { request, target } = dialog;
		try {
			// Pi uses the original request ID and does not send a normal RPC reply.
			await this.client.sendChatCommand(target.sessionKey, {
				type: "extension_ui_response",
				id: request.id,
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

	dispose() {
		this.disposed = true;
		this.notificationController.dispose();
		this.notificationItems.set([]);
		for (const dialog of this.pending()) this.remove(dialog);
	}

	private remove(dialog: PendingDialog) {
		clearTimeout(dialog.timer);
		this.pending.update((pending) => pending.filter((item) => item !== dialog));
	}
}
