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
import { useState } from "react";

import { t } from "../../../app/state/i18n";
import { sessionAgeText } from "../../../app/state/sidebar-session-age";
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
	rowFrameClass: (isSelected: boolean, isMenuOpen?: boolean) => string;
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
	const [menuOpen, setMenuOpen] = useState(false);
	const saved = session.sessionPath !== "";
	const archived = session.archivedAt != null;
	const age = showSessionTime
		? sessionAgeText(session.latestMessageAt, nowMs)
		: "";

	const desktopRowHeightClass = projectName
		? "min-h-(--pilo-sidebar-session-context-height)"
		: "min-h-(--pilo-sidebar-session-height)";
	const mobileRowHeightClass = projectName ? "min-h-14" : rowHeightClass;

	const showDesktopHoverActions = isDesktop && saved && !archived;
	const showLeadingSlot = !archived;
	const unreadDotVisible =
		!session.unseenSendIssue && !session.active && unread;

	const desktopOverlayTopClass = projectName
		? "top-1"
		: "top-1/2 -translate-y-1/2";
	const desktopInlineIconButtonClass =
		"pointer-events-none inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-sm text-sidebar-foreground-muted transition-[opacity,background-color,color] duration-[var(--dur-1)] group-hover:pointer-events-auto hover:bg-sidebar-foreground/15 hover:text-sidebar-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring";

	const menuContent = (
		<DropdownMenuContent
			sideOffset={4}
			align={isDesktop ? "start" : "end"}
			className="w-44"
		>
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
					{session.active ? t("sidebar.archiveRunning") : t("sidebar.archive")}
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
	);

	if (confirming) {
		return (
			<div
				className={`pilo-view-enter flex w-full items-center ${
					isDesktop
						? `${desktopRowHeightClass} gap-1.5 py-0.5 pr-1 pl-2`
						: `${rowHeightClass} gap-2 pr-1 pl-2`
				} ${rowRadiusClass} ${
					isDesktop
						? selected
							? "border pilo-sidebar-selected"
							: "border border-transparent bg-sidebar"
						: selected
							? "pilo-mobile-confirm-selected"
							: "bg-sidebar"
				}`}
			>
				{showLeadingSlot ? (
					<span className="flex h-6 w-4 shrink-0 items-center justify-center">
						{unreadDotVisible ? (
							<span className="size-1.5 rounded-full bg-sidebar-primary" />
						) : null}
					</span>
				) : null}
				<span
					className={`min-w-0 flex-1 truncate text-sm leading-tight ${
						selected
							? "text-sidebar-selection-foreground"
							: "text-sidebar-foreground dark:text-sidebar-foreground/75"
					}`}
				>
					{session.title}
				</span>
				<div className="flex shrink-0 items-center">
					<button
						type="button"
						onClick={() => onRequestDelete(null)}
						className={`inline-flex ${
							isDesktop ? "h-6" : rowHeightClass
						} cursor-pointer items-center ${rowRadiusClass} px-2 text-xs leading-tight text-sidebar-foreground transition-colors hover:bg-sidebar-foreground/10 active:bg-sidebar-foreground/15`}
					>
						{t("common.cancel")}
					</button>
					<button
						type="button"
						aria-label={`${t("common.delete")}: ${session.title}`}
						onClick={() => onConfirmDelete(session)}
						className={`inline-flex ${
							isDesktop ? "h-6" : rowHeightClass
						} cursor-pointer items-center ${rowRadiusClass} px-2 text-xs leading-tight text-destructive transition-colors hover:bg-destructive/12 active:bg-destructive/20`}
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

	const trailingFadeClass = showDesktopHoverActions
		? menuOpen
			? "opacity-0"
			: "transition-opacity duration-[var(--dur-1)] group-hover:opacity-0 group-focus-within:opacity-0"
		: "";

	return (
		<div
			className={`group relative flex w-full min-w-0 items-center transition-[background-color,border-color] duration-[var(--dur-1)] ${rowRadiusClass} ${rowFrameClass(selected, menuOpen)}`}
		>
			<button
				type="button"
				aria-current={selected || undefined}
				onClick={() => onSelect(session)}
				className={`flex min-w-0 flex-1 cursor-pointer ${rowRadiusClass} text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sidebar-foreground-muted ${
					isDesktop
						? `${desktopRowHeightClass} gap-1.5 px-2 ${
								projectName ? "items-start py-1" : "items-center py-0.5"
							}`
						: `${mobileRowHeightClass} gap-2 py-2 pr-1 pl-2 ${
								projectName ? "items-start" : "items-center"
							}`
				}`}
			>
				{showLeadingSlot ? (
					<span className="flex h-6 w-4 shrink-0 items-center justify-center">
						{unreadDotVisible ? (
							<span
								className={`size-1.5 rounded-full bg-sidebar-primary transition-opacity duration-[var(--dur-1)] ${
									showDesktopHoverActions
										? menuOpen
											? "opacity-0"
											: "group-hover:opacity-0"
										: ""
								}`}
							/>
						) : null}
					</span>
				) : null}

				<span className="min-w-0 flex-1">
					<span className="flex min-h-6 min-w-0 items-center">
						<span
							className={`min-w-0 flex-1 truncate text-sm leading-5 font-normal ${
								selected
									? "text-sidebar-selection-foreground"
									: "text-sidebar-foreground dark:text-sidebar-foreground/75"
							}`}
						>
							{session.title}
						</span>
						{session.unseenSendIssue ? (
							<TriangleAlert className="ml-1 size-3.5 shrink-0 text-destructive" />
						) : null}
					</span>
					{projectName ? (
						<span className="flex min-h-4 min-w-0 items-center gap-1">
							<Folder className="size-3 shrink-0 text-sidebar-foreground-muted opacity-80" />
							<span className="min-w-0 flex-1 truncate text-2xs leading-tight text-sidebar-foreground-muted">
								{projectName}
							</span>
						</span>
					) : null}
				</span>

				<span
					className={`flex h-6 shrink-0 items-center gap-1 ${
						showDesktopHoverActions
							? age
								? "min-w-6 justify-end"
								: "min-w-6 justify-center"
							: ""
					}`}
				>
					{session.active ? (
						<span
							aria-label={t("common.processing")}
							className={`size-1.5 animate-pulse rounded-full bg-sidebar-primary ${trailingFadeClass}`}
						/>
					) : archived && unread && !session.unseenSendIssue ? (
						<span className="size-1.5 rounded-full bg-sidebar-primary" />
					) : null}
					{age ? (
						<span
							className={`shrink-0 whitespace-nowrap text-xs tabular-nums text-sidebar-foreground-muted ${trailingFadeClass}`}
						>
							{age}
						</span>
					) : null}
				</span>
			</button>

			{saved && archived ? (
				<div
					className={`flex shrink-0 items-center ${
						isDesktop
							? "gap-0.5 pr-1 opacity-0 transition-opacity duration-[var(--dur-1)] group-hover:opacity-100 focus-within:opacity-100"
							: ""
					}`}
				>
					<button
						type="button"
						aria-label={t("sidebar.unarchive")}
						title={t("sidebar.unarchive")}
						onClick={() => onToggleArchive(session, false)}
						className={
							isDesktop ? desktopInlineIconButtonClass : rowActionClass
						}
					>
						<ArchiveRestore className={isDesktop ? "size-3.5" : "size-4"} />
					</button>
					<button
						type="button"
						aria-label={t("sidebar.delete")}
						title={t("sidebar.delete")}
						onClick={() => onRequestDelete(rowKey)}
						className={
							isDesktop
								? `${desktopInlineIconButtonClass} hover:text-destructive`
								: `${rowActionClass} hover:text-destructive`
						}
					>
						<Trash2 className={isDesktop ? "size-3.5" : "size-4"} />
					</button>
				</div>
			) : showDesktopHoverActions ? (
				<>
					<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								aria-label={t("sidebar.moreActions")}
								className={`absolute left-1 z-10 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-sidebar-foreground-muted transition-[opacity,background-color,color] duration-[var(--dur-1)] hover:bg-sidebar-foreground/15 hover:text-sidebar-foreground focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring ${desktopOverlayTopClass} ${
									menuOpen
										? "pointer-events-auto bg-sidebar-foreground/15 text-sidebar-foreground opacity-100"
										: "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100"
								}`}
							>
								<MoreHorizontal className="size-3.5" />
							</button>
						</DropdownMenuTrigger>
						{menuContent}
					</DropdownMenu>

					<button
						type="button"
						aria-label={
							session.active
								? t("sidebar.archiveRunning")
								: t("sidebar.archive")
						}
						title={
							session.active
								? t("sidebar.archiveRunning")
								: t("sidebar.archive")
						}
						disabled={session.active}
						onClick={() => onToggleArchive(session, true)}
						className={`absolute right-2 z-10 ${desktopInlineIconButtonClass} disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-sidebar-foreground-muted ${desktopOverlayTopClass} ${
							session.active
								? menuOpen
									? "pointer-events-auto opacity-40"
									: "opacity-0 group-hover:opacity-40"
								: menuOpen
									? "pointer-events-auto opacity-100"
									: "opacity-0 group-hover:opacity-100"
						}`}
					>
						<Archive className="size-3.5" />
					</button>
				</>
			) : saved ? (
				<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
					<DropdownMenuTrigger asChild>
						<button
							type="button"
							aria-label={t("sidebar.moreActions")}
							className={menuTriggerClass}
						>
							<MoreHorizontal className="size-4" />
						</button>
					</DropdownMenuTrigger>
					{menuContent}
				</DropdownMenu>
			) : null}
		</div>
	);
}
