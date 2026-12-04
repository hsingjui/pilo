import { type Accessor, View } from "nsh";

import type { Project } from "@shared/api/projects-types";

import { ChatAgentActivityIndicator } from "../app/chat/chat-agent-activity";
import {
	ChatMarkdown,
	type ChatMarkdownFileLink,
} from "../app/chat/chat-markdown";
import { ChatMessageList } from "../app/chat/chat-message-list";
import { ConversationColumn } from "../app/chat/conversation-column";
import type { ComposerStore } from "../app/composer/composer-store";
import type { DesktopShell } from "../app/shell/desktop-shell";
import { t } from "../app/shell/i18n";
import { SessionLanding } from "../app/shell/landing";
import type { SessionForker } from "../app/shell/session-fork";
import type { AppStore } from "../app/state/app-store";
import type { ChatTranscriptStore } from "../app/state/chat-transcript-store";

export interface MobileChatConversationProps {
	store: AppStore;
	chat: Pick<
		ChatTranscriptStore,
		"state" | "messages" | "refresh" | "loadRange"
	> &
		Partial<
			Pick<
				ChatTranscriptStore,
				"messageCount" | "isPlaceholderFailed" | "retryPlaceholder"
			>
		>;
	composer: ComposerStore;
	project: Accessor<Project | null>;
	canForkAssistant: () => boolean;
	forker?: Pick<SessionForker, "state" | "forkAssistant">;
	forkDisabled?: Accessor<boolean>;
	shell?: Pick<DesktopShell, "openExternal">;
	readProjectImage?: (projectId: string, path: string) => Promise<Uint8Array>;
	onFileLink: (link: ChatMarkdownFileLink) => void;
	availableHeight: () => number;
}

/**
 * Lazily loaded mobile conversation surface so the initial New Chat landing
 * screen renders without waiting on `ChatMessageList`, Markdown parsing, or
 * `nsh/base`'s `TextView` WASM side modules.
 */
export function MobileChatConversation(props: MobileChatConversationProps) {
	const { store, chat, composer } = props;
	return (
		<ChatMessageList
			lastSubmission={composer.lastSubmission}
			assistantText={(text, textKey, streaming) => (
				<ChatMarkdown
					text={text}
					textKey={textKey}
					streaming={streaming}
					project={props.project}
					readProjectImage={props.readProjectImage}
					onFileLink={props.onFileLink}
					openExternal={props.shell?.openExternal}
				/>
			)}
			preferences={() => store.state().preferences?.values}
			transcript={chat.state}
			onForkAssistant={
				props.forker ? (id) => void props.forker?.forkAssistant(id) : undefined
			}
			canForkAssistant={props.canForkAssistant}
			forkingMessageId={() => props.forker?.state().forkingMessageId ?? null}
			forkDisabled={() =>
				(props.forkDisabled?.() ?? false) ||
				!!props.forker?.state().forkingMessageId
			}
			onRetry={() => chat.refresh()}
			onVisibleRangeChange={(start, end) => chat.loadRange(start, end)}
			isPlaceholderFailed={(index) =>
				chat.isPlaceholderFailed?.(index) ?? false
			}
			onRetryPlaceholder={(index) => chat.retryPlaceholder?.(index)}
			footer={() => (
				<View>
					{() =>
						composer.compacting() ? (
							<ConversationColumn class="py-3">
								<ChatAgentActivityIndicator
									testID="chat-compacting"
									label={() => t("chat.compacting")}
								/>
							</ConversationColumn>
						) : null
					}
				</View>
			)}
			empty={() => (
				<SessionLanding
					store={store}
					project={props.project}
					touch
					availableHeight={props.availableHeight}
				/>
			)}
		/>
	);
}
