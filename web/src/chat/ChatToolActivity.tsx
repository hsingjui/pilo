import type { ToolCallActivity } from "@shared/chat/chat-activity-types";
import {
	countChatTodos,
	isChatTodoTool,
	parseChatTodos,
	type ChatTodoItem,
} from "@shared/chat/chat-todos";
import {
	diffLineStyle,
	fileBasename,
	flattenToolResult,
	formatUnknown,
	isRecord,
	keyedDiffLines,
	resultContent,
	toolEditDiff,
	toolFilePath,
	toolPreview,
	toolResultImageUrl,
} from "@shared/chat/chat-tool-result";
import type { WorkspaceLineRange } from "@shared/project-workspace";
import {
	Ban,
	BookOpen,
	Circle,
	CircleAlert,
	CircleCheck,
	CircleDot,
	CodeXml,
	FileText,
	ListTodo,
	Loader2,
	PencilLine,
	Plug,
	Puzzle,
	Search,
	Terminal,
	Wrench,
} from "lucide-react";
import { useMemo, useRef } from "react";

import { appLocale, t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { Collapsible } from "../ui";
import {
	toolLabel,
	toolSkillName,
} from "../../../app/lib/chat-activity-labels";
import { chatToolExpansionKey, useChatDisclosure } from "./chat-expansion";

const FILE_OPENABLE_TOOLS = new Set([
	"read",
	"view",
	"view_image",
	"write",
	"edit",
]);

function readToolLineRange(
	item: ToolCallActivity,
): WorkspaceLineRange | undefined {
	if (!isRecord(item.args)) return undefined;
	const offset =
		typeof item.args.offset === "number" &&
		Number.isSafeInteger(item.args.offset) &&
		item.args.offset > 1
			? item.args.offset
			: undefined;
	if (!offset) return undefined;
	const limit =
		typeof item.args.limit === "number" &&
		Number.isSafeInteger(item.args.limit) &&
		item.args.limit >= 1
			? item.args.limit
			: 1;
	return { start: offset, end: offset + Math.min(limit, 200) - 1 };
}

export function ToolIcon({
	toolName,
	isSkill = false,
}: {
	toolName: string;
	isSkill?: boolean;
}) {
	const cls = "size-3.5 shrink-0";
	if (isSkill) return <Puzzle className={cls} />;
	if (toolName.startsWith("mcp__")) return <Plug className={cls} />;
	if (isChatTodoTool(toolName)) return <ListTodo className={cls} />;
	switch (toolName.toLowerCase()) {
		case "codemode":
			return <CodeXml className={cls} />;
		case "list_mcp_resources":
		case "read_mcp_resource":
			return <Plug className={cls} />;
		case "bash":
		case "execute":
			return <Terminal className={cls} />;
		case "read":
			return <BookOpen className={cls} />;
		case "write":
			return <FileText className={cls} />;
		case "edit":
			return <PencilLine className={cls} />;
		case "search":
		case "grep":
		case "find":
		case "tool_search":
			return <Search className={cls} />;
		default:
			return <Wrench className={cls} />;
	}
}

export function TodoItemsList({ items }: { items: readonly ChatTodoItem[] }) {
	return (
		<ul className="space-y-1.5 py-1 text-xs">
			{items.map((item) => {
				const done = item.status === "completed" || item.status === "cancelled";
				return (
					<li key={item.id} className="flex items-start gap-2">
						{item.status === "completed" ? (
							<CircleCheck className="mt-0.5 size-3.5 shrink-0 text-status-success" />
						) : item.status === "in_progress" ? (
							<CircleDot className="mt-0.5 size-3.5 shrink-0 text-foreground" />
						) : item.status === "cancelled" ? (
							<Ban className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
						) : (
							<Circle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
						)}
						<span
							className={`min-w-0 flex-1 leading-snug transition-[color,opacity] duration-[var(--dur-1)] ${
								done ? "text-muted-foreground line-through" : "text-foreground"
							}`}
						>
							{item.text}
						</span>
						{item.priority === "high" && !done ? (
							<span className="shrink-0 rounded-full bg-status-danger/15 px-1.5 text-[11px] font-semibold text-status-danger">
								!
							</span>
						) : null}
					</li>
				);
			})}
		</ul>
	);
}

export function ToolDiffView({ diff }: { diff: string }) {
	return (
		<div className="overflow-hidden rounded-(--pilo-radius-sm)">
			<pre className="scrollbar-pro max-h-64 overflow-auto py-1 font-mono text-[length:var(--pilo-code-font-size)] leading-[1.4]">
				{keyedDiffLines(diff).map(({ line, key }) => {
					const style = diffLineStyle(line);
					return (
						<span
							key={key}
							className={`grid min-h-[1.4em] grid-cols-[12px_minmax(0,1fr)] whitespace-pre-wrap [overflow-wrap:anywhere] ${style.className}`}
						>
							<span
								aria-hidden="true"
								className={`select-none text-center ${style.markerClassName}`}
							>
								{style.marker}
							</span>
							<span className="min-w-0">{style.content || " "}</span>
						</span>
					);
				})}
			</pre>
		</div>
	);
}

export function ToolDetailContent({
	item,
	writeContent,
	todos,
	diff,
	preview,
	onPreviewImage,
}: {
	item: ToolCallActivity;
	writeContent: string | null;
	todos: ChatTodoItem[] | null;
	diff: string | null;
	preview: string | null;
	onPreviewImage?: (src: string, alt: string) => void;
}) {
	const argsText = useMemo(() => {
		const hasArgs = item.args !== undefined && item.args !== null;
		return hasArgs && preview === null ? formatUnknown(item.args) : null;
	}, [item.args, preview]);

	const flattened = useMemo(() => {
		if (item.result === undefined || item.result === null) return null;
		const parsed = resultContent(item.result);
		const flat = flattenToolResult(parsed);
		const rawText = flat.needsRawFallback
			? formatUnknown(item.result)
			: flat.text;
		return {
			...flat,
			text: rawText.replace(/^(?:[ \t]*\r?\n)+/, ""),
		};
	}, [item.result]);

	const detailText = useMemo(
		() =>
			[argsText, flattened?.text || null]
				.filter((value): value is string => Boolean(value))
				.join("\n"),
		[argsText, flattened?.text],
	);

	const images = diff ? [] : (flattened?.images ?? []);
	const exitCode = flattened?.exitCode ?? null;
	const wallTimeSeconds = flattened?.wallTimeSeconds ?? null;
	const truncated = flattened?.truncated === true;
	const hasExecutionSummary =
		exitCode !== null || wallTimeSeconds !== null || truncated;

	if (todos) {
		return (
			<div className="w-full pt-0.5 pb-1 font-normal text-muted-foreground">
				<TodoItemsList items={todos} />
			</div>
		);
	}

	if (
		writeContent === null &&
		!diff &&
		!detailText &&
		images.length === 0 &&
		!hasExecutionSummary
	) {
		return null;
	}

	return (
		<div
			data-testid="chat-tool-detail"
			className="w-full pt-0.5 pb-1 font-normal text-muted-foreground"
		>
			{hasExecutionSummary ? (
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1 text-xs tabular-nums">
					{exitCode !== null ? (
						<span className={exitCode !== 0 ? "text-destructive" : undefined}>
							{t("chat.toolExitCode", { code: exitCode })}
						</span>
					) : null}
					{wallTimeSeconds !== null ? (
						<span>
							{t("chat.toolDuration", {
								duration: wallTimeSeconds.toLocaleString(appLocale(), {
									maximumFractionDigits: 2,
								}),
							})}
						</span>
					) : null}
					{truncated ? <span>{t("chat.toolOutputTruncated")}</span> : null}
				</div>
			) : null}
			{writeContent !== null ? (
				<pre className="scrollbar-pro max-h-56 overflow-auto py-0.5 pr-1 font-mono text-[length:var(--pilo-code-font-size)] leading-[1.4] whitespace-pre-wrap [overflow-wrap:anywhere]">
					<code>{writeContent}</code>
				</pre>
			) : null}
			{diff ? (
				<ToolDiffView diff={diff} />
			) : detailText ? (
				<pre className="scrollbar-pro max-h-56 overflow-auto py-0.5 pr-1 font-mono text-[length:var(--pilo-code-font-size)] leading-[1.4] whitespace-pre-wrap [overflow-wrap:anywhere]">
					{detailText}
				</pre>
			) : null}
			{images.map((image) => {
				const url = toolResultImageUrl(image);
				const name = t("chat.toolResultImage");
				return (
					<button
						key={image.key}
						type="button"
						aria-label={t("chat.viewImage", { name })}
						onClick={() => onPreviewImage?.(url, name)}
						className="mt-1 block max-w-full cursor-zoom-in rounded-(--pilo-radius-md) focus-visible:outline-2 focus-visible:outline-ring"
					>
						<img
							src={url}
							alt={name}
							className="max-h-80 max-w-full rounded-(--pilo-radius-md) object-contain outline-1 outline-black/10 dark:outline-white/10"
						/>
					</button>
				);
			})}
		</div>
	);
}

export function ToolCallRow({
	messageId,
	item,
	onPreviewImage,
	onOpenFile,
}: {
	messageId: string;
	item: ToolCallActivity;
	onPreviewImage?: (src: string, alt: string) => void;
	onOpenFile?: (path: string, lineRange?: WorkspaceLineRange) => void;
}) {
	const { expansion, onDisclosure, onDisclosureSettled } = useChatDisclosure();
	const collapsibleRef = useRef<HTMLDivElement | null>(null);
	const expansionKey = chatToolExpansionKey(messageId, item.id);
	useSignal(expansion.version);
	const expanded = expansion.isOpen(expansionKey, false);
	const running = item.status === "running";
	const failed = item.isError === true;
	const preview = useMemo(() => toolPreview(item), [item]);
	const filePath = useMemo(() => toolFilePath(item), [item]);
	const skillName = useMemo(
		() => toolSkillName(item, filePath),
		[item, filePath],
	);
	const canOpenFileChip = Boolean(
		onOpenFile &&
		filePath &&
		!skillName &&
		FILE_OPENABLE_TOOLS.has(item.toolName.toLowerCase()),
	);
	const fileLineRange = useMemo(
		() =>
			item.toolName.toLowerCase() === "read"
				? readToolLineRange(item)
				: undefined,
		[item],
	);
	const diff = useMemo(
		() =>
			item.toolName.toLowerCase() === "edit" && !item.isError
				? toolEditDiff(item.result)
				: null,
		[item.toolName, item.isError, item.result],
	);
	const writeContent = useMemo(
		() =>
			item.toolName.toLowerCase() === "write" &&
			isRecord(item.args) &&
			typeof item.args.content === "string"
				? item.args.content
				: null,
		[item.toolName, item.args],
	);
	const todos = useMemo(
		() =>
			!item.isError && isChatTodoTool(item.toolName)
				? parseChatTodos(item.args, item.result)
				: null,
		[item.isError, item.toolName, item.args, item.result],
	);

	const label = skillName ? t("chat.skill") : toolLabel(item.toolName);
	const previewLabel = useMemo(() => {
		if (todos) {
			return t("chat.todoProgress", {
				done: countChatTodos(todos).completed,
				total: todos.length,
			});
		}
		return skillName ?? (filePath ? fileBasename(filePath) : preview);
	}, [todos, skillName, filePath, preview]);

	const hasDetails =
		todos !== null ||
		writeContent !== null ||
		(item.args !== undefined && item.args !== null && preview === null) ||
		(item.result !== undefined && item.result !== null);

	return (
		<div className="w-full min-w-0">
			<button
				type="button"
				disabled={!hasDetails}
				aria-expanded={hasDetails ? expanded : undefined}
				onClick={(event) => {
					if (!hasDetails) return;
					const next = !expanded;
					expansion.setOpen(expansionKey, next);
					onDisclosure(next, {
						anchorEl: event.currentTarget,
						collapsibleEl: collapsibleRef.current,
					});
				}}
				className={`-mx-1 flex min-h-6 w-[calc(100%+0.5rem)] items-center gap-1.5 rounded-(--pilo-radius-md) px-1 py-0.5 text-left text-[length:var(--pilo-reading-font-size)] leading-snug transition-colors duration-[var(--dur-1)] ${
					hasDetails
						? failed
							? "cursor-pointer hover:bg-hover"
							: "cursor-pointer hover:bg-hover hover:text-foreground"
						: "cursor-default"
				} ${expanded ? (failed ? "bg-hover" : "bg-hover text-foreground") : ""} ${
					failed ? "text-destructive" : "text-muted-foreground"
				}`}
			>
				<ToolIcon toolName={item.toolName} isSkill={skillName !== null} />
				<span
					className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden font-medium"
					title={filePath ?? preview ?? undefined}
				>
					<span className="shrink-0">{label}</span>
					{canOpenFileChip && filePath && previewLabel ? (
						<span
							role="link"
							tabIndex={0}
							title={filePath}
							onClick={(event) => {
								event.stopPropagation();
								onOpenFile?.(filePath, fileLineRange);
							}}
							onKeyDown={(event) => {
								if (event.key === "Enter" || event.key === " ") {
									event.preventDefault();
									event.stopPropagation();
									onOpenFile?.(filePath, fileLineRange);
								}
							}}
							className="min-w-0 truncate rounded-sm bg-muted/60 px-1.5 py-0.5 font-mono text-[length:var(--pilo-code-font-size)] font-normal text-foreground/85 transition-colors hover:bg-muted hover:text-primary"
						>
							{previewLabel}
						</span>
					) : previewLabel ? (
						<span className="min-w-0 truncate font-mono text-[length:var(--pilo-code-font-size)] font-normal text-muted-foreground">
							{previewLabel}
						</span>
					) : null}
				</span>
				{failed ? (
					<CircleAlert className="size-3.5 shrink-0 text-destructive" />
				) : running ? (
					<Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
				) : null}
			</button>

			<Collapsible
				open={expanded && hasDetails}
				panelRef={collapsibleRef}
				contentKey={item.id}
				onClosed={onDisclosureSettled}
			>
				<ToolDetailContent
					item={item}
					writeContent={writeContent}
					todos={todos}
					diff={diff}
					preview={preview}
					onPreviewImage={onPreviewImage}
				/>
			</Collapsible>
		</div>
	);
}
