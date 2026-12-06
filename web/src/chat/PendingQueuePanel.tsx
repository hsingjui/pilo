import {
	AlertTriangle,
	Clock,
	Pencil,
	RotateCw,
	Trash2,
	Zap,
} from "lucide-react";
import { useState } from "react";

import type { ChatQueueEntry } from "@shared/api/host-methods";

import { t } from "../../../app/state/i18n";
import {
	formatPendingQueueError,
	formatPendingQueueHeader,
} from "../remote/host-chat-queue";

export interface PendingQueuePanelProps {
	entries: readonly ChatQueueEntry[];
	onResend: (entryId: string) => void;
	onUpdate: (entry: ChatQueueEntry, text: string) => void;
	onRecallToComposer?: (entry: ChatQueueEntry) => void;
	onInterruptAndSend?: (entry: ChatQueueEntry) => void;
	onRemove: (entryId: string) => void;
	onClear: () => void;
}

function statusBadge(entry: ChatQueueEntry): {
	label: string;
	tone: string;
	isWarning: boolean;
} {
	switch (entry.state.type) {
		case "unconfirmed":
			return {
				label: t("chat.promptUnconfirmed"),
				tone: "bg-status-warning/12 text-status-warning border-status-warning/25",
				isWarning: true,
			};
		case "failed":
			return {
				label: formatPendingQueueError(entry.state.error, t),
				tone: "bg-destructive/12 text-destructive border-destructive/25",
				isWarning: true,
			};
		case "sent_to_pi":
			return {
				label: t("common.processing"),
				tone: "bg-primary/10 text-primary border-primary/25",
				isWarning: false,
			};
		default:
			return {
				label:
					entry.kind === "steer"
						? t("chat.sendModeSteer")
						: t("chat.sendModeFollowUp"),
				tone: "bg-background text-muted-foreground border-border/80",
				isWarning: false,
			};
	}
}

export function PendingQueuePanel({
	entries,
	onResend,
	onUpdate,
	onRecallToComposer,
	onInterruptAndSend,
	onRemove,
	onClear,
}: PendingQueuePanelProps) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editText, setEditText] = useState("");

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
		<div className="pilo-panel-enter mb-1.5">
			<div className="overflow-hidden rounded-xl border border-border/60 bg-muted text-xs">
				<div className="flex items-center justify-between gap-2 px-3 py-1.5 text-2xs text-muted-foreground">
					<span className="inline-flex items-center gap-1.5 font-medium">
						<Clock className="size-3.5 shrink-0" />
						<span>{formatPendingQueueHeader(entries.length, t)}</span>
					</span>
					<button
						type="button"
						onClick={onClear}
						className="inline-flex min-h-7 cursor-pointer items-center rounded-md px-2 text-2xs text-muted-foreground transition-colors hover:bg-hover hover:text-destructive"
					>
						{t("common.remove")}
					</button>
				</div>

				<div className="scrollbar-pro max-h-[min(25dvh,220px)] divide-y divide-border/40 overflow-y-auto border-t border-border/40">
					{entries.map((entry) => {
						const badge = statusBadge(entry);
						const isEditing = editingId === entry.id;
						const canResend =
							entry.state.type === "unconfirmed" ||
							entry.state.type === "failed";
						const imageCount = entry.submission.images?.length ?? 0;
						const displayText =
							entry.submission.text.trim() ||
							(imageCount > 0
								? t("chat.queuedImages", { count: imageCount })
								: "");

						return (
							<div
								key={entry.id}
								className="flex items-start justify-between gap-2 px-3 py-2"
							>
								<div className="min-w-0 flex-1">
									<div className="mb-1 flex min-w-0 items-center gap-1.5">
										<span
											className={`inline-flex max-w-full items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs font-medium ${badge.tone}`}
										>
											{badge.isWarning ? (
												<AlertTriangle className="size-2.5 shrink-0" />
											) : null}
											<span className="truncate">{badge.label}</span>
										</span>
									</div>
									{isEditing ? (
										<div className="mt-1 flex gap-1.5">
											<input
												type="text"
												data-mobile-search-input=""
												value={editText}
												onChange={(e) => setEditText(e.target.value)}
												onKeyDown={(e) => {
													if (e.key === "Enter") commitEdit(entry);
													if (e.key === "Escape") setEditingId(null);
												}}
												className="h-9 min-w-0 flex-1 rounded-md border border-input-border bg-input-field px-2.5 text-sm text-foreground focus:border-ring focus:outline-none sm:h-8 sm:text-xs"
											/>
											<button
												type="button"
												onClick={() => commitEdit(entry)}
												className="min-h-9 cursor-pointer rounded-md bg-primary px-3 text-xs font-medium text-primary-foreground sm:min-h-8"
											>
												{t("common.save")}
											</button>
										</div>
									) : (
										<p
											title={displayText}
											className="whitespace-pre-wrap [overflow-wrap:anywhere] text-foreground/90"
										>
											{displayText}
										</p>
									)}
								</div>

								<div className="flex shrink-0 items-center gap-0.5">
									{canResend ? (
										<button
											type="button"
											onClick={() => onResend(entry.id)}
											className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-md bg-primary px-2.5 text-2xs font-medium text-primary-foreground hover:bg-button-hover sm:min-h-7"
										>
											<RotateCw className="size-3" />
											<span>{t("common.retry")}</span>
										</button>
									) : null}
									{!isEditing &&
									entry.state.type === "pending" &&
									onInterruptAndSend ? (
										<button
											type="button"
											onClick={() => onInterruptAndSend(entry)}
											aria-label={t("chat.sendModeNowAction")}
											title={t("chat.sendModeNowAction")}
											className="inline-flex size-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:size-7"
										>
											<Zap className="size-3.5" />
										</button>
									) : null}
									{!isEditing && entry.state.type === "pending" ? (
										<button
											type="button"
											onClick={() => startEdit(entry)}
											aria-label={t("navigation.rename")}
											title={t("navigation.rename")}
											className="inline-flex size-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground sm:size-7"
										>
											<Pencil className="size-3.5" />
										</button>
									) : null}
									<button
										type="button"
										onClick={() => onRemove(entry.id)}
										aria-label={t("common.remove")}
										title={t("common.remove")}
										className="inline-flex size-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive sm:size-7"
									>
										<Trash2 className="size-3.5" />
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
