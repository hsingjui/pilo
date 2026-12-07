import { lastThinkingLine } from "@shared/chat/chat-activity-state";
import type { ThinkingActivity } from "@shared/chat/chat-activity-types";
import { Sparkles } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Button, Collapsible } from "../ui";
import { MarkdownText } from "./MarkdownText";
import { workDurationText } from "../../../app/lib/chat-activity-labels";
import { chatThinkingExpansionKey, useChatDisclosure } from "./chat-expansion";
import { LARGE_TEXT_PREVIEW_CHARS } from "./chat-types";

export function ThinkingRow({
	scopeKey,
	item,
	showDuration,
}: {
	scopeKey: string;
	item: ThinkingActivity;
	showDuration: boolean;
}) {
	const { expansion, onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const expansionKey = chatThinkingExpansionKey(scopeKey, item.id);
	useSignal(expansion.version);
	const expanded = expansion.isOpen(expansionKey, false);
	const [revealedChars, setRevealedChars] = useState(LARGE_TEXT_PREVIEW_CHARS);

	const running = item.status === "running";
	const preview = useMemo(
		() => lastThinkingLine(item.text ?? "", LARGE_TEXT_PREVIEW_CHARS),
		[item.text],
	);
	const hasDetails = preview.length > 0;
	const text = item.text ?? "";
	const visibleEnd = useMemo(() => {
		let end = Math.min(text.length, revealedChars);
		if (end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1] ?? "")) {
			end += 1;
		}
		return end;
	}, [text, revealedChars]);
	const hasMore = visibleEnd < text.length;
	const visibleText = hasMore ? text.slice(0, visibleEnd) : text;

	const label = useMemo(() => {
		if (running) return t("chat.thinking");
		const durationMs =
			item.startedAtMs !== undefined && item.endedAtMs !== undefined
				? Math.max(0, item.endedAtMs - item.startedAtMs)
				: undefined;
		return showDuration && durationMs !== undefined && durationMs >= 1000
			? t("chat.thoughtDuration", { duration: workDurationText(durationMs) })
			: t("chat.thought");
	}, [running, item.startedAtMs, item.endedAtMs, showDuration]);

	return (
		<div className="w-full min-w-0">
			<button
				type="button"
				disabled={!hasDetails}
				aria-expanded={hasDetails ? expanded : undefined}
				onClick={(event) => {
					if (!hasDetails) return;
					const next = !expanded;
					expansion.setOpen(expansionKey, next);
					onDisclosure(next, {
						anchorEl: event.currentTarget,
						collapsibleEl: collapsibleRef.current,
					});
				}}
				className={`-mx-1 flex min-h-6 w-[calc(100%+0.5rem)] items-center gap-1.5 rounded-(--pilo-radius-md) px-1 py-0.5 text-left text-[length:var(--pilo-reading-font-size)] leading-snug text-muted-foreground transition-colors duration-[var(--dur-1)] ${
					hasDetails
						? "cursor-pointer hover:bg-hover hover:text-foreground"
						: "cursor-default"
				} ${expanded ? "bg-hover text-foreground" : ""}`}
			>
				<Sparkles
					className={`size-3.5 shrink-0 ${
						running ? "motion-safe:animate-pulse" : ""
					}`}
				/>
				<span className="shrink-0 font-medium">{label}</span>
				{!expanded && preview ? (
					<span className="min-w-0 flex-1 truncate font-normal text-muted-foreground/75">
						{preview}
					</span>
				) : (
					<span className="min-w-0 flex-1" />
				)}
			</button>
			<Collapsible
				open={expanded && hasDetails}
				panelRef={collapsibleRef}
				contentKey={item.id}
				onClosed={onDisclosureSettled}
			>
				<div className="pt-0.5">
					<MarkdownText
						text={visibleText}
						streaming={running && !hasMore}
						compact
					/>
					{hasMore ? (
						<Button
							variant="ghost"
							size="sm"
							onClick={() => {
								onDisclosure(true);
								setRevealedChars((n) => n + LARGE_TEXT_PREVIEW_CHARS);
							}}
							className="mt-1"
						>
							{t("chat.showMoreThinking")}
						</Button>
					) : null}
				</div>
			</Collapsible>
		</div>
	);
}
