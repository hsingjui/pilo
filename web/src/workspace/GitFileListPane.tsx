import type { GitFileStatus } from "@shared/api/git-types";
import { fileBasename } from "@shared/chat/chat-tool-result";
import { AlertCircle, FileDiff, Loader2, RefreshCw } from "lucide-react";

import { t } from "../../../app/shell/i18n";
import {
	type DiffSection,
	type DiffSelection,
	gitStatusBadge,
} from "./git-diff-parser";

function GitFileGroup({
	title,
	files,
	section,
	selection,
	onSelectFile,
}: {
	title: string;
	files: readonly GitFileStatus[];
	section: DiffSection;
	selection: DiffSelection | null;
	onSelectFile: (path: string, staged: boolean) => void;
}) {
	if (files.length === 0) return null;
	const isStaged = section === "staged";
	return (
		<div className="space-y-1">
			<div className="flex items-center justify-between px-2.5 pt-2 pb-1 text-2xs font-medium tracking-wide text-muted-foreground uppercase">
				<span>{title}</span>
				<span className="tabular-nums">{files.length}</span>
			</div>
			{files.map((file) => {
				const active =
					selection?.path === file.path && selection.staged === isStaged;
				const badge = gitStatusBadge(file, section);
				const additions = isStaged
					? file.stagedAdditions
					: file.unstagedAdditions;
				const deletions = isStaged
					? file.stagedDeletions
					: file.unstagedDeletions;
				const dir = file.path.includes("/")
					? file.path.slice(0, file.path.lastIndexOf("/"))
					: "";
				return (
					<button
						key={`${section}:${file.path}`}
						type="button"
						onClick={() => onSelectFile(file.path, isStaged)}
						className={`flex min-h-11 w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors lg:min-h-9 ${
							active
								? "bg-hover text-foreground"
								: "text-foreground/90 hover:bg-hover/70"
						}`}
					>
						<span
							className={`w-4 shrink-0 text-center font-mono text-xs font-semibold ${badge.className}`}
						>
							{badge.code}
						</span>
						<span className="min-w-0 flex-1">
							<span className="block truncate text-sm font-medium">
								{fileBasename(file.path)}
							</span>
							{dir ? (
								<span className="block truncate text-2xs text-muted-foreground">
									{dir}
								</span>
							) : null}
						</span>
						<span className="flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
							{typeof additions === "number" && additions > 0 ? (
								<span className="text-status-success">+{additions}</span>
							) : null}
							{typeof deletions === "number" && deletions > 0 ? (
								<span className="text-destructive">-{deletions}</span>
							) : null}
						</span>
					</button>
				);
			})}
		</div>
	);
}

export interface GitFileListPaneProps {
	loading: boolean;
	hasStatus: boolean;
	error: string | null;
	stagedFiles: readonly GitFileStatus[];
	unstagedFiles: readonly GitFileStatus[];
	selection: DiffSelection | null;
	onRetry: () => void;
	onSelectFile: (path: string, staged: boolean) => void;
}

export function GitFileListPane({
	loading,
	hasStatus,
	error,
	stagedFiles,
	unstagedFiles,
	selection,
	onRetry,
	onSelectFile,
}: GitFileListPaneProps) {
	return (
		<div className="scrollbar-pro flex h-full min-h-0 flex-col overflow-y-auto px-2 pb-4">
			{loading && !hasStatus ? (
				<div className="flex flex-1 items-center justify-center gap-2 py-12 text-xs text-muted-foreground">
					<Loader2 className="size-4 animate-spin" />
					<span>{t("common.loading")}</span>
				</div>
			) : error ? (
				<div className="m-3 space-y-3 rounded-xl border border-border bg-muted/60 p-4 text-xs">
					<div className="flex items-start gap-2 text-destructive">
						<AlertCircle className="mt-0.5 size-4 shrink-0" />
						<span className="break-words">{error}</span>
					</div>
					<button
						type="button"
						onClick={onRetry}
						className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-background px-3 text-xs text-foreground hover:bg-hover"
					>
						<RefreshCw className="size-3.5" />
						<span>{t("common.retry")}</span>
					</button>
				</div>
			) : stagedFiles.length === 0 && unstagedFiles.length === 0 ? (
				<div className="flex flex-1 flex-col items-center justify-center gap-2 px-4 py-12 text-center text-sm text-muted-foreground">
					<FileDiff className="size-8 opacity-40" />
					<span>{t("file.noFilesToDiff")}</span>
				</div>
			) : (
				<>
					<GitFileGroup
						title={t("file.staged")}
						files={stagedFiles}
						section="staged"
						selection={selection}
						onSelectFile={onSelectFile}
					/>
					<GitFileGroup
						title={t("file.workingTree")}
						files={unstagedFiles}
						section="unstaged"
						selection={selection}
						onSelectFile={onSelectFile}
					/>
				</>
			)}
		</div>
	);
}
