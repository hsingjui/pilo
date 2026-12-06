import { Bell } from "lucide-react";
import { lazy, Suspense } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import type { WebExtensionUiStore } from "../remote/web-extension-ui";
import { Button } from "../ui";
import { LoadErrorNotice } from "../ui/load-error-notice";

const ExtensionPromptCard = lazy(() =>
	import("./ExtensionPromptCard").then(
		(mod) => ({ default: mod.ExtensionPromptCard }),
		() => ({
			default: () => <LoadErrorNotice className="mb-1.5 px-3 py-1.5" />,
		}),
	),
);

export interface ExtensionUiDialogProps {
	extensionUi: WebExtensionUiStore;
	activeSessionKey: string | undefined;
	disabled?: boolean;
	onSwitchToSession: (projectId: string, sessionKey: string) => void;
}

export function ExtensionUiDialog({
	extensionUi,
	activeSessionKey,
	disabled = false,
	onSwitchToSession,
}: ExtensionUiDialogProps) {
	const pendingDialogs = useSignal(extensionUi.pending);
	const activeDialog = activeSessionKey
		? (pendingDialogs.find(
				(dialog) => dialog.sessionKey === activeSessionKey,
			) ?? null)
		: null;
	const backgroundDialog =
		pendingDialogs.find((dialog) => dialog.sessionKey !== activeSessionKey) ??
		null;

	return (
		<>
			{backgroundDialog ? (
				<div className="pilo-panel-enter mb-1.5">
					<div
						role="alert"
						className="flex items-center gap-2.5 rounded-xl border border-border/60 bg-muted py-1.5 pr-1.5 pl-3 text-xs"
					>
						<span
							className="flex h-5 shrink-0 items-center justify-center"
							aria-hidden="true"
						>
							<Bell className="size-3.5 text-status-warning" />
						</span>
						<span className="min-w-0 flex-1 leading-5 font-medium text-foreground/85">
							{t("chat.extensionPendingInOtherSession")}
						</span>
						<Button
							variant="secondary"
							size="sm"
							onClick={() =>
								onSwitchToSession(
									backgroundDialog.projectId,
									backgroundDialog.sessionKey,
								)
							}
						>
							{t("chat.extensionSwitchToSession")}
						</Button>
					</div>
				</div>
			) : null}

			{activeDialog ? (
				<Suspense fallback={null}>
					<ExtensionPromptCard
						dialog={activeDialog}
						extensionUi={extensionUi}
						disabled={disabled}
					/>
				</Suspense>
			) : null}
		</>
	);
}
