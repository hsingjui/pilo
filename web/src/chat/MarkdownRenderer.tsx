import {
	type ComponentPropsWithoutRef,
	isValidElement,
	type KeyboardEvent,
	type MouseEvent,
	type ReactNode,
	useContext,
	useEffect,
	useId,
	useMemo,
	useState,
} from "react";
import {
	type Components,
	type MathPlugin,
	Streamdown,
	type StreamdownProps,
} from "streamdown";

import { t } from "../../../app/state/i18n";
import { writeTextToClipboard } from "../ui/copy-button";
import { ShikiCodeBlock } from "./MarkdownCodeBlock";
import { MarkdownFileLinkButton, MarkdownImage } from "./MarkdownMedia";
import {
	MarkdownInlineCopyHintContext,
	MarkdownLinkLabelContext,
	MarkdownMediaContext,
	MarkdownStreamingContext,
} from "./markdown-context";
import {
	buildMarkdownRehypePlugins,
	hasMathSyntax,
	loadMathPlugin,
} from "./markdown-plugins";

function extractText(node: ReactNode): string {
	if (typeof node === "string" || typeof node === "number") {
		return String(node);
	}
	if (Array.isArray(node)) {
		return node.map(extractText).join("");
	}
	if (isValidElement<{ children?: ReactNode }>(node)) {
		return extractText(node.props.children);
	}
	return "";
}

function hasActiveTextSelection(): boolean {
	if (typeof window === "undefined") return false;
	const selection = window.getSelection();
	return Boolean(
		selection && !selection.isCollapsed && selection.toString().length > 0,
	);
}

const INLINE_CODE_BASE_CLASS =
	"rounded-(--pilo-radius-sm) bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[0.875em] [overflow-wrap:anywhere] text-foreground dark:bg-foreground/[0.09]";

const COMPACT_INLINE_CODE_BASE_CLASS =
	"rounded-(--pilo-radius-sm) bg-foreground/[0.05] px-1 py-0.5 font-mono text-[0.875em] [overflow-wrap:anywhere] text-muted-foreground dark:bg-foreground/[0.08]";

const INLINE_CODE_INTERACTIVE_CLASS =
	"cursor-pointer transition-colors duration-[var(--dur-1)] hover:bg-foreground/[0.11] dark:hover:bg-foreground/[0.15] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/60";

function MarkdownInlineCode({
	compact = false,
	node: _node,
	className,
	children,
	onClick,
	onKeyDown,
	...props
}: ComponentPropsWithoutRef<"code"> & { compact?: boolean; node?: unknown }) {
	const inLinkLabel = useContext(MarkdownLinkLabelContext);
	const copyHintId = useContext(MarkdownInlineCopyHintContext);
	const media = useContext(MarkdownMediaContext);

	if (className?.includes("language-") || "data-block" in props) {
		return (
			<code
				className={className}
				onClick={onClick}
				onKeyDown={onKeyDown}
				{...props}
			>
				{children}
			</code>
		);
	}

	const baseClass = compact
		? COMPACT_INLINE_CODE_BASE_CLASS
		: INLINE_CODE_BASE_CLASS;

	if (inLinkLabel) {
		return (
			<code
				className={className ? `${baseClass} ${className}` : baseClass}
				onClick={onClick}
				onKeyDown={onKeyDown}
				{...props}
			>
				{children}
			</code>
		);
	}

	const copyInlineCode = (target: HTMLElement) => {
		const text = target.textContent || extractText(children);
		if (!text) return;
		void writeTextToClipboard(text).then((ok) => {
			media.onCopyFeedback?.(ok);
		});
	};

	const handleClick = (event: MouseEvent<HTMLElement>) => {
		onClick?.(event);
		if (event.defaultPrevented || hasActiveTextSelection()) return;
		copyInlineCode(event.currentTarget);
	};

	const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
		onKeyDown?.(event);
		if (event.defaultPrevented || event.repeat) return;
		if (event.key === "Enter" || event.key === " ") {
			if (event.key === " ") {
				event.preventDefault();
			}
			copyInlineCode(event.currentTarget);
		}
	};

	const combinedClass = `${baseClass} ${INLINE_CODE_INTERACTIVE_CLASS}${
		className ? ` ${className}` : ""
	}`;

	return (
		<code
			role="button"
			tabIndex={0}
			aria-describedby={copyHintId}
			className={combinedClass}
			onClick={handleClick}
			onKeyDown={handleKeyDown}
			{...props}
		>
			{children}
		</code>
	);
}

const STREAMDOWN_COMPONENTS: Components = {
	pre({ children }) {
		if (
			isValidElement<{ className?: string; children?: ReactNode }>(children)
		) {
			const className = children.props.className ?? "";
			const match = /language-([^\s]+)/.exec(className);
			const language = match?.[1] ?? "";
			const rawCode = extractText(children.props.children).replace(/\n$/, "");
			return <ShikiCodeBlock code={rawCode} language={language} />;
		}
		const rawCode = extractText(children).replace(/\n$/, "");
		return <ShikiCodeBlock code={rawCode} language="" />;
	},
	code(props) {
		return <MarkdownInlineCode {...props} />;
	},
	kbd({ children, ...props }) {
		return (
			<kbd
				className="rounded-(--pilo-radius-sm) border border-border/80 bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[0.875em] text-foreground dark:bg-foreground/[0.09]"
				{...props}
			>
				{children}
			</kbd>
		);
	},
	table({ children, ...props }) {
		return (
			<div className="scrollbar-pro my-3 w-full overflow-x-auto overscroll-x-contain rounded-lg border border-border">
				<table
					className="w-full border-collapse text-left text-[0.92em] leading-[1.5]"
					{...props}
				>
					{children}
				</table>
			</div>
		);
	},
	thead({ children, ...props }) {
		return (
			<thead className="bg-muted/60 text-foreground" {...props}>
				{children}
			</thead>
		);
	},
	th({ children, ...props }) {
		return (
			<th className="border-b border-border px-3 py-2 font-semibold" {...props}>
				{children}
			</th>
		);
	},
	td({ children, ...props }) {
		return (
			<td
				className="border-b border-border/60 px-3 py-2 align-top tabular-nums text-foreground/90"
				{...props}
			>
				{children}
			</td>
		);
	},
	a({ href, children, ...props }) {
		const rawProps = props as Record<string, unknown>;
		const fileUrl =
			typeof rawProps["data-pilo-file-url"] === "string"
				? rawProps["data-pilo-file-url"]
				: undefined;
		if (fileUrl) {
			const inlineCode = rawProps["data-pilo-file-inline-code"] === "1";
			const standalone = rawProps["data-pilo-file-layout"] === "standalone";
			return (
				<MarkdownLinkLabelContext.Provider value={true}>
					<MarkdownFileLinkButton
						rawUrl={fileUrl}
						inlineCode={inlineCode}
						standalone={standalone}
					>
						{children}
					</MarkdownFileLinkButton>
				</MarkdownLinkLabelContext.Provider>
			);
		}
		return (
			<MarkdownLinkLabelContext.Provider value={true}>
				<a
					href={href}
					target="_blank"
					rel="noopener noreferrer"
					className="[overflow-wrap:anywhere] text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
					{...props}
				>
					{children}
				</a>
			</MarkdownLinkLabelContext.Provider>
		);
	},
	img({ src, alt, ...props }) {
		const rawProps = props as Record<string, unknown>;
		const rawProjectSrc =
			typeof rawProps["data-pilo-image-src"] === "string"
				? rawProps["data-pilo-image-src"]
				: undefined;
		return (
			<MarkdownImage
				src={typeof src === "string" ? src : undefined}
				alt={typeof alt === "string" ? alt : undefined}
				rawProjectSrc={rawProjectSrc}
			/>
		);
	},
	blockquote({ children, ...props }) {
		return (
			<blockquote
				className="my-2.5 border-l-2 border-border pl-3.5 text-muted-foreground"
				{...props}
			>
				{children}
			</blockquote>
		);
	},
	hr(props) {
		return <hr className="my-4 border-border/80" {...props} />;
	},
	ul({ children, className, ...props }) {
		const isTaskList = className?.includes("contains-task-list");
		return (
			<ul
				className={
					isTaskList
						? `my-2 list-none space-y-1 pl-0 ${className ?? ""}`
						: `my-2 list-disc space-y-1 pl-5 ${className ?? ""}`
				}
				{...props}
			>
				{children}
			</ul>
		);
	},
	ol({ children, ...props }) {
		return (
			<ol className="my-2 list-decimal space-y-1 pl-5" {...props}>
				{children}
			</ol>
		);
	},
	h1({ children, ...props }) {
		return (
			<h1
				className="mt-6 mb-2 text-[1.3em] leading-[1.35] font-semibold tracking-[-0.025em] text-balance text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h1>
		);
	},
	h2({ children, ...props }) {
		return (
			<h2
				className="mt-5 mb-1.5 text-[1.15em] leading-[1.4] font-semibold tracking-[-0.025em] text-balance text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h2>
		);
	},
	h3({ children, ...props }) {
		return (
			<h3
				className="mt-4 mb-1 text-[1em] leading-[1.5] font-semibold text-balance text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h3>
		);
	},
	h4({ children, ...props }) {
		return (
			<h4
				className="mt-3.5 mb-1 text-[1em] leading-[1.5] font-semibold text-balance text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h4>
		);
	},
	h5({ children, ...props }) {
		return (
			<h5
				className="mt-3.5 mb-1 text-[0.92em] leading-[1.5] font-semibold tracking-[0.06em] text-balance text-foreground uppercase first:mt-0"
				{...props}
			>
				{children}
			</h5>
		);
	},
	h6({ children, ...props }) {
		return (
			<h6
				className="mt-3.5 mb-1 text-[0.92em] leading-[1.5] font-semibold tracking-[0.06em] text-balance text-muted-foreground uppercase first:mt-0"
				{...props}
			>
				{children}
			</h6>
		);
	},
	p({ children, ...props }) {
		return (
			<p
				className="my-2.5 leading-[1.6] text-pretty sm:leading-[1.75] first:mt-0 last:mb-0"
				{...props}
			>
				{children}
			</p>
		);
	},
};

const COMPACT_HEADING_CLASS =
	"mt-2.5 mb-0.5 text-[1em] leading-[1.5] font-medium text-balance text-muted-foreground first:mt-0";

const COMPACT_STREAMDOWN_COMPONENTS: Components = {
	...STREAMDOWN_COMPONENTS,
	code(props) {
		return <MarkdownInlineCode compact {...props} />;
	},
	ul({ children, className, ...props }) {
		const isTaskList = className?.includes("contains-task-list");
		return (
			<ul
				className={
					isTaskList
						? `my-1 list-none space-y-0.5 pl-0 ${className ?? ""}`
						: `my-1 list-disc space-y-0.5 pl-5 ${className ?? ""}`
				}
				{...props}
			>
				{children}
			</ul>
		);
	},
	ol({ children, ...props }) {
		return (
			<ol className="my-1 list-decimal space-y-0.5 pl-5" {...props}>
				{children}
			</ol>
		);
	},
	h1: ({ children, ...props }) => (
		<h1 className={COMPACT_HEADING_CLASS} {...props}>
			{children}
		</h1>
	),
	h2: ({ children, ...props }) => (
		<h2 className={COMPACT_HEADING_CLASS} {...props}>
			{children}
		</h2>
	),
	h3: ({ children, ...props }) => (
		<h3 className={COMPACT_HEADING_CLASS} {...props}>
			{children}
		</h3>
	),
	h4: ({ children, ...props }) => (
		<h4 className={COMPACT_HEADING_CLASS} {...props}>
			{children}
		</h4>
	),
	h5: ({ children, ...props }) => (
		<h5 className={COMPACT_HEADING_CLASS} {...props}>
			{children}
		</h5>
	),
	h6: ({ children, ...props }) => (
		<h6 className={COMPACT_HEADING_CLASS} {...props}>
			{children}
		</h6>
	),
	p({ children, ...props }) {
		return (
			<p
				className="my-1 leading-[1.5] text-pretty first:mt-0 last:mb-0"
				{...props}
			>
				{children}
			</p>
		);
	},
};

export function MarkdownRenderer({
	text,
	streaming = false,
	compact = false,
	className,
}: {
	text: string;
	streaming?: boolean;
	compact?: boolean;
	className?: string;
}) {
	const media = useContext(MarkdownMediaContext);
	const inlineCopyHintId = useId();
	const needsMath = useMemo(() => hasMathSyntax(text), [text]);
	const [mathPlugin, setMathPlugin] = useState<MathPlugin | null>(null);

	useEffect(() => {
		if (!needsMath || mathPlugin) return;
		let cancelled = false;
		void loadMathPlugin().then((plugin) => {
			if (!cancelled && plugin) setMathPlugin(plugin);
		});
		return () => {
			cancelled = true;
		};
	}, [needsMath, mathPlugin]);

	const plugins = useMemo<StreamdownProps["plugins"]>(
		() => (mathPlugin ? { math: mathPlugin } : undefined),
		[mathPlugin],
	);

	const rehypePlugins = useMemo(
		() => buildMarkdownRehypePlugins(media.projectPath ?? undefined),
		[media.projectPath],
	);

	return (
		<MarkdownStreamingContext.Provider value={streaming}>
			<MarkdownInlineCopyHintContext.Provider value={inlineCopyHintId}>
				<div
					className={`min-w-0 font-[family-name:var(--pilo-reading-font-family,var(--pilo-page-font-family))] break-words text-[length:var(--pilo-reading-font-size)] ${
						compact
							? "leading-[1.5] text-muted-foreground"
							: "leading-[1.6] text-foreground sm:leading-[1.75]"
					} ${className ?? ""}`}
				>
					<span id={inlineCopyHintId} className="sr-only select-none">
						{t("chat.copy")}
					</span>
					<Streamdown
						mode={streaming ? "streaming" : "static"}
						isAnimating={streaming}
						rehypePlugins={rehypePlugins}
						components={
							compact ? COMPACT_STREAMDOWN_COMPONENTS : STREAMDOWN_COMPONENTS
						}
						plugins={plugins}
						controls={{ code: false, table: false, mermaid: false }}
					>
						{text}
					</Streamdown>
				</div>
			</MarkdownInlineCopyHintContext.Provider>
		</MarkdownStreamingContext.Provider>
	);
}
