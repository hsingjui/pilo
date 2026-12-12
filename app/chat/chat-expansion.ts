import { context } from "nsh";

export {
	ChatExpansion,
	chatThinkingExpansionKey,
	chatToolExpansionKey,
} from "../lib/chat-expansion";

export interface ChatDisclosureActionOptions {
	/** Whether the press opens (`true`) or closes (`false`) the disclosure. */
	expanding: boolean;
	/** Optional `ChatExpansion` key for tracking nested/multiple open cards. */
	key?: string;
}

/** Lets a manual disclosure pause and resume bottom-following in its message list. */
export const ChatDisclosureAction = context<
	(update: () => void, options?: ChatDisclosureActionOptions) => void
>((update) => update());
