import { context, type ViewRef } from "nsh";

export {
	ChatExpansion,
	chatThinkingExpansionKey,
	chatToolExpansionKey,
} from "../lib/chat-expansion";

export interface ChatDisclosureScrollRow {
	index: number;
	ref: ViewRef;
}

export interface ChatDisclosureScrollTarget {
	row: ChatDisclosureScrollRow;
	anchor: ViewRef;
}

export interface ChatDisclosureActionOptions {
	/** Whether the press opens (`true`) or closes (`false`) the disclosure. */
	expanding: boolean;
	/** Optional `ChatExpansion` key for tracking nested/multiple open cards. */
	key?: string;
	/**
	 * When collapsing from a scrolled-past handle (pinned header or bottom
	 * footer), align this section’s inline header if bottom-following does not
	 * catch up to the end.
	 */
	scrollTarget?: ChatDisclosureScrollTarget;
}

/** Lets a manual disclosure pause and resume bottom-following in its message list. */
export const ChatDisclosureAction = context<
	(update: () => void, options?: ChatDisclosureActionOptions) => void
>((update) => update());
