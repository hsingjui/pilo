import type { ChatMessage } from "@shared/chat/conversation-types";
import { ChevronRight, Loader2, RefreshCw } from "lucide-react";
import { useRef } from "react";

import { appLocale, t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Collapsible } from "../ui";
import { AgentActivityIndicator, CompactWorkHeader } from "./CompactActivity";
import { MarkdownText } from "./MarkdownText";
import { useChatDisclosure } from "./chat-expansion";
import type { ChatWorkPreferences } from "./chat-types";

export function CompactionMarkerRow({
	message,
}: {
	message: Extract<ChatMessage, { role: "compaction" }>;
}) {
	const { expansion, onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const expansionKey = `compaction:${message.id}`;
	useSignal(expansion.version);
	const open = expansion.isOpen(expansionKey, false);
	const hasSummary = Boolean(message.text?.trim());
	const label = message.tokensBefore
		? t("chat.contextCompactedTokens", {
				tokens: message.tokensBefore.toLocaleString(appLocale()),
			})
		: t("chat.contextCompacted");

	return (
		<div className="my-4 w-full">
			<div className="flex items-center gap-3 text-2xs text-muted-foreground">
				<div className="h-px flex-1 bg-border/80" />
				{hasSummary ? (
					<button
						type="button"
						aria-expanded={open}
						onClick={(event) => {
							const next = !open;
							expansion.setOpen(expansionKey, next);
							onDisclosure(next, {
								anchorEl: event.currentTarget,
								collapsibleEl: collapsibleRef.current,
							});
						}}
						className="inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
					>
						<ChevronRight
							className={`pilo-chevron-motion size-3 shrink-0 ${
								open ? "rotate-90" : ""
							}`}
						/>
						<span>{label}</span>
						{message.time ? (
							<span className="tabular-nums opacity-75">· {message.time}</span>
						) : null}
					</button>
				) : (
					<span className="inline-flex items-center gap-1">
						<span>{label}</span>
						{message.time ? (
							<span className="tabular-nums opacity-75">· {message.time}</span>
						) : null}
					</span>
				)}
				<div className="h-px flex-1 bg-border/80" />
			</div>
			{hasSummary ? (
				<Collapsible
					open={open}
					panelRef={collapsibleRef}
					onClosed={onDisclosureSettled}
				>
					<div className="mt-2 rounded-xl border border-border/60 bg-muted/40 px-3.5 py-2.5">
						<MarkdownText text={message.text} compact />
					</div>
				</Collapsible>
			) : null}
		</div>
	);
}

export function TurnWaitingView({ onRefresh }: { onRefresh: () => void }) {
	return (
		<div className="flex min-h-full flex-col items-center justify-center gap-2 p-6 text-center">
			<div className="flex items-center gap-2">
				<Loader2 className="size-4 animate-spin text-muted-foreground" />
				<span className="text-sm font-medium text-foreground">
					{t("chat.waitingResponse")}
				</span>
			</div>
			<p className="max-w-sm text-xs text-muted-foreground">
				{t("chat.waitingResponseDetail")}
			</p>
			<button
				type="button"
				onClick={onRefresh}
				className="mt-1 inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-hover"
			>
				<RefreshCw className="size-3.5 text-muted-foreground" />
				<span>{t("chat.refreshTranscript")}</span>
			</button>
		</div>
	);
}

export function WaitingReplyFooterRow({
	preferences,
	clockStartedAtMs,
}: {
	preferences: ChatWorkPreferences;
	clockStartedAtMs?: number;
}) {
	if (!preferences.compactOutput) {
		return (
			<div className="px-3 sm:px-4">
				<div className="chat-assistant-message-enter mx-auto w-full max-w-[var(--conversation-max-width)] py-3">
					<AgentActivityIndicator label={t("chat.waitingResponse")} />
				</div>
			</div>
		);
	}
	return (
		<div className="px-3 sm:px-4">
			<div className="chat-assistant-message-enter mx-auto w-full max-w-[var(--conversation-max-width)] py-3">
				{clockStartedAtMs !== undefined ? (
					<div className="mt-0.5 mb-0.5 w-full">
						<CompactWorkHeader
							streaming
							workClockStartedAtMs={clockStartedAtMs}
							activities={[]}
							showWorkDuration={preferences.showWorkDuration}
						/>
						<div aria-hidden="true" className="mt-0.5 h-px bg-border/60" />
					</div>
				) : null}
				<AgentActivityIndicator
					label={t("chat.waitingResponse")}
					className="mt-1"
				/>
			</div>
		</div>
	);
}
