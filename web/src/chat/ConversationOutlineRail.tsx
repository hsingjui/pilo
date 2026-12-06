import type { ChatMessage } from "@shared/chat/conversation-types";
import { useMemo, useState } from "react";

import { t } from "../../../app/shell/i18n";

export interface OutlineTurn {
	index: number;
	messageId: string;
	prompt: string;
	replyPreview: string;
}

function summarizeMessageText(message: ChatMessage): string {
	const raw = (message.text ?? "").replace(/\s+/g, " ").trim();
	if (raw.length > 0) return raw;
	if (message.role === "user" && (message.images?.length ?? 0) > 0) {
		return `[${t("common.image")}]`;
	}
	return "";
}

export function buildOutlineTurns(
	messages: readonly ChatMessage[],
): OutlineTurn[] {
	const turns: OutlineTurn[] = [];
	for (let i = 0; i < messages.length; i += 1) {
		const msg = messages[i];
		if (msg.role !== "user") continue;
		let replyPreview = "";
		for (let j = i + 1; j < messages.length; j += 1) {
			const candidate = messages[j];
			if (candidate.role === "user") break;
			if (candidate.role === "assistant") {
				const summary = summarizeMessageText(candidate);
				if (summary) {
					replyPreview = summary;
					break;
				}
			}
		}
		turns.push({
			index: i,
			messageId: msg.id,
			prompt: summarizeMessageText(msg) || t("common.message"),
			replyPreview,
		});
	}
	return turns;
}

/**
 * Desktop left-edge conversation outline rail aligned with
 * `app/chat/conversation-outline-rail.tsx`.
 */
export function ConversationOutlineRail({
	messages,
	onJumpToIndex,
}: {
	messages: readonly ChatMessage[];
	onJumpToIndex: (index: number) => void;
}) {
	const turns = useMemo(() => buildOutlineTurns(messages), [messages]);
	const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

	if (turns.length < 2) return null;

	return (
		<nav
			aria-label={t("common.messages")}
			onMouseLeave={() => setHoveredIdx(null)}
			className="pointer-events-auto absolute top-1/2 left-2 z-20 hidden max-h-[60%] -translate-y-1/2 flex-col items-start gap-1 overflow-y-auto py-2 xl:flex"
		>
			{turns.map((turn, idx) => {
				const dist = hoveredIdx === null ? 99 : Math.abs(idx - hoveredIdx);
				const widthClass =
					dist === 0
						? "w-5"
						: dist === 1
							? "w-3.5"
							: dist === 2
								? "w-2.5"
								: "w-2";
				const isHovered = hoveredIdx === idx;
				return (
					<div key={turn.messageId} className="relative flex items-center">
						<button
							type="button"
							onMouseEnter={() => setHoveredIdx(idx)}
							onFocus={() => setHoveredIdx(idx)}
							onBlur={() => setHoveredIdx(null)}
							onClick={() => onJumpToIndex(turn.index)}
							aria-label={turn.prompt}
							className="group flex h-3.5 w-7 cursor-pointer items-center px-1 focus-visible:outline-none"
						>
							<span
								className={`block h-[2px] rounded-full transition-all duration-150 ${widthClass} ${
									isHovered
										? "bg-foreground"
										: "bg-muted-foreground/35 group-hover:bg-foreground/70"
								}`}
							/>
						</button>
						{isHovered ? (
							<div className="pilo-menu-surface pointer-events-none absolute left-8 z-30 w-60 space-y-0.5 text-left text-xs">
								<div className="line-clamp-2 font-medium text-foreground">
									{turn.prompt}
								</div>
								{turn.replyPreview ? (
									<div className="line-clamp-2 text-2xs text-muted-foreground">
										{turn.replyPreview}
									</div>
								) : null}
							</div>
						) : null}
					</div>
				);
			})}
		</nav>
	);
}
