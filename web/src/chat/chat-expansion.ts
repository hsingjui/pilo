import { signal, type Signal } from "@pilo-reactive";
import type { AssistantContentItem } from "@shared/chat/chat-activity-state";
import { createContext, useContext } from "react";

export function chatToolExpansionKey(messageId: string, toolCallId: string) {
	return `tool:${messageId}:${toolCallId}`;
}

export function chatThinkingExpansionKey(
	groupExpansionKey: string,
	thinkingId: string,
) {
	return `${groupExpansionKey}:thinking:${thinkingId}`;
}

/**
 * Session-scoped disclosure expansion store aligned with `app/chat/chat-expansion.ts`.
 * Preserves open/closed choices across Virtua recycling and session switches,
 * recursively collapses child details when closing a parent group, and guards
 * auto-collapse from snatching away items the user manually opened.
 */
export class WebChatExpansion {
	private readonly chosen = new Map<string, Signal<boolean | undefined>>();
	readonly version = signal(0);

	private choice(key: string): Signal<boolean | undefined> {
		let entry = this.chosen.get(key);
		if (!entry) {
			entry = signal<boolean | undefined>(undefined);
			this.chosen.set(key, entry);
		}
		return entry;
	}

	hasChoice(key: string): boolean {
		return this.choice(key)() !== undefined;
	}

	isOpen(key: string, initial: boolean): boolean {
		return this.choice(key)() ?? initial;
	}

	setOpen(key: string, open: boolean): void {
		const entry = this.choice(key);
		if (entry() === open) return;
		entry.set(open);
		this.version.update((v) => v + 1);
	}

	collapseActivityDetails(
		messageId: string,
		content: readonly AssistantContentItem[],
		thinkingScope = messageId,
	): void {
		let changed = false;
		for (const item of content) {
			if (item.type === "text") continue;
			const key =
				item.type === "tool"
					? chatToolExpansionKey(messageId, item.id)
					: chatThinkingExpansionKey(thinkingScope, item.id);
			const entry = this.chosen.get(key);
			if (entry?.() === true) {
				entry.set(false);
				changed = true;
			}
		}
		if (changed) this.version.update((v) => v + 1);
	}

	hasUserExpandedActivity(
		messageId: string,
		groupExpansionKey: string,
		content: readonly AssistantContentItem[],
	): boolean {
		if (this.choice(`${groupExpansionKey}:group`)() === true) return true;
		return content.some((item) =>
			item.type === "tool"
				? this.choice(chatToolExpansionKey(messageId, item.id))() === true
				: item.type === "thinking"
					? this.choice(
							chatThinkingExpansionKey(groupExpansionKey, item.id),
						)() === true
					: false,
		);
	}
}

export interface ChatDisclosureOptions {
	/** Anchor element to keep visually stationary when collapsing. */
	anchorEl?: HTMLElement | null;
	/** Collapsible body element whose height is about to shrink. */
	collapsibleEl?: HTMLElement | null;
	/** True when the collapsing content sits above the trigger button. */
	collapseAboveTrigger?: boolean;
}

export interface ChatDisclosureContextValue {
	expansion: WebChatExpansion;
	onDisclosure: (expanding: boolean, options?: ChatDisclosureOptions) => void;
	onDisclosureSettled: () => void;
}

const DEFAULT_EXPANSION = new WebChatExpansion();

export const ChatDisclosureContext = createContext<ChatDisclosureContextValue>({
	expansion: DEFAULT_EXPANSION,
	onDisclosure: () => undefined,
	onDisclosureSettled: () => undefined,
});

export function useChatDisclosure(): ChatDisclosureContextValue {
	return useContext(ChatDisclosureContext);
}
