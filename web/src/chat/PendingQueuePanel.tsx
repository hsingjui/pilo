import { AlertTriangle, Clock, Pencil, RotateCw, Trash2 } from "lucide-react";
import { useState } from "react";

import type { ChatQueueEntry } from "@shared/api/host-methods";

import { t } from "../../../app/shell/i18n";
import {
	formatPendingQueueError,
	formatPendingQueueHeader,
} from "../remote/host-chat-queue";

export interface PendingQueuePanelProps {
	entries: readonly ChatQueueEntry[];
	onResend: (entryId: string) => void;
	onUpdate: (entryId: string, text: string) => void;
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
				tone: "bg-status-warning/15 text-status-warning border-status-warning/30",
				isWarning: true,
			};
		case "failed":
			return {
				label: formatPendingQueueError(entry.state.error, t),
				tone: "bg-destructive/15 text-destructive border-destructive/30",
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
				label: entry.kind === "steer" ? "Steer" : t("chat.followUp"),
				tone: "bg-secondary text-secondary-foreground border-border",
				isWarning: false,
			};
	}
}

export function PendingQueuePanel({
	entries,
	onResend,
	onUpdate,
	onRemove,
	onClear,
}: PendingQueuePanelProps) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editText, setEditText] = useState("");

	if (entries.length === 0) return null;

	const startEdit = (entry: ChatQueueEntry) => {
		setEditingId(entry.id);
		setEditText(entry.submission.text);
	};

	const commitEdit = (entryId: string) => {
		const trimmed = editText.trim();
		if (trimmed) {
			onUpdate(entryId, trimmed);
		}
		setEditingId(null);
		setEditText("");
	};

	return (
		<div className="border-t border-border/80 bg-card/90 px-3 py-2 sm:px-6">
			<div className="mx-auto flex w-full max-w-3xl flex-col gap-2">
				<div className="flex items-center justify-between text-[11px] text-muted-foreground">
					<span className="inline-flex items-center gap-1.5 font-medium">
						<Clock className="h-3.5 w-3.5" />
						<span>{formatPendingQueueHeader(entries.length, t)}</span>
					</span>
					<button
						type="button"
						onClick={onClear}
						className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-hover hover:text-destructive"
					>
						{t("common.remove")}
					</button>
				</div>

				<div className="space-y-1.5">
					{entries.map((entry) => {
						const badge = statusBadge(entry);
						const isEditing = editingId === entry.id;
						const canResend =
							entry.state.type === "unconfirmed" ||
							entry.state.type === "failed";
						return (
							<div
								key={entry.id}
								className="rounded-lg border border-border/80 bg-background px-3 py-2 text-xs"
							>
								<div className="flex items-start justify-between gap-2">
									<div className="min-w-0 flex-1">
										<div className="mb-1 flex min-w-0 items-center gap-1.5">
											<span
												className={`inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge.tone}`}
											>
												{badge.isWarning ? (
													<AlertTriangle className="h-2.5 w-2.5 shrink-0" />
												) : null}
												<span className="truncate">{badge.label}</span>
											</span>
										</div>
										{isEditing ? (
											<div className="mt-1 flex gap-1.5">
												<input
													type="text"
													value={editText}
													onChange={(e) => setEditText(e.target.value)}
													onKeyDown={(e) => {
														if (e.key === "Enter") commitEdit(entry.id);
														if (e.key === "Escape") setEditingId(null);
													}}
													className="min-w-0 flex-1 rounded border border-input bg-card px-2 py-1 text-xs text-foreground focus:border-ring focus:outline-none"
												/>
												<button
													type="button"
													onClick={() => commitEdit(entry.id)}
													className="rounded bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground"
												>
													{t("common.save")}
												</button>
											</div>
										) : (
											<p className="whitespace-pre-wrap break-words text-foreground">
												{entry.submission.text}
											</p>
										)}
									</div>

									<div className="flex shrink-0 items-center gap-1">
										{canResend ? (
											<button
												type="button"
												onClick={() => onResend(entry.id)}
												className="inline-flex h-7 items-center gap-1 rounded-md bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:opacity-90"
											>
												<RotateCw className="h-3 w-3" />
												<span>{t("common.retry")}</span>
											</button>
										) : null}
										{!isEditing && entry.state.type === "pending" ? (
											<button
												type="button"
												onClick={() => startEdit(entry)}
												aria-label={t("navigation.rename")}
												className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
											>
												<Pencil className="h-3.5 w-3.5" />
											</button>
										) : null}
										<button
											type="button"
											onClick={() => onRemove(entry.id)}
											aria-label={t("common.remove")}
											className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
										>
											<Trash2 className="h-3.5 w-3.5" />
										</button>
									</div>
								</div>
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}
