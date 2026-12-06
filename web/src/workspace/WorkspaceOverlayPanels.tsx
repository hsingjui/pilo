import type { HostClient } from "@shared/api/host-client";
import type { Project } from "@shared/api/projects-types";
import { userErrorMessage } from "@shared/app-error";
import type { ChatFileLink } from "@shared/chat/chat-markdown-links";
import type { HostPreferenceValues } from "@shared/host-preferences-types";
import { ArrowLeft, Loader2, X } from "lucide-react";
import { lazy, Suspense } from "react";

import { t } from "../../../app/state/i18n";
import type {
	TerminalStore,
	TerminalTab,
} from "../../../app/state/terminal-store";
import type {
	ActiveWorkspaceFile,
	WorkspaceStore,
} from "../../../app/state/workspace-store";
import type { WebAppToasts } from "../shell/toasts";
import { WORKSPACE_MAIN_SAFE_AREA_STYLE } from "./layout-classes";

const FilePreviewPanel = lazy(() =>
	import("./FilePreviewPanel").then((mod) => ({
		default: mod.FilePreviewPanel,
	})),
);
const GitWorkspacePanel = lazy(() =>
	import("./GitWorkspacePanel").then((mod) => ({
		default: mod.GitWorkspacePanel,
	})),
);
const TerminalPanel = lazy(() =>
	import("./TerminalPanel").then((mod) => ({
		default: mod.TerminalPanel,
	})),
);

export interface WorkspaceOverlayPanelsProps {
	workspaceShowing: boolean;
	hasMountedTerminals: boolean;
	activeTerminal: TerminalTab | null;
	activeFile: ActiveWorkspaceFile | null;
	activeGit: string | null;
	activeWorkspaceProjectId: string | null;
	projects: readonly Project[];
	client: HostClient;
	workspace: WorkspaceStore;
	terminals: TerminalStore;
	preferences?: HostPreferenceValues;
	isDesktop: boolean;
	canPreviewFiles: boolean;
	headerBtnClass: string;
	toasts: WebAppToasts;
	onShowChatLayer: () => void;
	onOpenFileLink: (link: ChatFileLink) => void;
	onOpenToolFilePath: (path: string) => void;
	onPreviewImage: (image: { url: string; name: string }) => void;
}

export function WorkspaceOverlayPanels({
	workspaceShowing,
	hasMountedTerminals,
	activeTerminal,
	activeFile,
	activeGit,
	activeWorkspaceProjectId,
	projects,
	client,
	workspace,
	terminals,
	preferences,
	isDesktop,
	canPreviewFiles,
	headerBtnClass,
	toasts,
	onShowChatLayer,
	onOpenFileLink,
	onOpenToolFilePath,
	onPreviewImage,
}: WorkspaceOverlayPanelsProps) {
	if (!workspaceShowing && !hasMountedTerminals) return null;

	const showingFileOnly = Boolean(!activeTerminal && !activeGit && activeFile);

	const handleCloseFilePreview = () => {
		if (!activeFile) {
			onShowChatLayer();
			return;
		}
		const projectId = activeFile.projectId;
		const gitOpen = workspace.isGitOpen(projectId);
		for (const open of workspace.files(projectId)) {
			workspace.closeFile(projectId, open.path);
		}
		if (!gitOpen) {
			onShowChatLayer();
		}
	};

	return (
		<div
			data-testid="workspace-overlay"
			className="absolute inset-0 z-30 flex min-h-0 flex-col bg-background"
			style={{
				...WORKSPACE_MAIN_SAFE_AREA_STYLE,
				visibility: workspaceShowing ? "visible" : "hidden",
				pointerEvents: workspaceShowing ? "auto" : "none",
			}}
		>
			{!showingFileOnly ? (
				<div className="flex h-11 shrink-0 items-center justify-between gap-1 border-b border-border px-1.5 lg:h-12 lg:px-2.5">
					<button
						type="button"
						data-testid="mobile-workspace-back"
						aria-label={t("app.newChat")}
						title={t("app.newChat")}
						onClick={onShowChatLayer}
						className={headerBtnClass}
					>
						<ArrowLeft className="size-4" />
					</button>
					<span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
						{activeTerminal ? t("terminal.show") : t("file.viewChanges")}
					</span>
					<button
						type="button"
						data-testid="mobile-workspace-close"
						aria-label={t("common.close")}
						title={t("common.close")}
						onClick={() => {
							if (activeTerminal) {
								terminals.close(activeTerminal.id);
							} else if (activeGit) {
								workspace.closeGit(activeGit);
							}
							onShowChatLayer();
						}}
						className={headerBtnClass}
					>
						<X className="size-4" />
					</button>
				</div>
			) : null}

			<div className="relative min-h-0 flex-1">
				<Suspense
					fallback={
						<div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
							<Loader2 className="size-4 animate-spin" />
							<span>{t("common.loading")}</span>
						</div>
					}
				>
					{hasMountedTerminals ? (
						<div
							className="absolute inset-0"
							style={{
								visibility: activeTerminal ? "visible" : "hidden",
								pointerEvents: activeTerminal ? "auto" : "none",
							}}
						>
							<TerminalPanel
								terminals={terminals}
								projectId={activeWorkspaceProjectId}
								shownId={activeTerminal?.id ?? null}
								preferences={preferences}
								isDesktop={isDesktop}
								onOpenError={(error) =>
									toasts.show({
										variant: "error",
										title: t("terminal.openFailed"),
										description: userErrorMessage(error),
									})
								}
							/>
						</div>
					) : null}
					{!activeTerminal && activeGit ? (
						<GitWorkspacePanel
							projectId={activeGit}
							client={client}
							isDesktop={isDesktop}
							onOpenFile={canPreviewFiles ? onOpenToolFilePath : undefined}
						/>
					) : !activeTerminal && activeFile ? (
						<FilePreviewPanel
							active={activeFile}
							project={
								projects.find((entry) => entry.id === activeFile.projectId) ??
								null
							}
							headerBtnClass={headerBtnClass}
							onClose={handleCloseFilePreview}
							toasts={toasts}
							readProjectImage={(pid, path) =>
								client.readProjectImage(pid, path)
							}
							onFileLink={onOpenFileLink}
							onImagePress={(image) =>
								onPreviewImage({ url: image.url, name: image.name })
							}
						/>
					) : null}
				</Suspense>
			</div>
		</div>
	);
}
