import type { HostClient } from "@shared/api/host-client";
import { Loader2, Search, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { t } from "../../../app/shell/i18n";
import type { AppStore } from "../../../app/state/app-store";
import { Dialog, DialogContent, DialogTitle } from "../ui";
import { CommandPaletteRow, KeyHint } from "./CommandPaletteRow";
import {
	type PaletteRow,
	useCommandPaletteSearch,
} from "./use-command-palette-search";

export interface CommandPaletteProps {
	open: boolean;
	touch?: boolean;
	store: AppStore;
	searchSessions?: Pick<HostClient, "searchSessions">;
	onClose: () => void;
}

export function CommandPalette({
	open,
	touch = false,
	store,
	searchSessions,
	onClose,
}: CommandPaletteProps) {
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const [narrow, setNarrow] = useState(() =>
		typeof window !== "undefined" ? window.innerWidth < 520 : false,
	);
	const inputRef = useRef<HTMLInputElement | null>(null);
	const listRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const onResize = () => setNarrow(window.innerWidth < 520);
		window.addEventListener("resize", onResize);
		return () => window.removeEventListener("resize", onResize);
	}, []);

	// Reset query & lazily trigger missing session indexes when opening.
	useEffect(() => {
		if (!open) return;
		setQuery("");
		setActiveIndex(0);
		const { projects, sessionIndexes } = store.state();
		for (const project of projects) {
			const status = sessionIndexes[project.id]?.status;
			if (status === undefined || status === "failed") {
				void store.loadSessions(project.id);
			}
		}
		requestAnimationFrame(() => inputRef.current?.focus());
	}, [open, store]);

	const { normalized, rows, grouped, searching } = useCommandPaletteSearch({
		open,
		query,
		store,
		searchSessions,
	});

	useEffect(() => {
		setActiveIndex(0);
	}, [normalized, rows.length]);

	const selectRow = (row: PaletteRow) => {
		if (row.kind === "action" || row.kind === "project") {
			void store.selectProject(row.projectId, {
				focusComposer: row.kind === "action",
			});
		} else {
			store.selectSession(row.projectId, row.sessionPath);
		}
		onClose();
	};

	const scrollRowIntoView = (idx: number) => {
		const target = listRef.current?.querySelector<HTMLElement>(
			`[data-palette-index="${idx}"]`,
		);
		target?.scrollIntoView({ block: "nearest" });
	};

	const handleKeyDown = (event: React.KeyboardEvent) => {
		if (rows.length === 0) return;
		if (event.key === "ArrowDown") {
			event.preventDefault();
			const next = (activeIndex + 1) % rows.length;
			setActiveIndex(next);
			scrollRowIntoView(next);
		} else if (event.key === "ArrowUp") {
			event.preventDefault();
			const next = (activeIndex - 1 + rows.length) % rows.length;
			setActiveIndex(next);
			scrollRowIntoView(next);
		} else if (event.key === "Enter") {
			const selected = rows[activeIndex];
			if (selected) {
				event.preventDefault();
				selectRow(selected);
			}
		}
	};

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogContent
				unstyled
				overlayClassName="bg-black/30"
				aria-describedby={undefined}
				onKeyDown={handleKeyDown}
				className="pilo-palette-content-motion fixed top-[12dvh] left-1/2 z-[var(--z-dialog)] flex h-[min(560px,72dvh)] w-[min(640px,calc(100vw-3rem))] -translate-x-1/2 flex-col overflow-hidden rounded-(--pilo-radius-xl) border border-border bg-popover font-sans text-popover-foreground shadow-popover outline-none"
			>
				<DialogTitle className="sr-only">
					{t("commandPalette.title")}
				</DialogTitle>

				{/* Search bar */}
				<div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-border/80 px-3.5">
					<Search className="size-4 shrink-0 text-muted-foreground" />
					<input
						ref={inputRef}
						type="search"
						data-mobile-search-input=""
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("commandPalette.placeholder")}
						aria-label={t("commandPalette.placeholder")}
						className="h-full min-w-0 flex-1 bg-transparent text-sm leading-5 text-foreground outline-none placeholder:text-muted-foreground"
					/>
					{searching ? (
						<Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
					) : query ? (
						<button
							type="button"
							onClick={() => {
								setQuery("");
								inputRef.current?.focus();
							}}
							aria-label={t("common.close")}
							className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-hover hover:text-foreground"
						>
							<X className="size-3.5" />
						</button>
					) : null}
				</div>

				{/* Results */}
				<div
					ref={listRef}
					className="scrollbar-pro mx-2 mt-0.5 mb-2 min-h-0 flex-1 overflow-y-auto"
				>
					{rows.length === 0 ? (
						<div className="flex flex-col items-center gap-2 py-8">
							<Search className="size-4 text-muted-foreground" />
							<span className="text-xs text-muted-foreground">
								{t("commandPalette.noResults")}
							</span>
						</div>
					) : (
						grouped.map((group) => (
							<div key={group.title}>
								<div className="px-2.5 pt-2.5 pb-1 text-2xs leading-4 font-medium text-muted-foreground">
									{group.title}
								</div>
								{group.items.map(({ row, idx }) => (
									<CommandPaletteRow
										key={row.id}
										row={row}
										index={idx}
										isActive={idx === activeIndex}
										narrow={narrow}
										touch={touch}
										onHover={setActiveIndex}
										onSelect={selectRow}
									/>
								))}
							</div>
						))
					)}
				</div>

				{/* Footer hints / searching indicator */}
				{!touch || searching ? (
					<div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/80 bg-muted/35 px-3.5 py-2">
						{searching ? (
							<div className="flex items-center gap-1.5">
								<Loader2 className="size-3 animate-spin text-muted-foreground" />
								<span className="text-2xs text-muted-foreground">
									{t("commandPalette.searchingHistory")}
								</span>
							</div>
						) : (
							<div className="flex items-center gap-3.5">
								<KeyHint keys="↑↓" label={t("commandPalette.toggle")} />
								<KeyHint keys="↵" label={t("commandPalette.select")} />
							</div>
						)}
						{!touch ? (
							<KeyHint keys="esc" label={t("commandPalette.close")} />
						) : null}
					</div>
				) : null}
			</DialogContent>
		</Dialog>
	);
}
