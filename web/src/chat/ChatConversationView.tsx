import {
	AlertCircle,
	ArrowDown,
	ChevronDown,
	ChevronRight,
	GitFork,
	ImageIcon,
	Loader2,
	Wrench,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { VList, type VListHandle } from "virtua";

import type { HostClient } from "@shared/api/host-client";
import type { AssistantContentItem } from "@shared/chat/chat-activity-state";
import type {
	ThinkingActivity,
	ToolCallActivity,
} from "@shared/chat/chat-activity-types";
import type {
	ChatConversationImage,
	ChatMessage,
} from "@shared/chat/conversation-types";

import { t } from "../../../app/shell/i18n";
import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { useSignal } from "../reactive/react";
import { MarkdownText } from "./MarkdownText";

export interface ChatConversationViewProps {
	chat: ChatTranscriptStore;
	client: HostClient;
	sessionKey: string | null;
	projectId: string | null;
	sessionPath: string | null;
	projectName: string | null;
	sessionTitle: string | null;
	resolveLocalImageUrl?: (imageId: string) => string | undefined;
	onForkMessage?: (messageId: string) => void;
	forkingMessageId?: string | null;
	forkDisabled?: boolean;
}

function formatJsonPreview(value: unknown): string {
	if (value === undefined || value === null) return "";
	if (typeof value === "string") return value;
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function UserImageThumbnail({
	image,
	client,
	projectId,
	sessionPath,
	localUrl,
}: {
	image: ChatConversationImage;
	client: HostClient;
	projectId: string | null;
	sessionPath: string | null;
	localUrl?: string;
}) {
	const [objectUrl, setObjectUrl] = useState<string | null>(localUrl ?? null);

	useEffect(() => {
		if (localUrl) {
			setObjectUrl(localUrl);
			return;
		}
		if (!projectId || !sessionPath) return;
		let cancelled = false;
		let createdUrl: string | null = null;
		void client
			.readHistoryImage(projectId, sessionPath, image.id)
			.then((bytes) => {
				if (cancelled) return;
				const blob = new Blob([bytes], {
					type: image.mimeType || "image/png",
				});
				createdUrl = URL.createObjectURL(blob);
				setObjectUrl(createdUrl);
			})
			.catch(() => {
				// Keep fallback chip when image cannot be loaded.
			});
		return () => {
			cancelled = true;
			if (createdUrl) URL.revokeObjectURL(createdUrl);
		};
	}, [client, projectId, sessionPath, image.id, image.mimeType, localUrl]);

	if (objectUrl) {
		return (
			<a
				href={objectUrl}
				target="_blank"
				rel="noopener noreferrer"
				className="block overflow-hidden rounded-lg border border-primary-foreground/20 bg-background/10"
			>
				<img
					src={objectUrl}
					alt={image.name || t("common.image")}
					className="h-24 max-w-[180px] object-cover"
					loading="lazy"
				/>
			</a>
		);
	}

	return (
		<div className="inline-flex items-center gap-1.5 rounded-lg border border-primary-foreground/20 bg-background/15 px-2.5 py-1.5 text-xs">
			<ImageIcon className="h-3.5 w-3.5 shrink-0" />
			<span className="max-w-[140px] truncate">
				{image.name || t("common.image")}
			</span>
		</div>
	);
}

function ThinkingBlock({ item }: { item: ThinkingActivity }) {
	const [expanded, setExpanded] = useState(item.status === "running");

	return (
		<div className="my-1.5 rounded-lg border border-border/70 bg-secondary/35 text-xs">
			<button
				type="button"
				onClick={() => setExpanded((v) => !v)}
				className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-muted-foreground hover:text-foreground"
			>
				<span className="flex items-center gap-1.5 font-medium">
					<span
						className={`h-1.5 w-1.5 rounded-full ${
							item.status === "running"
								? "bg-primary animate-pulse"
								: "bg-muted-foreground/60"
						}`}
					/>
					{item.status === "running"
						? t("chat.thinking")
						: t("chat.showMoreThinking")}
				</span>
				{expanded ? (
					<ChevronDown className="h-3.5 w-3.5 shrink-0" />
				) : (
					<ChevronRight className="h-3.5 w-3.5 shrink-0" />
				)}
			</button>
			{expanded && item.text ? (
				<div className="border-t border-border/60 px-3 py-2 whitespace-pre-wrap break-words font-mono text-[11px] leading-relaxed text-muted-foreground">
					{item.text}
				</div>
			) : null}
		</div>
	);
}

function ToolCallCard({ item }: { item: ToolCallActivity }) {
	const [expanded, setExpanded] = useState(false);
	const argsPreview = useMemo(() => formatJsonPreview(item.args), [item.args]);
	const resultPreview = useMemo(
		() => formatJsonPreview(item.result),
		[item.result],
	);

	return (
		<div
			className={`my-1.5 rounded-lg border text-xs ${
				item.isError
					? "border-destructive/40 bg-destructive/5"
					: "border-border/80 bg-card"
			}`}
		>
			<button
				type="button"
				onClick={() => setExpanded((v) => !v)}
				className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-hover/40"
			>
				<span className="flex min-w-0 items-center gap-2">
					<span
						className={`h-2 w-2 shrink-0 rounded-full ${
							item.status === "running"
								? "bg-status-warning animate-pulse"
								: item.isError
									? "bg-destructive"
									: "bg-status-success"
						}`}
					/>
					<Wrench className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
					<span className="truncate font-mono text-xs font-medium text-foreground">
						{item.toolName}
					</span>
				</span>
				<span className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
					{expanded ? t("common.hide") : t("common.show")}
					{expanded ? (
						<ChevronDown className="h-3 w-3" />
					) : (
						<ChevronRight className="h-3 w-3" />
					)}
				</span>
			</button>
			{expanded ? (
				<div className="space-y-2 border-t border-border/70 px-3 py-2">
					{argsPreview ? (
						<pre className="max-h-48 overflow-auto rounded bg-secondary/50 p-2 font-mono text-[11px] text-foreground">
							{argsPreview}
						</pre>
					) : null}
					{resultPreview ? (
						<pre className="max-h-60 overflow-auto rounded bg-secondary/50 p-2 font-mono text-[11px] text-foreground">
							{resultPreview}
						</pre>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function AssistantMessageRow({
	message,
	onFork,
	forking,
	forkDisabled,
}: {
	message: Extract<ChatMessage, { role: "assistant" }>;
	onFork?: (messageId: string) => void;
	forking?: boolean;
	forkDisabled?: boolean;
}) {
	const items: readonly AssistantContentItem[] =
		message.content && message.content.length > 0
			? message.content
			: message.text
				? [{ id: `${message.id}-text`, type: "text", text: message.text }]
				: [];

	return (
		<article className="group flex flex-col gap-1 py-2.5">
			<div className="flex items-center gap-2 text-[11px] text-muted-foreground">
				<span className="font-semibold text-foreground/80">
					{t("common.agent")}
				</span>
				{message.time ? <span>{message.time}</span> : null}
				{message.streaming ? (
					<span className="inline-flex items-center gap-1 text-primary">
						<Loader2 className="h-3 w-3 animate-spin" />
						{t("common.processing")}
					</span>
				) : null}
				<div className="ml-auto flex items-center gap-2">
					{message.usage && message.usage.total > 0 ? (
						<span className="font-mono text-[10px] text-muted-foreground">
							{message.usage.total.toLocaleString()} tok
						</span>
					) : null}
					{onFork && !message.streaming ? (
						<button
							type="button"
							disabled={forkDisabled || forking}
							onClick={() => onFork(message.id)}
							title={t("chat.forkNewSession")}
							className="inline-flex min-h-7 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-40"
						>
							{forking ? (
								<Loader2 className="h-3 w-3 animate-spin" />
							) : (
								<GitFork className="h-3 w-3" />
							)}
							<span className="hidden sm:inline">
								{forking ? t("chat.forking") : t("chat.forkNewSession")}
							</span>
						</button>
					) : null}
				</div>
			</div>

			<div className="min-w-0">
				{items.map((item) => {
					if (item.type === "text") {
						return (
							<MarkdownText
								key={item.id}
								text={item.text}
								streaming={message.streaming}
							/>
						);
					}
					if (item.type === "thinking") {
						return <ThinkingBlock key={item.id} item={item} />;
					}
					return <ToolCallCard key={item.id} item={item} />;
				})}

				{message.streaming && items.length === 0 ? (
					<div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
						<Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
						<span>{t("chat.thinking")}</span>
					</div>
				) : null}

				{message.errorMessage ? (
					<div
						role="alert"
						className="mt-2 flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
					>
						<AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
						<span>{message.errorMessage}</span>
					</div>
				) : null}
			</div>
		</article>
	);
}

function UserMessageRow({
	message,
	client,
	projectId,
	sessionPath,
	sessionKey,
	resolveLocalImageUrl,
}: {
	message: Extract<ChatMessage, { role: "user" }>;
	client: HostClient;
	projectId: string | null;
	sessionPath: string | null;
	sessionKey: string | null;
	resolveLocalImageUrl?: (imageId: string) => string | undefined;
}) {
	return (
		<article className="flex justify-end py-2">
			<div className="max-w-[85%] rounded-2xl bg-primary px-4 py-2.5 text-sm text-primary-foreground shadow-xs">
				{message.text ? (
					<div className="whitespace-pre-wrap break-words leading-relaxed">
						{message.text}
					</div>
				) : null}
				{message.images && message.images.length > 0 ? (
					<div className="mt-2 flex flex-wrap gap-2">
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
							/>
						))}
					</div>
				) : null}
				{message.time ? (
					<div className="mt-1 text-right text-[10px] opacity-75">
						{message.time}
					</div>
				) : null}
			</div>
		</article>
	);
}

export function ChatConversationView({
	chat,
	client,
	sessionKey,
	projectId,
	sessionPath,
	projectName,
	sessionTitle,
	resolveLocalImageUrl,
	onForkMessage,
	forkingMessageId,
	forkDisabled,
}: ChatConversationViewProps) {
	const transcript = useSignal(chat.state);
	const listRef = useRef<VListHandle | null>(null);
	const [pinnedToBottom, setPinnedToBottom] = useState(true);

	const visibleMessages = useMemo(() => {
		const live = transcript.conversation?.messages ?? [];
		const prefix = transcript.historyPrefix.filter(
			(m) => !m.historyPlaceholder,
		);
		return [...prefix, ...live];
	}, [transcript.historyPrefix, transcript.conversation]);

	const hasPlaceholders = useMemo(
		() => transcript.historyPrefix.some((m) => m.historyPlaceholder),
		[transcript.historyPrefix],
	);

	// Reset scroll state whenever switching sessions.
	useEffect(() => {
		setPinnedToBottom(true);
	}, [sessionKey]);

	useEffect(() => {
		if (!pinnedToBottom || visibleMessages.length === 0) return;
		const frame = requestAnimationFrame(() => {
			listRef.current?.scrollToIndex(visibleMessages.length - 1, {
				align: "end",
			});
		});
		return () => cancelAnimationFrame(frame);
	}, [visibleMessages.length, visibleMessages, pinnedToBottom, sessionKey]);

	const handleScroll = useCallback(() => {
		const handle = listRef.current;
		if (!handle) return;
		const distanceFromBottom =
			handle.scrollSize - handle.scrollOffset - handle.viewportSize;
		setPinnedToBottom(distanceFromBottom < 80);
	}, []);

	const scrollToBottom = useCallback(() => {
		if (visibleMessages.length > 0) {
			listRef.current?.scrollToIndex(visibleMessages.length - 1, {
				align: "end",
			});
		}
		setPinnedToBottom(true);
	}, [visibleMessages.length]);

	const handleLoadEarlier = () => {
		const firstPlaceholder = transcript.historyPrefix.findIndex(
			(m) => m.historyPlaceholder,
		);
		if (firstPlaceholder >= 0) {
			const end = Math.min(
				transcript.historyPrefix.length,
				firstPlaceholder + 30,
			);
			void chat.loadRange(firstPlaceholder, end);
		}
	};

	const renderBody = () => {
		if (transcript.status === "loading" && visibleMessages.length === 0) {
			return (
				<div className="flex flex-1 items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
					<Loader2 className="h-4 w-4 animate-spin" />
					<span>{t("common.loading")}</span>
				</div>
			);
		}
		if (transcript.status === "failed") {
			return (
				<div className="mx-auto my-8 w-full max-w-3xl px-4">
					<div
						role="alert"
						className="flex items-start gap-2 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
					>
						<AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
						<span>{transcript.message || t("common.loadFailed")}</span>
					</div>
				</div>
			);
		}
		if (visibleMessages.length === 0) {
			return (
				<div className="mx-auto flex flex-1 w-full max-w-3xl flex-col items-center justify-center px-4 py-16 text-center">
					<div className="text-base font-medium text-foreground">
						{sessionTitle || projectName || t("common.session")}
					</div>
					<p className="mt-1 max-w-sm text-xs text-muted-foreground">
						{t("common.message")}
					</p>
				</div>
			);
		}

		return (
			<div className="flex min-h-0 flex-1 flex-col">
				{hasPlaceholders ? (
					<div className="flex justify-center border-b border-border/50 py-2">
						<button
							type="button"
							onClick={handleLoadEarlier}
							className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
						>
							{t("common.previousPage")}
						</button>
					</div>
				) : null}

				<VList
					ref={listRef}
					onScroll={handleScroll}
					className="flex-1 px-3 py-4 sm:px-6"
					style={{ height: "100%" }}
				>
					{visibleMessages.map((message) => (
						<div key={message.id} className="mx-auto w-full max-w-3xl">
							{message.role === "user" ? (
								<UserMessageRow
									message={message}
									client={client}
									projectId={projectId}
									sessionPath={sessionPath}
									sessionKey={sessionKey}
									resolveLocalImageUrl={resolveLocalImageUrl}
								/>
							) : message.role === "compaction" ? (
								<div className="my-3 flex items-center gap-3 text-[11px] text-muted-foreground">
									<div className="h-px flex-1 bg-border" />
									<span>
										{message.tokensBefore
											? t("chat.contextCompactedTokens", {
													tokens: message.tokensBefore.toLocaleString(),
												})
											: t("chat.contextCompacted")}
									</span>
									<div className="h-px flex-1 bg-border" />
								</div>
							) : (
								<AssistantMessageRow
									message={message}
									onFork={onForkMessage}
									forking={forkingMessageId === message.id}
									forkDisabled={forkDisabled}
								/>
							)}
						</div>
					))}
				</VList>
			</div>
		);
	};

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			{renderBody()}

			{!pinnedToBottom && visibleMessages.length > 0 ? (
				<button
					type="button"
					onClick={scrollToBottom}
					aria-label={t("common.more")}
					className="absolute right-4 bottom-4 inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-card/95 px-3.5 py-1.5 text-xs font-medium text-foreground shadow-md backdrop-blur transition-colors hover:bg-hover"
				>
					<ArrowDown className="h-3.5 w-3.5" />
				</button>
			) : null}
		</div>
	);
}
