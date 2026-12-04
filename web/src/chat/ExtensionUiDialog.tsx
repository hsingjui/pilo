import * as Dialog from "@radix-ui/react-dialog";
import { AlertTriangle, Check, Clock, X } from "lucide-react";
import { useEffect, useState } from "react";

import { t } from "../../../app/shell/i18n";
import { useSignal } from "../reactive/react";
import type {
	PendingExtensionDialog,
	WebExtensionUiStore,
} from "../remote/web-extension-ui";

export interface ExtensionUiDialogProps {
	extensionUi: WebExtensionUiStore;
	activeSessionKey: string | undefined;
	onSwitchToSession: (projectId: string, sessionKey: string) => void;
}

function useRemainingSeconds(expiresAtMs: number | undefined): number | null {
	const [remaining, setRemaining] = useState<number | null>(() =>
		expiresAtMs
			? Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000))
			: null,
	);

	useEffect(() => {
		if (!expiresAtMs) {
			setRemaining(null);
			return;
		}
		const update = () => {
			setRemaining(Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)));
		};
		update();
		const id = window.setInterval(update, 1000);
		return () => window.clearInterval(id);
	}, [expiresAtMs]);

	return remaining;
}

function ActiveExtensionModal({
	dialog,
	extensionUi,
}: {
	dialog: PendingExtensionDialog;
	extensionUi: WebExtensionUiStore;
}) {
	const busy = useSignal(() => extensionUi.busy(dialog.id));
	const remainingSeconds = useRemainingSeconds(dialog.expiresAtMs);
	const { request } = dialog;

	const [textValue, setTextValue] = useState(
		request.method === "editor" ? (request.prefill ?? "") : "",
	);
	const [selectedOption, setSelectedOption] = useState(
		request.method === "select" ? (request.options[0] ?? "") : "",
	);

	useEffect(() => {
		setTextValue(request.method === "editor" ? (request.prefill ?? "") : "");
		setSelectedOption(
			request.method === "select" ? (request.options[0] ?? "") : "",
		);
	}, [dialog.id, request]);

	const handleCancel = () => {
		void extensionUi.respond(dialog, { cancelled: true });
	};

	return (
		<Dialog.Root
			open
			onOpenChange={(open) => {
				if (!open) handleCancel();
			}}
		>
			<Dialog.Portal>
				<Dialog.Overlay className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px]" />
				<Dialog.Content className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-4 shadow-xl focus:outline-none">
					<div className="flex items-start justify-between gap-2">
						<Dialog.Title className="text-sm font-semibold text-foreground">
							{request.title || t("chat.extensionPromptTitle")}
						</Dialog.Title>
						<button
							type="button"
							onClick={handleCancel}
							disabled={busy}
							aria-label={t("common.close")}
							className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<X className="h-4 w-4" />
						</button>
					</div>

					{request.message ? (
						<Dialog.Description className="mt-1.5 whitespace-pre-wrap text-xs leading-relaxed text-muted-foreground">
							{request.message}
						</Dialog.Description>
					) : null}

					{remainingSeconds !== null ? (
						<div className="mt-2 inline-flex items-center gap-1 text-[11px] text-muted-foreground">
							<Clock className="h-3 w-3" />
							<span>
								{t("chat.extensionTimeoutSeconds", {
									seconds: remainingSeconds,
								})}
							</span>
						</div>
					) : null}

					{request.method === "confirm" ? (
						<div className="mt-4 flex justify-end gap-2">
							<button
								type="button"
								disabled={busy}
								onClick={() =>
									void extensionUi.respond(dialog, { confirmed: false })
								}
								className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
							>
								{t("common.cancel")}
							</button>
							<button
								type="button"
								disabled={busy}
								onClick={() =>
									void extensionUi.respond(dialog, { confirmed: true })
								}
								className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
							>
								{t("chat.confirm")}
							</button>
						</div>
					) : null}

					{request.method === "select" ? (
						<div className="mt-3 space-y-3">
							<div className="max-h-60 space-y-1 overflow-y-auto rounded-lg border border-border/70 p-1">
								{request.options.map((option) => {
									const active = selectedOption === option;
									return (
										<button
											key={option}
											type="button"
											onClick={() => setSelectedOption(option)}
											className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-xs transition-colors ${
												active
													? "bg-primary/15 font-medium text-foreground"
													: "text-foreground/85 hover:bg-hover"
											}`}
										>
											<span className="min-w-0 break-words">{option}</span>
											{active ? (
												<Check className="h-3.5 w-3.5 shrink-0 text-primary" />
											) : null}
										</button>
									);
								})}
							</div>
							<div className="flex justify-end gap-2">
								<button
									type="button"
									disabled={busy}
									onClick={handleCancel}
									className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
								>
									{t("common.cancel")}
								</button>
								<button
									type="button"
									disabled={busy || !selectedOption}
									onClick={() =>
										void extensionUi.respond(dialog, {
											value: selectedOption,
										})
									}
									className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
								>
									{t("common.confirm")}
								</button>
							</div>
						</div>
					) : null}

					{request.method === "input" ? (
						<form
							onSubmit={(event) => {
								event.preventDefault();
								void extensionUi.respond(dialog, { value: textValue });
							}}
							className="mt-3 space-y-3"
						>
							<input
								type="text"
								value={textValue}
								onChange={(e) => setTextValue(e.target.value)}
								placeholder={request.placeholder ?? undefined}
								autoFocus
								className="w-full rounded-lg border border-input bg-background px-3 py-2 text-sm text-foreground focus:border-ring focus:outline-none"
							/>
							<div className="flex justify-end gap-2">
								<button
									type="button"
									disabled={busy}
									onClick={handleCancel}
									className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
								>
									{t("common.cancel")}
								</button>
								<button
									type="submit"
									disabled={busy}
									className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
								>
									{t("common.confirm")}
								</button>
							</div>
						</form>
					) : null}

					{request.method === "editor" ? (
						<form
							onSubmit={(event) => {
								event.preventDefault();
								void extensionUi.respond(dialog, { value: textValue });
							}}
							className="mt-3 space-y-3"
						>
							<textarea
								rows={6}
								value={textValue}
								onChange={(e) => setTextValue(e.target.value)}
								autoFocus
								className="w-full rounded-lg border border-input bg-background p-2.5 font-mono text-xs text-foreground focus:border-ring focus:outline-none"
							/>
							<div className="flex justify-end gap-2">
								<button
									type="button"
									disabled={busy}
									onClick={handleCancel}
									className="rounded-lg border border-border px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-hover hover:text-foreground"
								>
									{t("common.cancel")}
								</button>
								<button
									type="submit"
									disabled={busy}
									className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
								>
									{t("common.save")}
								</button>
							</div>
						</form>
					) : null}
				</Dialog.Content>
			</Dialog.Portal>
		</Dialog.Root>
	);
}

export function ExtensionUiDialog({
	extensionUi,
	activeSessionKey,
	onSwitchToSession,
}: ExtensionUiDialogProps) {
	const activeDialog = useSignal(() =>
		extensionUi.activeDialog(activeSessionKey),
	);
	const backgroundDialog = useSignal(() =>
		extensionUi.backgroundDialog(activeSessionKey),
	);

	return (
		<>
			{backgroundDialog && !activeDialog ? (
				<div className="border-b border-status-warning/30 bg-status-warning/10 px-3 py-2 text-xs text-foreground">
					<div className="mx-auto flex max-w-3xl items-center justify-between gap-2">
						<span className="flex items-center gap-1.5">
							<AlertTriangle className="h-3.5 w-3.5 shrink-0 text-status-warning" />
							<span>{t("chat.extensionPendingInOtherSession")}</span>
						</span>
						<button
							type="button"
							onClick={() =>
								onSwitchToSession(
									backgroundDialog.projectId,
									backgroundDialog.sessionKey,
								)
							}
							className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-[11px] font-medium text-primary-foreground hover:opacity-90"
						>
							{t("chat.extensionSwitchToSession")}
						</button>
					</div>
				</div>
			) : null}

			{activeDialog ? (
				<ActiveExtensionModal dialog={activeDialog} extensionUi={extensionUi} />
			) : null}
		</>
	);
}
