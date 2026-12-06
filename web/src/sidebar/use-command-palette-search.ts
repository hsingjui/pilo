import type { HostClient } from "@shared/api/host-client";
import type { SessionSearchMatch } from "@shared/api/sessions-types";
import { displayProjectPath } from "@shared/project-path";
import type { SidebarSession } from "@shared/sidebar/sidebar-types";
import { useEffect, useMemo, useRef, useState } from "react";

import { t } from "../../../app/state/i18n";
import { sidebarSessions } from "../../../app/state/sidebar-projects";
import { activeProject } from "../../../app/state/app-state";
import type { AppStore } from "../../../app/state/app-store";
import { useSignal } from "../reactive/react";
import { projectDisplayName } from "../workspace/project-labels";

type ContentResult = SessionSearchMatch & {
	projectId: string;
	title: string;
};

export type PaletteRow =
	| {
			id: string;
			group: string;
			kind: "action";
			label: string;
			meta?: string;
			projectId: string;
	  }
	| {
			id: string;
			group: string;
			kind: "project";
			label: string;
			meta: string;
			projectId: string;
	  }
	| {
			id: string;
			group: string;
			kind: "session";
			label: string;
			meta: string;
			detail?: string;
			running: boolean;
			archived: boolean;
			projectId: string;
			sessionPath: string;
	  }
	| {
			id: string;
			group: string;
			kind: "content";
			label: string;
			meta?: string;
			snippet: string;
			role: "user" | "assistant";
			archived: boolean;
			projectId: string;
			sessionPath: string;
	  };

export interface PaletteGroup {
	title: string;
	items: { row: PaletteRow; idx: number }[];
}

const SEARCH_DEBOUNCE_MS = 220;
const SESSION_LIMIT = 18;
const PROJECT_LIMIT = 8;
const MAX_FILTERED_SESSIONS = 80;
const CONTENT_PROJECT_LIMIT = 12;
const CONTENT_LIMIT = 30;

export function useCommandPaletteSearch({
	open,
	query,
	store,
	searchSessions,
}: {
	open: boolean;
	query: string;
	store: AppStore;
	searchSessions?: Pick<HostClient, "searchSessions">;
}): {
	normalized: string;
	rows: PaletteRow[];
	grouped: PaletteGroup[];
	searching: boolean;
} {
	const state = useSignal(store.state);
	const [content, setContent] = useState<ContentResult[]>([]);
	const [searching, setSearching] = useState(false);
	const requestSeqRef = useRef(0);
	const queueRef = useRef<Promise<void>>(Promise.resolve());

	useEffect(() => {
		if (!open) return;
		setContent([]);
		setSearching(false);
		requestSeqRef.current += 1;
	}, [open]);

	const projectById = useMemo(
		() => new Map(state.projects.map((p) => [p.id, p])),
		[state.projects],
	);

	const indexedProjects = useMemo(
		() =>
			state.projects.map((project) => {
				const displayName = projectDisplayName(project);
				const displayPath = displayProjectPath(project.path);
				return {
					project,
					displayName,
					displayPath,
					haystack:
						`${displayName}\n${project.name}\n${project.path}\n${displayPath}`.toLowerCase(),
				};
			}),
		[state.projects],
	);

	const sessionCatalog = useMemo(() => {
		const list: { session: SidebarSession; haystack: string }[] = [];
		const all = state.projects
			.flatMap((project) =>
				sidebarSessions(state, project.id, t("app.newChat"), "all").filter(
					(session) => session.sessionPath !== "",
				),
			)
			.sort(
				(a, b) => b.latestMessageAt.getTime() - a.latestMessageAt.getTime(),
			);
		for (const session of all) {
			const proj = projectById.get(session.projectId);
			const projLabel = proj ? projectDisplayName(proj) : "";
			list.push({
				session,
				haystack:
					`${session.title}\n${session.preview ?? ""}\n${session.sessionPath}\n${projLabel}\n${proj?.name ?? ""}\n${session.archivedAt != null ? t("sidebar.archived") : ""}`.toLowerCase(),
			});
		}
		return list;
	}, [state, projectById]);

	const normalized = query.trim().toLowerCase();

	// Debounced serial message-content search across projects.
	useEffect(() => {
		if (!open) return;
		const value = query.trim();
		const ticket = ++requestSeqRef.current;
		if (value.length < 2 || !searchSessions) {
			setContent([]);
			setSearching(false);
			return;
		}
		setSearching(true);
		const timer = setTimeout(() => {
			queueRef.current = queueRef.current.then(async () => {
				if (ticket !== requestSeqRef.current) return;
				const currentState = store.state();
				const titles = new Map<string, string>();
				for (const project of currentState.projects) {
					for (const session of sidebarSessions(
						currentState,
						project.id,
						t("app.newChat"),
						"all",
					)) {
						if (session.sessionPath) {
							titles.set(
								`${session.projectId}\0${session.sessionPath}`,
								session.title,
							);
						}
					}
				}
				const next: ContentResult[] = [];
				for (const project of currentState.projects) {
					if (ticket !== requestSeqRef.current) return;
					try {
						// oxlint-disable-next-line no-await-in-loop -- serial on purpose to bound load.
						const matches = await searchSessions.searchSessions(
							project.id,
							value,
							CONTENT_PROJECT_LIMIT,
						);
						for (const match of matches) {
							next.push({
								...match,
								projectId: project.id,
								title:
									titles.get(`${project.id}\0${match.sessionPath}`) ??
									t("commandPalette.sessionFallback"),
							});
						}
					} catch {
						// Keep matches from other projects that succeeded.
					}
					if (next.length >= CONTENT_LIMIT) break;
				}
				if (ticket !== requestSeqRef.current) return;
				setContent(next.slice(0, CONTENT_LIMIT));
				setSearching(false);
			});
		}, SEARCH_DEBOUNCE_MS);
		return () => clearTimeout(timer);
	}, [open, query, searchSessions, store]);

	const rows = useMemo<PaletteRow[]>(() => {
		const list: PaletteRow[] = [];
		const currentProj = activeProject(state);
		if (currentProj) {
			const actionLabel = t("app.newChat");
			const keywords = ["new", "chat", "session", "新建", "对话", "会话"];
			if (
				!normalized ||
				actionLabel.toLocaleLowerCase().includes(normalized) ||
				keywords.some((kw) => kw.includes(normalized))
			) {
				list.push({
					id: "action:new-session",
					group: t("commandPalette.actionGroup"),
					kind: "action",
					label: actionLabel,
					meta: projectDisplayName(currentProj),
					projectId: currentProj.id,
				});
			}
		}

		const matchedProjects = normalized
			? indexedProjects.filter((entry) => entry.haystack.includes(normalized))
			: indexedProjects.slice(0, PROJECT_LIMIT);
		for (const entry of matchedProjects) {
			list.push({
				id: `project:${entry.project.id}`,
				group: t("commandPalette.projectGroup"),
				kind: "project",
				label: entry.displayName,
				meta: entry.displayPath,
				projectId: entry.project.id,
			});
		}

		const sessionGroup = normalized
			? t("commandPalette.sessionGroup")
			: t("commandPalette.recentSessions");
		const matchedSessions: SidebarSession[] = [];
		if (!normalized) {
			for (const entry of sessionCatalog.slice(0, SESSION_LIMIT)) {
				matchedSessions.push(entry.session);
			}
		} else {
			for (const entry of sessionCatalog) {
				if (entry.haystack.includes(normalized)) {
					matchedSessions.push(entry.session);
					if (matchedSessions.length >= MAX_FILTERED_SESSIONS) break;
				}
			}
		}
		for (const session of matchedSessions) {
			const proj = projectById.get(session.projectId);
			list.push({
				id: `session:${session.projectId}:${session.sessionPath}`,
				group: sessionGroup,
				kind: "session",
				label: session.title,
				meta: proj
					? projectDisplayName(proj)
					: t("commandPalette.projectFallback"),
				detail: session.preview || undefined,
				running: Boolean(session.active),
				archived: session.archivedAt != null,
				projectId: session.projectId,
				sessionPath: session.sessionPath,
			});
		}

		content.forEach((match, index) => {
			const proj = projectById.get(match.projectId);
			const entry = state.sessionIndexes[match.projectId]?.sessions.find(
				(s) => s.sessionPath === match.sessionPath,
			);
			list.push({
				id: `content:${index}`,
				group: t("commandPalette.messageGroup"),
				kind: "content",
				label: match.title,
				meta: proj ? projectDisplayName(proj) : undefined,
				snippet: match.snippet,
				role: match.role,
				archived: entry?.archivedAt != null,
				projectId: match.projectId,
				sessionPath: match.sessionPath,
			});
		});

		return list;
	}, [
		state,
		normalized,
		indexedProjects,
		sessionCatalog,
		projectById,
		content,
	]);

	const grouped = useMemo(() => {
		const groups: PaletteGroup[] = [];
		let current: PaletteGroup | null = null;
		rows.forEach((row, idx) => {
			if (!current || current.title !== row.group) {
				current = { title: row.group, items: [] };
				groups.push(current);
			}
			current.items.push({ row, idx });
		});
		return groups;
	}, [rows]);

	return { normalized, rows, grouped, searching };
}
