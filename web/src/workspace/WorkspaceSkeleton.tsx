import { useRef } from "react";
import { EmptyHeroSkeleton } from "../chat/ChatSkeletons";
import { useScrollbarGutterWidth } from "../chat/use-scrollbar-gutter";
import { WorkspaceComposerSkeleton } from "../composer/ComposerSkeleton";
import { useSignal } from "../reactive/react";
import { isDesktopViewport } from "../remote/viewport";
import { WorkspaceSidebarSkeleton } from "../sidebar/SidebarSkeleton";
import { LoadErrorNotice } from "../ui/load-error-notice";
import { Skeleton } from "../ui/skeleton";
import {
	WORKSPACE_HEADER_BASE_CLASS,
	WORKSPACE_HEADER_OVERLAY_STYLE,
	WORKSPACE_MAIN_SAFE_AREA_STYLE,
	workspaceHeaderControlSlotClass,
} from "./layout-classes";

export function WorkspaceLoadError() {
	return <LoadErrorNotice className="h-full justify-center" />;
}

function WorkspaceHeaderSkeleton({ isDesktop }: { isDesktop: boolean }) {
	const slotClass = workspaceHeaderControlSlotClass(isDesktop);
	return (
		<header
			aria-hidden="true"
			className={`${WORKSPACE_HEADER_BASE_CLASS} absolute inset-x-0 top-0 z-30`}
			style={WORKSPACE_HEADER_OVERLAY_STYLE}
		>
			<div className="flex min-w-0 flex-1 items-center pr-1">
				<div className={slotClass}>
					<Skeleton className="size-4" />
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-0.5 pr-0.5">
				<div className={slotClass}>
					<Skeleton className="size-4" />
				</div>
				<div className={slotClass}>
					<Skeleton className="size-4" />
				</div>
			</div>
		</header>
	);
}

export interface WorkspaceSkeletonProps {
	/** Accessible loading label; kept optional so pre-i18n boot stays dependency-free. */
	label?: string;
	/** Optional localized hero title to preserve exact display heading line height. */
	titlePlaceholder?: string;
	/** Overrides responsive viewport detection (useful for tests). */
	isDesktop?: boolean;
}

/**
 * Lightweight full-workspace loading shell mirroring `RemoteWorkspace` 1:1
 * without importing heavy workspace dependencies (preserving `React.lazy` code splitting).
 */
export function WorkspaceSkeleton({
	label = "Loading…",
	titlePlaceholder,
	isDesktop: isDesktopOverride,
}: WorkspaceSkeletonProps = {}) {
	const detectedDesktop = useSignal(isDesktopViewport);
	const isDesktop = isDesktopOverride ?? detectedDesktop;
	const scrollRef = useRef<HTMLDivElement | null>(null);
	const scrollbarGutterWidth = useScrollbarGutterWidth(scrollRef);

	return (
		<div
			role="status"
			aria-live="polite"
			aria-busy="true"
			aria-label={label}
			data-testid="workspace-loading-skeleton"
			className="flex h-full min-h-0 w-full overflow-hidden bg-background text-foreground"
		>
			{isDesktop ? <WorkspaceSidebarSkeleton /> : null}
			<main
				className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-background"
				style={WORKSPACE_MAIN_SAFE_AREA_STYLE}
			>
				<WorkspaceHeaderSkeleton isDesktop={isDesktop} />
				<div className="relative flex min-h-0 flex-1 flex-col">
					<div
						ref={scrollRef}
						className="chat-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-none"
					>
						<div className="flex min-h-full flex-col">
							<EmptyHeroSkeleton titlePlaceholder={titlePlaceholder} />
						</div>
					</div>
				</div>
				<WorkspaceComposerSkeleton
					showModel
					scrollbarGutterWidth={scrollbarGutterWidth}
				/>
			</main>
		</div>
	);
}
