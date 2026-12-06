import {
	ChevronLeft,
	ExternalLink,
	Loader2,
	RefreshCw,
	WrapText,
} from "lucide-react";

import { t } from "../../../app/shell/i18n";
import type { DiffSelection, ParsedDiffLine } from "./git-diff-parser";

export interface GitDiffViewerPaneProps {
	isDesktop: boolean;
	selection: DiffSelection | null;
	lines: readonly ParsedDiffLine[];
	truncated: boolean;
	loading: boolean;
	error: string | null;
	wrapLines: boolean;
	onBackToList: () => void;
	onToggleWrap: () => void;
	onRetry: () => void;
	onOpenFile?: (path: string) => void;
}

export function GitDiffViewerPane({
	isDesktop,
	selection,
	lines,
	truncated,
	loading,
	error,
	wrapLines,
	onBackToList,
	onToggleWrap,
	onRetry,
	onOpenFile,
}: GitDiffViewerPaneProps) {
	return (
		<div className="flex h-full min-h-0 flex-col bg-background">
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-2.5 py-1.5">
				<div className="flex min-w-0 flex-1 items-center gap-1.5">
					{!isDesktop ? (
						<button
							type="button"
							onClick={onBackToList}
							className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
							aria-label={t("file.viewChanges")}
						>
							<ChevronLeft className="size-4" />
						</button>
					) : null}
					<span
						className="min-w-0 truncate font-mono text-xs text-foreground"
						title={selection?.path}
					>
						{selection?.path ?? t("file.viewChanges")}
					</span>
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<button
						type="button"
						onClick={onToggleWrap}
						aria-pressed={wrapLines}
						title={t("file.wrapLines")}
						className={`inline-flex size-9 cursor-pointer items-center justify-center rounded-md transition-colors lg:size-7 ${
							wrapLines
								? "bg-hover text-foreground"
								: "text-muted-foreground hover:bg-hover hover:text-foreground"
						}`}
					>
						<WrapText className="size-4" />
					</button>
					{selection && onOpenFile ? (
						<button
							type="button"
							onClick={() => onOpenFile(selection.path)}
							title={t("file.openFile")}
							className="inline-flex size-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground lg:size-7"
						>
							<ExternalLink className="size-4" />
						</button>
					) : null}
				</div>
			</div>

			<div className="scrollbar-pro min-h-0 flex-1 overflow-auto overscroll-contain bg-code text-code-foreground">
				{loading ? (
					<div className="flex items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
						<span>{t("common.loading")}</span>
					</div>
				) : error ? (
					<div className="m-4 space-y-3 rounded-xl border border-border bg-muted/60 p-4 text-xs">
						<div className="text-destructive">{error}</div>
						<button
							type="button"
							onClick={onRetry}
							className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs text-foreground hover:bg-hover"
						>
							<RefreshCw className="size-3.5" />
							<span>{t("common.retry")}</span>
						</button>
					</div>
				) : !selection || lines.length === 0 ? (
					<div className="flex items-center justify-center py-12 text-xs text-muted-foreground">
						{t("file.noDiff")}
					</div>
				) : (
					<div
						className={`py-2 font-mono text-[length:var(--pilo-code-font-size)] leading-[1.55] ${
							wrapLines ? "" : "min-w-max"
						}`}
					>
						{lines.map((line, idx) => (
							<div
								key={idx}
								className={`flex px-2 ${
									line.kind === "add"
										? "bg-status-success/12 text-foreground"
										: line.kind === "del"
											? "bg-destructive/12 text-foreground"
											: line.kind === "hunk"
												? "bg-primary/10 text-primary"
												: line.kind === "meta"
													? "text-muted-foreground/80"
													: "text-code-foreground"
								}`}
							>
								<span className="mr-2 inline-block w-9 shrink-0 select-none text-right text-muted-foreground/50 tabular-nums">
									{line.oldNum ?? ""}
								</span>
								<span className="mr-3 inline-block w-9 shrink-0 select-none text-right text-muted-foreground/50 tabular-nums">
									{line.newNum ?? ""}
								</span>
								<span
									className={
										wrapLines
											? "min-w-0 flex-1 whitespace-pre-wrap break-all"
											: "whitespace-pre"
									}
								>
									{line.text || " "}
								</span>
							</div>
						))}
						{truncated ? (
							<div className="px-4 py-3 text-xs text-muted-foreground">
								{t("file.diffTruncated")}
							</div>
						) : null}
					</div>
				)}
			</div>
		</div>
	);
}
