import { computed, effect, Scroll, signal, Text, untracked, View } from "nsh";
import { Collapsible } from "nsh/base";

import {
	lastThinkingLine,
	trimBlankEdgeLines,
} from "@shared/chat/chat-activity-state";
import type { ThinkingActivity } from "@shared/chat/chat-activity-types";

import { t } from "../state/i18n";
import { Button } from "../ui/button";
import { Icon } from "../ui/icon";
import { collapsibleRevealProps, useMountedCollapsible } from "../ui/motion";
import { scrollbarTheme } from "../ui/scrollbar";
import { workDurationText } from "./chat-activity-labels";
import { createChatActivityGlide } from "./chat-activity-glide";
import { ChatDisclosureRow } from "./chat-disclosure-row";
import { ChatDisclosureAction, type ChatExpansion } from "./chat-expansion";
import { ChatMarkdown } from "./chat-markdown";
import {
	ChatReadingFont,
	createReadingIconAlignment,
	readingTextStyle,
} from "./chat-reading-font";

// How much thinking renders at first, and how much more each press shows.
const THINKING_REVEAL_CHARS = 8_000;

/**
 * One block of thinking: a row with its last line, opening to the whole
 * text. It starts closed, as a tool does, and keeps the user's choice by
 * key, so a block that finishes does not close what the user opened.
 */
export function ChatThinkingActivity(props: {
	activity: () => ThinkingActivity;
	expansion: ChatExpansion;
	expansionKey: () => string;
	showDuration: () => boolean;
}) {
	const { activity } = props;
	const disclose = ChatDisclosureAction();
	const readingFont = ChatReadingFont();
	const iconAlignment = createReadingIconAlignment();
	const running = computed(() => activity().status === "running");
	const open = computed(() =>
		props.expansion.isOpen(props.expansionKey(), false),
	);
	const preview = computed(() =>
		lastThinkingLine(activity().text, THINKING_REVEAL_CHARS),
	);
	const hasDetails = computed(() => preview().length > 0);
	const showDetails = computed(() => hasDetails() && open());
	const showBody = useMountedCollapsible(showDetails, props.expansionKey);
	const showPreview = computed(() => hasDetails() && !open());
	const revealed = signal(THINKING_REVEAL_CHARS);
	// The row is kept by its place, so another block may come into it: that
	// one starts from the first part again.
	const activityId = computed(() => activity().id);
	effect(() => {
		activityId();
		untracked(() => revealed.set(THINKING_REVEAL_CHARS));
	});
	// Bound the Markdown work even for runaway output, and never cut a
	// surrogate pair in two.
	const visibleEnd = computed(() => {
		const { text } = activity();
		let end = Math.min(text.length, revealed());
		if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) {
			end += 1;
		}
		return end;
	});
	const hasHiddenText = computed(() => visibleEnd() < activity().text.length);
	const visibleText = computed(() => {
		const { text } = activity();
		const end = visibleEnd();
		return end < text.length ? text.slice(0, end) : text;
	});
	const streamingVisibleText = computed(() => running() && !hasHiddenText());
	const label = computed(() => {
		if (running()) return t("chat.thinking");
		const { startedAtMs, endedAtMs } = activity();
		const durationMs =
			startedAtMs !== undefined && endedAtMs !== undefined
				? Math.max(0, endedAtMs - startedAtMs)
				: undefined;
		// Under a second, or without both times, it only says it thought.
		return props.showDuration() &&
			durationMs !== undefined &&
			durationMs >= 1000
			? t("chat.thoughtDuration", { duration: workDurationText(durationMs) })
			: t("chat.thought");
	});
	const glide = createChatActivityGlide(hasDetails);
	return (
		<View class="w-full" onLayout={glide?.onItemLayout}>
			<ChatDisclosureRow
				{...glide?.headerProps}
				gliding={glide !== null}
				testID="chat-thinking"
				expanded={hasDetails() ? open() : undefined}
				disclosureKey={props.expansionKey()}
				disabled={!hasDetails()}
				class={open() ? "bg-hover" : undefined}
				previewText={() =>
					showPreview() ? trimBlankEdgeLines(activity().text) || null : null
				}
				onPress={() => props.expansion.setOpen(props.expansionKey(), !open())}
			>
				<Icon name="Sparkles" size={14} style={iconAlignment.style()} />
				<Text
					class="shrink-0 font-sans font-medium leading-snug text-muted-foreground"
					style={readingTextStyle(readingFont())}
					onTextLayout={iconAlignment.onTextLayout}
				>
					{label}
				</Text>
				{() =>
					showPreview() ? (
						<Text
							class="w-0 min-w-0 flex-1 truncate font-sans leading-snug text-muted-foreground/75"
							style={readingTextStyle(readingFont())}
						>
							{preview}
						</Text>
					) : (
						<View class="min-w-0 flex-1" />
					)
				}
			</ChatDisclosureRow>
			<Collapsible
				open={showDetails()}
				{...collapsibleRevealProps()}
				content={
					<>
						{() =>
							showBody() ? (
								<Scroll
									class="mt-0.5 max-h-72 w-full"
									bounces={false}
									scrollbar={scrollbarTheme()}
								>
									<View class="w-full pr-3 pb-0.5">
										<ChatMarkdown
											class="text-muted-foreground"
											compact
											text={visibleText}
											textKey={activityId}
											streaming={streamingVisibleText}
											flushKey={revealed}
										/>
										{() =>
											hasHiddenText() ? (
												<Button
													class="self-start"
													variant="ghost"
													size="sm"
													onPress={() =>
														disclose(
															() =>
																revealed.update(
																	(value) => value + THINKING_REVEAL_CHARS,
																),
															{ expanding: true, key: props.expansionKey() },
														)
													}
												>
													<Text class="font-sans">
														{() => t("chat.showMoreThinking")}
													</Text>
												</Button>
											) : null
										}
									</View>
								</Scroll>
							) : null
						}
					</>
				}
			/>
		</View>
	);
}
