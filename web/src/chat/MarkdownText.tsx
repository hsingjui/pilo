import {
	isValidElement,
	memo,
	type ReactNode,
	useContext,
	useEffect,
	useMemo,
	useState,
} from "react";
import {
	type Components,
	type MathPlugin,
	Streamdown,
	type StreamdownProps,
} from "streamdown";

import { MermaidDiagram, ShikiCodeBlock } from "./MarkdownCodeBlock";
import { MarkdownFileLinkButton, MarkdownImage } from "./MarkdownMedia";
import {
	type MarkdownImagePreview,
	MarkdownMediaContext,
	type MarkdownMediaScope,
	MarkdownStreamingContext,
} from "./markdown-context";
import {
	buildMarkdownRehypePlugins,
	hasMathSyntax,
	loadMathPlugin,
} from "./markdown-plugins";

export {
	MarkdownMediaContext,
	type MarkdownImagePreview,
	type MarkdownMediaScope,
};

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

const STREAMDOWN_COMPONENTS: Components = {
	pre({ children }) {
		if (
			isValidElement<{ className?: string; children?: ReactNode }>(children)
		) {
			const className = children.props.className ?? "";
			const match = /language-([\w-]+)/.exec(className);
			const language = match?.[1] ?? "";
			const rawCode = extractText(children.props.children).replace(/\n$/, "");
			if (language === "mermaid") {
				return <MermaidDiagram chart={rawCode} />;
			}
			return <ShikiCodeBlock code={rawCode} language={language} />;
		}
		return (
			<pre className="scrollbar-pro my-3 overflow-x-auto rounded-lg border border-code-border bg-code p-3 font-mono text-[length:var(--pilo-code-font-size)] leading-normal text-code-foreground">
				{children}
			</pre>
		);
	},
	code({ className, children, ...props }) {
		if (className?.includes("language-")) {
			return (
				<code className={className} {...props}>
					{children}
				</code>
			);
		}
		return (
			<code
				className="rounded-(--pilo-radius-sm) bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[length:var(--pilo-code-font-size)] text-foreground dark:bg-foreground/[0.09]"
				{...props}
			>
				{children}
			</code>
		);
	},
	kbd({ children, ...props }) {
		return (
			<kbd
				className="rounded-(--pilo-radius-sm) border border-border/80 bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[length:var(--pilo-code-font-size)] text-foreground dark:bg-foreground/[0.09]"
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
				className="border-b border-border/60 px-3 py-2 align-top text-foreground/90"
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
				<MarkdownFileLinkButton
					rawUrl={fileUrl}
					inlineCode={inlineCode}
					standalone={standalone}
				>
					{children}
				</MarkdownFileLinkButton>
			);
		}
		return (
			<a
				href={href}
				target="_blank"
				rel="noopener noreferrer"
				className="text-primary underline decoration-primary/40 underline-offset-2 transition-colors hover:decoration-primary"
				{...props}
			>
				{children}
			</a>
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
				className="mt-4 mb-2 text-[1.3em] leading-[1.35] font-semibold tracking-[-0.025em] text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h1>
		);
	},
	h2({ children, ...props }) {
		return (
			<h2
				className="mt-3.5 mb-1.5 text-[1.15em] leading-[1.4] font-semibold tracking-[-0.025em] text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h2>
		);
	},
	h3({ children, ...props }) {
		return (
			<h3
				className="mt-3 mb-1 text-[1em] leading-[1.5] font-semibold text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h3>
		);
	},
	h4({ children, ...props }) {
		return (
			<h4
				className="mt-2.5 mb-1 text-[1em] leading-[1.5] font-semibold text-foreground first:mt-0"
				{...props}
			>
				{children}
			</h4>
		);
	},
	h5({ children, ...props }) {
		return (
			<h5
				className="mt-2.5 mb-1 text-[0.92em] leading-[1.5] font-semibold tracking-[0.025em] text-foreground uppercase first:mt-0"
				{...props}
			>
				{children}
			</h5>
		);
	},
	h6({ children, ...props }) {
		return (
			<h6
				className="mt-2.5 mb-1 text-[0.92em] leading-[1.5] font-semibold tracking-[0.025em] text-muted-foreground uppercase first:mt-0"
				{...props}
			>
				{children}
			</h6>
		);
	},
	p({ children, ...props }) {
		return (
			<p className="my-2.5 leading-[1.75] first:mt-0 last:mb-0" {...props}>
				{children}
			</p>
		);
	},
};

const COMPACT_HEADING_CLASS =
	"my-1 text-[1em] leading-[1.5] font-medium text-muted-foreground first:mt-0";

const COMPACT_STREAMDOWN_COMPONENTS: Components = {
	...STREAMDOWN_COMPONENTS,
	code({ className, children, ...props }) {
		if (className?.includes("language-")) {
			return (
				<code className={className} {...props}>
					{children}
				</code>
			);
		}
		return (
			<code
				className="rounded-(--pilo-radius-sm) bg-foreground/[0.05] px-1 py-0.5 font-mono text-[length:var(--pilo-code-font-size)] text-muted-foreground dark:bg-foreground/[0.08]"
				{...props}
			>
				{children}
			</code>
		);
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
			<p className="my-1 leading-[1.5] first:mt-0 last:mb-0" {...props}>
				{children}
			</p>
		);
	},
};

export const MarkdownText = memo(function MarkdownText({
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
			<div
				className={`min-w-0 font-[family-name:var(--pilo-reading-font-family,var(--pilo-page-font-family))] [overflow-wrap:anywhere] text-[length:var(--pilo-reading-font-size)] ${
					compact
						? "leading-[1.5] text-muted-foreground"
						: "leading-[1.75] text-foreground"
				} ${className ?? ""}`}
			>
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
		</MarkdownStreamingContext.Provider>
	);
});
