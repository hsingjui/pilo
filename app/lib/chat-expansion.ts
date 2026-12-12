import { signal, type Signal, untracked } from "@pilo-reactive";
import type { AssistantContentItem } from "@shared/chat/chat-activity-state";

/** The key of a tool call's details. */
export function chatToolExpansionKey(messageId: string, toolCallId: string) {
	return `tool:${messageId}:${toolCallId}`;
}

/** The key of a thinking block's details within an activity group. */
export function chatThinkingExpansionKey(
	groupExpansionKey: string,
	thinkingId: string,
) {
	return `${groupExpansionKey}:thinking:${thinkingId}`;
}

/**
 * Session-scoped disclosure expansion store shared by desktop and WebUI.
 * Preserves open/closed choices across list recycling and session switches,
 * recursively collapses child details when closing a parent group, and guards
 * auto-collapse from snatching away items the user manually opened.
 */
export class ChatExpansion {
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

	/** Whether `key` is currently explicitly open, without tracking reads. */
	isChosenOpen(key: string): boolean {
		return untracked(() => this.chosen.get(key)?.() === true);
	}

	/** Whether the disclosure at `key` is open: the user's choice, else `initial`. */
	isOpen(key: string, initial: boolean): boolean {
		return this.choice(key)() ?? initial;
	}

	/** Keeps the user's choice for the disclosure at `key`. */
	setOpen(key: string, open: boolean): void {
		const entry = this.choice(key);
		if (entry() === open) return;
		entry.set(open);
		this.version.update((v) => v + 1);
	}

	/** Close the detail rows in a disclosure without changing its group layout. */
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

	/** Where in `content` the first tool the user opened is, or -1. */
	findExpandedToolIndex(
		messageId: string,
		content: readonly AssistantContentItem[],
	): number {
		return content.findIndex(
			(item) =>
				item.type === "tool" &&
				this.choice(chatToolExpansionKey(messageId, item.id))() === true,
		);
	}

	/** 检查用户是否手动展开了该组内的工具、思考块或分组本身，防止自动折叠抽走正在阅读的内容。 */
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
