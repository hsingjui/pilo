import { Check, Copy } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { resolvedDarkMode } from "../remote/theme";
import { useCopyFeedback } from "../ui";
import { MarkdownStreamingContext } from "./markdown-context";
import { highlightCodeWithShiki, renderMermaidSvg } from "./markdown-plugins";

export function MermaidDiagram({ chart }: { chart: string }) {
	const dark = useSignal(resolvedDarkMode);
	const streaming = useContext(MarkdownStreamingContext);
	const [svg, setSvg] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);

	useEffect(() => {
		let cancelled = false;
		const run = () => {
			setFailed(false);
			void renderMermaidSvg(chart, dark).then((result) => {
				if (cancelled) return;
				if (result) {
					setSvg(result);
				} else {
					setFailed(true);
				}
			});
		};
		if (streaming) {
			const timer = window.setTimeout(run, 180);
			return () => {
				cancelled = true;
				window.clearTimeout(timer);
			};
		}
		run();
		return () => {
			cancelled = true;
		};
	}, [chart, dark, streaming]);

	if (svg && !failed) {
		return (
			<div
				className="my-3 overflow-x-auto overscroll-x-contain rounded-lg border border-border bg-muted/30 p-3 [&_svg]:mx-auto [&_svg]:max-w-full"
				dangerouslySetInnerHTML={{ __html: svg }}
			/>
		);
	}

	return (
		<pre className="scrollbar-pro my-3 overflow-x-auto rounded-lg border border-code-border bg-code p-3 font-mono text-[length:var(--pilo-code-font-size)] leading-normal text-code-foreground">
			<code>{chart}</code>
		</pre>
	);
}

export function ShikiCodeBlock({
	code,
	language,
}: {
	code: string;
	language: string;
}) {
	const dark = useSignal(resolvedDarkMode);
	const streaming = useContext(MarkdownStreamingContext);
	const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null);
	const { copied, copy } = useCopyFeedback();

	useEffect(() => {
		let cancelled = false;
		const run = () => {
			void highlightCodeWithShiki(code, language, dark).then((res) => {
				if (!cancelled) {
					setHighlightedHtml(res?.html ?? null);
				}
			});
		};
		if (streaming) {
			const timer = window.setTimeout(run, 180);
			return () => {
				cancelled = true;
				window.clearTimeout(timer);
			};
		}
		run();
		return () => {
			cancelled = true;
		};
	}, [code, language, dark, streaming]);

	return (
		<div className="group/code relative my-3 overflow-hidden rounded-lg border border-code-border bg-code text-code-foreground">
			<div className="flex items-center justify-between border-b border-code-border/70 px-3 py-1.5 text-2xs text-muted-foreground">
				<span className="font-mono tracking-[0.04em]">
					{language || "text"}
				</span>
				<button
					type="button"
					onClick={() => copy(code)}
					aria-label={copied ? t("chat.copied") : t("chat.copy")}
					className="touch-reveal inline-flex min-h-7 cursor-pointer items-center gap-1 rounded-sm px-1.5 py-0.5 text-muted-foreground opacity-75 transition-[color,background-color,opacity] duration-[var(--dur-1)] hover:bg-hover hover:text-foreground group-hover/code:opacity-100"
				>
					{copied ? (
						<>
							<Check className="chat-copy-success-icon size-3.5 text-status-success" />
							<span>{t("chat.copied")}</span>
						</>
					) : (
						<>
							<Copy className="size-3.5" />
							<span>{t("chat.copy")}</span>
						</>
					)}
				</button>
			</div>
			{highlightedHtml ? (
				<div
					className="scrollbar-pro overflow-x-auto overscroll-x-contain text-[length:var(--pilo-code-font-size)] leading-normal [&_.shiki]:!bg-transparent [&_.shiki]:p-3 [&_.shiki]:font-mono"
					dangerouslySetInnerHTML={{ __html: highlightedHtml }}
				/>
			) : (
				<pre className="scrollbar-pro overflow-x-auto overscroll-x-contain p-3 font-mono text-[length:var(--pilo-code-font-size)] leading-normal text-code-foreground">
					<code>{code}</code>
				</pre>
			)}
		</div>
	);
}
