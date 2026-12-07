import {
	chatSessionKey,
	parseChatSessionKey,
} from "@shared/api/chat-session-key";
import type { ChatImageAttachment } from "@shared/chat/chat-submission";
import { runtimeSessionPathKey } from "@shared/chat/chat-session-runtime-model";
import { isDraftSessionId } from "../state/app-state";

/** The open chat the composer talks to. */
export type ComposerTarget = {
	sessionKey: string;
	projectId: string;
	sessionPath?: string | null;
};

export type ComposerDraft = {
	value: string;
	images: ChatImageAttachment[];
	imageOffsets?: ReadonlyMap<string, number>;
};

export type ComposerDraftTextStorage = {
	read: (target: ComposerTarget) => string | null;
	write: (target: ComposerTarget, value: string) => boolean;
};

export const EMPTY_DRAFT: ComposerDraft = { value: "", images: [] };

/** Append drafts without moving their images away from their own text. */
export function mergeComposerDrafts(
	drafts: readonly ComposerDraft[],
): ComposerDraft {
	let value = "";
	const images: ChatImageAttachment[] = [];
	const imageOffsets = new Map<string, number>();
	for (const draft of drafts) {
		if (value && draft.value) value += "\n\n";
		for (const image of draft.images) {
			images.push(image);
			imageOffsets.set(
				image.id,
				value.length +
					(draft.imageOffsets?.get(image.id) ?? draft.value.length),
			);
		}
		value += draft.value;
	}
	return {
		value,
		images,
		imageOffsets: imageOffsets.size ? imageOffsets : undefined,
	};
}

/**
 * Draft text and images are isolated per session (`sessionKey`) to avoid
 * cross-talk across parallel chats. New-chat drafts additionally persist in
 * `draftTextStorage` so they survive navigation and restarts.
 */
export class ComposerDraftRepository {
	private readonly drafts = new Map<string, ComposerDraft>();

	constructor(
		private readonly deps: {
			draftTextStorage?: ComposerDraftTextStorage;
			onUnsentDraft?: (target: ComposerTarget, text: string | null) => void;
		},
	) {}

	key({ sessionKey, projectId, sessionPath }: ComposerTarget) {
		const id = parseChatSessionKey(sessionKey)?.[1];
		return sessionPath && !(id && isDraftSessionId(id))
			? `file:${chatSessionKey(projectId, runtimeSessionPathKey(sessionPath))}`
			: sessionKey;
	}

	private storageTarget(target: ComposerTarget) {
		return this.key(target) === target.sessionKey
			? { ...target, sessionPath: undefined }
			: target;
	}

	for(target: ComposerTarget): ComposerDraft {
		const key = this.key(target);
		const cached = this.drafts.get(key);
		if (cached) return cached;
		const value = this.deps.draftTextStorage?.read(this.storageTarget(target));
		if (!value) return EMPTY_DRAFT;
		const restored = { ...EMPTY_DRAFT, value };
		this.drafts.set(key, restored);
		return restored;
	}

	cache(
		target: ComposerTarget,
		{ value, images, imageOffsets }: ComposerDraft,
	) {
		const key = this.key(target);
		const previous = this.drafts.get(key)?.value ?? "";
		// Keep empty drafts in memory when a failed storage write could leave stale text.
		if (value || images.length || this.deps.draftTextStorage)
			this.drafts.set(key, { value, images, imageOffsets });
		else this.drafts.delete(key);
		if (value !== previous)
			this.deps.draftTextStorage?.write(this.storageTarget(target), value);
		if (!target.sessionPath)
			this.deps.onUnsentDraft?.(
				target,
				value.trim() || images.length ? value : null,
			);
	}
}
