import { computed, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";

import {
	fileMentionName,
	readChatMentionParts,
	type ChatMention,
} from "@shared/chat/chat-mentions";
import {
	normalizeChatImageReferenceName,
	readChatImageReferences,
} from "@shared/chat/chat-submission";
import type { ChatConversationImage } from "@shared/chat/conversation-types";
import { parseSkillInvocation } from "@shared/chat/skill-invocation";
import { t } from "../state/i18n";
import { blurOnPointerPress, focusRingStyle } from "../ui/focus-ring-style";
import { Icon, type IconName } from "../ui/icon";
import { Tooltip } from "../ui/tooltip";
import { ChatMediaActions } from "./chat-media-actions";
import { ChatMentionInline } from "./chat-mention-inline";
import { ChatReadingFont, readingTextStyle } from "./chat-reading-font";
import type { UserChatMessage } from "./chat-message-types";
import { ChatUserImage } from "./chat-user-images";
import { chatPx } from "./layout";

const BADGE_CLASS =
	"max-w-full min-w-0 flex-row items-center rounded-md border border-foreground/10 bg-background/40 focus-visible:outline-hidden";

type InlineImage = {
	image: ChatConversationImage;
	index: number;
	name: string;
};

export function readUserMessagePresentation(message: UserChatMessage) {
	const skill = parseSkillInvocation(message.text);
	const text = skill ? skill.additionalInstructions : message.text;
	const images = message.images ?? [];
	const inline = new Set<number>();
	const lines = images.length
		? text.split("\n").map((line) => {
				const parts: (string | InlineImage)[] = [];
				let cursor = 0;
				for (const { index, name, start, end } of readChatImageReferences(
					line,
				)) {
					const image = images[index - 1];
					if (!image || inline.has(index)) continue;
					if (
						image.source === "local" &&
						normalizeChatImageReferenceName(image.name ?? "") !== name
					)
						continue;
					if (start > cursor) parts.push(line.slice(cursor, start));
					parts.push({ image, index, name });
					cursor = end;
					inline.add(index);
				}
				if (cursor < line.length) parts.push(line.slice(cursor));
				return parts;
			})
		: [];
	return {
		skill,
		text,
		lines: inline.size ? lines : undefined,
		standalone: images.filter((_, index) => !inline.has(index + 1)),
	};
}

/** Render sent references at their original positions and collapse expanded skill text. */
export function ChatUserMessageBody(props: {
	presentation: () => ReturnType<typeof readUserMessagePresentation>;
}) {
	return () => {
		const { skill: invocation, text, lines } = props.presentation();
		return (
			<View class="min-w-0 max-w-full gap-1.5">
				{invocation ? (
					<Badge
						icon="Sparkles"
						label={invocation.name}
						mono
						tooltip={invocation.location ?? undefined}
					/>
				) : null}
				<MentionText text={() => text} imageLines={() => lines} />
			</View>
		);
	};
}

function MentionText(props: {
	text: () => string;
	imageLines: () => (string | InlineImage)[][] | undefined;
}) {
	const media = ChatMediaActions();
	const readingFont = ChatReadingFont();
	const parsed = computed(() => {
		const raw = props.text();
		if (!raw) return null;
		const imageLines = props.imageLines();
		const hasMentions = raw.includes("@");
		if (!imageLines && !hasMentions) return { plain: raw, lines: null };
		const sessions =
			(hasMentions ? media.sessionMentions?.() : undefined) ?? new Map();
		const lines = (imageLines ?? raw.split("\n").map((line) => [line])).map(
			(line) =>
				line.flatMap<string | ChatMention | InlineImage>((part) =>
					typeof part === "string"
						? readChatMentionParts(part, sessions).map(
								({ value, mention }) => mention ?? value,
							)
						: [part],
				),
		);
		if (
			!imageLines &&
			!lines.some((parts) => parts.some((part) => typeof part !== "string"))
		) {
			return { plain: raw, lines: null };
		}
		return { plain: null, lines };
	});
	return () => {
		const content = parsed();
		if (!content) return null;
		const font = readingFont();
		const textStyle = readingTextStyle(font);
		if (content.plain !== null) {
			return (
				<Text class="font-sans leading-[1.6] text-foreground" style={textStyle}>
					{content.plain}
				</Text>
			);
		}
		return (
			<View class="min-w-0 max-w-full">
				{content.lines.map((parts) => {
					return (
						<Text
							class="font-sans leading-[1.6] text-foreground"
							style={textStyle}
						>
							{parts.length === 0
								? " "
								: parts.map((part) => {
										if (typeof part === "string") return part;
										if ("image" in part)
											return (
												<ChatUserImage
													image={() => part.image}
													inline={{ index: part.index, name: part.name, font }}
												/>
											);
										return (
											<InlineMessageMention
												mention={part}
												fontSize={font.fontSize}
												fontFamily={font.fontFamily}
											/>
										);
									})}
						</Text>
					);
				})}
			</View>
		);
	};
}

function InlineMessageMention(props: {
	mention: ChatMention;
	fontSize: number;
	fontFamily: string;
}) {
	const media = ChatMediaActions();
	const { mention } = props;
	if (mention.kind === "session") {
		return (
			<ChatMentionInline
				testID="chat-user-mention:session"
				kind="session"
				label={mention.session.title}
				path={mention.path}
				detail={mention.session.projectName}
				fontSize={props.fontSize}
				fontFamily={props.fontFamily}
				interactive={false}
			/>
		);
	}
	const { path } = mention;
	const openable = () =>
		Boolean(media.openFile && (media.canOpenFile?.(path) ?? true));
	return (
		<ChatMentionInline
			testID="chat-user-mention:file"
			kind="file"
			label={fileMentionName(path)}
			path={path}
			fontSize={props.fontSize}
			fontFamily={props.fontFamily}
			interactive={openable()}
			accessibilityLabel={openable() ? t("chat.openFile", { path }) : undefined}
			onPress={() => {
				if (openable()) media.openFile?.(path);
			}}
		/>
	);
}

function Badge(props: {
	icon: IconName;
	label: string;
	tooltip?: string;
	mono?: boolean;
	accessibilityLabel?: string;
	onPress?: () => void;
}) {
	const tooltip = props.tooltip ? (
		<Tooltip class="max-w-96" delay={300} margin={16}>
			<Text class="font-mono text-xs">{props.tooltip}</Text>
		</Tooltip>
	) : undefined;
	const body = (
		<>
			<Icon
				name={props.icon}
				size={chatPx(14)}
				color={token("muted-foreground")}
			/>
			<Text
				class={`min-w-0 shrink truncate text-foreground ${props.mono ? "font-mono" : "font-sans"}`}
				style={{ fontSize: chatPx(12) }}
			>
				{props.label}
			</Text>
		</>
	);
	const badgeStyle = {
		gap: chatPx(6),
		paddingHorizontal: chatPx(8),
		paddingVertical: chatPx(4),
	};
	if (!props.onPress) {
		return (
			<View
				class={BADGE_CLASS}
				style={badgeStyle}
				accessible
				accessibilityLabel={props.accessibilityLabel ?? props.label}
				tooltip={tooltip}
			>
				{body}
			</View>
		);
	}
	const pointerBlur = blurOnPointerPress();
	return (
		<BaseButton
			ref={pointerBlur.ref}
			onMouseUp={pointerBlur.onMouseUp}
			class={`${BADGE_CLASS} hover:bg-muted`}
			style={badgeStyle}
			focusVisibleStyle={focusRingStyle(token("ring"))}
			accessibilityLabel={props.accessibilityLabel ?? props.label}
			tooltip={tooltip}
			onPress={props.onPress}
		>
			{body}
		</BaseButton>
	);
}
