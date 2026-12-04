import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEffect, useState } from "react";

import { t } from "../../../app/shell/i18n";

export interface RenameSessionDialogProps {
	open: boolean;
	initialTitle: string;
	onCancel: () => void;
	onConfirm: (nextTitle: string) => Promise<void> | void;
}

export function RenameSessionDialog({
	open,
	initialTitle,
	onCancel,
	onConfirm,
}: RenameSessionDialogProps) {
	const [value, setValue] = useState(initialTitle);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (open) {
			setValue(initialTitle);
			setBusy(false);
		}
	}, [open, initialTitle]);

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		const trimmed = value.trim();
		if (!trimmed || busy) return;
		setBusy(true);
		try {
			await onConfirm(trimmed);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) onCancel();
			}}
		>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px]" />
				<Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-4 shadow-xl focus:outline-none">
					<div className="flex items-center justify-between gap-2">
						<Dialog.Title className="text-sm font-semibold text-foreground">
							{t("chat.renameDialogTitle")}
						</Dialog.Title>
						<Dialog.Close asChild>
							<button
								type="button"
								aria-label={t("common.close")}
								className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
							>
								<X className="h-4 w-4" />
							</button>
						</Dialog.Close>
					</div>
					<Dialog.Description className="mt-1 text-xs text-muted-foreground">
						{t("chat.renameDialogDescription")}
					</Dialog.Description>
					<form onSubmit={handleSubmit} className="mt-3 space-y-3">
						<input
							type="text"
							value={value}
							onChange={(e) => setValue(e.target.value)}
							placeholder={t("navigation.renamePlaceholder")}
							autoFocus
							className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none"
						/>
						<div className="flex justify-end gap-2">
							<button
								type="button"
								onClick={onCancel}
								disabled={busy}
								className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
							>
								{t("chat.renameDialogCancel")}
							</button>
							<button
								type="submit"
								disabled={busy || !value.trim()}
								className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
							>
								{busy ? t("common.saving") : t("chat.renameDialogConfirm")}
							</button>
						</div>
					</form>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

export interface DeleteSessionDialogProps {
	open: boolean;
	sessionTitle: string;
	onCancel: () => void;
	onConfirm: () => Promise<void> | void;
}

export function DeleteSessionDialog({
	open,
	sessionTitle,
	onCancel,
	onConfirm,
}: DeleteSessionDialogProps) {
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (open) setBusy(false);
	}, [open]);

	const handleConfirm = async () => {
		if (busy) return;
		setBusy(true);
		try {
			await onConfirm();
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog.Root
			open={open}
			onOpenChange={(next) => {
				if (!next) onCancel();
			}}
		>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px]" />
				<Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-4 shadow-xl focus:outline-none">
					<div className="flex items-center justify-between gap-2">
						<Dialog.Title className="text-sm font-semibold text-foreground">
							{t("chat.deleteSession")}
						</Dialog.Title>
						<Dialog.Close asChild>
							<button
								type="button"
								aria-label={t("common.close")}
								className="inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
							>
								<X className="h-4 w-4" />
							</button>
						</Dialog.Close>
					</div>
					<Dialog.Description className="mt-2 text-xs text-muted-foreground">
						{sessionTitle}
					</Dialog.Description>
					<div className="mt-4 flex justify-end gap-2">
						<button
							type="button"
							onClick={onCancel}
							disabled={busy}
							className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							{t("common.cancel")}
						</button>
						<button
							type="button"
							onClick={handleConfirm}
							disabled={busy}
							className="rounded-lg bg-destructive px-3 py-1.5 text-xs font-medium text-destructive-foreground hover:opacity-90 disabled:opacity-50"
						>
							{busy ? t("common.removing") : t("navigation.confirmDelete")}
						</button>
					</div>
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}
