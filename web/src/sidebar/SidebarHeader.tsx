import { ArrowLeft, Plus, Search, X } from "lucide-react";

import { t } from "../../../app/state/i18n";
import { PiLogo } from "../ui";
import { SIDEBAR_SOFT_BUTTON_STYLE } from "../workspace/layout-classes";
import type { SidebarRowClasses } from "./SidebarSessionRow";

export type SidebarViewMode = "projects" | "recent";
export type ArchiveScope = { projectId?: string };

export interface SidebarHeaderProps {
	isDesktop: boolean;
	mode: SidebarViewMode;
	archiveView: ArchiveScope | null;
	archiveProjectName?: string;
	hasProjects: boolean;
	classes: SidebarRowClasses;
	onOpenSearch: () => void;
	onCloseMobile: () => void;
	onNewSession: () => void;
	onChangeMode: (mode: SidebarViewMode) => void;
	onShowArchive: (scope: ArchiveScope | null) => void;
}

export function SidebarHeader({
	isDesktop,
	mode,
	archiveView,
	archiveProjectName,
	hasProjects,
	classes,
	onOpenSearch,
	onCloseMobile,
	onNewSession,
	onChangeMode,
	onShowArchive,
}: SidebarHeaderProps) {
	const { rowHeightClass, rowRadiusClass, rowActionClass } = classes;

	return (
		<>
			{/* Brand header matching 10001 */}
			<div
				className={`flex shrink-0 items-center ${
					isDesktop ? "h-12 pr-2 pl-3.5" : "min-h-14 pr-3 pl-4"
				}`}
			>
				<div className="flex min-w-0 flex-1 items-center gap-2.5">
					<PiLogo colorized trim className="size-5" />
					<span
						translate="no"
						className="notranslate min-w-0 shrink truncate font-display text-xl leading-none font-bold tracking-tight text-sidebar-selection-foreground"
					>
						Pilo
					</span>
				</div>
				<div className="flex shrink-0 items-center">
					<button
						type="button"
						onClick={() => {
							if (!isDesktop) onCloseMobile();
							onOpenSearch();
						}}
						aria-label={t("sidebar.searchSessions")}
						title={t("sidebar.searchSessions")}
						className={rowActionClass}
					>
						<Search className="size-4" />
					</button>
					{!isDesktop ? (
						<button
							type="button"
							onClick={onCloseMobile}
							aria-label={t("common.close")}
							className={rowActionClass}
						>
							<X className="size-4" />
						</button>
					) : null}
				</div>
			</div>

			{/* Top actions: New session + Segmented tabs (or archive back bar) */}
			{archiveView ? (
				<div className="shrink-0 px-3 pb-1">
					<button
						type="button"
						onClick={() => onShowArchive(null)}
						className={`flex ${rowHeightClass} w-full cursor-pointer items-center gap-2 ${rowRadiusClass} px-2 text-left text-sm text-sidebar-foreground transition-colors hover:bg-sidebar-hover active:bg-sidebar-hover`}
					>
						<ArrowLeft className="size-4 shrink-0" />
						<span className="min-w-0 flex-1 truncate">
							{archiveProjectName
								? `${t("sidebar.archivedSessions")} · ${archiveProjectName}`
								: t("sidebar.archivedSessions")}
						</span>
					</button>
				</div>
			) : (
				<>
					{/* New Session button */}
					<div className="shrink-0 px-3 pb-2">
						<button
							type="button"
							disabled={!hasProjects}
							onClick={onNewSession}
							className={`flex ${rowHeightClass} w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 text-left transition-colors hover:bg-sidebar-hover active:bg-sidebar-hover disabled:opacity-45`}
							style={SIDEBAR_SOFT_BUTTON_STYLE}
						>
							<Plus
								className="size-4 shrink-0 text-sidebar-foreground-muted"
								strokeWidth={1.75}
							/>
							<span className="truncate text-sm leading-tight font-medium text-sidebar-selection-foreground">
								{t("sidebar.newSession")}
							</span>
						</button>
					</div>

					{/* Projects / Recent segmented control */}
					<div
						role="tablist"
						className={`relative mx-3 mb-2 flex shrink-0 px-1 ${
							isDesktop ? "h-9" : "h-11"
						}`}
					>
						<div
							aria-hidden="true"
							className="pointer-events-none absolute inset-x-0 inset-y-0.5 rounded-(--pilo-segment-radius) bg-sidebar-hover/60"
						/>
						<div
							aria-hidden="true"
							className="pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-(--pilo-segment-item-radius) bg-sidebar transition-transform duration-[var(--dur-2)] ease-[var(--ease)]"
							style={{
								transform:
									mode === "recent" ? "translateX(100%)" : "translateX(0%)",
							}}
						/>
						{(
							[
								{ value: "projects", label: t("sidebar.projects") },
								{ value: "recent", label: t("sidebar.recentSessions") },
							] as const
						).map((tab) => {
							const active = mode === tab.value;
							return (
								<button
									key={tab.value}
									type="button"
									role="tab"
									aria-selected={active}
									onClick={() => onChangeMode(tab.value)}
									className={`relative z-10 flex min-w-0 flex-1 cursor-pointer items-center justify-center rounded-(--pilo-segment-item-radius) px-2 text-xs leading-tight font-medium transition-colors ${
										active
											? "text-sidebar-foreground"
											: "text-sidebar-foreground-muted hover:text-sidebar-foreground"
									}`}
								>
									<span className="truncate">{tab.label}</span>
								</button>
							);
						})}
					</div>
				</>
			)}
		</>
	);
}
