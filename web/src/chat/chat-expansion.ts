import { createContext, useContext } from "react";

import {
	ChatExpansion,
	chatThinkingExpansionKey,
	chatToolExpansionKey,
} from "../../../app/lib/chat-expansion";

export {
	ChatExpansion as WebChatExpansion,
	chatThinkingExpansionKey,
	chatToolExpansionKey,
};

export interface ChatDisclosureOptions {
	/** Anchor element to keep visually stationary when collapsing. */
	anchorEl?: HTMLElement | null;
	/** Collapsible body element whose height is about to shrink. */
	collapsibleEl?: HTMLElement | null;
	/** True when the collapsing content sits above the trigger button. */
	collapseAboveTrigger?: boolean;
}

export interface ChatDisclosureContextValue {
	expansion: ChatExpansion;
	onDisclosure: (expanding: boolean, options?: ChatDisclosureOptions) => void;
	onDisclosureSettled: () => void;
}

const DEFAULT_EXPANSION = new ChatExpansion();

export const ChatDisclosureContext = createContext<ChatDisclosureContextValue>({
	expansion: DEFAULT_EXPANSION,
	onDisclosure: () => undefined,
	onDisclosureSettled: () => undefined,
});

export function useChatDisclosure(): ChatDisclosureContextValue {
	return useContext(ChatDisclosureContext);
}
