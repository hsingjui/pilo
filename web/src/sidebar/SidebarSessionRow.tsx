import type { SidebarSession } from "@shared/sidebar/sidebar-types";
import {
	Archive,
	ArchiveRestore,
	Folder,
	MoreHorizontal,
	Pencil,
	RefreshCw,
	Trash2,
	TriangleAlert,
} from "lucide-react";

import { t } from "../../../app/shell/i18n";
import { sessionAgeText } from "../../../app/shell/sidebar-session-age";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "../ui";

export interface SidebarRowClasses {
	rowRadiusClass: string;
	rowHeightClass: string;
	rowActionClass: string;
	menuTriggerClass: string;
	rowFrameClass: (isSelected: boolean) => string;
}

export interface SidebarSessionRowProps {
	session: SidebarSession;
	rowKey: string;
	isDesktop: boolean;
	selected: boolean;
	unread: boolean;
	confirming: boolean;
	showSessionTime: boolean;
	nowMs: number;
	projectName?: string;
	classes: SidebarRowClasses;
	onSelect: (session: SidebarSession) => void;
	onCloseMobile: () => void;
	onRename: (target: {
		projectId: string;
		sessionPath: string;
		title: string;
	}) => void;
	onRefreshProject: (projectId: string) => void;
	onToggleArchive: (session: SidebarSession, archived: boolean) => void;
	onRequestDelete: (rowKey: string | null) => void;
	onConfirmDelete: (session: SidebarSession) => void;
}

export function SidebarSessionRow({
	session,
	rowKey,
	isDesktop,
	selected,
	unread,
	confirming,
	showSessionTime,
	nowMs,
	projectName,
	classes,
	onSelect,
	onCloseMobile,
	onRename,
	onRefreshProject,
	onToggleArchive,
	onRequestDelete,
	onConfirmDelete,
}: SidebarSessionRowProps) {
	const {
		rowRadiusClass,
		rowHeightClass,
		rowActionClass,
		menuTriggerClass,
		rowFrameClass,
	} = classes;
	const saved = session.sessionPath !== "";
	const archived = session.archivedAt != null;
	const age = showSessionTime
		? sessionAgeText(session.latestMessageAt, nowMs)
		: "";

	const leading = (
		<span className="flex h-5 w-4 shrink-0 items-center justify-center">
			{session.unseenSendIssue ? (
				<TriangleAlert className="size-3.5 text-destructive" />
			) : !session.active && unread ? (
				<span className="size-1.5 rounded-full bg-sidebar-primary" />
			) : null}
		</span>
	);

	if (confirming) {
		return (
			<div
				className={`pilo-view-enter flex ${rowHeightClass} w-full items-center gap-2 ${rowRadiusClass} pl-2 pr-1 ${
					isDesktop
						? selected
							? "border pilo-sidebar-selected"
							: "border border-transparent bg-sidebar"
						: selected
							? "pilo-mobile-confirm-selected"
							: "bg-sidebar"
				}`}
			>
				{(!archived || session.unseenSendIssue) && leading}
				<span
					className={`min-w-0 flex-1 truncate text-sm leading-tight ${
						selected
							? "text-sidebar-selection-foreground"
							: "text-sidebar-foreground"
					}`}
				>
					{session.title}
				</span>
				<div className="flex shrink-0 items-center">
					<button
						type="button"
						onClick={() => onRequestDelete(null)}
						className={`inline-flex ${rowHeightClass} cursor-pointer items-center ${rowRadiusClass} px-2 text-sm leading-tight text-sidebar-foreground transition-colors hover:bg-sidebar-hover active:bg-sidebar-hover`}
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						aria-label={`${t("common.delete")}: ${session.title}`}
						onClick={() => onConfirmDelete(session)}
						className={`inline-flex ${rowHeightClass} cursor-pointer items-center ${rowRadiusClass} px-2 text-sm leading-tight text-destructive transition-colors hover:bg-sidebar-hover/40 active:bg-sidebar-hover/60`}
					>
						{session.active
							? t("sidebar.deleteRunningConfirm")
							: archived
								? t("sidebar.confirmDelete")
								: t("common.delete")}
					</button>
				</div>
			</div>
		);
	}

	return (
		<div
			className={`group flex ${rowHeightClass} w-full items-center ${rowRadiusClass} ${rowFrameClass(selected)}`}
		>
			<button
				type="button"
				onClick={() => onSelect(session)}
				className={`flex min-w-0 flex-1 cursor-pointer gap-2 ${rowRadiusClass} p-2 text-left transition-colors hover:bg-sidebar-hover active:bg-sidebar-hover focus-visible:outline-none ${
					projectName
						? isDesktop
							? "min-h-12 items-start"
							: "min-h-14 items-start"
						: `${rowHeightClass} items-center`
				}`}
			>
				{(!archived || session.unseenSendIssue) && leading}
				<span className="min-w-0 flex-1">
					<span
						className={`block truncate text-sm leading-tight ${
							selected || unread ? "font-medium" : "font-normal"
						} ${
							selected
								? "text-sidebar-selection-foreground"
								: "text-sidebar-foreground"
						}`}
					>
						{session.title}
					</span>
					{projectName ? (
						<span className="mt-1 flex items-center gap-1.5">
							<Folder className="size-3 shrink-0 text-sidebar-foreground-muted opacity-80" />
							<span className="min-w-0 flex-1 truncate text-xs leading-snug text-sidebar-foreground-muted">
								{projectName}
							</span>
						</span>
					) : null}
				</span>
				<span className="flex h-5 shrink-0 items-center gap-1">
					{session.active ? (
						<span
							aria-label={t("common.processing")}
							className="size-1.5 animate-pulse rounded-full bg-sidebar-primary"
						/>
					) : archived && unread && !session.unseenSendIssue ? (
						<span className="size-1.5 rounded-full bg-sidebar-primary" />
					) : null}
					{age ? (
						<span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-sidebar-foreground-muted">
							{age}
						</span>
					) : null}
				</span>
			</button>

			{saved && archived ? (
				<div className="flex shrink-0 items-center">
					<button
						type="button"
						aria-label={t("sidebar.unarchive")}
						title={t("sidebar.unarchive")}
						onClick={() => onToggleArchive(session, false)}
						className={rowActionClass}
					>
						<ArchiveRestore className="size-4" />
					</button>
					<button
						type="button"
						aria-label={t("sidebar.delete")}
						title={t("sidebar.delete")}
						onClick={() => onRequestDelete(rowKey)}
						className={`${rowActionClass} hover:text-destructive`}
					>
						<Trash2 className="size-4" />
					</button>
				</div>
			) : saved ? (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							aria-label={t("sidebar.moreActions")}
							className={`${menuTriggerClass} ${
								isDesktop
									? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
									: ""
							}`}
						>
							<MoreHorizontal className="size-4" />
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent sideOffset={4} align="end" className="w-44">
						<DropdownMenuItem
							onSelect={() => {
								if (!isDesktop) onCloseMobile();
								onRename({
									projectId: session.projectId,
									sessionPath: session.sessionPath,
									title: session.title,
								});
							}}
						>
							<Pencil className="size-3.5 shrink-0 text-muted-foreground" />
							<span>{t("sidebar.rename")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={session.active}
							onSelect={() => onRefreshProject(session.projectId)}
						>
							<RefreshCw className="size-3.5 shrink-0 text-muted-foreground" />
							<span>{t("chat.refreshSession")}</span>
						</DropdownMenuItem>
						<DropdownMenuItem
							disabled={session.active}
							onSelect={() => onToggleArchive(session, true)}
						>
							<Archive className="size-3.5 shrink-0 text-muted-foreground" />
							<span>
								{session.active
									? t("sidebar.archiveRunning")
									: t("sidebar.archive")}
							</span>
						</DropdownMenuItem>
						<DropdownMenuItem
							variant="destructive"
							onSelect={() => onRequestDelete(rowKey)}
						>
							<Trash2 className="size-3.5 shrink-0" />
							<span>{t("common.delete")}</span>
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			) : null}
		</div>
	);
}
