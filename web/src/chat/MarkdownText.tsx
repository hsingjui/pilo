import { lazy, memo, Suspense } from "react";

import {
	type MarkdownImagePreview,
	MarkdownMediaContext,
	type MarkdownMediaScope,
} from "./markdown-context";

export {
	MarkdownMediaContext,
	type MarkdownImagePreview,
	type MarkdownMediaScope,
};

let markdownRendererPromise:
	| Promise<{ default: typeof import("./MarkdownRenderer").MarkdownRenderer }>
	| undefined;

export function preloadMarkdownRenderer() {
	markdownRendererPromise ??= import("./MarkdownRenderer")
		.then((mod) => ({ default: mod.MarkdownRenderer }))
		.catch((error) => {
			markdownRendererPromise = undefined;
			throw error;
		});
	return markdownRendererPromise;
}

const LazyMarkdownRenderer = lazy(preloadMarkdownRenderer);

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
	const fallbackClass = `min-w-0 whitespace-pre-wrap font-[family-name:var(--pilo-reading-font-family,var(--pilo-page-font-family))] [overflow-wrap:anywhere] text-[length:var(--pilo-reading-font-size)] ${
		compact
			? "leading-[1.5] text-muted-foreground"
			: "leading-[1.75] text-foreground"
	} ${className ?? ""}`;

	return (
		<Suspense fallback={<div className={fallbackClass}>{text}</div>}>
			<LazyMarkdownRenderer
				text={text}
				streaming={streaming}
				compact={compact}
				className={className}
			/>
		</Suspense>
	);
});
