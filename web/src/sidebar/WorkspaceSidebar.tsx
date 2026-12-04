import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import {
	Archive,
	ArchiveRestore,
	Globe,
	LogOut,
	Monitor,
	Moon,
	MoreHorizontal,
	Palette,
	Pencil,
	Plus,
	Search,
	Sun,
	Trash2,
	Type,
	X,
} from "lucide-react";
import { useMemo, useState } from "react";

import type { Project } from "@shared/api/projects-types";
import type { SessionIndexEntry } from "@shared/api/sessions-types";
import type { BuiltinThemeFamily } from "@shared/theme-settings-types";

import { appLocale, setAppLocale, t } from "../../../app/shell/i18n";
import {
	isSessionUnread,
	type SessionSelection,
} from "../../../app/state/app-state";
import type { AppStore } from "../../../app/state/app-store";
import { useSignal } from "../reactive/react";
import {
	BUILTIN_THEME_FAMILIES,
	colorSchemePreference,
	cycleColorSchemePreference,
	cycleWebFontScale,
	fontScale,
	setThemeFamily,
	themeFamily,
} from "../remote/theme";

export interface WorkspaceSidebarProps {
	store: AppStore;
	isDesktop: boolean;
	open: boolean;
	onClose: () => void;
	onRenameSession: (projectId: string, session: SessionIndexEntry) => void;
	onDeleteSession: (projectId: string, session: SessionIndexEntry) => void;
	onSignOut?: () => void;
}

function sessionDisplayTitle(session: SessionIndexEntry): string {
	const override = session.titleOverride?.trim();
	if (override) return override;
	const name = session.name?.trim();
	if (name) return name;
	const first = session.firstUserMessagePreview?.trim();
	if (first) return first;
	return t("common.session");
}

function formatRelativeTime(
	isoOrMs: string | number | null | undefined,
): string {
	if (!isoOrMs) return "";
	const ts = typeof isoOrMs === "number" ? isoOrMs : Date.parse(isoOrMs);
	if (!Number.isFinite(ts)) return "";
	const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
	if (diffSec < 60) return `1${t("common.minute")}`;
	const diffMin = Math.floor(diffSec / 60);
	if (diffMin < 60) return `${diffMin}${t("common.minute")}`;
	const diffHr = Math.floor(diffMin / 60);
	if (diffHr < 24) return `${diffHr}${t("common.hour")}`;
	return `${Math.floor(diffHr / 24)}d`;
}

function isSessionSelected(
	selection: SessionSelection | null,
	projectId: string,
	sessionPath: string,
): boolean {
	return (
		selection !== null &&
		selection.projectId === projectId &&
		selection.sessionPath === sessionPath
	);
}

const THEME_LABELS: Record<BuiltinThemeFamily, string> = {
	lody: "Lody",
	claude: "Claude",
	grove: "Grove",
	ocean: "Ocean",
	ember: "Ember",
	iris: "Iris",
};

export function WorkspaceSidebar({
	store,
	isDesktop,
	open,
	onClose,
	onRenameSession,
	onDeleteSession,
	onSignOut,
}: WorkspaceSidebarProps) {
	const state = useSignal(store.state);
	const scheme = useSignal(colorSchemePreference);
	const scale = useSignal(fontScale);
	const family = useSignal(themeFamily);
	const locale = useSignal(appLocale);
	const [query, setQuery] = useState("");
	const [showArchived, setShowArchived] = useState(false);

	const activeSelection = state.navigation.session;
	const projects = state.projects;

	const filteredProjects = useMemo(() => {
		const q = query.trim().toLowerCase();
		return projects.map((project: Project) => {
			const sessions = state.sessionIndexes[project.id]?.sessions ?? [];
			const visible = sessions.filter((s) => {
				if (!showArchived && s.archivedAt) return false;
				if (!q) return true;
				const haystack =
					`${sessionDisplayTitle(s)} ${project.name}`.toLowerCase();
				return haystack.includes(q);
			});
			return { project, sessions: visible };
		});
	}, [projects, state.sessionIndexes, query, showArchived]);

	const handleSelectSession = (projectId: string, sessionPath: string) => {
		store.selectSession(projectId, sessionPath);
		if (!isDesktop) onClose();
	};

	const handleNewSession = (projectId: string) => {
		void store.selectProject(projectId);
		if (!isDesktop) onClose();
	};

	const handleToggleArchive = async (
		projectId: string,
		session: SessionIndexEntry,
	) => {
		if (session.archivedAt) {
			await store.unarchiveSession(projectId, session.sessionPath);
		} else {
			await store.archiveSession(projectId, session.sessionPath);
		}
	};

	const toggleLocale = () => {
		setAppLocale(locale === "zh-CN" ? "en-US" : "zh-CN");
	};

	const SchemeIcon =
		scheme === "dark" ? Moon : scheme === "light" ? Sun : Monitor;

	const sidebarContent = (
		<aside
			className="flex h-full w-full flex-col border-r border-border bg-card text-card-foreground select-none"
			style={{
				paddingTop: "env(safe-area-inset-top, 0px)",
				paddingBottom: "env(safe-area-inset-bottom, 0px)",
			}}
		>
			<div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2.5">
				<div className="flex min-w-0 items-center gap-2">
					<span className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-primary text-xs font-semibold text-primary-foreground">
						P
					</span>
					<span className="truncate text-sm font-semibold tracking-tight">
						Pilo Remote
					</span>
				</div>
				{!isDesktop ? (
					<button
						type="button"
						onClick={onClose}
						aria-label={t("common.close")}
						className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-hover hover:text-foreground"
					>
						<X className="h-4 w-4" />
					</button>
				) : null}
			</div>

			<div className="border-b border-border px-3 py-2">
				<div className="relative">
					<Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
					<input
						type="search"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("common.sessions")}
						className="w-full rounded-lg border border-input bg-background py-1.5 pr-2.5 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
					/>
				</div>
				<div className="mt-2 flex items-center justify-between text-[11px] text-muted-foreground">
					<span>
						{projects.length} {t("common.projects")}
					</span>
					<button
						type="button"
						onClick={() => setShowArchived((v) => !v)}
						className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-hover hover:text-foreground"
					>
						<Archive className="h-3 w-3" />
						<span>
							{showArchived ? t("common.hide") : t("sidebar.archive")}
						</span>
					</button>
				</div>
			</div>

			<div className="flex-1 overflow-y-auto px-2 py-2">
				{filteredProjects.length === 0 ? (
					<div className="px-2 py-8 text-center text-xs text-muted-foreground">
						{t("app.addProjectFirst")}
					</div>
				) : (
					<div className="space-y-4">
						{filteredProjects.map(({ project, sessions }) => (
							<section key={project.id}>
								<div className="mb-1 flex items-center justify-between gap-1 px-1.5">
									<div className="min-w-0">
										<div className="truncate text-xs font-semibold text-foreground">
											{project.name}
										</div>
										{project.metadata.gitBranch ? (
											<div className="truncate text-[10px] text-muted-foreground">
												{project.metadata.gitBranch}
											</div>
										) : null}
									</div>
									<button
										type="button"
										onClick={() => handleNewSession(project.id)}
										title={t("common.add")}
										className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded-md border border-border/80 bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-hover"
									>
										<Plus className="h-3.5 w-3.5" />
										<span>{t("common.add")}</span>
									</button>
								</div>

								<div className="space-y-0.5">
									{sessions.length === 0 ? (
										<div className="px-2 py-1.5 text-[11px] text-muted-foreground">
											{t("common.none")}
										</div>
									) : (
										sessions.map((session) => {
											const selected = isSessionSelected(
												activeSelection,
												project.id,
												session.sessionPath,
											);
											const unread = isSessionUnread(
												state,
												project.id,
												session.sessionPath,
											);
											return (
												<div
													key={session.sessionPath}
													className={`flex items-center gap-1 rounded-lg px-2 py-1.5 transition-colors ${
														selected
															? "bg-primary/12 text-foreground"
															: "text-foreground/85 hover:bg-hover/70"
													}`}
												>
													<button
														type="button"
														onClick={() =>
															handleSelectSession(
																project.id,
																session.sessionPath,
															)
														}
														className="flex min-h-8 min-w-0 flex-1 flex-col text-left"
													>
														<div className="flex items-center gap-1.5">
															{unread ? (
																<span className="h-2 w-2 shrink-0 rounded-full bg-primary" />
															) : null}
															<span
																className={`truncate text-xs ${
																	selected || unread
																		? "font-medium"
																		: "font-normal"
																}`}
															>
																{sessionDisplayTitle(session)}
															</span>
														</div>
														<div className="mt-0.5 flex items-center gap-2 text-[10px] text-muted-foreground">
															<span>
																{formatRelativeTime(
																	session.lastMessageAt ?? session.updatedAt,
																)}
															</span>
															{session.archivedAt ? (
																<span>· {t("sidebar.archive")}</span>
															) : null}
														</div>
													</button>

													<DropdownMenu.Root>
														<DropdownMenu.Trigger asChild>
															<button
																type="button"
																aria-label={t("common.more")}
																className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-hover hover:text-foreground"
															>
																<MoreHorizontal className="h-4 w-4" />
															</button>
														</DropdownMenu.Trigger>
														<DropdownMenu.Portal>
															<DropdownMenu.Content
																sideOffset={4}
																align="end"
																className="z-50 min-w-[152px] rounded-lg border border-border bg-card p-1 text-xs text-card-foreground shadow-lg"
															>
																<DropdownMenu.Item
																	onSelect={() =>
																		onRenameSession(project.id, session)
																	}
																	className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 outline-none hover:bg-hover focus:bg-hover"
																>
																	<Pencil className="h-3.5 w-3.5 text-muted-foreground" />
																	<span>{t("navigation.rename")}</span>
																</DropdownMenu.Item>
																<DropdownMenu.Item
																	onSelect={() =>
																		void handleToggleArchive(
																			project.id,
																			session,
																		)
																	}
																	className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 outline-none hover:bg-hover focus:bg-hover"
																>
																	{session.archivedAt ? (
																		<ArchiveRestore className="h-3.5 w-3.5 text-muted-foreground" />
																	) : (
																		<Archive className="h-3.5 w-3.5 text-muted-foreground" />
																	)}
																	<span>{t("sidebar.archive")}</span>
																</DropdownMenu.Item>
																<DropdownMenu.Separator className="my-1 h-px bg-border" />
																<DropdownMenu.Item
																	onSelect={() =>
																		onDeleteSession(project.id, session)
																	}
																	className="flex cursor-pointer items-center gap-2 rounded-md px-2.5 py-2 text-destructive outline-none hover:bg-destructive/10 focus:bg-destructive/10"
																>
																	<Trash2 className="h-3.5 w-3.5" />
																	<span>{t("navigation.delete")}</span>
																</DropdownMenu.Item>
															</DropdownMenu.Content>
														</DropdownMenu.Portal>
													</DropdownMenu.Root>
												</div>
											);
										})
									)}
								</div>
							</section>
						))}
					</div>
				)}
			</div>

			<div className="border-t border-border px-3 py-2">
				<div className="flex flex-wrap items-center justify-between gap-1.5">
					<div className="flex items-center gap-1">
						<button
							type="button"
							onClick={() => cycleColorSchemePreference()}
							title={scheme}
							className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<SchemeIcon className="h-3.5 w-3.5" />
						</button>

						<DropdownMenu.Root>
							<DropdownMenu.Trigger asChild>
								<button
									type="button"
									title={THEME_LABELS[family]}
									className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
								>
									<Palette className="h-3.5 w-3.5" />
									<span>{THEME_LABELS[family]}</span>
								</button>
							</DropdownMenu.Trigger>
							<DropdownMenu.Portal>
								<DropdownMenu.Content
									side="top"
									align="start"
									sideOffset={6}
									className="z-50 min-w-[136px] rounded-lg border border-border bg-card p-1 text-xs text-card-foreground shadow-lg"
								>
									{BUILTIN_THEME_FAMILIES.map((item) => (
										<DropdownMenu.Item
											key={item}
											onSelect={() => setThemeFamily(item)}
											className={`flex cursor-pointer items-center justify-between rounded-md px-2.5 py-1.5 outline-none hover:bg-hover focus:bg-hover ${
												family === item ? "font-semibold text-primary" : ""
											}`}
										>
											<span>{THEME_LABELS[item]}</span>
											{family === item ? (
												<span className="h-1.5 w-1.5 rounded-full bg-primary" />
											) : null}
										</DropdownMenu.Item>
									))}
								</DropdownMenu.Content>
							</DropdownMenu.Portal>
						</DropdownMenu.Root>

						<button
							type="button"
							onClick={() => cycleWebFontScale()}
							title={scale}
							className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<Type className="h-3.5 w-3.5" />
							<span>
								{scale === "small" ? "S" : scale === "large" ? "L" : "M"}
							</span>
						</button>

						<button
							type="button"
							onClick={toggleLocale}
							title={locale}
							className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<Globe className="h-3.5 w-3.5" />
							<span>{locale === "zh-CN" ? "中" : "EN"}</span>
						</button>
					</div>

					{onSignOut ? (
						<button
							type="button"
							onClick={onSignOut}
							title={t("common.close")}
							className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<LogOut className="h-3.5 w-3.5" />
						</button>
					) : null}
				</div>
			</div>
		</aside>
	);

	if (isDesktop) {
		return <div className="h-full w-72 shrink-0">{sidebarContent}</div>;
	}

	if (!open) return null;

	return (
		<div className="fixed inset-0 z-40 flex">
			<div
				className="fixed inset-0 bg-black/50 backdrop-blur-[1px]"
				onClick={onClose}
			/>
			<div className="relative z-10 h-full w-[82vw] max-w-xs shadow-2xl">
				{sidebarContent}
			</div>
		</div>
	);
}
