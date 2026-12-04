import { useEffect, useMemo, useRef, useState } from "react";

import type { AssistantContentItem } from "@shared/chat/chat-activity-state";
import type {
	ThinkingActivity,
	ToolCallActivity,
} from "@shared/chat/chat-activity-types";
import type { ChatMessage } from "@shared/chat/conversation-types";

import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { useSignal } from "../reactive/react";
import { MarkdownText } from "./MarkdownText";

export interface ChatConversationViewProps {
	chat: ChatTranscriptStore;
	projectName: string | null;
	sessionTitle: string | null;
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
					{item.status === "running" ? "Thinking…" : "Thought process"}
				</span>
				<span className="text-[10px]">{expanded ? "▾" : "▸"}</span>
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
				className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-hover/40 rounded-lg transition-colors"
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
					<span className="truncate font-mono text-xs font-medium text-foreground">
						{item.toolName}
					</span>
				</span>
				<span className="shrink-0 text-[10px] text-muted-foreground">
					{expanded ? "Hide" : "Details"}
				</span>
			</button>
			{expanded ? (
				<div className="space-y-2 border-t border-border/70 px-3 py-2">
					{argsPreview ? (
						<div>
							<div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
								Arguments
							</div>
							<pre className="max-h-48 overflow-auto rounded bg-secondary/50 p-2 font-mono text-[11px] text-foreground">
								{argsPreview}
							</pre>
						</div>
					) : null}
					{resultPreview ? (
						<div>
							<div className="mb-1 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
								Result
							</div>
							<pre className="max-h-60 overflow-auto rounded bg-secondary/50 p-2 font-mono text-[11px] text-foreground">
								{resultPreview}
							</pre>
						</div>
					) : null}
				</div>
			) : null}
		</div>
	);
}

function AssistantMessageRow({
	message,
}: {
	message: Extract<ChatMessage, { role: "assistant" }>;
}) {
	const items: readonly AssistantContentItem[] =
		message.content && message.content.length > 0
			? message.content
			: message.text
				? [{ id: `${message.id}-text`, type: "text", text: message.text }]
				: [];

	return (
		<article className="flex flex-col gap-1 py-2">
			<div className="flex items-center gap-2 text-[11px] text-muted-foreground">
				<span className="font-semibold text-foreground/80">Assistant</span>
				{message.time ? <span>{message.time}</span> : null}
				{message.streaming ? (
					<span className="inline-flex items-center gap-1 text-primary">
						<span className="h-1.5 w-1.5 rounded-full bg-primary animate-pulse" />
						Streaming
					</span>
				) : null}
				{message.usage && message.usage.total > 0 ? (
					<span className="ml-auto font-mono text-[10px] text-muted-foreground">
						{message.usage.total.toLocaleString()} tok
					</span>
				) : null}
			</div>

			<div className="min-w-0">
				{items.map((item) => {
					if (item.type === "text") {
						return <MarkdownText key={item.id} text={item.text} />;
					}
					if (item.type === "thinking") {
						return <ThinkingBlock key={item.id} item={item} />;
					}
					return <ToolCallCard key={item.id} item={item} />;
				})}

				{message.streaming && items.length === 0 ? (
					<div className="flex items-center gap-2 py-1 text-xs text-muted-foreground">
						<span className="h-2 w-2 rounded-full bg-primary animate-pulse" />
						<span>Thinking…</span>
					</div>
				) : null}

				{message.errorMessage ? (
					<div
						role="alert"
						className="mt-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
					>
						{message.errorMessage}
					</div>
				) : null}
			</div>
		</article>
	);
}

export function ChatConversationView({
	chat,
	projectName,
	sessionTitle,
}: ChatConversationViewProps) {
	const transcript = useSignal(chat.state);
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const [pinnedToBottom, setPinnedToBottom] = useState(true);

	const allMessages = useMemo(() => {
		const live = transcript.conversation?.messages ?? [];
		return [...transcript.historyPrefix, ...live];
	}, [transcript.historyPrefix, transcript.conversation]);

	const hasPlaceholders = useMemo(
		() => transcript.historyPrefix.some((m) => m.historyPlaceholder),
		[transcript.historyPrefix],
	);

	useEffect(() => {
		const el = scrollRef.current;
		if (!el || !pinnedToBottom) return;
		el.scrollTop = el.scrollHeight;
	}, [allMessages, pinnedToBottom]);

	const handleScroll = () => {
		const el = scrollRef.current;
		if (!el) return;
		const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
		setPinnedToBottom(distanceFromBottom < 80);
	};

	const scrollToBottom = () => {
		const el = scrollRef.current;
		if (!el) return;
		el.scrollTop = el.scrollHeight;
		setPinnedToBottom(true);
	};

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

	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			<div
				ref={scrollRef}
				onScroll={handleScroll}
				className="flex-1 overflow-y-auto px-3 py-4 sm:px-6"
			>
				<div className="mx-auto flex w-full max-w-3xl flex-col gap-3">
					{transcript.status === "loading" && allMessages.length === 0 ? (
						<div className="py-16 text-center text-sm text-muted-foreground">
							Loading conversation…
						</div>
					) : transcript.status === "failed" ? (
						<div
							role="alert"
							className="my-8 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
						>
							{transcript.message || "Failed to load conversation."}
						</div>
					) : allMessages.length === 0 ? (
						<div className="flex flex-col items-center justify-center py-20 text-center">
							<div className="mb-2 rounded-full bg-secondary px-3 py-1 text-xs font-medium text-secondary-foreground">
								{projectName || "Pilo Remote"}
							</div>
							<h2 className="text-base font-semibold tracking-tight text-foreground">
								{sessionTitle || "Start a new session"}
							</h2>
							<p className="mt-1.5 max-w-sm text-xs leading-relaxed text-muted-foreground">
								Send a prompt below to run Pi in this workspace. Queued
								messages, tool calls, and live streaming sync automatically.
							</p>
						</div>
					) : (
						<>
							{hasPlaceholders ? (
								<div className="flex justify-center pb-2">
									<button
										type="button"
										onClick={handleLoadEarlier}
										className="rounded-full border border-border bg-card px-3.5 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground transition-colors"
									>
										Load earlier messages
									</button>
								</div>
							) : null}

							{allMessages.map((message) => {
								if (message.role === "compaction") {
									return (
										<div
											key={message.id}
											className="my-2 flex items-center gap-3 text-xs text-muted-foreground"
										>
											<div className="h-px flex-1 bg-border" />
											<span>
												Context compacted
												{message.tokensBefore
													? ` (${message.tokensBefore.toLocaleString()} tok)`
													: ""}
											</span>
											<div className="h-px flex-1 bg-border" />
										</div>
									);
								}

								if (message.role === "user") {
									return (
										<div key={message.id} className="flex justify-end py-1">
											<div className="max-w-[85%] rounded-2xl rounded-br-sm bg-secondary px-4 py-2.5 text-sm text-secondary-foreground shadow-2xs">
												<p className="whitespace-pre-wrap break-words leading-relaxed">
													{message.text}
												</p>
												{message.images && message.images.length > 0 ? (
													<div className="mt-1.5 text-[11px] text-muted-foreground">
														{message.images.length} image
														{message.images.length > 1 ? "s" : ""} attached
													</div>
												) : null}
											</div>
										</div>
									);
								}

								return (
									<AssistantMessageRow key={message.id} message={message} />
								);
							})}

							{transcript.waitingForReply ? (
								<div className="flex items-center gap-2 py-2 text-xs text-muted-foreground">
									<span className="h-2 w-2 rounded-full bg-primary animate-pulse" />
									<span>Pi is working…</span>
								</div>
							) : null}
						</>
					)}
				</div>
			</div>

			{!pinnedToBottom && allMessages.length > 0 ? (
				<button
					type="button"
					onClick={scrollToBottom}
					className="absolute bottom-3 right-4 z-10 rounded-full border border-border bg-popover px-3 py-1.5 text-xs font-medium text-popover-foreground shadow-md hover:bg-hover transition-colors"
				>
					↓ Latest
				</button>
			) : null}
		</div>
	);
}
