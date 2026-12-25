import { useEffect, useState } from "react";

import { t } from "../../../app/state/i18n";
import {
	Button,
	Dialog,
	DialogCloseButton,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "../ui";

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
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !busy) onCancel();
			}}
		>
			<DialogContent
				onEscapeKeyDown={(event) => {
					if (busy) event.preventDefault();
				}}
				onPointerDownOutside={(event) => {
					if (busy) event.preventDefault();
				}}
			>
				<div className="flex items-center justify-between gap-2">
					<DialogTitle className="text-base font-semibold tracking-tight text-balance text-foreground">
						{t("chat.renameDialogTitle")}
					</DialogTitle>
					<DialogCloseButton label={t("common.close")} disabled={busy} />
				</div>
				<DialogDescription className="mt-1 text-xs text-pretty text-muted-foreground">
					{t("chat.renameDialogDescription")}
				</DialogDescription>
				<form onSubmit={handleSubmit} className="mt-4 space-y-4">
					<input
						type="text"
						data-mobile-search-input=""
						value={value}
						onChange={(e) => setValue(e.target.value)}
						placeholder={t("navigation.renamePlaceholder")}
						autoFocus
						className="h-(--pilo-ui-field-height) w-full rounded-md border border-input-border bg-input-field px-3 text-sm text-foreground focus:border-ring focus:outline-none"
					/>
					<div className="flex justify-end gap-2">
						<Button
							variant="outline"
							size="sm"
							onClick={onCancel}
							disabled={busy}
						>
							{t("chat.renameDialogCancel")}
						</Button>
						<Button
							type="submit"
							variant="default"
							size="sm"
							disabled={busy || !value.trim()}
						>
							{busy ? t("common.saving") : t("chat.renameDialogConfirm")}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}

export interface DeleteSessionDialogProps {
	open: boolean;
	sessionTitle: string;
	running?: boolean;
	onCancel: () => void;
	onConfirm: () => Promise<void> | void;
}

export function DeleteSessionDialog({
	open,
	sessionTitle,
	running = false,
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
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next && !busy) onCancel();
			}}
		>
			<DialogContent
				onEscapeKeyDown={(event) => {
					if (busy) event.preventDefault();
				}}
				onPointerDownOutside={(event) => {
					if (busy) event.preventDefault();
				}}
			>
				<div className="flex items-center justify-between gap-2">
					<DialogTitle className="text-base font-semibold tracking-tight text-balance text-foreground">
						{t("chat.deleteSession")}
					</DialogTitle>
					<DialogCloseButton label={t("common.close")} disabled={busy} />
				</div>
				<DialogDescription className="mt-2 text-sm text-pretty text-muted-foreground">
					{sessionTitle}
				</DialogDescription>
				<div className="mt-4 flex justify-end gap-2">
					<Button
						variant="outline"
						size="sm"
						onClick={onCancel}
						disabled={busy}
					>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						size="sm"
						onClick={() => void handleConfirm()}
						disabled={busy}
					>
						{busy
							? t("common.removing")
							: running
								? t("sidebar.deleteRunningConfirm")
								: t("navigation.confirmDelete")}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}
