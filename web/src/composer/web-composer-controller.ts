import { type Accessor, signal } from "@pilo-reactive";

import type { ChatSessionRuntimeState } from "@shared/api/chat-session-types";
import type { HostClient } from "@shared/api/host-client";
import type { ChatQueueKind } from "@shared/api/host-methods";
import { chatRuntimeBusy } from "@shared/chat/chat-session-runtime-model";
import {
	type ChatImageAttachment,
	type ChatSubmission,
	createChatSubmission,
} from "@shared/chat/chat-submission";
import { randomId } from "@shared/random-id";

import { requestPiRpcOutcome } from "../../../app/client/chat-rpc";
import { t } from "../../../app/shell/i18n";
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
	mentions: string[];
	suggestion: string | null;
	previousBeforeEnhance: string | null;
	enhancing: boolean;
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

function formatOutgoingText(text: string, mentions: readonly string[]): string {
	const trimmed = text.trim();
	if (mentions.length === 0) return trimmed;
	const prefix = mentions.map((path) => `@${path}`).join(" ");
	return trimmed ? `${prefix}\n\n${trimmed}` : prefix;
}

export class WebComposerController implements HostQueueDraftRestorer {
	private readonly client: HostClient;
	private readonly queue: HostChatQueueStore;
	private readonly runConfig: ChatRunConfigStore;
	private readonly toasts: WebAppToasts;
	private readonly chatSessions: Accessor<readonly ChatSessionRuntimeState[]>;
	private readonly drafts = new Map<
		string,
		{
			value: string;
			images: WebComposerImage[];
			mentions: string[];
			suggestion: string | null;
		}
	>();
	private readonly localImageUrls = new Map<string, string>();
	private readonly targetSignal = signal<HostQueueTarget | null>(null);
	private readonly current = signal<WebComposerState>({
		value: "",
		images: [],
		mentions: [],
		suggestion: null,
		previousBeforeEnhance: null,
		enhancing: false,
		sendMode: "follow_up",
		sending: false,
		status: null,
	});
	private enhanceRequestId = 0;

	readonly state: Accessor<WebComposerState> = this.current;
	readonly target: Accessor<HostQueueTarget | null> = this.targetSignal;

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

	resolveLocalImageUrl = (imageId: string): string | undefined =>
		this.localImageUrls.get(imageId);

	setTarget(target: HostQueueTarget | null): void {
		const prev = this.targetSignal();
		if (prev?.sessionKey === target?.sessionKey) return;
		if (prev) {
			const cur = this.current();
			this.drafts.set(prev.sessionKey, {
				value: cur.value,
				images: cur.images,
				mentions: cur.mentions,
				suggestion: cur.suggestion,
			});
		}
		this.targetSignal.set(target);
		const nextDraft = target ? this.drafts.get(target.sessionKey) : undefined;
		this.current.update((s) => ({
			...s,
			value: nextDraft?.value ?? "",
			images: nextDraft?.images ?? [],
			mentions: nextDraft?.mentions ?? [],
			suggestion: nextDraft?.suggestion ?? null,
			previousBeforeEnhance: null,
			enhancing: false,
			status: null,
		}));
	}

	setValue(value: string): void {
		this.current.update((s) => ({
			...s,
			value,
			previousBeforeEnhance: null,
		}));
	}

	setSendMode(sendMode: ChatQueueKind): void {
		this.current.update((s) => ({ ...s, sendMode }));
	}

	dismissStatus(): void {
		this.current.update((s) => ({ ...s, status: null }));
	}

	addMention(filePath: string): void {
		const normalized = filePath.trim();
		if (!normalized) return;
		this.current.update((s) =>
			s.mentions.includes(normalized)
				? s
				: { ...s, mentions: [...s.mentions, normalized] },
		);
	}

	removeMention(filePath: string): void {
		this.current.update((s) => ({
			...s,
			mentions: s.mentions.filter((item) => item !== filePath),
		}));
	}

	async searchProjectFiles(query: string): Promise<string[]> {
		const projectId = this.targetSignal()?.projectId;
		if (!projectId) return [];
		try {
			return await this.client.searchProjectFiles(projectId, query);
		} catch {
			return [];
		}
	}

	setSuggestion(sessionKey: string, text: string | null): void {
		const active = this.targetSignal();
		const normalized = text?.trim() || null;
		if (active?.sessionKey === sessionKey) {
			this.current.update((s) => ({ ...s, suggestion: normalized }));
		} else {
			const prev = this.drafts.get(sessionKey);
			this.drafts.set(sessionKey, {
				value: prev?.value ?? "",
				images: prev?.images ?? [],
				mentions: prev?.mentions ?? [],
				suggestion: normalized,
			});
		}
	}

	adoptSuggestion(): void {
		const cur = this.current();
		if (!cur.suggestion) return;
		const combined = cur.value.trim()
			? `${cur.value.trim()}\n${cur.suggestion}`
			: cur.suggestion;
		this.current.update((s) => ({
			...s,
			value: combined,
			suggestion: null,
			previousBeforeEnhance: null,
		}));
	}

	dismissSuggestion(): void {
		this.current.update((s) => ({ ...s, suggestion: null }));
	}

	async enhanceDraft(): Promise<void> {
		const target = this.targetSignal();
		const cur = this.current();
		const raw = cur.value.trim();
		if (!target || !raw || cur.enhancing) return;
		const requestId = ++this.enhanceRequestId;
		this.current.update((s) => ({ ...s, enhancing: true, status: null }));
		try {
			const enhanced = await this.client.enhancePrompt(
				target.projectId,
				raw,
				null,
			);
			if (requestId !== this.enhanceRequestId) return;
			const trimmed = enhanced.trim();
			if (trimmed) {
				this.current.update((s) => ({
					...s,
					value: trimmed,
					previousBeforeEnhance: cur.value,
				}));
			}
		} catch (error) {
			if (requestId === this.enhanceRequestId) {
				const message = error instanceof Error ? error.message : String(error);
				this.current.update((s) => ({ ...s, status: message }));
				this.toasts.show({
					variant: "error",
					title: t("chat.enhancePromptFailed"),
					description: message,
				});
			}
		} finally {
			if (requestId === this.enhanceRequestId) {
				this.current.update((s) => ({ ...s, enhancing: false }));
			}
		}
	}

	cancelEnhance(): void {
		this.enhanceRequestId += 1;
		this.current.update((s) => ({ ...s, enhancing: false }));
	}

	undoEnhance(): void {
		const prev = this.current().previousBeforeEnhance;
		if (!prev) return;
		this.current.update((s) => ({
			...s,
			value: prev,
			previousBeforeEnhance: null,
		}));
	}

	async addFiles(files: readonly File[]): Promise<void> {
		const imageFiles = files.filter((f) => f.type.startsWith("image/"));
		if (imageFiles.length === 0) return;
		const loaded: WebComposerImage[] = [];
		for (const file of imageFiles) {
			try {
				const data = await readFileAsBase64(file);
				const id = randomId();
				const mimeType = file.type || "image/png";
				this.localImageUrls.set(id, `data:${mimeType};base64,${data}`);
				loaded.push({
					id,
					name: file.name || "image.png",
					mimeType,
					data,
				});
			} catch {
				this.toasts.show({
					variant: "error",
					title: t("common.loadFailed"),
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
				mentions: prev?.mentions ?? [],
				suggestion: prev?.suggestion ?? null,
			});
		}
	}

	async send(): Promise<void> {
		const target = this.targetSignal();
		if (!target) return;
		const cur = this.current();
		const text = formatOutgoingText(cur.value, cur.mentions);
		if (!text && cur.images.length === 0) return;

		const wireImages: ChatImageAttachment[] = cur.images.map((img) => ({
			id: img.id,
			name: img.name,
			size: Math.ceil((img.data.length * 3) / 4),
			data: img.data,
			mimeType: img.mimeType,
		}));
		const submission = createChatSubmission(text, wireImages);

		this.current.update((s) => ({
			...s,
			value: "",
			images: [],
			mentions: [],
			suggestion: null,
			previousBeforeEnhance: null,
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
					this.runConfig.state()?.error || t("common.unknownError"),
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
				throw new Error(outcome.reply.error || t("common.unknownError"));
			}
			if (outcome.type === "unconfirmed") {
				this.current.update((s) => ({
					...s,
					status: t("chat.promptUnconfirmed"),
				}));
			}
			void this.runConfig.refresh();
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			this.current.update((s) => ({
				...s,
				value: [cur.value, s.value].filter(Boolean).join("\n\n"),
				images: [...cur.images, ...s.images],
				mentions: [...cur.mentions, ...s.mentions],
				status: message,
			}));
			this.toasts.show({
				variant: "error",
				title: t("common.unknownError"),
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
				title: t("common.unknownError"),
				description: message,
			});
		}
	}
}
