import {
	Folder,
	MessageSquareText,
	MessagesSquare,
	SquarePen,
} from "lucide-react";

import { t } from "../../../app/state/i18n";
import type { PaletteRow } from "./use-command-palette-search";

export function CommandPaletteRow({
	row,
	index,
	isActive,
	narrow,
	touch,
	onHover,
	onSelect,
}: {
	row: PaletteRow;
	index: number;
	isActive: boolean;
	narrow: boolean;
	touch: boolean;
	onHover: (index: number) => void;
	onSelect: (row: PaletteRow) => void;
}) {
	const inlineMeta = row.kind === "action" || row.kind === "project";
	const stackInlineMeta = narrow && inlineMeta && Boolean(row.meta);
	const secondaryLine =
		row.kind === "session"
			? row.detail
			: stackInlineMeta
				? row.meta
				: undefined;
	const showInlineMeta = Boolean(row.meta) && !stackInlineMeta;
	const hasTwoLines = Boolean(secondaryLine || row.kind === "content");
	const Icon =
		row.kind === "action"
			? SquarePen
			: row.kind === "project"
				? Folder
				: row.kind === "session"
					? MessagesSquare
					: MessageSquareText;

	return (
		<button
			type="button"
			data-palette-index={index}
			onMouseEnter={() => onHover(index)}
			onClick={() => onSelect(row)}
			className={`mb-0.5 flex w-full cursor-pointer flex-col items-stretch justify-center rounded-(--pilo-radius-md) px-2.5 text-left text-sm leading-tight text-foreground outline-none transition-colors ${
				touch ? "min-h-11 py-2.5" : "py-2"
			} ${
				isActive
					? "bg-hover text-hover-foreground"
					: "hover:bg-hover hover:text-hover-foreground"
			}`}
		>
			<div
				className={`flex w-full gap-2.5 ${
					hasTwoLines ? "items-start" : "items-center"
				}`}
			>
				<div
					className={`flex shrink-0 items-center justify-center ${
						hasTwoLines ? "mt-0.5" : ""
					}`}
				>
					<Icon className="size-4 text-muted-foreground" />
				</div>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
					<div className="flex items-center gap-2">
						<span
							className={`truncate font-medium text-foreground ${
								showInlineMeta && inlineMeta
									? "max-w-[48%] shrink-0"
									: "min-w-0 flex-1"
							}`}
						>
							{row.label}
						</span>
						{row.kind === "session" && row.running ? (
							<span className="size-1.5 shrink-0 rounded-full bg-status-success" />
						) : null}
						{(row.kind === "session" || row.kind === "content") &&
						row.archived ? (
							<span className="shrink-0 rounded-sm bg-muted/80 px-1.5 py-0.5 text-2xs leading-3 font-medium text-muted-foreground">
								{t("sidebar.archived")}
							</span>
						) : null}
						{row.kind === "content" ? (
							<span className="shrink-0 rounded-sm bg-muted/80 px-1.5 py-0.5 text-2xs leading-3 font-medium text-muted-foreground">
								{row.role === "user"
									? t("commandPalette.user")
									: t("common.agent")}
							</span>
						) : null}
						{showInlineMeta ? (
							<span
								className={`truncate text-xs text-muted-foreground ${
									inlineMeta ? "min-w-0 flex-1" : "max-w-[36%] shrink-0"
								}`}
							>
								{row.meta}
							</span>
						) : null}
					</div>
					{secondaryLine ? (
						<span className="truncate text-2xs leading-4 text-muted-foreground">
							{secondaryLine}
						</span>
					) : null}
					{row.kind === "content" ? (
						<span className="line-clamp-2 text-2xs leading-[1.45] text-muted-foreground">
							{row.snippet}
						</span>
					) : null}
				</div>
			</div>
		</button>
	);
}

export function KeyHint({ keys, label }: { keys: string; label: string }) {
	return (
		<span className="inline-flex items-center gap-1.5">
			<kbd className="inline-flex h-[19px] min-w-[19px] shrink-0 items-center justify-center rounded-[4px] border border-border/80 bg-background/80 px-1.5 font-sans text-2xs leading-3 font-medium text-muted-foreground">
				{keys}
			</kbd>
			<span className="text-2xs text-muted-foreground">{label}</span>
		</span>
	);
}
