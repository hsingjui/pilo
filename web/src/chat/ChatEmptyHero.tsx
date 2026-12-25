import type { Project } from "@shared/api/projects-types";
import { ChevronDown, Folder } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import { isDesktopViewport } from "../remote/viewport";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
	PiLogo,
} from "../ui";
import {
	connectionEnvLabel,
	projectDisplayName,
} from "../workspace/project-labels";

const HERO_REPOSITION_MIN_DELTA_PX = 8;
const HERO_REPOSITION_DURATION_MS = 220;

function readTranslateY(el: HTMLElement): number {
	const transform = window.getComputedStyle(el).transform;
	if (!transform || transform === "none") return 0;
	try {
		return new DOMMatrixReadOnly(transform).m42;
	} catch {
		return 0;
	}
}

export function ChatEmptyHero({
	projects,
	activeProject,
	projectName,
	onSelectProject,
}: {
	projects?: readonly Project[];
	activeProject?: Project | null;
	projectName: string | null;
	onSelectProject?: (projectId: string) => void;
}) {
	const [menuOpen, setMenuOpen] = useState(false);
	const containerRef = useRef<HTMLDivElement | null>(null);
	const contentRef = useRef<HTMLDivElement | null>(null);
	const currentLabel = activeProject
		? projectDisplayName(activeProject)
		: projectName;
	const envLabel = activeProject ? connectionEnvLabel(activeProject) : null;
	const visibleProjects = projects?.filter(
		({ connection }) => connection.shownInHome !== false,
	);

	useEffect(() => {
		const container = containerRef.current;
		const content = contentRef.current;
		if (!container || !content || typeof ResizeObserver === "undefined") {
			return;
		}

		const readRelativeLayoutTop = (translateY: number): number =>
			content.getBoundingClientRect().top -
			container.getBoundingClientRect().top -
			translateY;

		let prevWidth = Math.round(container.getBoundingClientRect().width);
		let prevWindowHeight = window.innerHeight;
		let prevLayoutTop = readRelativeLayoutTop(readTranslateY(content));
		let clearTimer: ReturnType<typeof setTimeout> | null = null;

		const finishMotion = () => {
			if (clearTimer) {
				clearTimeout(clearTimer);
				clearTimer = null;
			}
			content.style.transition = "";
			content.style.transform = "";
			container.style.overflow = "";
		};

		const observer = new ResizeObserver(() => {
			const nextWidth = Math.round(container.getBoundingClientRect().width);
			const nextWindowHeight = window.innerHeight;
			const currentTranslateY = readTranslateY(content);
			const nextLayoutTop = readRelativeLayoutTop(currentTranslateY);
			const widthChanged = Math.abs(nextWidth - prevWidth) > 1;
			const desktopWindowHeightChanged =
				isDesktopViewport.peek() &&
				Math.abs(nextWindowHeight - prevWindowHeight) > 1;
			const layoutDeltaY = prevLayoutTop - nextLayoutTop;
			const visualDeltaY = layoutDeltaY + currentTranslateY;

			prevWidth = nextWidth;
			prevWindowHeight = nextWindowHeight;
			prevLayoutTop = nextLayoutTop;

			const reducedMotion =
				window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ??
				false;
			if (
				widthChanged ||
				desktopWindowHeightChanged ||
				reducedMotion ||
				Math.abs(layoutDeltaY) < HERO_REPOSITION_MIN_DELTA_PX
			) {
				if (widthChanged || desktopWindowHeightChanged) finishMotion();
				return;
			}

			if (clearTimer) clearTimeout(clearTimer);
			container.style.overflow = "hidden";
			content.style.transition = "none";
			content.style.transform = `translate3d(0, ${visualDeltaY.toFixed(1)}px, 0)`;
			void content.offsetHeight;
			content.style.transition = `transform ${HERO_REPOSITION_DURATION_MS}ms var(--ease-keyboard, cubic-bezier(0.22, 1, 0.36, 1))`;
			content.style.transform = "translate3d(0, 0, 0)";
			clearTimer = setTimeout(finishMotion, HERO_REPOSITION_DURATION_MS + 40);
		});

		observer.observe(container);
		return () => {
			observer.disconnect();
			finishMotion();
		};
	}, []);

	return (
		<div
			ref={containerRef}
			className="pilo-hero-enter flex flex-1 flex-col items-center justify-center p-6 text-center"
		>
			<div
				ref={contentRef}
				className="flex max-w-full flex-col items-center gap-3"
			>
				<PiLogo className="size-16 text-foreground" />
				<h1 className="font-display text-2xl font-semibold tracking-tight text-balance text-foreground sm:text-3xl">
					{t("chat.todayPrompt")}
				</h1>

				{visibleProjects && visibleProjects.length > 0 && onSelectProject ? (
					<DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								className={`inline-flex min-h-11 max-w-full cursor-pointer items-center gap-1.5 rounded-(--pilo-mobile-radius-md) px-3 transition-colors duration-[var(--dur-1)] hover:bg-hover active:bg-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 ${
									menuOpen ? "bg-hover" : ""
								}`}
							>
								<span className="min-w-0 shrink truncate text-sm leading-tight font-medium text-foreground">
									{currentLabel ?? t("app.selectProject")}
								</span>
								{envLabel ? (
									<>
										<span className="shrink-0 text-sm leading-tight text-muted-foreground">
											·
										</span>
										<span className="min-w-0 shrink truncate text-xs leading-snug text-muted-foreground">
											{envLabel}
										</span>
									</>
								) : null}
								<ChevronDown
									className={`pilo-chevron-motion size-4 shrink-0 text-muted-foreground ${
										menuOpen ? "rotate-180" : ""
									}`}
								/>
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent
							sideOffset={6}
							align="center"
							className="scrollbar-none max-h-[min(18rem,40dvh)] min-w-[220px] max-w-[calc(100vw-2rem)] space-y-0.5 overflow-y-auto"
						>
							{visibleProjects.map((proj) => {
								const selected = proj.id === activeProject?.id;
								return (
									<DropdownMenuItem
										key={proj.id}
										onSelect={() => onSelectProject(proj.id)}
										aria-current={selected ? "true" : undefined}
										className={`gap-2.5 ${
											selected ? "bg-hover text-hover-foreground" : ""
										}`}
									>
										<Folder
											className={`size-4 shrink-0 ${
												selected
													? "text-hover-foreground"
													: "text-muted-foreground"
											}`}
										/>
										<span
											className={`min-w-0 flex-1 truncate font-medium ${
												selected ? "text-hover-foreground" : "text-foreground"
											}`}
										>
											{projectDisplayName(proj)}
										</span>
										<span className="shrink-0 text-xs text-muted-foreground">
											{connectionEnvLabel(proj)}
										</span>
									</DropdownMenuItem>
								);
							})}
						</DropdownMenuContent>
					</DropdownMenu>
				) : currentLabel ? (
					<div className="inline-flex min-h-11 items-center text-sm text-muted-foreground">
						{currentLabel}
						{envLabel ? ` · ${envLabel}` : ""}
					</div>
				) : (
					<p className="inline-flex min-h-11 items-center text-sm text-muted-foreground">
						{t("app.addProjectOnDesktop")}
					</p>
				)}
			</div>
		</div>
	);
}
