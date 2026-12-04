import { Check, Copy } from "lucide-react";
import {
	isValidElement,
	memo,
	type ReactNode,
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

import { t } from "../../../app/shell/i18n";
import { useSignal } from "../reactive/react";
import { resolvedDarkMode } from "../remote/theme";
import {
	hasMathSyntax,
	highlightCodeWithShiki,
	loadMathPlugin,
	renderMermaidSvg,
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

function MermaidDiagram({ chart }: { chart: string }) {
	const dark = useSignal(resolvedDarkMode);
	const [svg, setSvg] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		setFailed(false);
		void renderMermaidSvg(chart, dark).then((result) => {
			if (cancelled) return;
			if (result) {
				setSvg(result);
			} else {
				setFailed(true);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [chart, dark]);

	if (svg && !failed) {
		return (
			<div
				className="my-2 overflow-x-auto rounded-lg border border-border/70 bg-background p-3 [&_svg]:mx-auto [&_svg]:max-w-full"
				dangerouslySetInnerHTML={{ __html: svg }}
			/>
		);
	}

	return (
		<pre className="my-2 overflow-x-auto rounded-lg border border-border/70 bg-muted/40 p-3 font-mono text-xs leading-relaxed">
			<code>{chart}</code>
		</pre>
	);
}

function ShikiCodeBlock({
	code,
	language,
}: {
	code: string;
	language: string;
}) {
	const dark = useSignal(resolvedDarkMode);
	const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		let cancelled = false;
		void highlightCodeWithShiki(code, language, dark).then((res) => {
			if (!cancelled) {
				setHighlightedHtml(res?.html ?? null);
			}
		});
		return () => {
			cancelled = true;
		};
	}, [code, language, dark]);

	const handleCopy = () => {
		void navigator.clipboard?.writeText(code).then(() => {
			setCopied(true);
			setTimeout(() => setCopied(false), 1500);
		});
	};

	return (
		<div className="my-2 overflow-hidden rounded-lg border border-border/70 bg-muted/35">
			<div className="flex items-center justify-between border-b border-border/60 bg-muted/50 px-3 py-1.5 text-[11px] text-muted-foreground">
				<span className="font-mono">{language || "code"}</span>
				<button
					type="button"
					onClick={handleCopy}
					className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground transition-colors"
				>
					{copied ? (
						<>
							<Check className="h-3 w-3" />
							<span>{t("chat.copied")}</span>
						</>
					) : (
						<>
							<Copy className="h-3 w-3" />
							<span>{t("chat.copy")}</span>
						</>
					)}
				</button>
			</div>
			{highlightedHtml ? (
				<div
					className="overflow-x-auto text-xs leading-relaxed [&_.shiki]:!bg-transparent [&_.shiki]:p-3 [&_.shiki]:font-mono"
					dangerouslySetInnerHTML={{ __html: highlightedHtml }}
				/>
			) : (
				<pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
					<code>{code}</code>
				</pre>
			)}
		</div>
	);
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
			<pre className="my-2 overflow-x-auto rounded-lg border border-border/70 bg-muted/40 p-3 font-mono text-xs leading-relaxed">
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
				className="rounded bg-muted px-1.5 py-0.5 font-mono text-[0.86em] text-foreground"
				{...props}
			>
				{children}
			</code>
		);
	},
	table({ children, ...props }) {
		return (
			<div className="my-2.5 w-full overflow-x-auto rounded-lg border border-border/70">
				<table
					className="w-full border-collapse text-left text-xs leading-normal"
					{...props}
				>
					{children}
				</table>
			</div>
		);
	},
	thead({ children, ...props }) {
		return (
			<thead className="bg-muted/50 text-foreground" {...props}>
				{children}
			</thead>
		);
	},
	th({ children, ...props }) {
		return (
			<th
				className="border-b border-border/70 px-3 py-2 font-semibold"
				{...props}
			>
				{children}
			</th>
		);
	},
	td({ children, ...props }) {
		return (
			<td
				className="border-b border-border/50 px-3 py-2 align-top text-foreground/90"
				{...props}
			>
				{children}
			</td>
		);
	},
	a({ href, children, ...props }) {
		return (
			<a
				href={href}
				target="_blank"
				rel="noopener noreferrer"
				className="text-primary underline underline-offset-2 hover:opacity-80"
				{...props}
			>
				{children}
			</a>
		);
	},
	blockquote({ children, ...props }) {
		return (
			<blockquote
				className="my-2 border-l-2 border-border pl-3 text-muted-foreground italic"
				{...props}
			>
				{children}
			</blockquote>
		);
	},
	ul({ children, ...props }) {
		return (
			<ul className="my-1.5 list-disc space-y-1 pl-5" {...props}>
				{children}
			</ul>
		);
	},
	ol({ children, ...props }) {
		return (
			<ol className="my-1.5 list-decimal space-y-1 pl-5" {...props}>
				{children}
			</ol>
		);
	},
	h1({ children, ...props }) {
		return (
			<h1 className="mt-3 mb-1.5 text-lg font-semibold" {...props}>
				{children}
			</h1>
		);
	},
	h2({ children, ...props }) {
		return (
			<h2 className="mt-2.5 mb-1 text-base font-semibold" {...props}>
				{children}
			</h2>
		);
	},
	h3({ children, ...props }) {
		return (
			<h3 className="mt-2 mb-1 text-sm font-semibold" {...props}>
				{children}
			</h3>
		);
	},
	p({ children, ...props }) {
		return (
			<p className="my-1.5 leading-relaxed first:mt-0 last:mb-0" {...props}>
				{children}
			</p>
		);
	},
};

export const MarkdownText = memo(function MarkdownText({
	text,
	streaming = false,
	className,
}: {
	text: string;
	streaming?: boolean;
	className?: string;
}) {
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

	return (
		<div className={`min-w-0 break-words text-sm ${className ?? ""}`}>
			<Streamdown
				mode={streaming ? "streaming" : "static"}
				isAnimating={streaming}
				components={STREAMDOWN_COMPONENTS}
				plugins={plugins}
				controls={{ code: false, table: false, mermaid: false }}
			>
				{text}
			</Streamdown>
		</div>
	);
});
