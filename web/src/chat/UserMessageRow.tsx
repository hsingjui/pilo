import type { HostClient } from "@shared/api/host-client";
import {
	fileMentionName,
	readChatMentionDraft,
} from "@shared/chat/chat-mentions";
import type { ChatMessageEntrance } from "@shared/chat/chat-message-entrance";
import type { ChatMessage } from "@shared/chat/conversation-types";
import type { SessionMention } from "@shared/chat/session-mentions";
import { parseSkillInvocation } from "@shared/chat/skill-invocation";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import { ChevronDown, FileCode2, MessageSquare, Sparkles } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import { Collapsible } from "../ui";
import { UserImageThumbnail } from "./ChatImageLightbox";
import { ChatCopyButton } from "./ChatTurnMeta";
import { useChatDisclosure } from "./chat-expansion";
import { LARGE_TEXT_PREVIEW_CHARS } from "./chat-types";

const EMPTY_SESSION_MENTIONS: ReadonlyMap<string, SessionMention> = new Map();

function splitPreviewText(
	text: string,
	limit: number,
): { preview: string; rest: string } | null {
	if (text.length <= limit) return null;
	let end = limit;
	const code = text.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff && end < text.length) {
		end += 1;
	}
	const minBreak = Math.floor(limit * 0.75);
	const newlineIndex = text.lastIndexOf("\n", end);
	if (newlineIndex >= minBreak) {
		return {
			preview: text.slice(0, newlineIndex),
			rest: text.slice(newlineIndex + 1),
		};
	}
	return {
		preview: text.slice(0, end),
		rest: text.slice(end),
	};
}

function UserMessageBody({
	text,
	sessionMentions = EMPTY_SESSION_MENTIONS,
	onOpenFile,
}: {
	text: string;
	sessionMentions?: ReadonlyMap<string, SessionMention>;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	const { onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const bodyRef = useRef<HTMLDivElement | null>(null);
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const [expanded, setExpanded] = useState(false);
	const invocation = useMemo(() => parseSkillInvocation(text), [text]);
	const sourceText = invocation
		? (invocation.additionalInstructions ?? "")
		: text;
	const { references, text: cleanText } = useMemo(
		() => readChatMentionDraft(sourceText, sessionMentions),
		[sourceText, sessionMentions],
	);
	const split = useMemo(
		() => splitPreviewText(cleanText, LARGE_TEXT_PREVIEW_CHARS),
		[cleanText],
	);
	const collapsible = split !== null;

	return (
		<div ref={bodyRef} className="min-w-0 space-y-1.5">
			{invocation ? (
				<span
					title={invocation.location ?? undefined}
					className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-foreground/10 bg-background/50 px-2 py-1 text-xs"
				>
					<Sparkles className="size-3.5 shrink-0 text-muted-foreground" />
					<span className="min-w-0 truncate font-mono">{invocation.name}</span>
				</span>
			) : null}
			{references.length > 0 ? (
				<div className="flex min-w-0 flex-wrap gap-1.5">
					{references.map((mention) =>
						mention.kind === "session" ? (
							<span
								key={`session:${mention.path}`}
								title={
									mention.session.projectName
										? `${mention.session.title} · ${mention.session.projectName}`
										: mention.session.title
								}
								className="inline-flex max-w-full items-center gap-1 rounded-md border border-foreground/10 bg-background/50 px-2 py-0.5 text-xs text-primary"
							>
								<MessageSquare className="size-3 shrink-0" />
								<span className="truncate">{mention.session.title}</span>
							</span>
						) : onOpenFile ? (
							<button
								key={`file:${mention.path}`}
								type="button"
								title={mention.path}
								onClick={() => onOpenFile(mention.path)}
								className="inline-flex max-w-full cursor-pointer items-center gap-1 rounded-md border border-foreground/10 bg-background/50 px-2 py-0.5 font-mono text-xs text-primary transition-colors hover:bg-hover"
							>
								<FileCode2 className="size-3 shrink-0" />
								<span className="truncate">
									{fileMentionName(mention.path)}
								</span>
							</button>
						) : (
							<span
								key={`file:${mention.path}`}
								title={mention.path}
								className="inline-flex max-w-full items-center gap-1 rounded-md border border-foreground/10 bg-background/50 px-2 py-0.5 font-mono text-xs text-foreground/85"
							>
								<FileCode2 className="size-3 shrink-0 text-muted-foreground" />
								<span className="truncate">
									{fileMentionName(mention.path)}
								</span>
							</span>
						),
					)}
				</div>
			) : null}
			{cleanText ? (
				<div className="min-w-0">
					<p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
						{split ? (
							<>
								{split.preview}
								{!expanded ? "…" : null}
							</>
						) : (
							cleanText
						)}
					</p>
					{split ? (
						<Collapsible
							open={expanded}
							panelRef={collapsibleRef}
							onClosed={onDisclosureSettled}
						>
							<p className="whitespace-pre-wrap [overflow-wrap:anywhere]">
								{split.rest}
							</p>
						</Collapsible>
					) : null}
				</div>
			) : null}
			{collapsible ? (
				<button
					type="button"
					aria-expanded={expanded}
					onClick={() => {
						const next = !expanded;
						setExpanded(next);
						onDisclosure(next, {
							anchorEl: bodyRef.current,
							collapsibleEl: collapsibleRef.current,
							collapseAboveTrigger: true,
						});
					}}
					className="mt-1 inline-flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
				>
					<ChevronDown
						className={`pilo-chevron-motion size-3 ${
							expanded ? "rotate-180" : ""
						}`}
					/>
					<span>{expanded ? t("common.hide") : t("common.show")}</span>
				</button>
			) : null}
		</div>
	);
}

export const UserMessageRow = memo(function UserMessageRow({
	message,
	entrance = null,
	onEntranceConsumed,
	isDesktop,
	client,
	projectId,
	sessionPath,
	sessionKey,
	sessionMentions,
	onOpenFile,
	resolveLocalImageUrl,
	onPreviewImage,
}: {
	message: Extract<ChatMessage, { role: "user" }>;
	entrance?: ChatMessageEntrance | null;
	onEntranceConsumed?: (messageId: string) => void;
	isDesktop: boolean;
	client: HostClient;
	projectId: string | null;
	sessionPath: string | null;
	sessionKey: string | null;
	sessionMentions?: ReadonlyMap<string, SessionMention>;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
	resolveLocalImageUrl?: (imageId: string) => string | undefined;
	onPreviewImage: (src: string, alt: string, size?: number) => void;
}) {
	const [animateEnter] = useState(() => entrance !== null);
	useEffect(() => {
		if (!animateEnter || !onEntranceConsumed) return;
		const frame = requestAnimationFrame(() => onEntranceConsumed(message.id));
		return () => cancelAnimationFrame(frame);
	}, [animateEnter, message.id, onEntranceConsumed]);

	const hasText = Boolean(message.text?.trim());
	const hasImages = Boolean(message.images && message.images.length > 0);
	const showBubble = hasText || !hasImages;
	const showFooter = hasText || Boolean(message.time);

	return (
		<article className={isDesktop && showFooter ? "pt-3 pb-0" : "py-3"}>
			<div className="flex w-full justify-end">
				<div
					className={`group flex min-w-0 max-w-[70%] flex-col items-end gap-1.5${
						animateEnter ? " chat-user-message-enter" : ""
					}`}
				>
					{message.queued ? (
						<div className="text-xs tabular-nums text-muted-foreground">
							{message.queued === "steer" ? t("chat.adjust") : t("chat.queued")}
						</div>
					) : null}
					{hasImages && message.images ? (
						<div className="flex flex-wrap justify-end gap-1.5">
							{message.images.map((image) => (
								<UserImageThumbnail
									key={image.id}
									image={image}
									client={client}
									projectId={projectId}
									sessionPath={
										image.source === "live" || image.id.startsWith("temporary:")
											? sessionKey
											: sessionPath
									}
									localUrl={resolveLocalImageUrl?.(image.id)}
									onPreview={onPreviewImage}
								/>
							))}
						</div>
					) : null}
					{showBubble ? (
						<div
							className="min-w-0 max-w-full rounded-bubble border border-(--pilo-user-bubble-border) bg-(--pilo-user-bubble-bg) px-4 py-2.5 leading-[1.6] text-foreground"
							style={{ fontSize: "var(--pilo-reading-font-size)" }}
						>
							{message.text ? (
								<UserMessageBody
									text={message.text}
									sessionMentions={sessionMentions}
									onOpenFile={onOpenFile}
								/>
							) : null}
						</div>
					) : null}
					{showFooter ? (
						<div className="flex items-center gap-1.5">
							{hasText ? (
								<ChatCopyButton text={message.text} isDesktop={isDesktop} />
							) : null}
							{message.time ? (
								<span className="touch-reveal font-sans text-[12px] leading-[18px] tabular-nums text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100">
									{message.time}
								</span>
							) : null}
						</div>
					) : null}
				</div>
			</div>
		</article>
	);
});
