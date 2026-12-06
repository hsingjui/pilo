import type { Project } from "@shared/api/projects-types";
import { projectMarkdownImageScope } from "@shared/chat/chat-markdown-images";
import type { ChatFileLink } from "@shared/chat/chat-markdown-links";
import { fileBasename } from "@shared/chat/chat-tool-result";
import type {
	WorkspaceFile,
	WorkspaceLineRange,
} from "@shared/project-workspace";
import {
	ArrowLeft,
	Check,
	Code2,
	Copy,
	Eye,
	FileText,
	MoreHorizontal,
	RotateCcw,
	WrapText,
} from "lucide-react";
import {
	type CSSProperties,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";

import { t } from "../../../app/state/i18n";
import type { ActiveWorkspaceFile } from "../../../app/state/workspace-store";
import {
	type MarkdownImagePreview,
	MarkdownMediaContext,
	MarkdownText,
} from "../chat/MarkdownText";
import {
	highlightCodeWithShiki,
	renderMermaidSvg,
} from "../chat/markdown-plugins";
import { useSignal } from "../reactive/react";
import { resolvedDarkMode } from "../remote/theme";
import type { WebAppToasts } from "../shell/toasts";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	useCopyFeedback,
} from "../ui";
import { FileTypeIcon } from "./FileTypeIcon";
import {
	formatJsonPreview,
	hasRichPreviewMode,
	parseDelimitedTable,
	shikiLanguageForPath,
	type WebFilePreviewKind,
	webFilePreviewKind,
} from "./file-preview-types";
import { usePinchFontZoom } from "./use-pinch-font-zoom";

const MAX_HIGHLIGHT_CHARS = 180_000;
const MAX_HIGHLIGHT_LINES = 3_000;
const MAX_TABLE_ROWS = 1_000;

export interface FilePreviewPanelProps {
	active: ActiveWorkspaceFile;
	project: Project | null;
	headerBtnClass: string;
	onClose: () => void;
	toasts?: WebAppToasts;
	readProjectImage?: (projectId: string, path: string) => Promise<Uint8Array>;
	onFileLink?: (link: ChatFileLink) => void;
	onImagePress?: (image: MarkdownImagePreview) => void;
}

function CodeContentView({
	content,
	filePath,
	languageOverride,
	lineRange,
	navigationToken,
	wrapLines,
	scrollRef,
}: {
	content: string;
	filePath: string;
	languageOverride?: string;
	lineRange?: WorkspaceLineRange;
	navigationToken: number;
	wrapLines: boolean;
	scrollRef: (node: HTMLDivElement | null) => void;
}) {
	const dark = useSignal(resolvedDarkMode);
	const lines = useMemo(() => content.split(/\r\n|\r|\n/), [content]);
	const language = useMemo(
		() => languageOverride ?? shikiLanguageForPath(filePath),
		[filePath, languageOverride],
	);
	const [highlightedLines, setHighlightedLines] = useState<string[] | null>(
		null,
	);
	const targetLineRef = useRef<HTMLDivElement | null>(null);

	useEffect(() => {
		if (
			language === "text" ||
			content.length > MAX_HIGHLIGHT_CHARS ||
			lines.length > MAX_HIGHLIGHT_LINES
		) {
			setHighlightedLines(null);
			return;
		}
		let cancelled = false;
		void highlightCodeWithShiki(content, language, dark).then((res) => {
			if (cancelled) return;
			if (!res?.html) {
				setHighlightedLines(null);
				return;
			}
			const parser = new DOMParser();
			const doc = parser.parseFromString(res.html, "text/html");
			const lineEls = doc.querySelectorAll("code > .line");
			if (lineEls.length > 0) {
				setHighlightedLines(Array.from(lineEls, (el) => el.innerHTML));
			} else {
				setHighlightedLines(null);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [content, language, dark, lines.length]);

	useEffect(() => {
		if (!lineRange) return;
		const frame = requestAnimationFrame(() => {
			targetLineRef.current?.scrollIntoView({ block: "center" });
		});
		return () => cancelAnimationFrame(frame);
	}, [lineRange, navigationToken, filePath]);

	const startLine = lineRange?.start;
	const endLine = lineRange?.end;
	const gutterDigits = Math.max(2, String(lines.length).length);
	const gutterStyle = useMemo<CSSProperties>(
		() => ({ minWidth: `${gutterDigits + 1.75}ch` }),
		[gutterDigits],
	);

	return (
		<div
			ref={scrollRef}
			data-testid="file-preview-code"
			className="scrollbar-pro h-full overflow-auto overscroll-contain bg-background text-foreground"
			style={{ touchAction: "pan-x pan-y" }}
		>
			<div
				className={`py-3 font-mono leading-[1.6] [&_span]:!bg-transparent ${
					wrapLines ? "w-full" : "min-w-max"
				}`}
				style={{
					fontSize: "var(--pilo-preview-font-size, var(--pilo-code-font-size))",
				}}
			>
				{lines.map((line, index) => {
					const lineNumber = index + 1;
					const highlighted =
						startLine !== undefined &&
						endLine !== undefined &&
						lineNumber >= startLine &&
						lineNumber <= endLine;
					const isFirstTarget = lineNumber === startLine;
					const html = highlightedLines?.[index];
					return (
						<div
							key={lineNumber}
							ref={isFirstTarget ? targetLineRef : undefined}
							className={`flex pr-4 ${
								highlighted ? "bg-primary/10 dark:bg-primary/15" : ""
							}`}
						>
							<span
								style={
									highlighted
										? {
												...gutterStyle,
												backgroundColor:
													"color-mix(in srgb, hsl(var(--primary)) 10%, hsl(var(--background)))",
											}
										: gutterStyle
								}
								className={`sticky left-0 z-10 mr-3 shrink-0 select-none pr-2.5 pl-3 text-right tabular-nums ${
									highlighted
										? "border-l-2 border-primary pl-2.5 text-foreground/85"
										: "bg-background text-muted-foreground/45"
								}`}
							>
								{lineNumber}
							</span>
							{html !== undefined ? (
								<span
									className={
										wrapLines
											? "min-w-0 flex-1 whitespace-pre-wrap break-words"
											: "whitespace-pre"
									}
									dangerouslySetInnerHTML={{ __html: html || " " }}
								/>
							) : (
								<span
									className={
										wrapLines
											? "min-w-0 flex-1 whitespace-pre-wrap break-words"
											: "whitespace-pre"
									}
								>
									{line || " "}
								</span>
							)}
						</div>
					);
				})}
			</div>
		</div>
	);
}

function DelimitedTablePreview({
	content,
	delimiter,
	scrollRef,
}: {
	content: string;
	delimiter: "," | "\t";
	scrollRef: (node: HTMLDivElement | null) => void;
}) {
	const table = useMemo(
		() => parseDelimitedTable(content, delimiter, MAX_TABLE_ROWS),
		[content, delimiter],
	);

	if (table.columnCount === 0) {
		return (
			<div
				ref={scrollRef}
				className="flex h-full items-center justify-center bg-background p-6 text-sm text-muted-foreground"
			>
				{t("file.tableEmpty")}
			</div>
		);
	}

	const columnIndices = Array.from(
		{ length: table.columnCount },
		(_, index) => index,
	);

	return (
		<div
			ref={scrollRef}
			data-testid="file-preview-table"
			className="scrollbar-pro flex h-full flex-col overflow-auto overscroll-contain bg-background text-foreground"
			style={{ touchAction: "pan-x pan-y" }}
		>
			<table
				className="w-full min-w-max border-collapse text-left font-mono leading-[1.5]"
				style={{
					fontSize: "var(--pilo-preview-font-size, var(--pilo-code-font-size))",
				}}
			>
				<thead className="sticky top-0 z-10 bg-background">
					<tr className="border-b border-border">
						<th className="sticky left-0 z-20 w-10 border-r border-border/50 bg-background px-2.5 py-2 text-right font-normal text-muted-foreground/50 tabular-nums">
							#
						</th>
						{columnIndices.map((colIndex) => (
							<th
								key={colIndex}
								className="border-r border-border/40 px-3 py-2 font-semibold text-foreground last:border-r-0"
							>
								{table.headers[colIndex] ?? ""}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{table.rows.map((row, rowIndex) => (
						<tr
							key={rowIndex}
							className="border-b border-border/40 transition-colors hover:bg-hover/40"
						>
							<td className="sticky left-0 z-10 border-r border-border/50 bg-background px-2.5 py-1.5 text-right text-muted-foreground/50 tabular-nums">
								{rowIndex + 1}
							</td>
							{columnIndices.map((colIndex) => (
								<td
									key={colIndex}
									className="max-w-md border-r border-border/30 px-3 py-1.5 align-top whitespace-pre-wrap break-words text-foreground last:border-r-0"
								>
									{row[colIndex] ?? ""}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
			{table.truncated ? (
				<div className="shrink-0 border-t border-border/60 px-4 py-2 text-xs text-muted-foreground">
					{t("file.tableTruncated", { count: MAX_TABLE_ROWS })}
				</div>
			) : null}
		</div>
	);
}

function SvgFilePreview({
	content,
	fileName,
	scrollRef,
}: {
	content: string;
	fileName: string;
	scrollRef: (node: HTMLDivElement | null) => void;
}) {
	const [objectUrl, setObjectUrl] = useState<string | null>(null);

	useEffect(() => {
		const blob = new Blob([content], { type: "image/svg+xml;charset=utf-8" });
		const url = URL.createObjectURL(blob);
		setObjectUrl(url);
		return () => {
			URL.revokeObjectURL(url);
		};
	}, [content]);

	return (
		<div
			ref={scrollRef}
			data-testid="file-preview-svg"
			className="scrollbar-pro flex h-full items-center justify-center overflow-auto overscroll-contain bg-background p-6"
			style={{ touchAction: "pan-x pan-y" }}
		>
			{objectUrl ? (
				<div
					className="inline-flex max-w-full items-center justify-center rounded-lg border border-border/60 p-4"
					style={{
						backgroundImage:
							"repeating-conic-gradient(hsl(var(--foreground) / 0.045) 0% 25%, transparent 0% 50%)",
						backgroundSize: "16px 16px",
					}}
				>
					<img
						src={objectUrl}
						alt={fileName}
						className="max-h-[75dvh] max-w-full object-contain"
					/>
				</div>
			) : null}
		</div>
	);
}

function MermaidFilePreview({
	content,
	scrollRef,
}: {
	content: string;
	scrollRef: (node: HTMLDivElement | null) => void;
}) {
	const dark = useSignal(resolvedDarkMode);
	const [svg, setSvg] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setFailed(false);
		void renderMermaidSvg(content, dark).then((result) => {
			if (cancelled) return;
			if (result) {
				setSvg(result);
			} else {
				setSvg(null);
				setFailed(true);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [content, dark]);

	return (
		<div
			ref={scrollRef}
			data-testid="file-preview-mermaid"
			className="scrollbar-pro flex h-full items-center justify-center overflow-auto overscroll-contain bg-background p-6"
			style={{ touchAction: "pan-x pan-y" }}
		>
			{svg ? (
				<div
					className="max-w-full [&_svg]:mx-auto [&_svg]:max-w-full"
					dangerouslySetInnerHTML={{ __html: svg }}
				/>
			) : failed ? (
				<p className="max-w-sm text-center text-sm text-muted-foreground">
					{t("file.mermaidRenderFailed")}
				</p>
			) : (
				<p className="text-xs text-muted-foreground">{t("common.loading")}</p>
			)}
		</div>
	);
}

function HtmlDirectPreview({
	content,
	fileName,
}: {
	content: string;
	fileName: string;
}) {
	return (
		<iframe
			data-testid="file-preview-html"
			title={fileName}
			srcDoc={content}
			className="h-full w-full border-0 bg-white"
		/>
	);
}

function formatLineRangeSuffix(range: WorkspaceLineRange | undefined): string {
	if (!range) return "";
	return range.end !== range.start
		? `:${range.start}-${range.end}`
		: `:${range.start}`;
}

export function FilePreviewPanel({
	active,
	project,
	headerBtnClass,
	onClose,
	toasts,
	readProjectImage,
	onFileLink,
	onImagePress,
}: FilePreviewPanelProps) {
	const file: WorkspaceFile = active.file;
	const fileName = useMemo(
		() => fileBasename(file.path) || file.path,
		[file.path],
	);
	const lineRangeSuffix = formatLineRangeSuffix(active.lineRange);
	const kind: WebFilePreviewKind = useMemo(
		() => webFilePreviewKind(file.path) ?? "code",
		[file.path],
	);

	const jsonPreview = useMemo(
		() => (kind === "json" ? formatJsonPreview(file.content) : null),
		[kind, file.content],
	);

	const canToggleRich =
		hasRichPreviewMode(kind) &&
		(kind !== "json" || Boolean(jsonPreview?.valid));

	// Open in source view automatically when jumping to a specific line range.
	const [showSource, setShowSource] = useState<boolean>(
		() => !canToggleRich || active.lineRange !== undefined,
	);
	const [wrapLines, setWrapLines] = useState(false);

	const lastFilePathRef = useRef<string>(file.path);
	const lastNavTokenRef = useRef<number>(active.navigationToken);

	useEffect(() => {
		const pathChanged = lastFilePathRef.current !== file.path;
		const navChanged = lastNavTokenRef.current !== active.navigationToken;
		lastFilePathRef.current = file.path;
		lastNavTokenRef.current = active.navigationToken;
		if (!pathChanged && !navChanged) return;
		if (!canToggleRich) {
			setShowSource(true);
			return;
		}
		setShowSource(active.lineRange !== undefined);
	}, [file.path, active.navigationToken, active.lineRange, canToggleRich]);

	// Escape closes file preview when no dialog/menu has focus.
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== "Escape") return;
			const target = event.target as HTMLElement | null;
			if (target?.closest('[role="menu"], [role="dialog"]')) return;
			event.preventDefault();
			onClose();
		};
		window.addEventListener("keydown", onKeyDown);
		return () => window.removeEventListener("keydown", onKeyDown);
	}, [onClose]);

	const [scrollContainer, setScrollContainer] = useState<HTMLDivElement | null>(
		null,
	);
	const pinchZoomEnabled = !(kind === "html" && !showSource);
	const {
		customFontSize,
		effectiveFontSize,
		badgeFontSize,
		badgeVisible,
		resetFontSize,
	} = usePinchFontZoom({
		container: scrollContainer,
		enabled: pinchZoomEnabled,
	});

	const { copied: pathCopied, copy: copyPathFeedback } = useCopyFeedback();

	const handleCopyPath = useCallback(() => {
		copyPathFeedback(file.path);
		toasts?.show({ variant: "info", title: t("file.pathCopied") });
	}, [copyPathFeedback, file.path, toasts]);

	const handleCopyContent = useCallback(() => {
		void navigator.clipboard?.writeText(file.content).then(() => {
			toasts?.show({ variant: "info", title: t("file.contentCopied") });
		});
	}, [file.content, toasts]);

	const imageBaseDirectory = useMemo(() => {
		if (!project) return undefined;
		return (
			projectMarkdownImageScope(project, file.path)?.baseDirectory ?? undefined
		);
	}, [project, file.path]);

	const markdownMedia = useMemo(
		() => ({
			projectId: project?.id ?? active.projectId,
			projectPath: project?.path ?? null,
			imageBaseDirectory,
			readProjectImage,
			onFileLink,
			onImagePress,
		}),
		[
			project?.id,
			project?.path,
			active.projectId,
			imageBaseDirectory,
			readProjectImage,
			onFileLink,
			onImagePress,
		],
	);

	const isCodeLikeView = showSource || kind === "code" || kind === "json";

	return (
		<div
			data-testid="file-preview-panel"
			className="flex h-full min-h-0 flex-col bg-background"
		>
			<header className="flex h-11 shrink-0 items-center justify-between gap-1 border-b border-border/70 bg-background px-1.5 lg:h-12 lg:px-2.5">
				<div className="flex min-w-0 flex-1 items-center gap-1">
					<button
						type="button"
						data-testid="mobile-workspace-back"
						aria-label={t("common.close")}
						title={t("common.close")}
						onClick={onClose}
						className={headerBtnClass}
					>
						<ArrowLeft className="size-4" />
					</button>
					<div
						className="flex min-w-0 flex-1 items-center gap-1.5 pr-1"
						title={file.path}
					>
						<FileTypeIcon path={file.path} className="size-4 shrink-0" />
						<span
							data-testid="file-preview-filename"
							className="min-w-0 truncate text-sm font-medium text-foreground"
						>
							{fileName}
						</span>
						{lineRangeSuffix ? (
							<span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
								{lineRangeSuffix}
							</span>
						) : null}
					</div>
				</div>

				<div className="flex shrink-0 items-center gap-0.5">
					{canToggleRich ? (
						<button
							type="button"
							data-testid="file-preview-toggle-source"
							onClick={() => setShowSource((current) => !current)}
							aria-label={t(
								showSource ? "file.previewMode" : "file.sourceMode",
							)}
							title={t(showSource ? "file.previewMode" : "file.sourceMode")}
							className="inline-flex min-h-8 shrink-0 cursor-pointer items-center gap-1 rounded-md px-2 text-xs text-muted-foreground transition-colors hover:bg-hover hover:text-foreground active:scale-[0.97]"
						>
							{showSource ? (
								<>
									<Eye className="size-3.5" />
									<span>{t("file.previewMode")}</span>
								</>
							) : (
								<>
									<Code2 className="size-3.5" />
									<span>{t("file.sourceMode")}</span>
								</>
							)}
						</button>
					) : null}

					<button
						type="button"
						data-testid="file-preview-copy-path"
						onClick={handleCopyPath}
						aria-label={pathCopied ? t("file.pathCopied") : t("file.copyPath")}
						title={pathCopied ? t("file.pathCopied") : t("file.copyPath")}
						className={headerBtnClass}
					>
						{pathCopied ? (
							<Check className="chat-copy-success-icon size-4 text-status-success" />
						) : (
							<Copy className="size-4" />
						)}
					</button>

					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<button
								type="button"
								data-testid="file-preview-more"
								aria-label={t("file.moreActions")}
								title={t("file.moreActions")}
								className={headerBtnClass}
							>
								<MoreHorizontal className="size-4" />
							</button>
						</DropdownMenuTrigger>
						<DropdownMenuContent sideOffset={6} align="end" className="w-48">
							<DropdownMenuItem
								data-testid="file-preview-copy-content"
								onSelect={handleCopyContent}
								className="gap-2.5"
							>
								<FileText className="size-4 shrink-0 text-muted-foreground" />
								<span>{t("file.copyContent")}</span>
							</DropdownMenuItem>
							{isCodeLikeView ? (
								<DropdownMenuItem
									data-testid="file-preview-wrap-lines"
									onSelect={() => setWrapLines((current) => !current)}
									className="justify-between gap-2.5"
								>
									<span className="flex items-center gap-2.5">
										<WrapText className="size-4 shrink-0 text-muted-foreground" />
										<span>{t("file.wrapLines")}</span>
									</span>
									{wrapLines ? (
										<Check className="size-3.5 shrink-0 text-primary" />
									) : null}
								</DropdownMenuItem>
							) : null}
							{customFontSize !== null ? (
								<>
									<DropdownMenuSeparator />
									<DropdownMenuItem
										data-testid="file-preview-reset-font"
										onSelect={resetFontSize}
										className="justify-between gap-2.5"
									>
										<span className="flex items-center gap-2.5">
											<RotateCcw className="size-4 shrink-0 text-muted-foreground" />
											<span>{t("file.resetFontSize")}</span>
										</span>
										<span className="font-mono text-2xs text-muted-foreground tabular-nums">
											{effectiveFontSize}px
										</span>
									</DropdownMenuItem>
								</>
							) : null}
						</DropdownMenuContent>
					</DropdownMenu>
				</div>
			</header>

			<div className="relative min-h-0 flex-1 overflow-hidden bg-background">
				{!showSource && kind === "markdown" ? (
					<div
						ref={setScrollContainer}
						data-testid="file-preview-markdown"
						className="scrollbar-pro h-full overflow-y-auto overscroll-contain bg-background px-4 py-5 sm:px-8"
						style={{ touchAction: "pan-x pan-y" }}
					>
						<div
							className="mx-auto max-w-3xl"
							style={{
								fontSize: "var(--pilo-reading-font-size)",
							}}
						>
							<MarkdownMediaContext.Provider value={markdownMedia}>
								<MarkdownText text={file.content} />
							</MarkdownMediaContext.Provider>
						</div>
					</div>
				) : !showSource && (kind === "csv" || kind === "tsv") ? (
					<DelimitedTablePreview
						content={file.content}
						delimiter={kind === "csv" ? "," : "\t"}
						scrollRef={setScrollContainer}
					/>
				) : !showSource && kind === "svg" ? (
					<SvgFilePreview
						content={file.content}
						fileName={fileName}
						scrollRef={setScrollContainer}
					/>
				) : !showSource && kind === "mermaid" ? (
					<MermaidFilePreview
						content={file.content}
						scrollRef={setScrollContainer}
					/>
				) : !showSource && kind === "html" ? (
					<HtmlDirectPreview content={file.content} fileName={fileName} />
				) : !showSource && kind === "json" && jsonPreview?.valid ? (
					<CodeContentView
						content={jsonPreview.formatted}
						filePath={file.path}
						languageOverride="json"
						navigationToken={active.navigationToken}
						wrapLines={wrapLines}
						scrollRef={setScrollContainer}
					/>
				) : (
					<CodeContentView
						content={file.content}
						filePath={file.path}
						lineRange={active.lineRange}
						navigationToken={active.navigationToken}
						wrapLines={wrapLines}
						scrollRef={setScrollContainer}
					/>
				)}

				{badgeVisible && pinchZoomEnabled ? (
					<div
						data-testid="file-preview-zoom-badge"
						className="pointer-events-auto absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 rounded-full border border-border/80 bg-popover/95 px-3 py-1 text-xs text-popover-foreground shadow-md backdrop-blur-xs"
					>
						<span className="font-mono tabular-nums">{badgeFontSize}px</span>
						{customFontSize !== null ? (
							<button
								type="button"
								onClick={resetFontSize}
								className="cursor-pointer font-medium text-primary hover:underline"
							>
								{t("file.resetFontSize")}
							</button>
						) : null}
					</div>
				) : null}
			</div>
		</div>
	);
}
