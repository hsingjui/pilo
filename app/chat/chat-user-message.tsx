import { computed, Text, View } from "nsh";

import { t } from "../state/i18n";
import { createHover } from "../ui/hover";
import { ChatCopyButton } from "./chat-copy-button";
import {
	type ConsumeChatMessageEntrance,
	useChatMessageEntrance,
} from "./chat-message-motion";
import type { ChatMessageBody, UserChatMessage } from "./chat-message-types";
import { ConversationColumn } from "./conversation-column";
import { chatMetadataText, chatPx } from "./layout";
import { ChatUserImages } from "./chat-user-images";
import {
	ChatUserMessageBody,
	readUserMessagePresentation,
} from "./chat-user-message-body";

/** A prompt the user sent: a bubble at the end of the column. */
export function ChatUserMessage(props: {
	message: () => UserChatMessage;
	index?: () => number;
	consumeEntrance?: ConsumeChatMessageEntrance;
	body?: ChatMessageBody<UserChatMessage>;
}) {
	const { message } = props;
	const hover = createHover();
	const enterStyle = useChatMessageEntrance({
		index: props.index,
		kind: "user",
		consume: props.consumeEntrance,
	});
	const reveal = () => hover.hovered();
	const hasText = () => Boolean(message().text.trim());
	const images = () => message().images ?? [];
	const presentation = computed(() => readUserMessagePresentation(message()));
	const standaloneImages = () =>
		props.body ? images() : presentation().standalone;
	const hasImages = computed(() => images().length > 0);
	const showBubble = computed(
		() => Boolean(props.body) || hasText() || !hasImages(),
	);
	const showFooter = computed(() => hasText() || Boolean(message().time));
	return (
		<ConversationColumn
			class={showFooter() ? "items-end pt-3 pb-0" : "items-end py-3"}
		>
			<View
				class="max-w-[70%] items-end gap-1.5"
				style={
					enterStyle
						? [enterStyle, { transformOrigin: "100% 100%" }]
						: undefined
				}
				{...hover.props}
			>
				{() =>
					message().queued ? (
						<Text class="font-sans text-xs text-muted-foreground">
							{() =>
								message().queued === "steer"
									? t("chat.adjust")
									: t("chat.queued")
							}
						</Text>
					) : null
				}
				{() =>
					standaloneImages().length ? (
						<ChatUserImages images={standaloneImages} />
					) : null
				}
				{() =>
					showBubble() ? (
						<View
							selectable
							class="max-w-full rounded-(--pilo-bubble-radius) border border-(--pilo-user-bubble-border) bg-(--pilo-user-bubble-bg) px-4 py-2.5"
						>
							{props.body ? (
								props.body(message)
							) : (
								<ChatUserMessageBody presentation={presentation} />
							)}
						</View>
					) : null
				}
				{() =>
					hasText() || message().time ? (
						<View class="flex-row items-center" style={{ gap: chatPx(6) }}>
							{() =>
								hasText() ? (
									<ChatCopyButton
										text={() => message().text}
										visible={reveal()}
									/>
								) : null
							}
							{() =>
								message().time ? (
									<Text
										class="font-sans tabular-nums text-muted-foreground transition-opacity duration-150"
										style={{ ...chatMetadataText, opacity: reveal() ? 1 : 0 }}
									>
										{() => message().time}
									</Text>
								) : null
							}
						</View>
					) : null
				}
			</View>
		</ConversationColumn>
	);
}
