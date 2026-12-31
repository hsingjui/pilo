import { type Accessor, signal } from "@pilo-reactive";

import type { ChatSessionRuntimeState } from "@shared/api/chat-session-types";
import type { HostClient } from "@shared/api/host-client";
import type { ChatQueueEntry, ChatQueueKind } from "@shared/api/host-methods";
import type { PiCommand } from "@shared/api/pi-runtime-types";
import {
	prepareMentionDraftForEnhancement,
	restoreMentionDraftFromEnhancement,
} from "@shared/chat/chat-mentions";
import {
	chatRuntimeBusy,
	chatRuntimeHasOpenTurn,
	chatRuntimeProcessLive,
} from "@shared/chat/chat-session-runtime-model";
import {
	type ChatImageAttachment,
	type ChatSubmission,
	chatSubmissionMessage,
	createChatSubmission,
	MAX_CHAT_IMAGE_BYTES,
	MAX_CHAT_IMAGE_COUNT,
	MAX_CHAT_IMAGE_TOTAL_BYTES,
	resolveChatImageMimeType,
	summarizeChatImages,
} from "@shared/chat/chat-submission";
import type { SessionMention } from "@shared/chat/session-mentions";
import { piModelSupportsImages } from "@shared/pi-model-selection";
import { promptEnhancementModel } from "@shared/prompt-enhancement";
import { randomId } from "@shared/random-id";

import { isTemporarySessionKey } from "../../../app/state/app-state";
import { t } from "../../../app/state/i18n";
import type { ChatRunConfigStore } from "../../../app/state/chat-run-config";
import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import type {
	HostChatQueueStore,
	HostQueueDraftRestorer,
	HostQueueTarget,
} from "../remote/host-chat-queue";
import type { WebAppToasts } from "../shell/toasts";
import {
	DEFAULT_SEND_RETRY_DELAYS_MS,
	formatOutgoingText,
	isRejectedSendError,
	isRetryableSendError,
	parseBuiltInSlashCommand,
	readFileAsBase64,
	readPersistedDrafts,
	readPromptDisposition,
	waitMs,
	writePersistedDraft,
} from "./composer-helpers";

export type WebSendMode = ChatQueueKind | "send_now";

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
	sendMode: WebSendMode;
	sending: boolean;
	status: string | null;
}

interface DraftSnapshot {
	value: string;
	images: WebComposerImage[];
	mentions: string[];
}

interface SendAttempt<T> {
	sessionKey: string;
	draft: DraftSnapshot;
	refreshRunConfig: boolean;
	rejectedTitle?: string;
	submit: () => Promise<T>;
}

type SendAttemptOutcome<T> =
	| { ok: true; value: T }
	| { ok: false; reason: "aborted" | "rejected" | "unknown" };

export type WebComposerTranscript = Pick<
	ChatTranscriptStore,
	"submitLocal" | "setLocalStatus" | "dropLocal"
> &
	Partial<Pick<ChatTranscriptStore, "hasLiveTurn">>;

const MAX_HISTORY_PER_PROJECT = 30;
const EMPTY_SESSIONS: ReadonlyMap<string, SessionMention> = new Map();

export class WebComposerController implements HostQueueDraftRestorer {
	private readonly client: HostClient;
	private readonly queue: HostChatQueueStore;
	private readonly runConfig: ChatRunConfigStore;
	private readonly toasts: WebAppToasts;
	private readonly chatSessions: Accessor<readonly ChatSessionRuntimeState[]>;
	private readonly transcript?: WebComposerTranscript;
	private readonly onNewChat?: () => void;
	private readonly onCompact?: (instructions?: string) => Promise<void> | void;
	private readonly onSuggestionDismissed?: () => void;
	private readonly drafts = new Map<
		string,
		{
			value: string;
			images: WebComposerImage[];
			mentions: string[];
			suggestion: string | null;
		}
	>();
	private readonly projectHistory = new Map<string, string[]>();
	private historyIndex = -1;
	private historyDraftBackup = "";
	private readonly localImageUrls = new Map<string, string>();
	private readonly retryDelaysMs: readonly number[];
	private readonly lifetime = new AbortController();
	private readonly targetSignal = signal<HostQueueTarget | null>(null);
	private readonly sendNowOverride = signal(false);
	private readonly lastSubmissionSignal = signal<{ sessionKey: string } | null>(
		null,
	);
	private readonly submittedDraftKeys = new Set<string>();
	private readonly lastDraftSubmissionSignal = signal<{
		projectId: string;
		sessionKey: string;
	} | null>(null);
	private readonly current = signal<Omit<WebComposerState, "sendMode">>({
		value: "",
		images: [],
		mentions: [],
		suggestion: null,
		previousBeforeEnhance: null,
		enhancing: false,
		sending: false,
		status: null,
	});
	private enhanceRequestId = 0;

	readonly state: Accessor<WebComposerState> = () => ({
		...this.current(),
		sendMode:
			this.sendNowOverride() && this.running()
				? "send_now"
				: this.runConfig.sendMode(),
	});
	readonly target: Accessor<HostQueueTarget | null> = this.targetSignal;
	readonly lastSubmission: Accessor<{ sessionKey: string } | null> =
		this.lastSubmissionSignal;
	readonly lastDraftSubmission: Accessor<{
		projectId: string;
		sessionKey: string;
	} | null> = this.lastDraftSubmissionSignal;

	constructor(deps: {
		client: HostClient;
		queue: HostChatQueueStore;
		runConfig: ChatRunConfigStore;
		toasts: WebAppToasts;
		chatSessions: Accessor<readonly ChatSessionRuntimeState[]>;
		transcript?: WebComposerTranscript;
		retryDelaysMs?: readonly number[];
		onNewChat?: () => void;
		onCompact?: (instructions?: string) => Promise<void> | void;
		onSuggestionDismissed?: () => void;
	}) {
		this.client = deps.client;
		this.queue = deps.queue;
		this.runConfig = deps.runConfig;
		this.toasts = deps.toasts;
		this.chatSessions = deps.chatSessions;
		this.transcript = deps.transcript;
		this.retryDelaysMs = deps.retryDelaysMs ?? DEFAULT_SEND_RETRY_DELAYS_MS;
		this.onNewChat = deps.onNewChat;
		this.onCompact = deps.onCompact;
		this.onSuggestionDismissed = deps.onSuggestionDismissed;
	}

	resolveLocalImageUrl = (imageId: string): string | undefined =>
		this.localImageUrls.get(imageId);

	dispose(): void {
		this.lifetime.abort();
	}

	private persistCurrentDraft(): void {
		const target = this.targetSignal();
		if (!target) return;
		const cur = this.current();
		writePersistedDraft(target.sessionKey, cur.value, cur.mentions);
	}

	setTarget(target: HostQueueTarget | null): void {
		const prev = this.targetSignal();
		if (prev?.sessionKey === target?.sessionKey) {
			if (
				prev &&
				target &&
				(prev.sessionPath !== target.sessionPath ||
					prev.projectId !== target.projectId)
			) {
				this.targetSignal.set(target);
			}
			return;
		}
		if (prev) {
			const cur = this.current();
			this.drafts.set(prev.sessionKey, {
				value: cur.value,
				images: cur.images,
				mentions: cur.mentions,
				suggestion: cur.suggestion,
			});
			writePersistedDraft(prev.sessionKey, cur.value, cur.mentions);
		}
		this.targetSignal.set(target);
		this.sendNowOverride.set(false);
		this.historyIndex = -1;
		this.historyDraftBackup = "";

		const memoryDraft = target ? this.drafts.get(target.sessionKey) : undefined;
		const persisted =
			!memoryDraft && target
				? readPersistedDrafts()[target.sessionKey]
				: undefined;
		this.current.update((s) => ({
			...s,
			value: memoryDraft?.value ?? persisted?.value ?? "",
			images: memoryDraft?.images ?? [],
			mentions: memoryDraft?.mentions ?? persisted?.mentions ?? [],
			suggestion: memoryDraft?.suggestion ?? null,
			previousBeforeEnhance: null,
			enhancing: false,
			status: null,
		}));
	}

	setValue(value: string): void {
		this.historyIndex = -1;
		this.current.update((s) => ({
			...s,
			value,
			previousBeforeEnhance: null,
		}));
		this.persistCurrentDraft();
	}

	navigateHistory(direction: "up" | "down"): boolean {
		const projectId = this.targetSignal()?.projectId;
		if (!projectId) return false;
		const list = this.projectHistory.get(projectId);
		if (!list || list.length === 0) return false;

		if (direction === "up") {
			if (this.historyIndex === -1) {
				this.historyDraftBackup = this.current().value;
				this.historyIndex = list.length - 1;
			} else if (this.historyIndex > 0) {
				this.historyIndex -= 1;
			} else {
				return false;
			}
			const nextVal = list[this.historyIndex] ?? "";
			this.current.update((s) => ({ ...s, value: nextVal }));
			return true;
		}

		if (this.historyIndex === -1) return false;
		if (this.historyIndex < list.length - 1) {
			this.historyIndex += 1;
			const nextVal = list[this.historyIndex] ?? "";
			this.current.update((s) => ({ ...s, value: nextVal }));
			return true;
		}
		this.historyIndex = -1;
		this.current.update((s) => ({ ...s, value: this.historyDraftBackup }));
		return true;
	}

	setSendMode(sendMode: WebSendMode): void {
		if (sendMode === "send_now") {
			this.sendNowOverride.set(true);
			return;
		}
		this.sendNowOverride.set(false);
		void this.runConfig.setSendMode(sendMode);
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
		this.persistCurrentDraft();
	}

	removeMention(filePath: string): void {
		this.current.update((s) => ({
			...s,
			mentions: s.mentions.filter((item) => item !== filePath),
		}));
		this.persistCurrentDraft();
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

	async loadLiveCommands(): Promise<PiCommand[]> {
		const target = this.targetSignal();
		if (!target) return [];
		const runtime = this.chatSessions().find(
			(s) => s.sessionKey === target.sessionKey,
		);
		if (!chatRuntimeProcessLive(runtime)) return [];
		try {
			const res = await this.client.sendChatRpc(target.sessionKey, {
				type: "get_commands",
			});
			const raw = res?.response as
				| { data?: { commands?: PiCommand[] }; commands?: PiCommand[] }
				| undefined;
			const list = raw?.data?.commands ?? raw?.commands;
			return Array.isArray(list) ? list : [];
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
		this.persistCurrentDraft();
		this.onSuggestionDismissed?.();
	}

	dismissSuggestion(): void {
		if (!this.current().suggestion) return;
		this.current.update((s) => ({ ...s, suggestion: null }));
		this.onSuggestionDismissed?.();
	}

	async enhanceDraft(
		sessionMentions: ReadonlyMap<string, SessionMention> = EMPTY_SESSIONS,
	): Promise<void> {
		const target = this.targetSignal();
		const cur = this.current();
		const raw = cur.value.trim();
		if (!target || !raw || cur.enhancing) return;
		const requestId = ++this.enhanceRequestId;
		this.current.update((s) => ({ ...s, enhancing: true, status: null }));
		try {
			const prepared = prepareMentionDraftForEnhancement(
				cur.value,
				sessionMentions,
			);
			const activeModel = this.runConfig.state()?.model ?? null;
			const enhanced = await this.client.enhancePrompt(
				target.projectId,
				prepared.text,
				promptEnhancementModel(activeModel),
			);
			if (requestId !== this.enhanceRequestId) return;
			const restored = restoreMentionDraftFromEnhancement(
				enhanced,
				prepared.placeholders,
				sessionMentions,
			).trim();
			if (restored) {
				this.current.update((s) => ({
					...s,
					value: restored,
					previousBeforeEnhance: cur.value,
				}));
				this.persistCurrentDraft();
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
		this.persistCurrentDraft();
	}

	dismissEnhanceNotice(): void {
		this.current.update((s) => ({ ...s, previousBeforeEnhance: null }));
	}

	async addFiles(files: readonly File[]): Promise<void> {
		if (files.length === 0) return;
		const target = this.targetSignal();
		const imageFiles: File[] = [];
		const otherFiles: File[] = [];

		for (const file of files) {
			const mime = resolveChatImageMimeType({
				name: file.name,
				type: file.type,
			});
			if (mime) imageFiles.push(file);
			else otherFiles.push(file);
		}

		if (imageFiles.length > 0) {
			const activeModel = this.runConfig.state()?.model ?? null;
			if (activeModel && !piModelSupportsImages(activeModel)) {
				this.current.update((s) => ({
					...s,
					status: t("chat.imageUnsupported"),
				}));
			} else {
				const existingImages = this.current().images;
				let currentCount = existingImages.length;
				let currentBytes = existingImages.reduce(
					(sum, img) => sum + Math.ceil((img.data.length * 3) / 4),
					0,
				);
				const loaded: WebComposerImage[] = [];
				let limitError: string | null = null;

				for (const file of imageFiles) {
					if (currentCount >= MAX_CHAT_IMAGE_COUNT) {
						limitError = t("chat.maxImages", {
							count: MAX_CHAT_IMAGE_COUNT,
						});
						break;
					}
					if (file.size > MAX_CHAT_IMAGE_BYTES) {
						limitError = t("chat.imageTooLarge", { name: file.name });
						continue;
					}
					if (currentBytes + file.size > MAX_CHAT_IMAGE_TOTAL_BYTES) {
						limitError = t("chat.imagesTooLarge");
						break;
					}
					try {
						// oxlint-disable-next-line no-await-in-loop -- Bounded per-file validation and read.
						const data = await readFileAsBase64(file);
						const id = randomId();
						const mimeType =
							resolveChatImageMimeType({ name: file.name, type: file.type }) ||
							file.type ||
							"image/png";
						this.localImageUrls.set(id, `data:${mimeType};base64,${data}`);
						loaded.push({
							id,
							name: file.name || "image.png",
							mimeType,
							data,
						});
						currentCount += 1;
						currentBytes += file.size;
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
						status: limitError,
					}));
				} else if (limitError) {
					this.current.update((s) => ({ ...s, status: limitError }));
				}
			}
		}

		// Upload non-image files to Host and attach as @path mentions.
		if (otherFiles.length > 0 && target?.projectId) {
			for (const file of otherFiles) {
				try {
					// oxlint-disable-next-line no-await-in-loop -- Upload sequentially to avoid flooding the connection.
					const bytes = new Uint8Array(await file.arrayBuffer());
					// oxlint-disable-next-line no-await-in-loop
					const uploadedPath = await this.client.uploadChatFile(
						target.projectId,
						file.name || "attachment",
						bytes,
					);
					if (uploadedPath) {
						this.addMention(uploadedPath);
					}
				} catch (error) {
					this.toasts.show({
						variant: "error",
						title: t("common.loadFailed"),
						description: error instanceof Error ? error.message : file.name,
					});
				}
			}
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
		return Boolean(
			(runtime ? chatRuntimeBusy(runtime) : false) ||
			this.transcript?.hasLiveTurn?.(target.sessionKey),
		);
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
		const restoredImages: WebComposerImage[] = submissions.flatMap((sub) =>
			(sub.images ?? []).map((img) => {
				const id = img.id || randomId();
				this.localImageUrls.set(id, `data:${img.mimeType};base64,${img.data}`);
				return {
					id,
					name: img.name || "image.png",
					mimeType: img.mimeType,
					data: img.data,
				};
			}),
		);
		if (!text && restoredImages.length === 0) return;
		const active = this.targetSignal();
		if (active?.sessionKey === target.sessionKey) {
			this.current.update((s) => ({
				...s,
				value: [text, s.value].filter(Boolean).join("\n\n"),
				images: [...restoredImages, ...s.images],
			}));
			this.persistCurrentDraft();
		} else {
			const prev = this.drafts.get(target.sessionKey);
			const value = [text, prev?.value].filter(Boolean).join("\n\n");
			const mentions = prev?.mentions ?? [];
			this.drafts.set(target.sessionKey, {
				value,
				images: [...restoredImages, ...(prev?.images ?? [])],
				mentions,
				suggestion: prev?.suggestion ?? null,
			});
			writePersistedDraft(target.sessionKey, value, mentions);
		}
	}

	async recallQueuedEntry(entry: ChatQueueEntry): Promise<void> {
		const target = this.targetSignal();
		if (!target) return;
		await this.queue.remove(target.sessionKey, entry.id);
		const submission = createChatSubmission(
			entry.submission.text,
			Array.isArray(entry.submission.images)
				? (entry.submission.images as ChatImageAttachment[])
				: [],
			entry.submission.message,
		);
		this.restoreQueuedDraft(target, [submission]);
	}

	async interruptAndSendQueued(entry: ChatQueueEntry): Promise<void> {
		const target = this.targetSignal();
		if (!target || this.current().sending || this.lifetime.signal.aborted)
			return;
		this.current.update((s) => ({ ...s, sending: true, status: null }));
		try {
			const selected = await this.interruptAndRestoreDraft(target, entry.id);
			if (!selected) {
				this.toasts.show({ variant: "error", title: t("chat.retrieveFailed") });
				return;
			}
			const submission = createChatSubmission(
				selected.text,
				Array.isArray(selected.images)
					? (selected.images as ChatImageAttachment[])
					: [],
				selected.message,
			);
			if (this.lifetime.signal.aborted) {
				this.restoreQueuedDraft(target, [submission]);
				return;
			}
			const draft: DraftSnapshot = {
				value: submission.text,
				images: (submission.images ?? []).map((img) => ({
					id: img.id || randomId(),
					name: img.name || "image.png",
					mimeType: img.mimeType,
					data: img.data,
				})),
				mentions: [],
			};
			await this.sendDirectPrompt(target, submission, draft);
		} catch (error) {
			this.toasts.show({
				variant: "error",
				title: t("chat.retrieveFailed"),
				description: error instanceof Error ? error.message : String(error),
			});
		} finally {
			this.sendNowOverride.set(false);
			this.current.update((s) => ({ ...s, sending: false }));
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
			this.persistCurrentDraft();
		} else {
			const prev = this.drafts.get(sessionKey);
			const value = [draft.value, prev?.value].filter(Boolean).join("\n\n");
			const mentions = [...draft.mentions, ...(prev?.mentions ?? [])];
			this.drafts.set(sessionKey, {
				value,
				images: [...draft.images, ...(prev?.images ?? [])],
				mentions,
				suggestion: prev?.suggestion ?? null,
			});
			writePersistedDraft(sessionKey, value, mentions);
		}
	}

	private setSessionStatus(sessionKey: string, status: string | null): void {
		if (this.targetSignal()?.sessionKey === sessionKey) {
			this.current.update((s) => ({ ...s, status }));
		}
	}

	private recordHistory(projectId: string, value: string): void {
		const trimmed = value.trim();
		if (!trimmed) return;
		const prev = this.projectHistory.get(projectId) ?? [];
		if (prev[prev.length - 1] === trimmed) return;
		const next = [...prev.slice(-(MAX_HISTORY_PER_PROJECT - 1)), trimmed];
		this.projectHistory.set(projectId, next);
		this.historyIndex = -1;
	}

	private async submitWithRetry<T>({
		sessionKey,
		draft,
		refreshRunConfig,
		rejectedTitle,
		submit,
	}: SendAttempt<T>): Promise<SendAttemptOutcome<T>> {
		const { signal } = this.lifetime;
		for (let attempt = 0; attempt <= this.retryDelaysMs.length; attempt += 1) {
			if (attempt > 0) {
				// oxlint-disable-next-line no-await-in-loop -- Bounded sequential backoff for idempotent retry.
				await waitMs(this.retryDelaysMs[attempt - 1], signal);
			}
			if (signal.aborted) return { ok: false, reason: "aborted" };
			try {
				// oxlint-disable-next-line no-await-in-loop -- Bounded sequential retry with the same clientRequestId.
				const value = await submit();
				if (signal.aborted) return { ok: false, reason: "aborted" };
				this.setSessionStatus(sessionKey, null);
				if (
					refreshRunConfig &&
					this.targetSignal()?.sessionKey === sessionKey
				) {
					void this.runConfig.refresh();
				}
				return { ok: true, value };
			} catch (error) {
				if (signal.aborted) return { ok: false, reason: "aborted" };
				if (isRejectedSendError(error)) {
					const message =
						error instanceof Error ? error.message : String(error);
					this.restoreDraft(sessionKey, draft);
					this.setSessionStatus(sessionKey, message);
					this.toasts.show({
						variant: "error",
						title: rejectedTitle ?? t("common.unknownError"),
						description: message,
					});
					return { ok: false, reason: "rejected" };
				}
				if (!isRetryableSendError(error)) break;
			}
		}

		this.setSessionStatus(sessionKey, t("chat.promptOutcomeUnknown"));
		return { ok: false, reason: "unknown" };
	}

	private async sendDirectPrompt(
		target: HostQueueTarget,
		submission: ChatSubmission,
		draft: DraftSnapshot,
		interrupt = false,
	): Promise<void> {
		const wireImages = submission.images ?? [];
		let localMessageId: string | null = null;
		const dropLocal = () => {
			if (!localMessageId) return;
			const id = localMessageId;
			localMessageId = null;
			this.transcript?.dropLocal(id);
		};

		try {
			if (interrupt) {
				await this.interruptAndRestoreDraft(target);
			}
			const runtime = this.chatSessions().find(
				(s) => s.sessionKey === target.sessionKey,
			);
			const clientRequestId = randomId();
			const outgoingMessage = chatSubmissionMessage(submission);
			this.lastSubmissionSignal.set({ sessionKey: target.sessionKey });
			if (
				!target.sessionPath &&
				!isTemporarySessionKey(target.sessionKey) &&
				!this.submittedDraftKeys.has(target.sessionKey)
			) {
				this.submittedDraftKeys.add(target.sessionKey);
				this.lastDraftSubmissionSignal.set({
					projectId: target.projectId,
					sessionKey: target.sessionKey,
				});
			}
			localMessageId =
				this.transcript?.submitLocal(
					target.sessionKey,
					outgoingMessage,
					summarizeChatImages(wireImages),
					target,
				) ?? null;
			if (localMessageId) {
				this.transcript?.setLocalStatus(
					localMessageId,
					chatRuntimeProcessLive(runtime) ? "sending" : "starting",
				);
			}

			await this.client.startChat({
				sessionKey: target.sessionKey,
				projectId: target.projectId,
				sessionPath: target.sessionPath,
			});
			if (this.lifetime.signal.aborted) {
				dropLocal();
				return;
			}

			if (localMessageId) {
				this.transcript?.setLocalStatus(localMessageId, "sending");
			}

			const command: Record<string, unknown> = {
				type: "prompt",
				message: outgoingMessage,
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
			const outcome = await this.submitWithRetry({
				sessionKey: target.sessionKey,
				draft,
				refreshRunConfig: true,
				submit: () =>
					this.client.sendChatRpc(target.sessionKey, command, clientRequestId),
			});
			if (!outcome.ok) {
				dropLocal();
				return;
			}
			if (localMessageId) {
				const disposition = readPromptDisposition(outcome.value);
				if (disposition === "queued") {
					dropLocal();
				} else if (disposition === "handled") {
					const latestState = await this.client
						.chatState(target.sessionKey)
						.catch(() => null);
					if (chatRuntimeHasOpenTurn(latestState)) {
						this.transcript?.setLocalStatus(localMessageId, undefined);
					} else {
						dropLocal();
					}
				} else {
					this.transcript?.setLocalStatus(localMessageId, undefined);
				}
			}
		} catch (error) {
			dropLocal();
			if (this.lifetime.signal.aborted) return;
			const message = error instanceof Error ? error.message : String(error);
			this.restoreDraft(target.sessionKey, draft);
			this.setSessionStatus(target.sessionKey, message);
			this.toasts.show({
				variant: "error",
				title: t("common.unknownError"),
				description: message,
			});
		}
	}

	async send(): Promise<void> {
		const target = this.targetSignal();
		if (!target || this.current().sending || this.lifetime.signal.aborted)
			return;
		const cur = this.state();
		const text = formatOutgoingText(cur.value, cur.mentions);
		if (!text && cur.images.length === 0) return;

		// Local built-in slash command interception (/new, /compact)
		const slash = parseBuiltInSlashCommand(
			text,
			cur.images.length > 0 || cur.mentions.length > 0,
		);
		if (slash) {
			this.current.update((s) => ({
				...s,
				value: "",
				suggestion: null,
				previousBeforeEnhance: null,
				status: null,
			}));
			this.persistCurrentDraft();
			if (slash.type === "new") {
				this.onNewChat?.();
				return;
			}
			if (slash.type === "compact") {
				await this.onCompact?.(slash.instructions);
				return;
			}
		}

		const draft: DraftSnapshot = {
			value: cur.value,
			images: cur.images,
			mentions: cur.mentions,
		};
		this.recordHistory(target.projectId, cur.value);

		const wireImages: ChatImageAttachment[] = cur.images.map((img) => ({
			id: img.id,
			name: img.name,
			size: Math.ceil((img.data.length * 3) / 4),
			data: img.data,
			mimeType: img.mimeType,
		}));
		const submission = createChatSubmission(text, wireImages);
		const wasRunning = this.running();
		const sendNow = wasRunning && cur.sendMode === "send_now";
		const queueKind: ChatQueueKind =
			cur.sendMode === "send_now" ? this.runConfig.sendMode() : cur.sendMode;

		this.sendNowOverride.set(false);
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
		writePersistedDraft(target.sessionKey, "", []);

		try {
			if (wasRunning && !sendNow) {
				this.lastSubmissionSignal.set({ sessionKey: target.sessionKey });
				const clientRequestId = randomId();
				const finishPreview = this.queue.previewEnqueue(
					target.sessionKey,
					queueKind,
					submission,
					clientRequestId,
				);
				try {
					const outcome = await this.submitWithRetry({
						sessionKey: target.sessionKey,
						draft,
						refreshRunConfig: false,
						rejectedTitle: t("chat.promptNotSent"),
						submit: () =>
							this.queue.enqueue(
								target,
								queueKind,
								submission,
								undefined,
								undefined,
								clientRequestId,
							),
					});
					if (!outcome.ok && outcome.reason === "unknown") {
						this.toasts.show({
							variant: "error",
							title: t("chat.promptOutcomeUnknown"),
						});
					}
				} finally {
					finishPreview();
				}
				return;
			}

			await this.sendDirectPrompt(target, submission, draft, sendNow);
		} finally {
			this.current.update((s) => ({ ...s, sending: false }));
		}
	}

	private interruptAndRestoreDraft(target: HostQueueTarget, entryId?: string) {
		return this.queue.clearForStop(target, this, () =>
			this.client.interruptChat(target.sessionKey, undefined, entryId),
		);
	}

	async stop(): Promise<void> {
		const target = this.targetSignal();
		if (!target) return;
		this.sendNowOverride.set(false);
		try {
			await this.interruptAndRestoreDraft(target);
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
