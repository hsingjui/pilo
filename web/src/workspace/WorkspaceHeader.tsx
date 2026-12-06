import {
	FolderOpen,
	GitBranch,
	MessageSquareDashed,
	PanelLeft,
	SquarePen,
	Terminal,
} from "lucide-react";

import { t } from "../../../app/state/i18n";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui";
import {
	WORKSPACE_HEADER_BASE_CLASS,
	WORKSPACE_HEADER_OVERLAY_STYLE,
} from "./layout-classes";
import { SessionHeaderMenu } from "./SessionHeaderMenu";

export interface WorkspaceHeaderProps {
	isDesktop: boolean;
	desktopSidebarOpen: boolean;
	headerOverlay: boolean;
	showHeaderTitle: boolean;
	headerTitleText: string;
	temporaryOpen: boolean;
	savedSessionOpen: boolean;
	hasActiveProject: boolean;
	canUseGit: boolean;
	canUseTerminal: boolean;
	headerBtnBaseClass: string;
	headerBtnClass: string;
	sessionId: string | null;
	sessionPath: string | null;
	archived: boolean;
	canManageSession: boolean;
	isBusy: boolean;
	onToggleSidebar: () => void;
	onOpenGit: () => void;
	onOpenTerminal: () => void;
	onNewChat: () => void;
	onToggleTemporaryChat: () => void;
	onCopyText: (text: string) => void;
	onRenameSession: () => void;
	onToggleArchiveSession: () => void;
	onDeleteSession: () => void;
}

export function WorkspaceHeader({
	isDesktop,
	desktopSidebarOpen,
	headerOverlay,
	showHeaderTitle,
	headerTitleText,
	temporaryOpen,
	savedSessionOpen,
	hasActiveProject,
	canUseGit,
	canUseTerminal,
	headerBtnBaseClass,
	headerBtnClass,
	sessionId,
	sessionPath,
	archived,
	canManageSession,
	isBusy,
	onToggleSidebar,
	onOpenGit,
	onOpenTerminal,
	onNewChat,
	onToggleTemporaryChat,
	onCopyText,
	onRenameSession,
	onToggleArchiveSession,
	onDeleteSession,
}: WorkspaceHeaderProps) {
	return (
		<header
			className={`${WORKSPACE_HEADER_BASE_CLASS} ${
				headerOverlay ? "absolute inset-x-0 top-0 z-30" : "relative z-20"
			}`}
			style={headerOverlay ? WORKSPACE_HEADER_OVERLAY_STYLE : undefined}
		>
			<div className="flex min-w-0 flex-1 items-center pr-1">
				<button
					type="button"
					onClick={onToggleSidebar}
					aria-label={
						isDesktop && desktopSidebarOpen
							? t("navigation.collapseSidebar")
							: t("navigation.expandSidebar")
					}
					className={`${headerBtnBaseClass} text-muted-foreground`}
				>
					<PanelLeft className="size-4" />
				</button>

				{showHeaderTitle ? (
					<div
						className={`flex min-w-0 max-w-full items-center gap-1.5 rounded-md ${
							temporaryOpen
								? "h-8 border border-dashed border-border/70 px-2"
								: "pr-2"
						}`}
					>
						{temporaryOpen ? (
							<MessageSquareDashed className="size-3.5 shrink-0 text-foreground" />
						) : null}
						<h1 className="min-w-0 shrink truncate text-sm leading-tight font-normal text-foreground">
							{headerTitleText}
						</h1>
					</div>
				) : null}
			</div>

			<div className="flex shrink-0 items-center gap-0.5 pr-0.5">
				{hasActiveProject && (canUseGit || canUseTerminal) ? (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								data-testid="mobile-workspace-actions"
								aria-label={t("settings.remoteWorkspaceActions")}
								title={t("settings.remoteWorkspaceActions")}
								className={headerBtnClass}
							>
								<FolderOpen className="size-4" />
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent sideOffset={6} align="end" className="w-44">
							{canUseGit ? (
								<DropdownMenuItem
									data-testid="mobile-open-git"
									onSelect={onOpenGit}
									className="gap-2.5"
								>
									<GitBranch className="size-4 shrink-0 text-muted-foreground" />
									<span>{t("file.viewChanges")}</span>
								</DropdownMenuItem>
							) : null}
							{canUseTerminal ? (
								<DropdownMenuItem
									data-testid="mobile-open-terminal"
									onSelect={onOpenTerminal}
									className="gap-2.5"
								>
									<Terminal className="size-4 shrink-0 text-muted-foreground" />
									<span>{t("terminal.show")}</span>
								</DropdownMenuItem>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				) : null}

				<button
					type="button"
					disabled={!hasActiveProject}
					onClick={onNewChat}
					aria-label={t("app.newChat")}
					title={t("app.newChat")}
					className={headerBtnClass}
				>
					<SquarePen className="size-4" />
				</button>

				<button
					type="button"
					disabled={!hasActiveProject}
					aria-pressed={temporaryOpen}
					onClick={onToggleTemporaryChat}
					aria-label={t("app.temporaryChat")}
					title={t("app.temporaryChat")}
					className={`${headerBtnBaseClass} ${
						temporaryOpen ? "text-primary" : "text-foreground"
					}`}
				>
					<MessageSquareDashed className="size-4" />
				</button>

				{savedSessionOpen ? (
					<SessionHeaderMenu
						triggerClassName={headerBtnClass}
						sessionId={sessionId}
						sessionPath={sessionPath}
						archived={archived}
						canManageSession={canManageSession}
						isBusy={isBusy}
						onCopyText={onCopyText}
						onRename={onRenameSession}
						onToggleArchive={onToggleArchiveSession}
						onDelete={onDeleteSession}
					/>
				) : null}
			</div>
		</header>
	);
}
