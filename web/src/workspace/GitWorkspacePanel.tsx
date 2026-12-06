import type { GitStatus } from "@shared/api/git-types";
import type { HostClient } from "@shared/api/host-client";
import { GitBranch, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";

import { t } from "../../../app/state/i18n";
import { GitDiffViewerPane } from "./GitDiffViewerPane";
import { GitFileListPane } from "./GitFileListPane";
import { type DiffSelection, parseDiffLines } from "./git-diff-parser";

export interface GitWorkspacePanelProps {
	projectId: string;
	client: HostClient;
	isDesktop: boolean;
	onOpenFile?: (path: string) => void;
}

export function GitWorkspacePanel({
	projectId,
	client,
	isDesktop,
	onOpenFile,
}: GitWorkspacePanelProps) {
	const [status, setStatus] = useState<GitStatus | null>(null);
	const [statusLoading, setStatusLoading] = useState(true);
	const [statusError, setStatusError] = useState<string | null>(null);
	const [selection, setSelection] = useState<DiffSelection | null>(null);
	const [diffText, setDiffText] = useState<string>("");
	const [diffLoading, setDiffLoading] = useState(false);
	const [diffError, setDiffError] = useState<string | null>(null);
	const [wrapLines, setWrapLines] = useState(false);
	const [mobilePane, setMobilePane] = useState<"list" | "diff">("list");

	const loadStatus = useCallback(async () => {
		setStatusLoading(true);
		setStatusError(null);
		try {
			const next = await client.getProjectGitStatus(projectId);
			setStatus(next);
			setSelection((prev) => {
				if (prev) {
					const stillExists = next.files.some(
						(file) =>
							file.path === prev.path &&
							(prev.staged ? file.staged : file.unstaged || file.untracked),
					);
					if (stillExists) return prev;
				}
				const firstUnstaged = next.files.find(
					(file) => file.unstaged || file.untracked,
				);
				if (firstUnstaged) {
					return { path: firstUnstaged.path, staged: false };
				}
				const firstStaged = next.files.find((file) => file.staged);
				if (firstStaged) {
					return { path: firstStaged.path, staged: true };
				}
				return null;
			});
		} catch (error) {
			setStatusError(
				error instanceof Error ? error.message : t("common.loadFailed"),
			);
		} finally {
			setStatusLoading(false);
		}
	}, [client, projectId]);

	useEffect(() => {
		void loadStatus();
	}, [loadStatus]);

	const loadDiff = useCallback(
		async (target: DiffSelection | null) => {
			if (!target) {
				setDiffText("");
				setDiffError(null);
				return;
			}
			setDiffLoading(true);
			setDiffError(null);
			try {
				const text = await client.getProjectGitDiff(projectId, {
					path: target.path,
					staged: target.staged,
				});
				setDiffText(text);
			} catch (error) {
				setDiffError(
					error instanceof Error ? error.message : t("common.loadFailed"),
				);
			} finally {
				setDiffLoading(false);
			}
		},
		[client, projectId],
	);

	useEffect(() => {
		void loadDiff(selection);
	}, [loadDiff, selection]);

	const stagedFiles = useMemo(
		() => (status?.files ?? []).filter((file) => file.staged),
		[status],
	);
	const unstagedFiles = useMemo(
		() =>
			(status?.files ?? []).filter((file) => file.unstaged || file.untracked),
		[status],
	);
	const parsedDiff = useMemo(() => parseDiffLines(diffText), [diffText]);

	const selectFile = (path: string, staged: boolean) => {
		setSelection({ path, staged });
		if (!isDesktop) setMobilePane("diff");
	};

	const listPane = (
		<GitFileListPane
			loading={statusLoading}
			hasStatus={status !== null}
			error={statusError}
			stagedFiles={stagedFiles}
			unstagedFiles={unstagedFiles}
			selection={selection}
			onRetry={() => void loadStatus()}
			onSelectFile={selectFile}
		/>
	);

	const diffPane = (
		<GitDiffViewerPane
			isDesktop={isDesktop}
			selection={selection}
			lines={parsedDiff.lines}
			truncated={parsedDiff.truncated}
			loading={diffLoading}
			error={diffError}
			wrapLines={wrapLines}
			onBackToList={() => setMobilePane("list")}
			onToggleWrap={() => setWrapLines((v) => !v)}
			onRetry={() => void loadDiff(selection)}
			onOpenFile={onOpenFile}
		/>
	);

	return (
		<div
			data-testid="git-workspace-panel"
			className="flex h-full min-h-0 flex-col bg-background"
		>
			<div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-3 py-2">
				<div className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
					<GitBranch className="size-3.5 shrink-0" />
					<span className="truncate font-mono font-medium text-foreground">
						{status?.branch || "HEAD"}
					</span>
					<span className="shrink-0 tabular-nums">
						· {stagedFiles.length + unstagedFiles.length}
					</span>
				</div>
				<button
					type="button"
					onClick={() => void loadStatus()}
					disabled={statusLoading}
					aria-label={t("common.refresh")}
					title={t("common.refresh")}
					className="inline-flex size-9 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground disabled:opacity-50 lg:size-7"
				>
					<RefreshCw
						className={`size-4 ${statusLoading ? "animate-spin" : ""}`}
					/>
				</button>
			</div>

			{isDesktop ? (
				<div className="grid min-h-0 flex-1 grid-cols-[280px_minmax(0,1fr)] divide-x divide-border/70">
					{listPane}
					{diffPane}
				</div>
			) : mobilePane === "diff" && selection ? (
				<div className="min-h-0 flex-1">{diffPane}</div>
			) : (
				<div className="min-h-0 flex-1">{listPane}</div>
			)}
		</div>
	);
}
