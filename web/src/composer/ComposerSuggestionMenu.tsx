import type {
	ComposerSuggestion,
	MentionTab,
} from "@shared/chat/composer-suggestions";
import {
	FileCode2,
	Loader2,
	MessageSquare,
	TerminalSquare,
} from "lucide-react";
import type { MutableRefObject } from "react";

import { t } from "../../../app/state/i18n";

export interface ComposerSuggestionMenuProps {
	trigger: "@" | "/";
	query: string;
	suggestionTitle: string;
	mentionTab: MentionTab;
	fileLoading: boolean;
	items: readonly ComposerSuggestion[];
	selectedIndex: number;
	itemRefs: MutableRefObject<Array<HTMLButtonElement | null>>;
	onChangeMentionTab: (tab: MentionTab) => void;
	onSelectIndex: (index: number) => void;
	onPick: (suggestion: ComposerSuggestion) => void;
}

export function ComposerSuggestionMenu({
	trigger,
	query,
	suggestionTitle,
	mentionTab,
	fileLoading,
	items,
	selectedIndex,
	itemRefs,
	onChangeMentionTab,
	onSelectIndex,
	onPick,
}: ComposerSuggestionMenuProps) {
	return (
		<div className="pilo-menu-surface pilo-popover-enter-top absolute right-0 bottom-full left-0 z-[var(--z-popover)] mb-1.5 max-w-[480px] overflow-hidden text-xs">
			{trigger === "@" ? (
				<div className="mb-1 flex gap-1 border-b border-border/50 pb-1">
					{(
						[
							{ id: "file", label: t("chat.fileSuggestion") },
							{ id: "session", label: t("chat.sessionSuggestion") },
						] as const
					).map((tab) => (
						<button
							key={tab.id}
							type="button"
							data-keep-keyboard=""
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => onChangeMentionTab(tab.id)}
							className={`inline-flex min-h-9 flex-1 cursor-pointer items-center justify-center rounded-md px-2 text-xs leading-snug font-medium text-foreground transition-colors ${
								mentionTab === tab.id ? "bg-hover" : "hover:bg-hover/60"
							}`}
						>
							{tab.label}
						</button>
					))}
				</div>
			) : null}

			<div className="scrollbar-pro max-h-[min(220px,35dvh)] overflow-y-auto">
				{trigger === "@" &&
				mentionTab === "file" &&
				fileLoading &&
				items.length === 0 ? (
					<div className="flex items-center justify-center gap-2 px-3 py-4 text-xs text-muted-foreground">
						<Loader2 className="size-3.5 animate-spin" />
						<span>{t("common.searching")}</span>
					</div>
				) : items.length === 0 ? (
					<div className="px-3 py-4 text-center text-xs leading-snug text-muted-foreground">
						{query
							? t("chat.noSuggestionMatch", {
									query,
									title: suggestionTitle,
								})
							: t("chat.noSuggestionAvailable", {
									title: suggestionTitle,
								})}
					</div>
				) : (
					<div className="flex flex-col gap-0.5">
						{items.map((entry, idx) => {
							const Icon =
								entry.kind === "file"
									? FileCode2
									: entry.kind === "session"
										? MessageSquare
										: TerminalSquare;
							return (
								<button
									key={`${entry.kind}:${entry.value}`}
									ref={(node) => {
										itemRefs.current[idx] = node;
									}}
									type="button"
									onMouseDown={(e) => e.preventDefault()}
									onMouseEnter={() => onSelectIndex(idx)}
									onClick={() => onPick(entry)}
									className={`pilo-menu-item flex w-full cursor-pointer items-center text-left transition-colors ${
										selectedIndex === idx
											? "bg-hover"
											: "hover:bg-hover active:bg-hover"
									}`}
								>
									<Icon className="size-3.5 shrink-0 text-muted-foreground" />
									<span className="min-w-0 flex-1">
										<span
											translate={entry.kind === "session" ? undefined : "no"}
											className={`${
												entry.kind === "session" ? "" : "notranslate "
											}block truncate text-xs leading-snug font-medium text-foreground`}
										>
											{entry.label}
										</span>
										{entry.detail ? (
											<span
												translate={entry.kind === "file" ? "no" : undefined}
												className={`${
													entry.kind === "file" ? "notranslate " : ""
												}block truncate text-2xs leading-tight text-muted-foreground`}
											>
												{entry.detail}
											</span>
										) : null}
									</span>
								</button>
							);
						})}
					</div>
				)}
			</div>
		</div>
	);
}
