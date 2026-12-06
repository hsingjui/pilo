import { Skeleton } from "../ui/skeleton";
import {
	DESKTOP_SIDEBAR_WRAPPER_CLASS,
	SIDEBAR_SOFT_BUTTON_STYLE,
	sidebarRowActionSlotClass,
	sidebarRowHeightClass,
	sidebarRowRadiusClass,
} from "../workspace/layout-classes";

const PROJECT_ROW_WIDTHS = ["w-[52%]", "w-[62%]", "w-[44%]"] as const;
const SESSION_ROW_WIDTHS = ["w-[68%]", "w-[54%]", "w-[76%]"] as const;

/**
 * Session rows loading placeholder matching `WorkspaceSidebar.renderSessionRow`
 * indentation, row height, and vertical rhythm.
 */
export function SidebarSessionRowsSkeleton({
	isDesktop,
	label,
}: {
	isDesktop: boolean;
	label?: string;
}) {
	const rowHeight = sidebarRowHeightClass(isDesktop);
	const rowRadius = sidebarRowRadiusClass(isDesktop);
	return (
		<div
			role="status"
			aria-live="polite"
			aria-busy="true"
			data-testid="sidebar-sessions-loading"
			className="mt-1 flex flex-col gap-1 pb-2"
		>
			{label ? <span className="sr-only">{label}</span> : null}
			{SESSION_ROW_WIDTHS.map((width) => (
				<div
					key={width}
					className={`flex ${rowHeight} w-full items-center gap-2 ${rowRadius} p-2`}
				>
					<span aria-hidden="true" className="h-5 w-4 shrink-0" />
					<Skeleton className={`h-3.5 ${width}`} />
				</div>
			))}
		</div>
	);
}

/**
 * Archived sessions loading placeholder matching the grouped archive list
 * in `WorkspaceSidebar`.
 */
export function SidebarArchiveSkeleton({
	isDesktop,
	showProjectHeader = true,
	label,
}: {
	isDesktop: boolean;
	showProjectHeader?: boolean;
	label?: string;
}) {
	const rowHeight = sidebarRowHeightClass(isDesktop);
	const rowRadius = sidebarRowRadiusClass(isDesktop);
	return (
		<div
			role="status"
			aria-live="polite"
			aria-busy="true"
			data-testid="sidebar-archive-loading"
			className="flex flex-col gap-3"
		>
			{label ? <span className="sr-only">{label}</span> : null}
			<div className="flex flex-col gap-1">
				{showProjectHeader ? (
					<div className="px-2 py-1">
						<Skeleton strong className="h-3.5 w-24" />
					</div>
				) : null}
				{SESSION_ROW_WIDTHS.map((width) => (
					<div
						key={width}
						className={`flex ${rowHeight} w-full items-center gap-2 ${rowRadius} p-2`}
					>
						<Skeleton className={`h-3.5 ${width}`} />
					</div>
				))}
			</div>
		</div>
	);
}

/**
 * Environment and project tree placeholder mirroring desktop `SidebarLoading`
 * (`app/shell/sidebar-panel.tsx`) with WebUI `WorkspaceSidebar` row geometry.
 */
export function SidebarProjectListSkeleton({
	isDesktop = true,
}: {
	isDesktop?: boolean;
}) {
	const rowHeight = sidebarRowHeightClass(isDesktop);
	const rowRadius = sidebarRowRadiusClass(isDesktop);
	return (
		<div data-testid="sidebar-loading" className="flex flex-col gap-1">
			<div className={`flex ${rowHeight} items-center gap-2 ${rowRadius} px-2`}>
				<Skeleton strong className="size-4 shrink-0" />
				<Skeleton strong className="h-3 w-16" />
			</div>
			<div className="flex flex-col gap-1">
				{PROJECT_ROW_WIDTHS.map((width) => (
					<div
						key={width}
						className={`flex ${rowHeight} items-center gap-2 ${rowRadius} px-2`}
					>
						<Skeleton className="size-4 shrink-0" />
						<Skeleton className={`h-3.5 ${width}`} />
					</div>
				))}
			</div>
		</div>
	);
}

/**
 * Full desktop sidebar startup skeleton aligned 1:1 with `WorkspaceSidebar`:
 * brand header, new-session row, segmented tabs, project tree, and footer actions.
 */
export function WorkspaceSidebarSkeleton() {
	const rowHeight = sidebarRowHeightClass(true);
	const actionSlot = sidebarRowActionSlotClass(true);

	return (
		<div className={DESKTOP_SIDEBAR_WRAPPER_CLASS}>
			<aside
				aria-hidden="true"
				className="pilo-sidebar-surface flex flex-col overflow-hidden bg-sidebar text-sidebar-foreground select-none"
			>
				{/* Brand header */}
				<div className="flex h-12 shrink-0 items-center pr-2 pl-3.5">
					<div className="flex min-w-0 flex-1 items-center gap-2.5">
						<Skeleton strong className="size-5 shrink-0 rounded-md" />
						<Skeleton strong className="h-5 w-11" />
					</div>
					<div className="flex shrink-0 items-center">
						<div
							className={`inline-flex ${actionSlot} items-center justify-center`}
						>
							<Skeleton className="size-4" />
						</div>
					</div>
				</div>

				{/* New Session button */}
				<div className="shrink-0 px-3 pb-2">
					<div
						className={`flex ${rowHeight} w-full items-center gap-2.5 rounded-lg px-3`}
						style={SIDEBAR_SOFT_BUTTON_STYLE}
					>
						<Skeleton className="size-4 shrink-0" />
						<Skeleton className="h-3.5 w-16" />
					</div>
				</div>

				{/* Projects / Recent segmented control */}
				<div className="relative mx-3 mb-2 flex h-9 shrink-0 px-1">
					<div className="pointer-events-none absolute inset-x-0 inset-y-0.5 rounded-(--pilo-segment-radius) bg-sidebar-hover/60" />
					<div className="pointer-events-none absolute inset-y-1 left-1 w-[calc(50%-0.25rem)] rounded-(--pilo-segment-item-radius) bg-sidebar" />
					<div className="relative z-10 flex min-w-0 flex-1 items-center justify-center px-2">
						<Skeleton className="h-3 w-10" />
					</div>
					<div className="relative z-10 flex min-w-0 flex-1 items-center justify-center px-2">
						<Skeleton className="h-3 w-12" />
					</div>
				</div>

				{/* Project tree */}
				<div className="min-h-0 flex-1 overflow-hidden px-3 pb-4">
					<SidebarProjectListSkeleton isDesktop />
				</div>

				{/* Footer: archive on the left, font scale & color scheme on the right */}
				<div className="mx-3 flex min-h-11 shrink-0 items-center justify-between gap-1 border-t border-sidebar-border/60 px-2 py-1.5">
					<div
						className={`inline-flex ${actionSlot} items-center justify-center`}
					>
						<Skeleton className="size-4" />
					</div>
					<div className="flex shrink-0 items-center gap-1">
						{[0, 1].map((slot) => (
							<div
								key={slot}
								className={`inline-flex ${actionSlot} items-center justify-center`}
							>
								<Skeleton className="size-4" />
							</div>
						))}
					</div>
				</div>
			</aside>
		</div>
	);
}
