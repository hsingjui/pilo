import { cleanup, computed, effect, signal } from "nsh";

import { userErrorMessage } from "@shared/app-error";
import {
	prepareMentionDraftForEnhancement,
	restoreMentionDraftFromEnhancement,
} from "@shared/chat/chat-mentions";
import { AppToaster, showToast } from "../shell/app-toasts";
import { t } from "../shell/i18n";
import type { ComposerAssistance } from "./composer-assistance";
import type { ComposerStore } from "./composer-store";

export function createComposerEnhancement(
	store: ComposerStore,
	assistance: ComposerAssistance | undefined,
	options: {
		blocked: () => boolean;
		canApply: () => boolean;
		replaceValue: (value: string) => void;
	},
) {
	const toasts = AppToaster();
	const enhancing = signal(false);
	const undo = signal<{ previous: string; revision: number } | null>(null);
	const targetKey = computed(() => store.target()?.sessionKey ?? null);
	let requestId = 0;
	const cancel = () => {
		requestId++;
		enhancing.set(false);
	};
	effect(() => {
		targetKey();
		cancel();
		undo.set(null);
	});
	cleanup(() => {
		requestId++;
	});
	const canUndo = computed(() => {
		store.state();
		return undo()?.revision === store.draftRevision && options.canApply();
	});
	const disabled = () =>
		!enhancing() &&
		(!options.canApply() ||
			options.blocked() ||
			!store.mentionDraft().text.trim());

	return {
		enhancing,
		disabled,
		label: () =>
			t(enhancing() ? "chat.cancelEnhancePrompt" : "chat.enhancePrompt"),
		canUndo,
		dismissUndo: () => undo.set(null),
		undo: () => {
			const previous = undo();
			if (!previous || !canUndo()) return false;
			undo.set(null);
			options.replaceValue(previous.previous);
			return true;
		},
		enhance: async () => {
			if (enhancing()) {
				cancel();
				return;
			}
			if (!assistance?.canEnhance() || disabled() || !targetKey()) return;
			const { value } = store.state();
			const sessions = store.sessionsByValue();
			const prepared = prepareMentionDraftForEnhancement(value, sessions);
			const revision = store.draftRevision;
			const id = ++requestId;
			const stillCurrent = () =>
				id === requestId &&
				store.draftRevision === revision &&
				options.canApply() &&
				assistance.canEnhance();
			assistance.dismiss();
			undo.set(null);
			enhancing.set(true);
			try {
				const text = (await assistance.enhance(prepared.text.trim())).trim();
				if (!text || !stillCurrent()) return;
				options.replaceValue(
					restoreMentionDraftFromEnhancement(
						text,
						prepared.placeholders,
						sessions,
					),
				);
				undo.set({ previous: value, revision: store.draftRevision });
			} catch (error: unknown) {
				if (stillCurrent()) {
					showToast(toasts, {
						variant: "error",
						title: t("chat.enhancePromptFailed"),
						description: userErrorMessage(error),
					});
				}
			} finally {
				if (id === requestId) enhancing.set(false);
			}
		},
	};
}
