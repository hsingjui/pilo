import { compactMiddlePath } from "@shared/project-path";
import {
	Archive,
	ArchiveRestore,
	Copy,
	MoreHorizontal,
	Pencil,
	Trash2,
} from "lucide-react";

import { t } from "../../../app/shell/i18n";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "../ui";

export interface SessionHeaderMenuProps {
	triggerClassName: string;
	sessionId: string | null;
	sessionPath: string | null;
	archived: boolean;
	canManageSession: boolean;
	isBusy: boolean;
	defaultOpen?: boolean;
	onCopyText: (text: string) => void;
	onRename: () => void;
	onToggleArchive: () => void;
	onDelete: () => void;
}

export function SessionHeaderMenu({
	triggerClassName,
	sessionId,
	sessionPath,
	archived,
	canManageSession,
	isBusy,
	defaultOpen,
	onCopyText,
	onRename,
	onToggleArchive,
	onDelete,
}: SessionHeaderMenuProps) {
	return (
		<DropdownMenu defaultOpen={defaultOpen}>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					aria-label={t("chat.sessionMenu")}
					title={t("chat.sessionMenu")}
					className={triggerClassName}
				>
					<MoreHorizontal className="size-4" />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				sideOffset={6}
				align="end"
				className="flex w-72 max-w-[calc(100vw-1rem)] flex-col gap-0.5"
			>
				{sessionId ? (
					<DropdownMenuItem
						onSelect={() => onCopyText(sessionId)}
						className="group flex-col items-stretch justify-center gap-0.5 px-2.5 py-2 transition-colors"
					>
						<span className="flex items-center justify-between gap-2">
							<span className="text-xs font-medium leading-tight text-muted-foreground">
								{t("chat.sessionId")}
							</span>
							<Copy className="size-3.5 shrink-0 text-muted-foreground/65 transition-colors group-hover:text-foreground group-focus:text-foreground" />
						</span>
						<span className="min-w-0 truncate font-mono text-xs leading-tight text-foreground/85">
							{sessionId}
						</span>
					</DropdownMenuItem>
				) : null}

				<DropdownMenuItem
					disabled={!sessionPath}
					onSelect={() => {
						if (sessionPath) onCopyText(sessionPath);
					}}
					className="group flex-col items-stretch justify-center gap-0.5 px-2.5 py-2 transition-colors"
				>
					<span className="flex items-center justify-between gap-2">
						<span className="text-xs font-medium leading-tight text-muted-foreground">
							{t("chat.sessionFilePath")}
						</span>
						<Copy className="size-3.5 shrink-0 text-muted-foreground/65 transition-colors group-hover:text-foreground group-focus:text-foreground" />
					</span>
					<span
						className={`min-w-0 truncate text-xs leading-tight ${
							sessionPath
								? "font-mono text-foreground/85"
								: "text-muted-foreground"
						}`}
					>
						{sessionPath
							? compactMiddlePath(sessionPath, 34)
							: t("chat.sessionPathUnavailable")}
					</span>
				</DropdownMenuItem>

				{canManageSession ? (
					<>
						<DropdownMenuSeparator className="pilo-menu-separator" />
						<DropdownMenuItem
							onSelect={onRename}
							className="gap-2.5 px-2.5 text-foreground transition-colors"
						>
							<Pencil className="size-3.5 shrink-0 text-muted-foreground" />
							<span className="min-w-0 truncate font-medium">
								{t("chat.renameSession")}
							</span>
						</DropdownMenuItem>

						<DropdownMenuItem
							disabled={!archived && isBusy}
							onSelect={onToggleArchive}
							className="gap-2.5 px-2.5 text-foreground transition-colors"
						>
							{archived ? (
								<ArchiveRestore className="size-3.5 shrink-0 text-muted-foreground" />
							) : (
								<Archive className="size-3.5 shrink-0 text-muted-foreground" />
							)}
							<span className="min-w-0 truncate font-medium">
								{archived
									? t("sidebar.unarchive")
									: isBusy
										? t("sidebar.archiveRunning")
										: t("sidebar.archive")}
							</span>
						</DropdownMenuItem>

						<DropdownMenuSeparator className="pilo-menu-separator" />

						<DropdownMenuItem
							variant="destructive"
							onSelect={onDelete}
							className="gap-2.5 px-2.5 transition-colors"
						>
							<Trash2 className="size-3.5 shrink-0" />
							<span className="min-w-0 truncate font-medium">
								{t("chat.deleteSession")}
							</span>
						</DropdownMenuItem>
					</>
				) : null}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
