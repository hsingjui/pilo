import { type Accessor, signal } from "@pilo-reactive";

import type { ChatSessionRuntimeState } from "@shared/api/chat-session-types";
import type { HostClient } from "@shared/api/host-client";
import { HostApiError, type ChatQueueKind } from "@shared/api/host-methods";
import { chatRuntimeBusy } from "@shared/chat/chat-session-runtime-model";
import {
	type ChatImageAttachment,
	type ChatSubmission,
	createChatSubmission,
} from "@shared/chat/chat-submission";
import { randomId } from "@shared/random-id";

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
	canRetry: boolean;
}

interface DraftSnapshot {
	value: string;
	images: WebComposerImage[];
	mentions: string[];
}

interface PendingSendRetry {
	target: HostQueueTarget;
	clientRequestId: string;
	draft: DraftSnapshot;
	refreshRunConfig: boolean;
	status: string;
	submit: () => Promise<void>;
}

const DEFAULT_SEND_RETRY_DELAYS_MS: readonly number[] = [250, 750];

function isRejectedSendError(error: unknown): boolean {
	return (
		error instanceof HostApiError &&
		(error.code === "conflict" ||
			error.code === "invalid_params" ||
			error.code === "unauthorized" ||
			error.code === "forbidden" ||
			error.code === "not_found")
	);
}

function isRetryableSendError(error: unknown): boolean {
	if (error instanceof HostApiError) {
		if (error.retryable) return true;
		return error.code === "internal";
	}
	return true;
}

function waitMs(ms: number, signal: AbortSignal): Promise<void> {
	if (ms <= 0) return Promise.resolve();
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener("abort", done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener("abort", done, { once: true });
	});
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
	private readonly pendingRetries = new Map<string, PendingSendRetry>();
	private readonly retryDelaysMs: readonly number[];
	private readonly lifetime = new AbortController();
	private readonly targetSignal = signal<HostQueueTarget | null>(null);
	private readonly current = signal<Omit<WebComposerState, "sendMode">>({
		value: "",
		images: [],
		mentions: [],
		suggestion: null,
		previousBeforeEnhance: null,
		enhancing: false,
		sending: false,
		status: null,
		canRetry: false,
	});
	private enhanceRequestId = 0;

	readonly state: Accessor<WebComposerState> = () => ({
		...this.current(),
		sendMode: this.runConfig.sendMode(),
	});
	readonly target: Accessor<HostQueueTarget | null> = this.targetSignal;

	constructor(deps: {
		client: HostClient;
		queue: HostChatQueueStore;
		runConfig: ChatRunConfigStore;
		toasts: WebAppToasts;
		chatSessions: Accessor<readonly ChatSessionRuntimeState[]>;
		retryDelaysMs?: readonly number[];
	}) {
		this.client = deps.client;
		this.queue = deps.queue;
		this.runConfig = deps.runConfig;
		this.toasts = deps.toasts;
		this.chatSessions = deps.chatSessions;
		this.retryDelaysMs = deps.retryDelaysMs ?? DEFAULT_SEND_RETRY_DELAYS_MS;
	}

	resolveLocalImageUrl = (imageId: string): string | undefined =>
		this.localImageUrls.get(imageId);

	dispose(): void {
		this.lifetime.abort();
		this.pendingRetries.clear();
	}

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
		const nextRetry = target
			? this.pendingRetries.get(target.sessionKey)
			: undefined;
		this.current.update((s) => ({
			...s,
			value: nextDraft?.value ?? "",
			images: nextDraft?.images ?? [],
			mentions: nextDraft?.mentions ?? [],
			suggestion: nextDraft?.suggestion ?? null,
			previousBeforeEnhance: null,
			enhancing: false,
			status: nextRetry?.status ?? null,
			canRetry: Boolean(nextRetry),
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
		void this.runConfig.setSendMode(sendMode);
	}

	dismissStatus(): void {
		const active = this.targetSignal();
		if (active) {
			this.pendingRetries.delete(active.sessionKey);
		}
		this.current.update((s) => ({ ...s, status: null, canRetry: false }));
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

	private restoreDraft(sessionKey: string, draft: DraftSnapshot): void {
		const active = this.targetSignal();
		if (active?.sessionKey === sessionKey) {
			this.current.update((s) => ({
				...s,
				value: [draft.value, s.value].filter(Boolean).join("\n\n"),
				images: [...draft.images, ...s.images],
				mentions: [...draft.mentions, ...s.mentions],
			}));
		} else {
			const prev = this.drafts.get(sessionKey);
			this.drafts.set(sessionKey, {
				value: [draft.value, prev?.value].filter(Boolean).join("\n\n"),
				images: [...draft.images, ...(prev?.images ?? [])],
				mentions: [...draft.mentions, ...(prev?.mentions ?? [])],
				suggestion: prev?.suggestion ?? null,
			});
		}
	}

	private setSessionStatus(
		sessionKey: string,
		status: string | null,
		canRetry: boolean,
	): void {
		if (this.targetSignal()?.sessionKey === sessionKey) {
			this.current.update((s) => ({ ...s, status, canRetry }));
		}
	}

	private async submitWithRetry(pending: PendingSendRetry): Promise<void> {
		const { sessionKey } = pending.target;
		const { signal } = this.lifetime;
		for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt += 1) {
			if (attempt > 0) {
				// oxlint-disable-next-line no-await-in-loop -- Bounded sequential backoff for idempotent retry.
				await waitMs(this.retryDelaysMs[attempt - 1], signal);
			}
			if (signal.aborted) return;
			try {
				// oxlint-disable-next-line no-await-in-loop -- Bounded sequential retry with the same clientRequestId.
				await pending.submit();
				if (signal.aborted) return;
				this.pendingRetries.delete(sessionKey);
				this.setSessionStatus(sessionKey, null, false);
				if (
					pending.refreshRunConfig &&
					this.targetSignal()?.sessionKey === sessionKey
				) {
					void this.runConfig.refresh();
				}
				return;
			} catch (error) {
				if (signal.aborted) return;
				if (isRejectedSendError(error)) {
					this.pendingRetries.delete(sessionKey);
					const message =
						error instanceof Error ? error.message : String(error);
					this.restoreDraft(sessionKey, pending.draft);
					this.setSessionStatus(sessionKey, message, false);
					this.toasts.show({
						variant: "error",
						title: t("common.unknownError"),
						description: message,
					});
					return;
				}
				if (!isRetryableSendError(error)) {
					this.pendingRetries.delete(sessionKey);
					this.setSessionStatus(
						sessionKey,
						t("chat.promptOutcomeUnknown"),
						false,
					);
					return;
				}
			}
		}

		const status = t("chat.promptOutcomeUnknown");
		this.pendingRetries.set(sessionKey, { ...pending, status });
		this.setSessionStatus(sessionKey, status, true);
	}

	async retrySend(): Promise<void> {
		const target = this.targetSignal();
		if (!target || this.current().sending || this.lifetime.signal.aborted)
			return;
		const pending = this.pendingRetries.get(target.sessionKey);
		if (!pending) return;
		this.current.update((s) => ({
			...s,
			sending: true,
			status: null,
			canRetry: false,
		}));
		try {
			await this.submitWithRetry(pending);
		} finally {
			this.current.update((s) => ({ ...s, sending: false }));
		}
	}

	async send(): Promise<void> {
		const target = this.targetSignal();
		if (!target || this.current().sending || this.lifetime.signal.aborted)
			return;
		const cur = this.state();
		const text = formatOutgoingText(cur.value, cur.mentions);
		if (!text && cur.images.length === 0) return;

		const draft: DraftSnapshot = {
			value: cur.value,
			images: cur.images,
			mentions: cur.mentions,
		};
		const wireImages: ChatImageAttachment[] = cur.images.map((img) => ({
			id: img.id,
			name: img.name,
			size: Math.ceil((img.data.length * 3) / 4),
			data: img.data,
			mimeType: img.mimeType,
		}));
		const submission = createChatSubmission(text, wireImages);

		this.pendingRetries.delete(target.sessionKey);
		this.current.update((s) => ({
			...s,
			value: "",
			images: [],
			mentions: [],
			suggestion: null,
			previousBeforeEnhance: null,
			sending: true,
			status: null,
			canRetry: false,
		}));

		try {
			const clientRequestId = randomId();
			if (this.running()) {
				await this.submitWithRetry({
					target,
					clientRequestId,
					draft,
					refreshRunConfig: false,
					status: "",
					submit: async () => {
						await this.queue.enqueue(
							target,
							cur.sendMode,
							submission,
							undefined,
							undefined,
							clientRequestId,
						);
					},
				});
				return;
			}

			await this.client.startChat({
				sessionKey: target.sessionKey,
				projectId: target.projectId,
				sessionPath: target.sessionPath,
			});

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
			await this.submitWithRetry({
				target,
				clientRequestId,
				draft,
				refreshRunConfig: true,
				status: "",
				submit: async () => {
					await this.client.sendChatRpc(
						target.sessionKey,
						command,
						clientRequestId,
					);
				},
			});
		} catch (error) {
			if (this.lifetime.signal.aborted) return;
			const message = error instanceof Error ? error.message : String(error);
			this.restoreDraft(target.sessionKey, draft);
			this.setSessionStatus(target.sessionKey, message, false);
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
