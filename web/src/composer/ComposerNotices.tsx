import { RotateCcw, TriangleAlert, X } from "lucide-react";

import { t } from "../../../app/state/i18n";

export interface ComposerNoticesProps {
	hasEnhancedDraft: boolean;
	predictionUnavailable: boolean;
	status: string | null;
	onUndoEnhance: () => void;
	onDismissEnhance: () => void;
	onDismissStatus: () => void;
}

export function ComposerNotices({
	hasEnhancedDraft,
	predictionUnavailable,
	status,
	onUndoEnhance,
	onDismissEnhance,
	onDismissStatus,
}: ComposerNoticesProps) {
	return (
		<>
			{hasEnhancedDraft ? (
				<div className="pilo-panel-enter mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted py-1 pr-1 pl-3 text-xs text-muted-foreground">
					<span className="min-w-0 truncate">
						{t("chat.enhancedDraftNotice")}
					</span>
					<div className="flex shrink-0 items-center gap-1">
						<button
							type="button"
							data-keep-keyboard=""
							onPointerDown={(e) => e.preventDefault()}
							onClick={onUndoEnhance}
							className="inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-md px-2 text-xs font-medium text-foreground transition-colors hover:bg-hover"
						>
							<RotateCcw className="size-3.5" />
							<span>{t("chat.undoEnhancePrompt")}</span>
						</button>
						<button
							type="button"
							aria-label={t("common.close")}
							onClick={onDismissEnhance}
							className="inline-flex size-8 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<X className="size-3.5" />
						</button>
					</div>
				</div>
			) : null}

			{predictionUnavailable ? (
				<div className="pilo-panel-enter mb-1.5 flex items-center gap-2.5 rounded-xl border border-border/60 bg-muted px-3 py-2 text-xs text-muted-foreground">
					<span
						className="flex h-5 shrink-0 items-center justify-center"
						aria-hidden="true"
					>
						<TriangleAlert className="size-3.5 text-status-warning" />
					</span>
					<span className="min-w-0 flex-1 leading-5">
						{t("settings.nextPromptUnavailable")}
					</span>
				</div>
			) : null}

			{status ? (
				<div
					role="alert"
					className="pilo-panel-enter mb-1.5 flex items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted py-2 pr-1.5 pl-3 text-xs text-destructive"
				>
					<span className="min-w-0 leading-5 [overflow-wrap:anywhere]">
						{status}
					</span>
					<button
						type="button"
						onClick={onDismissStatus}
						aria-label={t("common.close")}
						className="-my-2 inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:bg-hover active:text-foreground sm:-my-1 sm:size-7"
					>
						<X className="size-3.5" />
					</button>
				</div>
			) : null}
		</>
	);
}
