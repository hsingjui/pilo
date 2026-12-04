import { useEffect, useState, type FormEvent } from "react";

import type { SessionIndexEntry } from "@shared/api/sessions-types";
import { t } from "../../../app/shell/i18n";

export interface RenameSessionDialogProps {
	session: SessionIndexEntry | null;
	onClose: () => void;
	onSubmit: (newTitle: string) => void;
}

export function RenameSessionDialog({
	session,
	onClose,
	onSubmit,
}: RenameSessionDialogProps) {
	const [value, setValue] = useState("");

	useEffect(() => {
		if (session) {
			setValue(
				session.titleOverride ??
					session.name ??
					session.firstUserMessagePreview ??
					"",
			);
		}
	}, [session]);

	if (!session) return null;

	const handleSubmit = (e: FormEvent) => {
		e.preventDefault();
		const trimmed = value.trim();
		if (!trimmed) return;
		onSubmit(trimmed);
		onClose();
	};

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
			<div
				role="dialog"
				aria-modal="true"
				className="w-full max-w-sm rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
			>
				<h2 className="text-base font-semibold">{t("sidebar.rename")}</h2>
				<form onSubmit={handleSubmit} className="mt-4 space-y-4">
					<input
						type="text"
						value={value}
						onChange={(e) => setValue(e.target.value)}
						autoFocus
						className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring"
					/>
					<div className="flex justify-end gap-2">
						<button
							type="button"
							onClick={onClose}
							className="h-9 rounded-lg border border-border px-3.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							{t("common.cancel")}
						</button>
						<button
							type="submit"
							className="h-9 rounded-lg bg-primary px-4 text-xs font-medium text-primary-foreground hover:opacity-90"
						>
							{t("common.confirm")}
						</button>
					</div>
				</form>
			</div>
		</div>
	);
}

export interface DeleteSessionDialogProps {
	session: SessionIndexEntry | null;
	onClose: () => void;
	onConfirm: () => void;
}

export function DeleteSessionDialog({
	session,
	onClose,
	onConfirm,
}: DeleteSessionDialogProps) {
	if (!session) return null;

	const title =
		session.titleOverride?.trim() ||
		session.name?.trim() ||
		session.firstUserMessagePreview?.trim() ||
		t("sidebar.newSession");

	return (
		<div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
			<div
				role="dialog"
				aria-modal="true"
				className="w-full max-w-sm rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
			>
				<h2 className="text-base font-semibold">{t("common.delete")}</h2>
				<p className="mt-2 text-sm text-muted-foreground">
					Delete “{title}”? This removes the session file.
				</p>
				<div className="mt-5 flex justify-end gap-2">
					<button
						type="button"
						onClick={onClose}
						className="h-9 rounded-lg border border-border px-3.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						onClick={() => {
							onConfirm();
							onClose();
						}}
						className="h-9 rounded-lg bg-destructive px-4 text-xs font-medium text-destructive-foreground hover:opacity-90"
					>
						{t("common.delete")}
					</button>
				</div>
			</div>
		</div>
	);
}
