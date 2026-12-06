import { memo, useEffect } from "react";

import { signal } from "@pilo-reactive";
import { useSignal } from "../reactive/react";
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

export type MarkdownRendererStatus = "idle" | "loading" | "ready" | "error";

export const markdownRendererStatus = signal<MarkdownRendererStatus>("idle");

type MarkdownRendererComponent =
	typeof import("./MarkdownRenderer").MarkdownRenderer;

let loadedMarkdownRenderer: MarkdownRendererComponent | null = null;

let markdownRendererPromise:
	| Promise<{ default: MarkdownRendererComponent }>
	| undefined;

export function preloadMarkdownRenderer() {
	if (loadedMarkdownRenderer) {
		if (markdownRendererStatus() !== "ready") {
			markdownRendererStatus.set("ready");
		}
		return Promise.resolve({ default: loadedMarkdownRenderer });
	}
	if (!markdownRendererPromise) {
		markdownRendererStatus.set("loading");
		markdownRendererPromise = import("./MarkdownRenderer")
			.then((mod) => {
				loadedMarkdownRenderer = mod.MarkdownRenderer;
				markdownRendererStatus.set("ready");
				return { default: mod.MarkdownRenderer };
			})
			.catch((error) => {
				markdownRendererPromise = undefined;
				markdownRendererStatus.set("error");
				throw error;
			});
	}
	return markdownRendererPromise;
}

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
	const status = useSignal(markdownRendererStatus);

	useEffect(() => {
		if (!loadedMarkdownRenderer && status !== "error") {
			void preloadMarkdownRenderer().catch(() => {});
		}
	}, [status]);

	if (loadedMarkdownRenderer) {
		const Renderer = loadedMarkdownRenderer;
		return (
			<Renderer
				text={text}
				streaming={streaming}
				compact={compact}
				className={className}
			/>
		);
	}

	if (status === "error" || typeof window === "undefined") {
		const fallbackClass = `min-w-0 whitespace-pre-wrap font-[family-name:var(--pilo-reading-font-family,var(--pilo-page-font-family))] [overflow-wrap:anywhere] text-[length:var(--pilo-reading-font-size)] ${
			compact
				? "leading-[1.5] text-muted-foreground"
				: "leading-[1.75] text-foreground"
		} ${className ?? ""}`;
		return <div className={fallbackClass}>{text}</div>;
	}

	return (
		<div aria-busy="true" className="space-y-2 py-1">
			<div className="pilo-skeleton-bone h-3.5 w-3/4 rounded-sm bg-skeleton-line" />
			<div className="pilo-skeleton-bone h-3.5 w-1/2 rounded-sm bg-skeleton-line" />
		</div>
	);
});
