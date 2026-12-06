import { Check, Copy } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import { t } from "../../../app/state/i18n";
import { useSignal } from "../reactive/react";
import { resolvedDarkMode } from "../remote/theme";
import { useCopyFeedback } from "../ui/copy-button";
import {
	MarkdownMediaContext,
	MarkdownStreamingContext,
} from "./markdown-context";
import {
	getCachedHighlightHtml,
	highlightCodeWithShiki,
} from "./shiki-highlighter";

export function ShikiCodeBlock({
	code,
	language,
}: {
	code: string;
	language: string;
}) {
	const dark = useSignal(resolvedDarkMode);
	const streaming = useContext(MarkdownStreamingContext);
	const media = useContext(MarkdownMediaContext);
	const [highlight, setHighlight] = useState(() => ({
		code,
		language,
		dark,
		html: getCachedHighlightHtml(code, language, dark),
	}));
	const highlightedHtml =
		highlight.code === code &&
		highlight.language === language &&
		highlight.dark === dark
			? highlight.html
			: null;
	const { copied, copy } = useCopyFeedback();

	useEffect(() => {
		const cached = getCachedHighlightHtml(code, language, dark);
		if (cached !== null) {
			setHighlight({ code, language, dark, html: cached });
			return;
		}
		let cancelled = false;
		const run = () => {
			void highlightCodeWithShiki(code, language, dark).then((res) => {
				if (!cancelled) {
					setHighlight({ code, language, dark, html: res?.html ?? null });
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

	const copyLabel = copied ? t("chat.copied") : t("chat.copyCode");

	const handleCopy = () => {
		void copy(code).then((ok) => {
			media.onCopyFeedback?.(ok);
		});
	};

	return (
		<div className="group/code relative my-3 overflow-hidden rounded-lg border border-code-border bg-code text-code-foreground">
			{code ? (
				<button
					type="button"
					onClick={handleCopy}
					aria-label={copyLabel}
					title={copyLabel}
					className={`touch-reveal absolute top-1.5 right-1.5 z-10 inline-flex size-8 cursor-pointer items-center justify-center rounded-md bg-code/90 text-muted-foreground ring-1 ring-code-border/70 backdrop-blur-[2px] transition-[color,background-color,opacity,transform] duration-[var(--dur-1)] hover:bg-hover hover:text-foreground active:scale-[0.95] focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring/60 sm:top-2 sm:right-2 sm:size-7 ${
						copied
							? "opacity-100"
							: "opacity-0 group-hover/code:opacity-100 group-focus-within/code:opacity-100"
					}`}
				>
					{copied ? (
						<Check className="chat-copy-success-icon size-3.5 text-status-success" />
					) : (
						<Copy className="size-3.5" />
					)}
				</button>
			) : null}
			{highlightedHtml ? (
				<div
					className="scrollbar-pro overflow-x-auto overscroll-x-contain font-mono text-[length:var(--pilo-code-font-size)] leading-[1.4] [&_.shiki]:m-0 [&_.shiki]:w-fit [&_.shiki]:min-w-full [&_.shiki]:!bg-transparent [&_.shiki]:px-3.5 [&_.shiki]:py-3 [&_.shiki]:pr-10 [&_.shiki]:font-mono [&_.shiki]:leading-[1.4]"
					dangerouslySetInnerHTML={{ __html: highlightedHtml }}
				/>
			) : (
				<pre className="scrollbar-pro m-0 overflow-x-auto overscroll-x-contain px-3.5 py-3 pr-10 font-mono text-[length:var(--pilo-code-font-size)] leading-[1.4] text-code-foreground">
					<code>{code}</code>
				</pre>
			)}
		</div>
	);
}
