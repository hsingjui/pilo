import { signal } from "@pilo-reactive";

import { parseChatSessionKey } from "@shared/api/chat-session-key";
import { userErrorMessage } from "@shared/app-error";
import type { HostClient } from "@shared/api/host-client";
import type { PiloClientEvent } from "@shared/api/pilo-client";
import {
	PI_MODEL_CATALOG_ERROR_TITLE,
	PI_MODEL_CATALOG_TITLE,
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
type Approval = {
	server: string;
	result: Promise<boolean>;
	finish: (approved: boolean) => void;
};

export type PendingDialog = {
	id: string;
	target: ComposerTarget;
	request: ExtensionUiRequest;
	approval?: Approval;
	expiresAtMs?: number;
	timer?: ReturnType<typeof setTimeout>;
};

function projectMcpServer(request: ExtensionUiRequest): string | undefined {
	if (
		request.method !== "confirm" ||
		!request.message?.startsWith("Project config:")
	)
		return undefined;
	return (
		request.title
			?.match(/^Allow project MCP server [“"](.+?)[”"]\?$/)?.[1]
			?.trim() || undefined
	);
}

export class ChatExtensionUi {
	private readonly pending = signal<readonly PendingDialog[]>([]);
	private readonly responding = signal<ReadonlySet<string>>(new Set());
	private readonly approvals = new Map<string, PendingDialog>();
	private readonly stoppedStartup = new Set<string>();
	private disposed = false;

	constructor(
		private readonly client: Pick<
			HostClient,
			"sendChatCommand" | "approveProjectMcpServer"
		>,
		private readonly toasts: AppToasts,
	) {}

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

	beginStartup(sessionKey: string) {
		this.stoppedStartup.delete(sessionKey);
	}

	cancelStartupApproval(sessionKey: string) {
		this.stoppedStartup.add(sessionKey);
		const dialog = this.approvals.get(sessionKey);
		if (!dialog) return;
		dialog.approval?.finish(false);
		this.approvals.delete(sessionKey);
		this.remove(dialog);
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
		if (event.type === "process_state" || event.type === "pi_reattached") {
			for (const dialog of this.pending()) {
				if (dialog.target.sessionKey !== event.sessionKey || dialog.approval)
					continue;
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
				if (dialog && !dialog.approval) this.remove(dialog);
			}
			return;
		}
		if (event.type !== "extension_ui_request") return;
		// The model probe answers these confirmations itself; they are not chat prompts.
		if (
			event.method === "confirm" &&
			(event.title === PI_MODEL_CATALOG_TITLE ||
				event.title === PI_MODEL_CATALOG_ERROR_TITLE) &&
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

		const server = projectMcpServer(event);
		if (server && this.stoppedStartup.has(event.sessionKey)) return;
		const existing = this.approvals.get(event.sessionKey);
		if (
			server &&
			existing?.approval?.server === server &&
			(existing.request.id === event.id || this.pending().includes(existing))
		)
			return;
		let approval: Approval | undefined;
		if (server) {
			let finish!: Approval["finish"];
			const result = new Promise<boolean>((resolve) => {
				finish = resolve;
			});
			approval = { server, result, finish };
		}
		const dialog: PendingDialog = {
			id,
			target: { sessionKey: event.sessionKey, projectId },
			request: event,
			approval,
			expiresAtMs:
				event.timeout !== null && event.timeout > 0
					? Date.now() + event.timeout
					: undefined,
		};
		if (approval) this.approvals.set(event.sessionKey, dialog);
		if (event.timeout !== null && event.timeout > 0) {
			dialog.timer = setTimeout(() => {
				if (!this.busy(id)) {
					approval?.finish(false);
					this.remove(dialog);
				}
			}, event.timeout);
		}
		this.pending.update((pending) => [...pending, dialog]);
	}

	/** A project approval can outlive the Pi process that requested it. */
	async waitForStartupApproval(sessionKey: string) {
		const dialog = this.approvals.get(sessionKey);
		if (!dialog?.approval) return false;
		const approved = await dialog.approval.result;
		if (this.approvals.get(sessionKey) === dialog)
			this.approvals.delete(sessionKey);
		return approved && !this.disposed;
	}

	async respond(dialog: PendingDialog, response: ExtensionUiResponse) {
		if (this.busy(dialog.id) || !this.pending().includes(dialog)) return;
		this.responding.update((ids) => new Set(ids).add(dialog.id));
		const { approval, request, target } = dialog;
		try {
			if (approval) {
				const approved = "confirmed" in response && response.confirmed;
				if (approved)
					await this.client.approveProjectMcpServer(
						target.projectId,
						approval.server,
					);
				approval.finish(approved);
			} else {
				// Pi uses the original request ID and does not send a normal RPC reply.
				await this.client.sendChatCommand(target.sessionKey, {
					type: "extension_ui_response",
					id: request.id,
					...response,
				});
			}
			this.remove(dialog);
		} catch (error) {
			if (!this.pending().includes(dialog)) return;
			if (
				approval ||
				(dialog.expiresAtMs && dialog.expiresAtMs <= Date.now())
			) {
				approval?.finish(false);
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
		for (const dialog of this.pending()) this.remove(dialog);
		for (const dialog of this.approvals.values())
			dialog.approval?.finish(false);
		this.approvals.clear();
		this.stoppedStartup.clear();
	}

	private remove(dialog: PendingDialog) {
		clearTimeout(dialog.timer);
		this.pending.update((pending) => pending.filter((item) => item !== dialog));
	}
}
