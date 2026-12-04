import { signal, type Accessor } from "@pilo-reactive";

import type { HostClient } from "@shared/api/host-client";
import type { ChatQueueKind } from "@shared/api/host-methods";
import type { ChatSessionRuntimeState } from "@shared/api/chat-session-types";
import { chatRuntimeBusy } from "@shared/chat/chat-session-runtime-model";
import {
	createChatSubmission,
	type ChatImageAttachment,
	type ChatSubmission,
} from "@shared/chat/chat-submission";
import { randomId } from "@shared/random-id";

import { requestPiRpcOutcome } from "../../../app/client/chat-rpc";
import type { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import type {
	HostChatQueueStore,
	HostQueueDraftRestorer,
	HostQueueTarget,
} from "../remote/host-chat-queue";
import type { WebAppToasts } from "../shell/toasts";

export interface WebComposerImage {
	id: string;
	name: string;
	mimeType: string;
	data: string;
}

export interface WebComposerState {
	value: string;
	images: WebComposerImage[];
	sendMode: ChatQueueKind;
	sending: boolean;
	status: string | null;
}

function readFileAsBase64(file: File): Promise<string> {
	return new Promise((resolve, reject) => {
		const reader = new FileReader();
		reader.onload = () => {
			const raw = typeof reader.result === "string" ? reader.result : "";
			const comma = raw.indexOf(",");
			resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
		};
		reader.onerror = () => reject(reader.error ?? new Error("Read failed"));
		reader.readAsDataURL(file);
	});
}

/**
 * Pure-React composer controller for Remote WebUI.
 * - Direct prompt sends attach a stable `clientRequestId` for L2-1 idempotency.
 * - While a turn is running, sends enqueue into the Host-owned L2-1 queue.
 * - Stopping a turn calls `chat.interrupt` and restores any Host-returned
 *   queued messages into the draft without auto-resending `unconfirmed` items.
 */
export class WebComposerController implements HostQueueDraftRestorer {
	private readonly client: HostClient;
	private readonly queue: HostChatQueueStore;
	private readonly runConfig: ChatRunConfigStore;
	private readonly toasts: WebAppToasts;
	private readonly chatSessions: Accessor<readonly ChatSessionRuntimeState[]>;
	private readonly drafts = new Map<
		string,
		{ value: string; images: WebComposerImage[] }
	>();
	private readonly targetSignal = signal<HostQueueTarget | null>(null);
	private readonly current = signal<WebComposerState>({
		value: "",
		images: [],
		sendMode: "follow_up",
		sending: false,
		status: null,
	});

	readonly state: Accessor<WebComposerState> = this.current;

	constructor(deps: {
		client: HostClient;
		queue: HostChatQueueStore;
		runConfig: ChatRunConfigStore;
		toasts: WebAppToasts;
		chatSessions: Accessor<readonly ChatSessionRuntimeState[]>;
	}) {
		this.client = deps.client;
		this.queue = deps.queue;
		this.runConfig = deps.runConfig;
		this.toasts = deps.toasts;
		this.chatSessions = deps.chatSessions;
	}

	setTarget(target: HostQueueTarget | null): void {
		const prev = this.targetSignal();
		if (prev?.sessionKey === target?.sessionKey) return;
		if (prev) {
			const cur = this.current();
			this.drafts.set(prev.sessionKey, {
				value: cur.value,
				images: cur.images,
			});
		}
		this.targetSignal.set(target);
		const nextDraft = target ? this.drafts.get(target.sessionKey) : undefined;
		this.current.update((s) => ({
			...s,
			value: nextDraft?.value ?? "",
			images: nextDraft?.images ?? [],
			status: null,
		}));
	}

	setValue(value: string): void {
		this.current.update((s) => ({ ...s, value }));
	}

	setSendMode(sendMode: ChatQueueKind): void {
		this.current.update((s) => ({ ...s, sendMode }));
	}

	dismissStatus(): void {
		this.current.update((s) => ({ ...s, status: null }));
	}

	async addFiles(files: readonly File[]): Promise<void> {
		const imageFiles = files.filter((f) => f.type.startsWith("image/"));
		if (imageFiles.length === 0) return;
		const loaded: WebComposerImage[] = [];
		for (const file of imageFiles) {
			try {
				const data = await readFileAsBase64(file);
				loaded.push({
					id: randomId(),
					name: file.name || "image.png",
					mimeType: file.type || "image/png",
					data,
				});
			} catch {
				this.toasts.show({
					variant: "error",
					title: "Failed to read image",
					description: file.name,
				});
			}
		}
		if (loaded.length > 0) {
			this.current.update((s) => ({
				...s,
				images: [...s.images, ...loaded],
			}));
		}
	}

	removeImage(id: string): void {
		this.current.update((s) => ({
			...s,
			images: s.images.filter((img) => img.id !== id),
		}));
	}

	running(): boolean {
		const target = this.targetSignal();
		if (!target) return false;
		const runtime = this.chatSessions().find(
			(s) => s.sessionKey === target.sessionKey,
		);
		return runtime ? chatRuntimeBusy(runtime) : false;
	}

	restoreQueuedDraft(
		target: HostQueueTarget,
		submissions: readonly ChatSubmission[],
	): void {
		if (submissions.length === 0) return;
		const text = submissions
			.map((sub) => sub.text)
			.filter(Boolean)
			.join("\n\n");
		if (!text) return;
		const active = this.targetSignal();
		if (active?.sessionKey === target.sessionKey) {
			this.current.update((s) => ({
				...s,
				value: [text, s.value].filter(Boolean).join("\n\n"),
			}));
		} else {
			const prev = this.drafts.get(target.sessionKey);
			this.drafts.set(target.sessionKey, {
				value: [text, prev?.value].filter(Boolean).join("\n\n"),
				images: prev?.images ?? [],
			});
		}
	}

	async send(): Promise<void> {
		const target = this.targetSignal();
		if (!target) return;
		const cur = this.current();
		const text = cur.value.trim();
		if (!text && cur.images.length === 0) return;

		const wireImages: ChatImageAttachment[] = cur.images.map((img) => ({
			id: img.id,
			name: img.name,
			size: Math.ceil((img.data.length * 3) / 4),
			data: img.data,
			mimeType: img.mimeType,
		}));
		const submission = createChatSubmission(text, wireImages);

		// Clear composer immediately for responsive feel; restore on error.
		this.current.update((s) => ({
			...s,
			value: "",
			images: [],
			sending: true,
			status: null,
		}));

		try {
			if (this.running()) {
				await this.queue.enqueue(target, cur.sendMode, submission);
				return;
			}

			const prepared = await this.runConfig.prepareToSend(
				target.sessionKey,
				async () => {
					await this.client.startChat({
						sessionKey: target.sessionKey,
						projectId: target.projectId,
						sessionPath: target.sessionPath,
					});
					return true;
				},
			);
			if (!prepared) {
				throw new Error(
					this.runConfig.state()?.error ||
						"Failed to apply model or thinking configuration before sending.",
				);
			}

			const clientRequestId = randomId();
			const command: Record<string, unknown> = {
				type: "prompt",
				message: submission.message ?? submission.text,
				...(wireImages.length > 0
					? {
							images: wireImages.map((img) => ({
								type: "image",
								data: img.data,
								mimeType: img.mimeType,
							})),
						}
					: {}),
			};
			const outcome = await requestPiRpcOutcome(
				this.client,
				target.sessionKey,
				command,
				undefined,
				undefined,
				undefined,
				clientRequestId,
			);
			if (outcome.type === "reply" && outcome.reply.success === false) {
				throw new Error(outcome.reply.error || "Prompt rejected by Pi");
			}
			if (outcome.type === "unconfirmed") {
				this.current.update((s) => ({
					...s,
					status:
						"Delivery was not confirmed. Check the conversation before resending.",
				}));
			}
			void this.runConfig.refresh();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.current.update((s) => ({
				...s,
				value: [text, s.value].filter(Boolean).join("\n\n"),
				images: [...cur.images, ...s.images],
				status: message,
			}));
			this.toasts.show({
				variant: "error",
				title: "Send failed",
				description: message,
			});
		} finally {
			this.current.update((s) => ({ ...s, sending: false }));
		}
	}

	async stop(): Promise<void> {
		const target = this.targetSignal();
		if (!target) return;
		try {
			await this.queue.clearForStop(target, this, () =>
				this.client.interruptChat(target.sessionKey),
			);
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.toasts.show({
				variant: "error",
				title: "Failed to stop turn",
				description: message,
			});
		}
	}
}
