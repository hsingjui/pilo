import {
	AlertTriangle,
	ChevronDown,
	Pencil,
	RotateCw,
	X,
	Zap,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { ChatQueueEntry } from "@shared/api/host-methods";

import { t } from "../../../app/state/i18n";
import { formatPendingQueueError } from "../remote/host-chat-queue";

export interface PendingQueuePanelProps {
	entries: readonly ChatQueueEntry[];
	disabled?: boolean;
	onResend: (entryId: string) => void;
	onUpdate: (entry: ChatQueueEntry, text: string) => void;
	onRecallToComposer?: (entry: ChatQueueEntry) => void;
	onInterruptAndSend?: (entry: ChatQueueEntry) => void;
	onRemove: (entryId: string) => void;
}

function entryIssue(entry: ChatQueueEntry): {
	label: string;
	tone: string;
} | null {
	switch (entry.state.type) {
		case "unconfirmed":
			return {
				label: t("chat.promptUnconfirmed"),
				tone: "text-status-warning",
			};
		case "failed":
			return {
				label: formatPendingQueueError(entry.state.error, t),
				tone: "text-destructive",
			};
		default:
			return null;
	}
}

function appearanceKey(entry: ChatQueueEntry): string {
	const requestId = entry.submission.clientRequestId;
	return typeof requestId === "string" ? requestId : entry.id;
}

function isPreview(entry: ChatQueueEntry): boolean {
	return entry.id === entry.submission.clientRequestId && entry.owner === "";
}

export function PendingQueuePanel({
	entries,
	disabled = false,
	onResend,
	onUpdate,
	onRecallToComposer,
	onInterruptAndSend,
	onRemove,
}: PendingQueuePanelProps) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editText, setEditText] = useState("");
	const [expandedId, setExpandedId] = useState<string | null>(null);
	const seenEntryIdsRef = useRef<Set<string> | null>(null);
	const animatedEntryIdsRef = useRef<Set<string>>(new Set());
	const hadEntriesRef = useRef(entries.length > 0);
	const animatePanelRef = useRef(entries.length === 0);
	if (seenEntryIdsRef.current === null) {
		seenEntryIdsRef.current = new Set(entries.map(appearanceKey));
	}
	const seenEntryIds = seenEntryIdsRef.current;
	const animatedEntryIds = animatedEntryIdsRef.current;
	for (const entry of entries) {
		const key = appearanceKey(entry);
		if (isPreview(entry)) {
			// Show the local row on the first paint, with no entry fade on confirmation.
			animatePanelRef.current = false;
			seenEntryIds.add(key);
		} else if (hadEntriesRef.current && !seenEntryIds.has(key)) {
			animatedEntryIds.add(key);
		}
	}

	useEffect(() => {
		if (entries.length === 0) {
			seenEntryIds.clear();
			animatedEntryIds.clear();
			hadEntriesRef.current = false;
			animatePanelRef.current = true;
			return;
		}
		hadEntriesRef.current = true;
		const activeIds = new Set<string>();
		for (const entry of entries) {
			const key = appearanceKey(entry);
			seenEntryIds.add(key);
			activeIds.add(key);
		}
		for (const id of animatedEntryIds) {
			if (!activeIds.has(id)) {
				animatedEntryIds.delete(id);
			}
		}
	}, [entries, seenEntryIds, animatedEntryIds]);

	if (entries.length === 0) return null;

	const startEdit = (entry: ChatQueueEntry) => {
		if (onRecallToComposer) {
			onRecallToComposer(entry);
			return;
		}
		setEditingId(entry.id);
		setEditText(entry.submission.text);
	};

	const commitEdit = (entry: ChatQueueEntry) => {
		const trimmed = editText.trim();
		if (trimmed || (entry.submission.images?.length ?? 0) > 0) {
			onUpdate(entry, trimmed);
		}
		setEditingId(null);
		setEditText("");
	};

	return (
		<div
			data-testid="chat-pending-queue"
			className={`mb-1.5 w-full min-w-0${animatePanelRef.current ? " pilo-panel-enter" : ""}`}
		>
			<div className="overflow-hidden rounded-xl border border-border/60 bg-muted text-xs">
				<div className="flex items-center justify-between gap-2 border-b border-border/40 px-3 py-1.5">
					<span className="font-sans text-xs font-medium text-foreground/80">
						{t("chat.pendingMessages")}
					</span>
					<span
						data-testid="chat-pending-queue-count"
						className="min-w-9 shrink-0 text-center font-sans text-xs tabular-nums text-muted-foreground sm:min-w-7"
					>
						{entries.length}
					</span>
				</div>

				<div className="scrollbar-pro max-h-[min(240px,25dvh)] divide-y divide-border/30 overflow-y-auto">
					{entries.map((entry, index) => {
						const key = appearanceKey(entry);
						const issue = entryIssue(entry);
						const isEditing = editingId === entry.id;
						const isExpanded = expandedId === key;
						const canResend =
							entry.state.type === "unconfirmed" ||
							entry.state.type === "failed";
						const actionDisabled = disabled || entry.owner.length === 0;
						const imageCount = entry.submission.images?.length ?? 0;
						const displayText =
							entry.submission.text.trim() ||
							(imageCount > 0
								? t("chat.queuedImages", { count: imageCount })
								: "");
						const kindLabel = t(
							entry.kind === "steer" ? "chat.adjust" : "chat.queuedFollowUp",
						);

						return (
							<div
								key={key}
								data-testid={`chat-pending-item-${index}`}
								className={`flex min-w-0 items-center gap-2 px-3 py-2${
									animatedEntryIds.has(key) ? " chat-pending-item-enter" : ""
								}`}
							>
								<span className="shrink-0 font-sans text-2xs text-muted-foreground">
									{kindLabel}
								</span>

								<div className="min-w-0 flex-1">
									{isEditing ? (
										<div className="flex gap-1.5">
											<input
												type="text"
												data-mobile-search-input=""
												value={editText}
												onChange={(e) => setEditText(e.target.value)}
												onKeyDown={(e) => {
													if (e.key === "Enter") commitEdit(entry);
													if (e.key === "Escape") setEditingId(null);
												}}
												className="h-9 min-w-0 flex-1 rounded-md border border-input-border bg-input-field px-2.5 text-sm text-foreground focus:border-ring focus:outline-none sm:h-7 sm:text-xs"
											/>
											<button
												type="button"
												onClick={() => commitEdit(entry)}
												className="min-h-9 cursor-pointer touch-manipulation rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground sm:min-h-7"
											>
												{t("common.save")}
											</button>
										</div>
									) : (
										<>
											<button
												type="button"
												aria-expanded={isExpanded}
												title={displayText}
												onClick={() => setExpandedId(isExpanded ? null : key)}
												className="-my-1 flex min-h-11 w-full cursor-pointer touch-manipulation items-center gap-1 rounded text-left font-sans text-xs text-foreground/80 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 sm:my-0 sm:min-h-0"
											>
												<span
													className={
														isExpanded
															? "min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]"
															: "min-w-0 flex-1 truncate"
													}
												>
													{displayText}
												</span>
												<ChevronDown
													aria-hidden="true"
													className={
														isExpanded
															? "size-3 shrink-0 rotate-180"
															: "size-3 shrink-0"
													}
												/>
											</button>
											{issue ? (
												<p
													title={issue.label}
													className={`mt-0.5 flex min-w-0 items-center gap-1 text-2xs ${issue.tone}`}
												>
													<AlertTriangle className="size-3 shrink-0" />
													<span className="truncate">{issue.label}</span>
												</p>
											) : null}
										</>
									)}
								</div>

								<div className="flex shrink-0 items-center gap-0.5 sm:gap-1">
									{canResend ? (
										<button
											type="button"
											disabled={actionDisabled}
											onClick={() => onResend(entry.id)}
											className="inline-flex h-8 cursor-pointer touch-manipulation items-center gap-1 rounded-md bg-primary px-2 text-2xs font-medium text-primary-foreground transition-colors hover:bg-button-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-45 sm:h-7"
										>
											<RotateCw className="size-3 shrink-0" />
											<span>{t("common.retry")}</span>
										</button>
									) : null}
									{!isEditing ? (
										<button
											type="button"
											data-testid={`chat-pending-edit-${index}`}
											disabled={actionDisabled}
											onClick={() => startEdit(entry)}
											aria-label={t("chat.retrieveEdit")}
											title={t("chat.retrieveEdit")}
											className="-my-1 inline-flex size-9 cursor-pointer touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-45 sm:my-0 sm:size-7"
										>
											<Pencil className="size-3.5" />
										</button>
									) : null}
									{!isEditing && !canResend && onInterruptAndSend ? (
										<button
											type="button"
											data-testid={`chat-pending-send-now-${index}`}
											disabled={actionDisabled}
											onClick={() => onInterruptAndSend(entry)}
											aria-label={t("chat.interruptSend")}
											title={t("chat.interruptSend")}
											className="-my-1 inline-flex size-9 cursor-pointer touch-manipulation items-center justify-center rounded-md text-destructive transition-colors hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-45 sm:my-0 sm:size-7"
										>
											<Zap className="size-3.5" />
										</button>
									) : null}
									<button
										type="button"
										data-testid={`chat-pending-remove-${index}`}
										disabled={actionDisabled}
										onClick={() => onRemove(entry.id)}
										aria-label={t("chat.removeQueuedMessage")}
										title={t("chat.removeQueuedMessage")}
										className="-my-1 inline-flex size-9 cursor-pointer touch-manipulation items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-45 sm:my-0 sm:size-7"
									>
										<X className="size-3.5" />
									</button>
								</div>
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}
