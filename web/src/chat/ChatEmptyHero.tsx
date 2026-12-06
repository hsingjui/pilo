import type { Project } from "@shared/api/projects-types";
import { ChevronDown, Folder } from "lucide-react";
import { useState } from "react";

import { t } from "../../../app/state/i18n";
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
	const currentLabel = activeProject
		? projectDisplayName(activeProject)
		: projectName;
	const envLabel = activeProject ? connectionEnvLabel(activeProject) : null;

	return (
		<div className="pilo-hero-enter flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
			<PiLogo className="size-16 text-foreground" />
			<h1 className="font-display text-2xl font-semibold tracking-tight text-foreground sm:text-3xl">
				{t("chat.todayPrompt")}
			</h1>

			{projects && projects.length > 0 && onSelectProject ? (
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
						{projects.map((proj) => {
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
	);
}
