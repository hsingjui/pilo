import { useState } from "react";

import type { ChatQueueEntry } from "@shared/api/host-methods";

export interface PendingQueuePanelProps {
	entries: readonly ChatQueueEntry[];
	onResend: (entryId: string) => void;
	onUpdate: (entryId: string, text: string) => void;
	onRemove: (entryId: string) => void;
	onClearAll: () => void;
}

function stateBadge(entry: ChatQueueEntry): {
	label: string;
	className: string;
} {
	switch (entry.state.type) {
		case "pending":
			return {
				label: "Queued",
				className: "bg-secondary text-secondary-foreground",
			};
		case "sent_to_pi":
			return {
				label: "Sending",
				className: "bg-primary/15 text-primary",
			};
		case "observed_by_pi":
			return {
				label: "Confirmed",
				className: "bg-status-success/15 text-status-success",
			};
		case "unconfirmed":
			return {
				label: "Unconfirmed",
				className: "bg-status-warning/20 text-status-warning",
			};
		case "failed":
			return {
				label: "Failed",
				className: "bg-destructive/15 text-destructive",
			};
	}
}

export function PendingQueuePanel({
	entries,
	onResend,
	onUpdate,
	onRemove,
	onClearAll,
}: PendingQueuePanelProps) {
	const [editingId, setEditingId] = useState<string | null>(null);
	const [editText, setEditText] = useState("");

	if (entries.length === 0) return null;

	const startEdit = (entry: ChatQueueEntry) => {
		setEditingId(entry.id);
		setEditText(entry.submission.text);
	};

	const saveEdit = (entryId: string) => {
		const trimmed = editText.trim();
		if (trimmed) {
			onUpdate(entryId, trimmed);
		}
		setEditingId(null);
	};

	return (
		<div
			className="mx-auto w-full max-w-3xl px-3 pb-2 sm:px-4"
			aria-label="Queued messages"
		>
			<div className="rounded-xl border border-border bg-card/95 p-2.5 shadow-xs">
				<div className="mb-1.5 flex items-center justify-between px-1">
					<span className="text-[11px] font-medium text-muted-foreground">
						Queued ({entries.length})
					</span>
					{entries.length > 1 ? (
						<button
							type="button"
							onClick={onClearAll}
							className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-hover hover:text-destructive transition-colors"
						>
							Clear all
						</button>
					) : null}
				</div>

				<div className="space-y-1.5">
					{entries.map((entry) => {
						const badge = stateBadge(entry);
						const isUnconfirmed = entry.state.type === "unconfirmed";
						const isFailed = entry.state.type === "failed";
						const canResend = isUnconfirmed || isFailed;
						const canEdit =
							entry.state.type === "pending" ||
							entry.state.type === "unconfirmed" ||
							entry.state.type === "failed";
						const isEditing = editingId === entry.id;

						return (
							<div
								key={entry.id}
								className={`rounded-lg border px-2.5 py-2 text-xs ${
									isUnconfirmed
										? "border-status-warning/40 bg-status-warning/5"
										: isFailed
											? "border-destructive/40 bg-destructive/5"
											: "border-border/80 bg-background/70"
								}`}
							>
								<div className="flex items-start justify-between gap-2">
									<div className="min-w-0 flex-1">
										<div className="mb-1 flex flex-wrap items-center gap-1.5">
											<span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
												{entry.kind === "steer" ? "Steer" : "Follow-up"}
											</span>
											<span
												className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${badge.className}`}
											>
												{badge.label}
											</span>
										</div>

										{isEditing ? (
											<div className="mt-1 flex gap-1.5">
												<input
													type="text"
													value={editText}
													onChange={(e) => setEditText(e.target.value)}
													onKeyDown={(e) => {
														if (e.key === "Enter") saveEdit(entry.id);
														if (e.key === "Escape") setEditingId(null);
													}}
													className="h-8 flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
													autoFocus
												/>
												<button
													type="button"
													onClick={() => saveEdit(entry.id)}
													className="rounded-md bg-primary px-2.5 py-1 text-xs font-medium text-primary-foreground"
												>
													Save
												</button>
												<button
													type="button"
													onClick={() => setEditingId(null)}
													className="rounded-md border border-border px-2 py-1 text-xs text-muted-foreground hover:bg-hover"
												>
													Cancel
												</button>
											</div>
										) : (
											<p className="line-clamp-2 whitespace-pre-wrap break-words text-foreground">
												{entry.submission.text}
											</p>
										)}

										{isUnconfirmed ? (
											<p className="mt-1 text-[11px] text-status-warning">
												Delivery was not confirmed after reconnect. Click Resend
												to send again.
											</p>
										) : null}
										{isFailed && entry.state.type === "failed" ? (
											<p className="mt-1 text-[11px] text-destructive">
												{entry.state.error}
											</p>
										) : null}
									</div>

									{!isEditing ? (
										<div className="flex shrink-0 items-center gap-1">
											{canResend ? (
												<button
													type="button"
													onClick={() => onResend(entry.id)}
													className="rounded-md bg-primary px-2 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90 transition-opacity"
												>
													Resend
												</button>
											) : null}
											{canEdit ? (
												<button
													type="button"
													onClick={() => startEdit(entry)}
													className="rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
												>
													Edit
												</button>
											) : null}
											<button
												type="button"
												onClick={() => onRemove(entry.id)}
												aria-label="Remove queued message"
												className="rounded-md px-1.5 py-1 text-[11px] text-muted-foreground hover:bg-destructive/15 hover:text-destructive"
											>
												✕
											</button>
										</div>
									) : null}
								</div>
							</div>
						);
					})}
				</div>
			</div>
		</div>
	);
}
