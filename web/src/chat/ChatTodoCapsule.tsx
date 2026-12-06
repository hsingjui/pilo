import { latestTurnChatTodos } from "@shared/chat/chat-todos";
import { ChevronUp, CircleCheck, CircleDot, ListTodo, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { t } from "../../../app/state/i18n";
import type { ChatTranscriptStore } from "../../../app/state/chat-transcript-store";
import { useSignal } from "../reactive/react";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "../ui";
import { TodoItemsList } from "./ChatToolActivity";

export function ChatTodoCapsule({
	chat,
	sessionKey,
}: {
	chat: ChatTranscriptStore;
	sessionKey: string | null;
}) {
	const transcript = useSignal(chat.state);
	const [expanded, setExpanded] = useState(false);
	const [dismissedKey, setDismissedKey] = useState<string | null>(null);

	useEffect(() => {
		setExpanded(false);
		setDismissedKey(null);
	}, [sessionKey]);

	const visibleMessages = useMemo(() => {
		const live = transcript.conversation?.messages ?? [];
		const prefix = transcript.historyPrefix.filter(
			(m) => !m.historyPlaceholder,
		);
		return [...prefix, ...live];
	}, [transcript.historyPrefix, transcript.conversation]);

	const latestTodos = useMemo(
		() => latestTurnChatTodos(visibleMessages),
		[visibleMessages],
	);

	const isStreaming = useMemo(
		() => visibleMessages.some((m) => m.role === "assistant" && m.streaming),
		[visibleMessages],
	);

	const snapshotKey = useMemo(() => {
		if (!latestTodos) return null;
		return latestTodos.items
			.map((item) => `${item.id}:${item.status}:${item.text}`)
			.join("|");
	}, [latestTodos]);

	if (!latestTodos || (latestTodos.complete && !isStreaming)) return null;
	if (snapshotKey && dismissedKey === snapshotKey) return null;

	const allDone = latestTodos.complete;
	const hasInProgress = latestTodos.items.some(
		(item) => item.status === "in_progress",
	);

	return (
		<Popover open={expanded} onOpenChange={setExpanded}>
			<div className="pilo-panel-enter mb-1.5">
				<PopoverAnchor asChild>
					<div
						className={`overflow-hidden rounded-xl border bg-muted text-xs ${
							allDone ? "border-status-success/30" : "border-border/60"
						}`}
					>
						<div className="flex min-h-10 items-center">
							<PopoverTrigger asChild>
								<button
									type="button"
									aria-label={t(
										expanded ? "chat.todoCollapse" : "chat.todoExpand",
									)}
									className="flex min-h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 pr-1 pl-3 text-left transition-colors duration-[var(--dur-1)] hover:bg-hover/60"
								>
									{allDone ? (
										<CircleCheck className="size-3.5 shrink-0 text-status-success" />
									) : hasInProgress ? (
										<CircleDot className="size-3.5 shrink-0 text-primary" />
									) : (
										<ListTodo className="size-3.5 shrink-0 text-muted-foreground" />
									)}
									<span
										className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-2xs tabular-nums ${
											allDone
												? "bg-status-success/15 text-status-success"
												: "bg-background/60 text-muted-foreground"
										}`}
									>
										{latestTodos.counts.completed}/{latestTodos.counts.total}
									</span>
									<span className="min-w-0 flex-1 truncate font-medium text-foreground/90">
										{allDone
											? t("chat.todoAllCompleted")
											: (latestTodos.current?.text ?? t("common.processing"))}
									</span>
									<ChevronUp
										className={`pilo-chevron-motion size-3.5 shrink-0 text-muted-foreground ${
											expanded ? "rotate-180" : ""
										}`}
									/>
								</button>
							</PopoverTrigger>
							<button
								type="button"
								aria-label={t("chat.todoDismiss")}
								onClick={() => {
									setExpanded(false);
									setDismissedKey(snapshotKey);
								}}
								className="mr-1 inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
							>
								<X className="size-3.5" />
							</button>
						</div>
					</div>
				</PopoverAnchor>
			</div>
			<PopoverContent
				side="top"
				align="center"
				sideOffset={6}
				onOpenAutoFocus={(e) => e.preventDefault()}
				className={`w-[var(--radix-popover-trigger-width)] max-w-[calc(100vw-1rem)] overflow-hidden rounded-xl border p-0 text-xs ${
					allDone ? "border-status-success/30" : "border-border/70"
				}`}
			>
				<div className="scrollbar-pro max-h-[min(280px,40dvh)] overflow-y-auto px-3 py-2.5">
					<TodoItemsList items={latestTodos.items} />
				</div>
			</PopoverContent>
		</Popover>
	);
}
