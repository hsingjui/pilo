import { context } from "nsh";

export {
	ChatExpansion,
	chatThinkingExpansionKey,
	chatToolExpansionKey,
} from "../lib/chat-expansion";

/** Lets a manual disclosure yield bottom-following in its message list. */
export const ChatDisclosureAction = context<(update: () => void) => void>(
	(update) => update(),
);
