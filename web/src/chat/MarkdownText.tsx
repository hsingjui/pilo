import { useState, type ReactNode } from "react";

function renderInline(text: string): ReactNode[] {
	const nodes: ReactNode[] = [];
	// Match inline code, bold, italic, or markdown link.
	const tokenRe =
		/(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
	let lastIndex = 0;
	let match: RegExpExecArray | null;
	let key = 0;

	while ((match = tokenRe.exec(text)) !== null) {
		if (match.index > lastIndex) {
			nodes.push(text.slice(lastIndex, match.index));
		}
		const token = match[0];
		if (token.startsWith("`")) {
			nodes.push(
				<code
					key={key++}
					className="rounded bg-secondary px-1.5 py-0.5 font-mono text-[0.85em] text-foreground"
				>
					{token.slice(1, -1)}
				</code>,
			);
		} else if (token.startsWith("**")) {
			nodes.push(
				<strong key={key++} className="font-semibold text-foreground">
					{token.slice(2, -2)}
				</strong>,
			);
		} else if (token.startsWith("*")) {
			nodes.push(<em key={key++}>{token.slice(1, -1)}</em>);
		} else if (token.startsWith("[")) {
			const split = token.indexOf("](");
			const label = token.slice(1, split);
			const href = token.slice(split + 2, -1);
			nodes.push(
				<a
					key={key++}
					href={href}
					target="_blank"
					rel="noopener noreferrer"
					className="text-primary underline underline-offset-2 hover:opacity-80"
				>
					{label}
				</a>,
			);
		}
		lastIndex = tokenRe.lastIndex;
	}
	if (lastIndex < text.length) {
		nodes.push(text.slice(lastIndex));
	}
	return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
	const [copied, setCopied] = useState(false);

	const handleCopy = () => {
		if (typeof navigator !== "undefined" && navigator.clipboard) {
			void navigator.clipboard.writeText(code).then(() => {
				setCopied(true);
				setTimeout(() => setCopied(false), 1500);
			});
		}
	};

	return (
		<div className="my-2 overflow-hidden rounded-lg border border-border bg-secondary/50">
			<div className="flex items-center justify-between border-b border-border/70 px-3 py-1 text-[11px] text-muted-foreground">
				<span className="font-mono">{lang || "text"}</span>
				<button
					type="button"
					onClick={handleCopy}
					className="rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-hover hover:text-foreground transition-colors"
				>
					{copied ? "Copied" : "Copy"}
				</button>
			</div>
			<pre className="overflow-x-auto p-3 font-mono text-xs leading-relaxed text-foreground">
				<code>{code}</code>
			</pre>
		</div>
	);
}

export function MarkdownText({ text }: { text: string }) {
	const blocks: ReactNode[] = [];
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	let i = 0;
	let key = 0;

	while (i < lines.length) {
		const line = lines[i];
		if (line.startsWith("```")) {
			const lang = line.slice(3).trim();
			const codeLines: string[] = [];
			i += 1;
			while (i < lines.length && !lines[i].startsWith("```")) {
				codeLines.push(lines[i]);
				i += 1;
			}
			i += 1; // skip closing fence
			blocks.push(
				<CodeBlock key={key++} lang={lang} code={codeLines.join("\n")} />,
			);
			continue;
		}

		if (!line.trim()) {
			i += 1;
			continue;
		}

		const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line);
		if (headingMatch) {
			const level = headingMatch[1].length;
			const content = renderInline(headingMatch[2]);
			const cls =
				level === 1
					? "mt-3 mb-1.5 text-base font-semibold"
					: level === 2
						? "mt-3 mb-1 text-[15px] font-semibold"
						: "mt-2 mb-1 text-sm font-semibold";
			blocks.push(
				<div key={key++} className={cls}>
					{content}
				</div>,
			);
			i += 1;
			continue;
		}

		if (/^[-*]\s+/.test(line)) {
			const items: string[] = [];
			while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
				items.push(lines[i].replace(/^[-*]\s+/, ""));
				i += 1;
			}
			blocks.push(
				<ul key={key++} className="my-1.5 list-disc space-y-1 pl-5 text-sm">
					{items.map((item, idx) => (
						<li key={idx} className="leading-relaxed">
							{renderInline(item)}
						</li>
					))}
				</ul>,
			);
			continue;
		}

		if (/^\d+\.\s+/.test(line)) {
			const items: string[] = [];
			while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
				items.push(lines[i].replace(/^\d+\.\s+/, ""));
				i += 1;
			}
			blocks.push(
				<ol key={key++} className="my-1.5 list-decimal space-y-1 pl-5 text-sm">
					{items.map((item, idx) => (
						<li key={idx} className="leading-relaxed">
							{renderInline(item)}
						</li>
					))}
				</ol>,
			);
			continue;
		}

		if (line.startsWith("> ")) {
			const quoteLines: string[] = [];
			while (i < lines.length && lines[i].startsWith("> ")) {
				quoteLines.push(lines[i].slice(2));
				i += 1;
			}
			blocks.push(
				<blockquote
					key={key++}
					className="my-1.5 border-l-2 border-border pl-3 text-sm text-muted-foreground"
				>
					{renderInline(quoteLines.join(" "))}
				</blockquote>,
			);
			continue;
		}

		// Collect paragraph lines until blank line or block starter.
		const paraLines: string[] = [];
		while (
			i < lines.length &&
			lines[i].trim() !== "" &&
			!lines[i].startsWith("```") &&
			!/^(#{1,4})\s+/.test(lines[i]) &&
			!/^[-*]\s+/.test(lines[i]) &&
			!/^\d+\.\s+/.test(lines[i]) &&
			!lines[i].startsWith("> ")
		) {
			paraLines.push(lines[i]);
			i += 1;
		}
		blocks.push(
			<p
				key={key++}
				className="my-1.5 whitespace-pre-wrap break-words text-sm leading-relaxed"
			>
				{renderInline(paraLines.join("\n"))}
			</p>,
		);
	}

	return <div className="min-w-0">{blocks}</div>;
}
